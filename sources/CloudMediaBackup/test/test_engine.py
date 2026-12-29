"""Engine tests: python -m unittest discover -s test (from CloudMediaBackup)."""

import datetime
import json
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend"))

import layout as layout_mod  # noqa: E402
import planner  # noqa: E402
import rules  # noqa: E402
import store  # noqa: E402
from selection import Selection, SelectedFile, Selector, known_paths  # noqa: E402
from stash_api import StashApiError  # noqa: E402

T0 = 1700000000.0
ISO0 = "2023-11-14T22:13:20Z"
V = "/mnt/disk/Videos"


def gql_file(path, size=100, fp=None):
    prints = [{"type": "oshash", "value": fp}] if fp else []
    return {"path": path, "size": size, "mod_time": ISO0, "fingerprints": prints}


class FakeStash:
    """Answers the engine's requests. A filter is {"ids": [...]} or {"fail": True}."""

    def __init__(self):
        self.scenes, self.galleries, self.images, self.paths = {}, {}, [], set()

    def scene(self, i, *files, galleries=()):
        self.scenes[i] = {"id": i, "files": list(files), "galleries": [{"id": g} for g in galleries]}

    def gallery(self, i, *files, scenes=()):
        self.galleries[i] = {"id": i, "files": list(files), "scenes": [{"id": s} for s in scenes]}

    def call(self, query, variables=None):
        if "findImages" in query:
            wanted = set(variables["f"]["galleries"]["value"])
            return {"findImages": {"images": [i for i in self.images if wanted & {g["id"] for g in i["galleries"]}]}}
        if "r: find" in query:
            if variables["f"].get("fail"):
                raise StashApiError("boum")
            source = self.scenes if "findScenes" in query else self.galleries
            return {"r": {"items": [source[i] for i in variables["f"]["ids"]]}}
        if "findFiles" in query:
            return {
                a: {"files": [{"path": p} for p in self.paths if re.fullmatch(json.loads(v).replace("_", "."), p)]}
                for a, v in re.findall(r'(f\d+): findFiles\(file_filter: \{path: \{value: ("[^"]*")', query)
            }
        return {
            a: (self.scenes if t == "Scene" else self.galleries).get(i)
            for a, t, i in re.findall(r'(i\d+): find(Scene|Gallery)\(id: "(\d+)"\)', query)
        }


def rule(ids, action="include", kind="scene", **extra):
    return dict({"name": "r", "action": action, "filters": {kind: {"ids": ids}}}, **extra)


def select(stash, rule_list=(), marks=None, listdir=lambda _: [], **options):
    doc = rules.normalize({"version": 1, "rules": list(rule_list), "marks": marks or {}, "options": options})
    return Selector(stash, doc, listdir).run()


