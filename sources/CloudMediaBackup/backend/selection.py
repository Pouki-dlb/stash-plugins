"""From rules to files: which files must be on the cloud?"""

import json
import os

import rules as rules_mod
from stash_api import StashApiError

BATCH = 50

FILE_FIELDS = "path size mod_time fingerprints { type value }"
SCENE_FIELDS = "id files { %s } galleries { id }" % FILE_FIELDS
GALLERY_FIELDS = "id folder { path } files { %s } scenes { id }" % FILE_FIELDS
FIELDS = {"scene": SCENE_FIELDS, "gallery": GALLERY_FIELDS}

FIND = {
    "scene": """query ($f: SceneFilterType, $p: FindFilterType) {
  r: findScenes(scene_filter: $f, filter: $p) { items: scenes { %s } } }""",
    "gallery": """query ($f: GalleryFilterType, $p: FindFilterType) {
  r: findGalleries(gallery_filter: $f, filter: $p) { items: galleries { %s } } }""",
}
FIND_ONE = {"scene": "findScene", "gallery": "findGallery"}

# The same content keeps the same fingerprint wherever it is stored.
FINGERPRINTS = ("oshash", "md5")


class SelectedFile:
    def __init__(self, path, size, mod_time, fingerprint, priority, parent=None):
        self.path = path
        self.size = size
        self.mod_time = mod_time  # as known by Stash, None for a sidecar file
        self.fingerprint = fingerprint
        self.priority = priority
        self.parent = parent  # scene this sidecar file belongs to
        self.items = set()  # {("scene", "12"), ...}


class Selection:
    def __init__(self):
        self.files = {}  # path -> SelectedFile: this is where duplicates are merged
        self.errors = []  # not empty: nothing may be removed
        self.lost = set()  # {("scene", "12"), ...}: set to "always", but gone from Stash
        self.unread = set()  # folders whose scene file was not in the file listing


def _batches(values, size=BATCH):
    values = list(values)
    for i in range(0, len(values), size):
        yield values[i:i + size]


def _literal(text):
    # No ASCII escaping: JSON would encode an emoji as two halves \uD83D\uDE00
    # that GraphQL cannot put back together.
    return json.dumps(text, ensure_ascii=False)


def _fingerprint(file):
    known = {f["type"]: f["value"] for f in file.get("fingerprints") or []}
    for kind in FINGERPRINTS:
        if known.get(kind):
            return "%s:%s" % (kind, known[kind])
    return None


def _file_in(gallery, files):
    """The file of an image that belongs to this gallery.

    Stash merges identical copies into a single image: its first file may be in
    another gallery, possibly an excluded one.
    """
    zips = {f["path"] for f in gallery["files"]}
    folder = (gallery.get("folder") or {}).get("path")
    for file in files:
        in_zip = file.get("zip_file")
        if in_zip["path"] in zips if in_zip else folder and os.path.dirname(file["path"]) == folder:
            break
    else:
        file = files[0]  # gallery made by hand, or image added by hand
    # An image stored in a zip is not uploaded on its own: we take the zip.
    return file.get("zip_file") or file


ANY_SIZE = (None, None)


def _in_range(size, limits):
    larger, smaller = limits
    return (larger is None or size > larger) and (smaller is None or size < smaller)


