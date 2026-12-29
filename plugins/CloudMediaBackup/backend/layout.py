"""Mapping between the paths on the server and those on the cloud.

/mnt/disk/Videos/StudioX/movie.mp4 -> Videos/StudioX/movie.mp4
"""

import os


def _norm(path):
    return path.replace("\\", "/").rstrip("/") or "/"


def assign_names(roots, existing):
    """Gives each library a stable and unique remote name.

    `existing` comes from the registry: a name never changes once given, otherwise
    adding a library with the same name would move the whole existing one.
    """
    names = dict(existing)
    for root in roots:
        root = _norm(root)
        if root in names:
            continue
        base = root.rsplit("/", 1)[-1].replace(":", "") or "root"
        taken = {n.lower() for n in names.values()}
        name, n = base, 2
        while name.lower() in taken:
            name, n = "%s (%d)" % (base, n), n + 1
        names[root] = name
    return names


def root_available(root):
    """A mount point whose disk is unplugged is an empty folder."""
    try:
        with os.scandir(root) as entries:
            return next(entries, None) is not None
    except OSError:
        return False


class Layout:
    def __init__(self, roots, names, available=root_available):
        self.names = {_norm(r): names[_norm(r)] for r in roots}
        self.offline = [_norm(r) for r in roots if not available(r)]

    def _root(self, path):
        path = _norm(path)
        matches = [r for r in self.names if path.startswith(r.rstrip("/") + "/")]
        return max(matches, key=len) if matches else None

    def remote_path(self, path):
        root = self._root(path)
        if root is None:
            return None
        return self.names[root] + "/" + _norm(path)[len(root.rstrip("/")) + 1:]

    def is_offline(self, path):
        return self._root(path) in self.offline