class SelectionTest(unittest.TestCase):
    def setUp(self):
        self.stash = FakeStash()
        for i in "1234":
            self.stash.scene(i, gql_file("%s/%s.mp4" % (V, i), size=int(i) * 100))

    def names(self, sel):
        return sorted(os.path.basename(p) for p in sel.files)

    def test_overlapping_rules_give_one_file(self):
        sel = select(self.stash, [rule(["1", "2"]), rule(["2", "3"])])
        self.assertEqual(self.names(sel), ["1.mp4", "2.mp4", "3.mp4"])
        self.assertEqual(sel.files[V + "/2.mp4"].priority, 1)

    def test_mark_priorities(self):
        marks = {"scene": {"1": "never", "3": "always"}}
        sel = select(self.stash, [rule(["1", "2"]), rule(["2", "3"], "exclude")], marks)
        self.assertEqual(self.names(sel), ["3.mp4"])
        self.assertEqual(sel.files[V + "/3.mp4"].priority, 0)

    def test_deleted_marked_item_is_ignored(self):
        self.assertEqual(select(self.stash, marks={"scene": {"99": "always"}}).files, {})

    def test_disabled(self):
        self.assertEqual(self.names(select(self.stash, [rule(["1"], enabled=False)])), [])

    def test_larger_than(self):
        """Scenes 1 to 4 weigh 100 to 400."""
        everything = {"name": "x", "action": "exclude", "filters": {"scene": {}}}  # no request expected
        big = dict(everything, larger_than=200)
        for rule_list, marks, expected in (
            ([big, rule("1234")], {}, "12"),
            ([rule("1234"), big, dict(everything, larger_than=300)], {}, "12"),
            ([rule("1234"), dict(big, enabled=False)], {}, "1234"),
            ([rule("1234"), rule("4", "exclude", larger_than=200)], {}, "123"),
            ([rule("1234"), rule("14", "exclude", larger_than=200), rule("2", "exclude")], {}, "13"),
            ([rule("1234"), big], {"scene": {"4": "always", "1": "never"}}, "24"),
            ([rule("1234", larger_than=200)], {}, "34"),
            ([rule("1234", smaller_than=200)], {}, "1"),
            ([rule("1234", larger_than=100, smaller_than=400)], {}, "23"),
            ([rule("1234", larger_than=300), rule("1", smaller_than=200)], {}, "14"),
            ([rule("1234", larger_than=100), dict(everything, smaller_than=300)], {}, "34"),
            ([rule("1234"), dict(everything, larger_than=100, smaller_than=300)], {}, "134"),
            ([rule("1234"), everything], {"scene": {"2": "always"}}, "2"),
        ):
            sel = select(self.stash, rule_list, marks)
            self.assertEqual(self.names(sel), ["%s.mp4" % i for i in expected])

    def test_larger_than_looks_at_each_file(self):
        self.stash.scene("5", gql_file(V + "/a.mp4", 900), gql_file(V + "/b.mp4", 50))
        self.stash.gallery("6", gql_file(V + "/g.zip", 900), scenes=["4"])
        big = {"name": "x", "action": "exclude", "filters": {"scene": {}, "gallery": {}}, "larger_than": 200}
        self.assertEqual(self.names(select(self.stash, [rule(["5"]), big])), [])
        self.assertEqual(self.names(select(self.stash, [rule(["5"]), big], all_files=True)), ["b.mp4"])
        self.assertEqual(self.names(select(self.stash, [rule(["6"], kind="gallery"), big], linked_scenes=True)), [])
        for size, expected in ((800, ["4.mp4", "g.zip"]), (950, [])):  # nothing of this size, nothing linked
            sel = select(self.stash, [rule(["6"], kind="gallery", larger_than=size)], linked_scenes=True)
            self.assertEqual(self.names(sel), expected)

    def test_failed_include_is_reported_failed_exclude_aborts(self):
        bad = {"name": "x", "action": "include", "filters": {"scene": {"fail": True}}}
        sel = select(self.stash, [bad, rule(["1"])])
        self.assertEqual((self.names(sel), len(sel.errors)), (["1.mp4"], 1))
        with self.assertRaises(StashApiError):
            select(self.stash, [dict(bad, action="exclude"), rule(["1"])])

    def test_all_files_option(self):
        self.stash.scene("5", gql_file(V + "/a.mp4"), gql_file(V + "/b.mp4"))
        self.assertEqual(self.names(select(self.stash, [rule(["5"])])), ["a.mp4"])
        self.assertEqual(self.names(select(self.stash, [rule(["5"])], all_files=True)), ["a.mp4", "b.mp4"])

    def test_sidecars(self):
        listing = ["1.mp4", "1.funscript", "1.srt", "1.fr.vtt", "10.srt", "1.notes.srt", "1.txt"]
        sel = select(self.stash, [rule(["1"])], listdir=lambda _: listing)
        self.assertEqual(self.names(sel), ["1.fr.vtt", "1.funscript", "1.mp4", "1.srt"])
        self.assertEqual(sel.files[V + "/1.srt"].parent, V + "/1.mp4")
        sel = select(self.stash, [rule(["1"])], listdir=lambda _: listing, sidecars=False)
        self.assertEqual(self.names(sel), ["1.mp4"])

    def test_unreadable_folder_holds_removals(self):
        """A NAS hiccup must not make the subtitles look abandoned."""
        def broken(_):
            raise OSError(5, "Input/output error")

        def gone(_):
            raise FileNotFoundError()

        self.assertEqual(len(select(self.stash, [rule(["1", "2"])], listdir=broken).errors), 1)
        self.assertEqual(select(self.stash, [rule(["1"])], listdir=gone).errors, [])

    def test_galleries_zip_folder_manual(self):
        st = self.stash
        st.gallery("7", gql_file(V + "/7.zip"))
        st.gallery("8")
        in_zip = dict(gql_file(V + "/7.zip/a.jpg"), zip_file=gql_file(V + "/7.zip"))
        st.images = [
            {"galleries": [{"id": "7"}], "visual_files": [in_zip]},
            {"galleries": [{"id": "8"}, {"id": "9"}], "visual_files": [dict(gql_file(V + "/g/b.jpg"), zip_file=None)]},
        ]
        sel = select(st, [rule(["7", "8"], kind="gallery")])
        self.assertEqual(self.names(sel), ["7.zip", "b.jpg"])
        self.assertEqual(sel.files[V + "/g/b.jpg"].items, {("gallery", "8")})

    def test_linked_galleries_obey_never(self):
        self.stash.gallery("7", gql_file(V + "/7.zip"))
        self.stash.scene("1", gql_file(V + "/1.mp4"), galleries=["7"])
        self.assertEqual(self.names(select(self.stash, [rule(["1"])])), ["1.mp4"])
        self.assertEqual(self.names(select(self.stash, [rule(["1"])], linked_galleries=True)), ["1.mp4", "7.zip"])
        sel = select(self.stash, [rule(["1"])], {"gallery": {"7": "never"}}, linked_galleries=True)
        self.assertEqual(self.names(sel), ["1.mp4"])

    def test_excluded_items_bring_nothing(self):
        """An excluded or refused scene does not bring its gallery along, and the other way around."""
        self.stash.gallery("7", gql_file(V + "/7.zip"), scenes=["2"])
        self.stash.scene("1", gql_file(V + "/1.mp4", size=100), galleries=["7"])
        include, exclude = rule(["1"]), rule(["1"], "exclude")

        def scene(*rule_list, mark=None):
            marks = {"scene": {"1": mark}} if mark else None
            return self.names(select(self.stash, rule_list, marks, linked_galleries=True))

        self.assertEqual(scene(include, exclude), [])
        self.assertEqual(scene(include, mark="never"), [])
        self.assertEqual(scene(include, dict(exclude, larger_than=50)), [])
        self.assertEqual(scene(include, dict(exclude, larger_than=500)), ["1.mp4", "7.zip"])
        self.assertEqual(scene(include, exclude, mark="always"), ["1.mp4", "7.zip"])
        rules_ = [rule(["7"], kind="gallery"), rule(["7"], "exclude", kind="gallery")]
        self.assertEqual(self.names(select(self.stash, rules_[:1], linked_scenes=True)), ["2.mp4", "7.zip"])
        self.assertEqual(self.names(select(self.stash, rules_, linked_scenes=True)), [])

    def test_shared_image_comes_from_its_own_gallery(self):
        """Stash merges identical copies: the first file may be the one of another gallery."""
        st = self.stash

        def zipped(name):
            return dict(gql_file("%s/%s/a.jpg" % (V, name)), zip_file=gql_file("%s/%s" % (V, name)))

        loose = dict(gql_file(V + "/dir/a.jpg"), zip_file=None)
        for i, name in (("6", "6.zip"), ("7", "7.zip")):
            st.gallery(i, gql_file("%s/%s" % (V, name)))
        st.gallery("8")
        st.galleries["8"]["folder"] = {"path": V + "/dir"}
        st.gallery("9")  # made by hand
        st.images = [{"galleries": [{"id": i} for i in "6789"], "visual_files": [zipped("6.zip"), zipped("7.zip"), loose]}]
        for i, expected in (("6", "6.zip"), ("7", "7.zip"), ("8", "a.jpg"), ("9", "6.zip")):
            self.assertEqual(self.names(select(st, [rule([i], kind="gallery")])), [expected], i)

    def test_always_on_a_vanished_item_is_reported(self):
        sel = select(self.stash, marks={"scene": {"1": "always", "99": "always", "98": "never"}})
        self.assertEqual(sel.lost, {("scene", "99")})

    def test_folder_without_its_video_is_unread(self):
        """Disk unmounted for a moment: folder missing, or there but empty."""
        def gone(_):
            raise FileNotFoundError()

        for listdir, unread in ((gone, {V}), (lambda _: [], {V}), (lambda _: ["1.mp4"], set())):
            self.assertEqual(select(self.stash, [rule(["1"])], listdir=listdir).unread, unread)

    def test_known_paths_is_exact(self):
        self.stash.paths = {"/a/x_1.mp4", "/a/xb1.mp4"}
        self.assertEqual(known_paths(self.stash, ["/a/x_1.mp4", "/a/gone.mp4"]), {"/a/x_1.mp4"})
        self.stash.paths = {"/a/été 😀.mp4"}
        self.assertEqual(known_paths(self.stash, ["/a/été 😀.mp4"]), {"/a/été 😀.mp4"})