class Selector:
    def __init__(self, api, doc, listdir=os.listdir):
        self.api = api
        self.doc = doc
        self.listdir = listdir
        self._dirs = {}
        self._refused = {}  # (type, id) -> [sizes of the files to leave out]

    def run(self):
        sel = Selection()
        items = {k: {} for k in rules_mod.KINDS}  # type -> id -> Stash object
        wanted = {k: {} for k in rules_mod.KINDS}  # type -> id -> [(priority, sizes)]
        excluded = {k: {} for k in rules_mod.KINDS}  # type -> id, or None for all -> [sizes]

        for index, rule in enumerate(self.doc["rules"]):
            if not rule["enabled"]:
                continue
            sizes = (rule.get("larger_than"), rule.get("smaller_than"))
            for kind, gql_filter in rule["filters"].items():
                if rule["action"] == "exclude" and not gql_filter:
                    # Applies to everything: no need to read the library.
                    excluded[kind].setdefault(None, []).append(sizes)
                    continue
                try:
                    found = self._query(kind, gql_filter)
                except StashApiError as e:
                    # Without the list of exclusions, we would upload files that the
                    # user explicitly refused: stop everything.
                    if rule["action"] == "exclude":
                        raise
                    sel.errors.append("Rule \"%s\" ignored: %s" % (rule["name"], e))
                    continue
                for item in found:
                    if rule["action"] == "exclude":
                        excluded[kind].setdefault(item["id"], []).append(sizes)
                    else:
                        items[kind][item["id"]] = item
                        wanted[kind].setdefault(item["id"], []).append((index + 1, sizes))

        self._add_linked(items, wanted, excluded)

        for kind in rules_mod.KINDS:
            marks = self.doc["marks"][kind]
            always = [i for i, m in marks.items() if m == "always"]
            self._fetch(kind, always, items)
            sel.lost.update((kind, i) for i in always if i not in items[kind])
            for item_id in list(wanted[kind]):
                refused = self._refusals(excluded, kind, item_id)
                if ANY_SIZE in refused:
                    del wanted[kind][item_id]
                else:
                    self._refused[kind, item_id] = refused
            for item_id in always:
                if item_id in items[kind]:
                    wanted[kind][item_id] = [(0, ANY_SIZE)]
                    self._refused.pop((kind, item_id), None)
            for item_id, mark in marks.items():
                if mark == "never":
                    wanted[kind].pop(item_id, None)

        for item_id, grants in wanted["scene"].items():
            self._add_scene(sel, items["scene"][item_id], grants)
        self._add_galleries(sel, items["gallery"], wanted["gallery"])
        return sel

    # --- requests -------------------------------------------------------------

    def _query(self, kind, gql_filter):
        data = self.api.call(FIND[kind] % FIELDS[kind], {"f": gql_filter, "p": {"per_page": -1}})
        return data["r"]["items"]

    def _fetch(self, kind, ids, items):
        """Loads objects by id; a deleted object is ignored."""
        missing = [i for i in ids if i not in items[kind]]
        for batch in _batches(missing):
            query = " ".join(
                "i%s: %s(id: %s) { %s }" % (i, FIND_ONE[kind], json.dumps(i), FIELDS[kind]) for i in batch
            )
            for item in self.api.call("{ %s }" % query).values():
                if item:
                    items[kind][item["id"]] = item

    @staticmethod
    def _refusals(excluded, kind, item_id):
        return excluded[kind].get(None, []) + excluded[kind].get(item_id, [])

    def _add_linked(self, items, wanted, excluded):
        # Frozen before adding: a link only spreads one step.
        start = {k: {i: list(g) for i, g in wanted[k].items()} for k in rules_mod.KINDS}
        for option, source, target, field in (
            ("linked_galleries", "scene", "gallery", "galleries"),
            ("linked_scenes", "gallery", "scene", "scenes"),
        ):
            if not self.doc["options"][option]:
                continue
            linked = {}
            for item_id, grants in start[source].items():
                # An item that will not be backed up brings nothing along: refused by hand, excluded,
                # or without any file of the right size. "Always" wins over the exclusion.
                mark = self.doc["marks"][source].get(item_id)
                if mark == "never":
                    continue
                refused = [] if mark == "always" else self._refusals(excluded, source, item_id)
                files = self._files(source, items[source][item_id])
                # The images of a folder gallery are not read here: they are assumed to be small.
                sizes = [s for s in [f["size"] for f in files] or [1] if not any(_in_range(s, r) for r in refused)]
                matching = [p for p, limits in grants if any(_in_range(s, limits) for s in sizes)]
                if not matching:
                    continue
                priority = min(matching)
                for other in items[source][item_id][field]:
                    linked[other["id"]] = min(priority, linked.get(other["id"], priority))
            self._fetch(target, linked, items)
            for item_id, priority in linked.items():
                if item_id in items[target]:
                    wanted[target].setdefault(item_id, []).append((priority, ANY_SIZE))

    # --- files ----------------------------------------------------------------

    def _files(self, kind, item):
        """Its files to back up: for a scene, only the primary one unless the option is on."""
        return item["files"][:1] if kind == "scene" and not self.doc["options"]["all_files"] else item["files"]

    def _add_file(self, sel, file, item, grants):
        allowed = [p for p, limits in grants if _in_range(file["size"], limits)]
        if not allowed or any(_in_range(file["size"], limits) for limits in self._refused.get(item, [])):
            return None
        priority = min(allowed)
        known = sel.files.get(file["path"])
        if known is None:
            known = SelectedFile(
                file["path"], file["size"], file.get("mod_time"), _fingerprint(file), priority
            )
            sel.files[known.path] = known
        known.priority = min(known.priority, priority)
        known.items.add(item)
        return known

    def _add_scene(self, sel, scene, grants):
        item = ("scene", scene["id"])
        for file in self._files("scene", scene):
            added = self._add_file(sel, file, item, grants)
            if added and self.doc["options"]["sidecars"]:
                for path in self._sidecars(sel, added.path):
                    if path not in sel.files:
                        sel.files[path] = SelectedFile(path, None, None, None, added.priority, added.path)
                    sel.files[path].priority = min(sel.files[path].priority, added.priority)
                    sel.files[path].items.add(item)

    def _sidecars(self, sel, video):
        """movie.funscript, movie.srt, movie.fr.srt...: the Stash convention."""
        folder, base = os.path.split(video)
        if folder not in self._dirs:
            try:
                self._dirs[folder] = sorted(self.listdir(folder))
                if base not in self._dirs[folder]:
                    sel.unread.add(folder)  # unmounted disk: the folder exists, but it is empty
            except (FileNotFoundError, NotADirectoryError):
                # Not an error: the scene may have been deleted along with its folder.
                self._dirs[folder] = []
                sel.unread.add(folder)
            except OSError as e:
                # The sidecar files may exist: treating them as abandoned would remove them from the cloud.
                self._dirs[folder] = []
                sel.errors.append("Folder unreadable, its subtitles and funscripts are ignored: %s (%s)" % (folder, e))
        stem = os.path.splitext(base)[0]
        separator = "/" if "/" in video else os.sep
        for name in self._dirs[folder]:
            root, ext = os.path.splitext(name)
            ext = ext.lower()
            if root == stem and ext in (".funscript", ".srt", ".vtt"):
                yield folder.rstrip("/\\") + separator + name
            elif ext in (".srt", ".vtt"):
                before, dot, lang = root.rpartition(".")
                if dot and before == stem and 2 <= len(lang) <= 3:
                    yield folder.rstrip("/\\") + separator + name

    def _add_galleries(self, sel, galleries, wanted):
        for item_id, grants in wanted.items():
            item = ("gallery", item_id)
            for file in galleries[item_id]["files"]:  # the zips
                self._add_file(sel, file, item, grants)

        fields = "%s zip_file { %s }" % (FILE_FIELDS, FILE_FIELDS)
        query = """query ($f: ImageFilterType, $p: FindFilterType) {
  findImages(image_filter: $f, filter: $p) { images {
    galleries { id }
    visual_files { ... on ImageFile { %s } ... on VideoFile { %s } } } } }""" % (fields, fields)
        for batch in _batches(wanted):
            data = self.api.call(
                query,
                {"f": {"galleries": {"value": batch, "modifier": "INCLUDES"}}, "p": {"per_page": -1}},
            )
            for image in data["findImages"]["images"]:
                if not image["visual_files"]:
                    continue
                for gallery in image["galleries"]:
                    if gallery["id"] in batch:
                        file = _file_in(galleries[gallery["id"]], image["visual_files"])
                        self._add_file(sel, file, ("gallery", gallery["id"]), wanted[gallery["id"]])


def known_paths(api, paths):
    """Subset of `paths` still in the Stash database."""
    known = set()
    for batch in _batches(sorted(paths)):
        # The EQUALS criterion is a LIKE: "_" and "%" are wildcards there, hence
        # the exact comparison on the result.
        query = " ".join(
            "f%d: findFiles(file_filter: {path: {value: %s, modifier: EQUALS}}, filter: {per_page: -1})"
            " { files { path } }" % (i, _literal(p))
            for i, p in enumerate(batch)
        )
        for result in api.call("{ %s }" % query).values():
            known.update(f["path"] for f in result["files"])
    return known.intersection(paths)