class RulesTest(unittest.TestCase):
    def test_invalid_documents_are_refused(self):
        for bad in (
            {}, {"version": 1, "rules": [{"action": "include"}]},
            {"version": 1, "rules": [rule([], "delete")]},
            {"version": 1, "rules": [rule([], "exclude", larger_than=0)]},
            {"version": 1, "rules": [rule([], smaller_than=1.5)]},
            {"version": 1, "marks": {"scene": {"1": "maybe"}}},
            {"version": 1, "options": {"typo": True}},
        ):
            with self.assertRaises(rules.RulesError):
                rules.normalize(bad)


class LayoutTest(unittest.TestCase):
    def test_names_are_unique_and_stable(self):
        names = layout_mod.assign_names(["/a/Videos"], {})
        names = layout_mod.assign_names(["/0/videos", "/a/Videos/"], names)
        self.assertEqual(names, {"/a/Videos": "Videos", "/0/videos": "videos (2)"})

    def test_nested_roots_and_outside(self):
        roots = ["/a", "/a/b"]
        lay = layout_mod.Layout(roots, layout_mod.assign_names(roots, {}), lambda _: True)
        self.assertEqual(lay.remote_path("/a/b/c.mp4"), "b/c.mp4")
        self.assertEqual(lay.remote_path("/a/bc/d.mp4"), "a/bc/d.mp4")
        self.assertIsNone(lay.remote_path("/z/c.mp4"))

    def test_empty_mount_point_is_offline(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertFalse(layout_mod.root_available(d))
            open(os.path.join(d, "x"), "w").close()
            self.assertTrue(layout_mod.root_available(d))
        self.assertFalse(layout_mod.root_available(d))


class PlannerTest(unittest.TestCase):
    def setUp(self):
        self.sel = Selection()
        self.registry, self.remote, self.disk, self.known = {}, {}, {}, set()
        self.offline = False

    def want(self, name, size=100, fp=None, priority=1, mtime=T0, disk=True):
        path = V + "/" + name
        self.sel.files[path] = SelectedFile(path, size, ISO0, fp, priority)
        if disk:
            self.disk[path] = (size, mtime)
        return path

    def saved(self, name, size=100, fp=None, managed=True, disk=True, known=True, parent=None):
        path, remote = V + "/" + name, "Videos/" + name
        self.registry[path] = planner.Entry(path, remote, size, T0, fp, parent, managed)
        self.remote[remote] = size
        if disk:
            self.disk[path] = (size, T0)
        if known:
            self.known.add(path)
        return path

    def plan(self, free=None, **limits):
        lay = layout_mod.Layout([V], {V: "Videos"}, lambda _: not self.offline)
        return planner.make_plan(
            self.sel, self.registry, self.remote, lay, self.disk.get, self.known, free, planner.Limits(**limits)
        )

    def assertActions(self, plan, **expected):
        for field in ("uploads", "no_space", "moves", "removals", "held", "orphans", "unavailable", "kept", "unchanged",
                      "adopted", "missing", "conflicts", "outside", "forgotten"):
            self.assertEqual(len(getattr(plan, field)), expected.get(field, 0), field)

    def test_new_file(self):
        self.want("a.mp4")
        plan = self.plan()
        self.assertActions(plan, uploads=1)
        self.assertEqual((plan.uploads[0].remote, plan.upload_bytes), ("Videos/a.mp4", 100))

    def test_second_run_does_nothing(self):
        self.saved("a.mp4")
        self.want("a.mp4")
        self.assertActions(self.plan(), unchanged=1)

    def test_modified_file_is_replaced(self):
        self.saved("a.mp4", fp="oshash:1")
        self.want("a.mp4", size=150, fp="oshash:2")
        plan = self.plan()
        self.assertActions(plan, uploads=1)
        self.assertTrue(plan.uploads[0].replaces)

    def test_same_size_new_date(self):
        self.saved("a.mp4", fp="oshash:1")
        self.want("a.mp4", fp="oshash:1", mtime=T0 + 500)
        # Stash has not read the file again: its fingerprint proves nothing.
        self.assertActions(self.plan(), uploads=1)
        self.registry[V + "/a.mp4"].mtime = T0 - 500
        self.disk[V + "/a.mp4"] = (100, T0)
        self.assertActions(self.plan(), unchanged=1)

    def test_deleted_or_truncated_on_cloud_is_sent_again(self):
        self.saved("a.mp4")
        self.want("a.mp4")
        self.remote["Videos/a.mp4"] = 40
        self.assertActions(self.plan(), uploads=1)
        self.remote.clear()
        self.assertActions(self.plan(), uploads=1)

    def test_renamed_file_is_moved(self):
        self.saved("old.mp4", fp="oshash:1", disk=False, known=False)
        self.want("sub/new.mp4", fp="oshash:1")
        plan = self.plan()
        self.assertActions(plan, moves=1)
        self.assertEqual(plan.moves[0].remote, "Videos/sub/new.mp4")

    def test_doubtful_source_is_not_moved(self):
        self.saved("old.mp4", fp="oshash:1")
        self.want("new.mp4", fp="oshash:1")
        self.sel.errors.append("boum")
        self.assertActions(self.plan(), uploads=1, held=1)
        self.sel.errors.clear()
        lay = layout_mod.Layout(["/x", V], {"/x": "x", V: "Videos"}, lambda r: r == V)
        entry = planner.Entry("/x/o.mp4", "x/o.mp4", 100, T0, "oshash:1")
        self.registry, self.remote = {entry.path: entry}, {entry.remote: 100}
        plan = planner.make_plan(self.sel, self.registry, self.remote, lay, self.disk.get, set())
        self.assertActions(plan, uploads=1, unavailable=1)

    def test_two_copies_use_one_source_once(self):
        self.saved("old.mp4", fp="oshash:1", disk=False)
        self.want("x.mp4", fp="oshash:1")
        self.want("y.mp4", fp="oshash:1")
        self.assertActions(self.plan(), moves=1, uploads=1)

    def test_unselected_is_removed(self):
        self.saved("a.mp4")
        self.assertActions(self.plan(), removals=1)

    def test_lost_files_are_kept(self):
        self.saved("a.mp4", disk=False)
        self.saved("b.mp4", known=False)
        self.saved("c.mp4", disk=False)
        self.want("c.mp4", disk=False)
        self.assertActions(self.plan(), orphans=3)

    def test_confirmation_never_removes_orphans(self):
        self.saved("a.mp4", disk=False)
        self.assertActions(self.plan(confirmed=True), orphans=1)

    def test_sidecar_follows_its_video(self):
        video = self.saved("a.mp4")
        self.saved("a.srt", known=False, parent=video)
        self.assertActions(self.plan(), removals=2)

    def test_sidecar_of_an_unread_folder_is_kept(self):
        self.want("a.mp4")
        self.saved("a.mp4")
        self.saved("a.srt", known=False, parent=V + "/a.mp4")
        self.assertActions(self.plan(), unchanged=1, removals=1)
        self.sel.unread.add(V)
        self.assertActions(self.plan(), unchanged=1, unavailable=1)
        self.assertActions(self.plan(confirmed=True), unchanged=1, unavailable=1)

    def test_always_survives_a_merge(self):
        """Merged scene: the file still exists, but the choice targets an item that is gone."""
        path = self.saved("a.mp4", fp="x")
        self.registry[path].items = {("scene", "99")}
        self.assertActions(self.plan(), removals=1)
        self.sel.lost.add(("scene", "99"))
        self.want("copy.mp4", fp="x")
        self.assertActions(self.plan(confirmed=True), kept=1, uploads=1)
        del self.disk[path]
        self.assertActions(self.plan(), moves=1)

    def settle(self, name, size=100, before=None, source=None):
        entry = planner.Entry(V + "/" + name, "Videos/" + name, size, T0, "x")
        return len(planner.settle([planner.Pending(entry, before, source)], self.registry, self.remote))

    def test_interrupted_upload_is_ours(self):
        """Interruption between the end of the upload and the registry."""
        path = self.want("a.mp4", fp="x")
        self.assertEqual(self.settle("a.mp4"), 0)  # nothing had arrived
        self.assertActions(self.plan(), uploads=1)
        self.remote["Videos/a.mp4"] = 40  # another file with the same name
        self.assertEqual(self.settle("a.mp4"), 0)
        self.remote["Videos/a.mp4"] = 100
        self.assertEqual(self.settle("a.mp4"), 1)
        self.assertActions(self.plan(), unchanged=1)
        self.want("a.mp4", size=150, mtime=T0 + 99)
        self.assertActions(self.plan(), uploads=1)
        del self.sel.files[path]
        self.known.add(path)
        self.assertActions(self.plan(), removals=1)

    def test_interrupted_replacement(self):
        self.saved("a.mp4")
        self.want("a.mp4", size=150, mtime=T0)
        self.assertEqual(self.settle("a.mp4", 150, before=100), 0)  # the old one is still there
        self.assertActions(self.plan(), uploads=1)
        self.remote["Videos/a.mp4"] = 150
        self.assertEqual(self.settle("a.mp4", 150, before=150), 0)  # same size: when in doubt, upload again
        self.assertEqual(self.settle("a.mp4", 150, before=100), 1)
        self.assertActions(self.plan(), unchanged=1)

    def test_interrupted_move(self):
        source = self.saved("a.mp4", fp="x", disk=False, known=False)
        self.want("b.mp4", fp="x")
        self.assertEqual(self.settle("b.mp4", source=source), 0)
        self.assertActions(self.plan(), moves=1)
        self.remote["Videos/b.mp4"] = self.remote.pop("Videos/a.mp4")
        self.assertEqual(self.settle("b.mp4", source=source), 1)
        self.assertActions(self.plan(), unchanged=1)

    def test_unplugged_disk(self):
        self.saved("a.mp4", disk=False)
        self.saved("b.mp4", disk=False)
        self.want("b.mp4", disk=False)
        self.offline = True
        self.assertActions(self.plan(), unavailable=2)

    def test_offline_root_holds_removals_elsewhere(self):
        lay = layout_mod.Layout(["/x", V], {"/x": "x", V: "Videos"}, lambda r: r == V)
        self.saved("a.mp4")
        args = (self.sel, self.registry, self.remote, lay, self.disk.get, self.known, None)
        self.assertActions(planner.make_plan(*args, planner.Limits(confirmed=True)), held=1)

    def test_only_a_limit_can_be_confirmed(self):
        for i in range(30):
            self.saved("%d.mp4" % i)
        self.assertTrue(self.plan().can_confirm)
        self.sel.errors.append("boum")
        self.assertFalse(self.plan().can_confirm)

    def test_failed_rule_holds_removals(self):
        self.saved("a.mp4")
        self.sel.errors.append("boum")
        self.assertActions(self.plan(confirmed=True), held=1)

    def test_removal_thresholds(self):
        for i in range(21):
            self.saved("%d.mp4" % i)
        for i in range(300):
            self.saved("k%d.mp4" % i)
            self.want("k%d.mp4" % i)
        self.assertActions(self.plan(), held=21, unchanged=300)
        self.assertActions(self.plan(confirmed=True), removals=21, unchanged=300)

    def test_percent_threshold_ignores_small_counts(self):
        for i in range(5):
            self.saved("%d.mp4" % i)
        self.assertActions(self.plan(), held=5)
        del self.registry[V + "/0.mp4"]
        self.assertActions(self.plan(), removals=4)

    def test_foreign_files_are_never_touched(self):
        self.remote.update({"Videos/other.mp4": 5, "Videos/a.mp4": 100, "Videos/b.mp4": 7})
        self.want("a.mp4")
        self.want("b.mp4")
        self.assertActions(self.plan(), adopted=1, conflicts=1)

    def test_adopted_file_is_not_removed_nor_replaced(self):
        self.saved("a.mp4", managed=False)
        self.assertActions(self.plan())
        self.want("a.mp4", size=300)
        self.assertActions(self.plan(), conflicts=1)

    def test_space_follows_priority(self):
        self.want("a.mp4", size=60, priority=2)
        self.want("b.mp4", size=60, priority=1)
        self.want("c.mp4", size=30, priority=3)
        plan = self.plan(free=100)
        self.assertEqual([u.file.path[-5:] for u in plan.uploads], ["b.mp4", "c.mp4"])
        self.assertActions(plan, uploads=2, no_space=1)

    def test_missing_outside_and_forgotten(self):
        self.want("a.mp4", disk=False)
        self.sel.files["/z/b.mp4"] = SelectedFile("/z/b.mp4", 1, ISO0, None, 1)
        self.disk["/z/b.mp4"] = (1, T0)
        self.saved("c.mp4")
        del self.remote["Videos/c.mp4"]
        self.assertActions(self.plan(), missing=1, outside=1, forgotten=1)

    def test_parse_time(self):
        for text in (ISO0, "2023-11-14T23:13:20.123456789+01:00", "2023-11-14T22:13:20.5Z"):
            self.assertAlmostEqual(planner.parse_time(text), T0, delta=1)
        self.assertIsNone(planner.parse_time("hier"))


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.reg = store.Registry(self.tmp.name, "mega:Stash")
        self.addCleanup(self.reg.close)
        self.file = SelectedFile(V + "/é.mp4", 100, ISO0, "oshash:1", 1)
        self.file.items = {("scene", "1"), ("gallery", "2")}

    def test_round_trip_and_destinations_are_separate(self):
        self.reg.record(self.file, "Videos/é.mp4", 100, T0)
        other = store.Registry(self.tmp.name, "disque:")
        self.addCleanup(other.close)
        self.assertEqual(other.entries(), {})
        entry = other.db and self.reg.entries()[self.file.path]
        self.assertEqual((entry.remote, entry.size, entry.mtime, entry.managed), ("Videos/é.mp4", 100, T0, True))
        self.assertEqual(entry.items, self.file.items)

    def test_move_replaces_old_path_and_success_clears_failure(self):
        old = SelectedFile(V + "/old.mp4", 100, ISO0, "oshash:1", 1)
        self.reg.record(old, "Videos/old.mp4", 100, T0)
        self.reg.fail(self.file, "coupure")
        self.assertEqual(self.reg.failures()[self.file.path]["error"], "coupure")
        self.reg.record(self.file, "Videos/é.mp4", 100, T0, replaces=old.path)
        self.assertEqual(list(self.reg.entries()), [self.file.path])
        self.assertEqual(self.reg.failures(), {})

    def test_status_counts(self):
        sel = Selection()
        second = SelectedFile(V + "/b.jpg", 1, ISO0, None, 1)
        second.items = {("gallery", "2")}
        sel.files = {self.file.path: self.file, second.path: second}
        self.reg.record(self.file, "Videos/é.mp4", 100, T0)
        self.reg.fail(second, "x")
        status = store.build_status(self.reg.entries(), self.reg.failures(), store.count_wanted(sel), {})
        self.assertEqual(status["items"], {
            "scene": {"1": [1, 1, 0, 1, 0]}, "gallery": {"2": [1, 2, 1, 1, 0]}})
        wanted = store.count_wanted(sel, [second.path])
        status = store.build_status({}, {}, wanted, {})
        self.assertEqual(status["items"]["gallery"], {"2": [0, 2, 0, 0, 1]})

    def test_lock_is_exclusive_and_released(self):
        with store.Lock(self.tmp.name):
            with self.assertRaises(store.Busy):
                store.Lock(self.tmp.name).__enter__()
        with store.Lock(self.tmp.name):
            pass

    def test_rules_file(self):
        self.assertEqual(store.load_rules(self.tmp.name), rules.empty())
        saved = store.save_rules(self.tmp.name, {"version": 1, "rules": [rule(["1"])]})
        self.assertEqual(store.load_rules(self.tmp.name), saved)
        with self.assertRaises(rules.RulesError):
            store.save_rules(self.tmp.name, {"version": 2})
        self.assertEqual(store.load_rules(self.tmp.name), saved)
        with open(os.path.join(self.tmp.name, "rules.json"), "w") as f:
            f.write("{")
        with self.assertRaises(rules.RulesError):
            store.load_rules(self.tmp.name)


if __name__ == "__main__":
    unittest.main()
