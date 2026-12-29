"""What the plugin keeps on disk.

Everything lives in <Stash config>/cloud-media-backup/ and not in the plugin folder,
which the plugin manager erases on every update.
"""

import json
import os
import sqlite3
import tempfile
import time

import rules as rules_mod
from planner import Entry, Pending

FOLDER = "cloud-media-backup"

# Keep equal to STATUS_VERSION in src/helpers/status.ts.
STATUS_VERSION = 3

SCHEMA = """
CREATE TABLE IF NOT EXISTS roots (path TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS files (
  destination TEXT NOT NULL,
  path TEXT NOT NULL,
  remote TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime REAL NOT NULL,
  fingerprint TEXT,
  parent TEXT,
  managed INTEGER NOT NULL,
  items TEXT NOT NULL,
  synced_at REAL NOT NULL,
  PRIMARY KEY (destination, path)
);
-- Uploads and moves that were started: after an interruption, tells which copies are ours.
CREATE TABLE IF NOT EXISTS pending (
  destination TEXT NOT NULL,
  path TEXT NOT NULL,
  remote TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime REAL NOT NULL,
  fingerprint TEXT,
  parent TEXT,
  items TEXT NOT NULL,
  size_before INTEGER,
  source TEXT,
  PRIMARY KEY (destination, path)
);
CREATE TABLE IF NOT EXISTS speeds (destination TEXT PRIMARY KEY, bytes_per_second REAL NOT NULL);
CREATE TABLE IF NOT EXISTS failures (
  destination TEXT NOT NULL,
  path TEXT NOT NULL,
  items TEXT NOT NULL,
  error TEXT NOT NULL,
  failed_at REAL NOT NULL,
  PRIMARY KEY (destination, path)
);
"""


RULES_BUSY = "the rules are being used by another task, try again"


class Busy(Exception):
    pass


def write_json(path, value, durable=True):
    """Atomic write: a reader sees either the old file or the new one."""
    fd, temp = tempfile.mkstemp(dir=os.path.dirname(path), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(value, f, ensure_ascii=False)
            if durable:
                f.flush()
                os.fsync(f.fileno())
        os.replace(temp, path)
    except BaseException:
        if os.path.exists(temp):
            os.unlink(temp)
        raise


def load_rules(folder):
    path = os.path.join(folder, "rules.json")
    try:
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
    except FileNotFoundError:
        return rules_mod.empty()
    except ValueError as e:
        raise rules_mod.RulesError("rules.json is unreadable: %s" % e)
    return rules_mod.normalize(raw)


def save_rules(folder, raw):
    doc = rules_mod.normalize(raw)
    write_json(os.path.join(folder, "rules.json"), doc)
    return doc


def update_rules(folder, change):
    """Reads, changes and rewrites the rules without losing a concurrent change.

    The rules page and the cards write to the same file: each one only replaces its
    own part, under a lock.
    """
    with Lock(folder, "rules.lock", wait=10, busy=RULES_BUSY):
        doc = load_rules(folder)
        change(doc)
        return save_rules(folder, doc)


def _read_json(path):
    """Content of an optional file, {} if it is missing or damaged."""
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def load_runs(folder):
    """Reports of the last dry run and the last sync."""
    return _read_json(os.path.join(folder, "last_run.json"))


def save_run(folder, mode, run):
    runs = load_runs(folder)
    if mode == "sync":
        runs.pop("partial", None)
    runs[mode] = run
    write_json(os.path.join(folder, "last_run.json"), runs)


def keep_partial_run(folder):
    """A sync killed by Stop becomes the last sync, before another one starts."""
    runs = load_runs(folder)
    if "partial" in runs:
        save_run(folder, "sync", runs["partial"])


def save_partial_run(folder, run):
    """Provisional report: Stop kills the plugin before it can write the real one."""
    try:
        # Rewritten after each file: losing it in a power cut does not matter.
        write_json(os.path.join(folder, "last_run.json"), dict(load_runs(folder), partial=run), durable=False)
    except OSError:
        pass  # the real report will follow


def load_task(folder):
    """Result of the last task: Stash does not tell whether a plugin failed."""
    return _read_json(os.path.join(folder, "last_task.json")) or None


def save_task(folder, task):
    write_json(os.path.join(folder, "last_task.json"), task)


def load_space(folder, destination):
    """Last space recorded for this destination, None if unknown."""
    space = _read_json(os.path.join(folder, "space.json")) or {}
    return space if space.get("destination") == destination else None


def save_space(folder, destination, space):
    write_json(os.path.join(folder, "space.json"), dict(space, destination=destination))


class Lock:
    """One sync at a time.

    The lock belongs to the process: the system releases it even when Stash kills
    the plugin, so it cannot get stuck.
    """

    def __init__(self, folder, name="sync.lock", wait=0, busy="a sync is already running"):
        self.busy = busy
        self.path = os.path.join(folder, name)
        self.wait = wait
        self.file = None

    def __enter__(self):
        deadline = time.monotonic() + self.wait
        while True:
            try:
                return self._acquire()
            except Busy:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)

    def _acquire(self):
        self.file = open(self.path, "a+b")
        try:
            if os.name == "nt":
                import msvcrt

                self.file.seek(0)
                msvcrt.locking(self.file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(self.file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.file.close()
            raise Busy(self.busy)
        return self

    def __exit__(self, *_):
        self.file.close()


def _dump_items(items):
    return json.dumps(sorted(items))


def _load_items(text):
    return {tuple(i) for i in json.loads(text)}


class Registry:
    """What was uploaded, per destination.

    Every write is committed right away: a sudden stop only loses the file in
    progress.
    """

    def __init__(self, folder, destination):
        os.makedirs(folder, exist_ok=True)
        self.destination = destination
        self.db = sqlite3.connect(os.path.join(folder, "state.sqlite"), timeout=10, isolation_level=None)
        self.db.executescript(SCHEMA)

    def close(self):
        self.db.close()

    def roots(self):
        return dict(self.db.execute("SELECT path, name FROM roots"))

    def save_roots(self, names):
        self.db.executemany("INSERT OR IGNORE INTO roots VALUES (?, ?)", names.items())

    def entries(self, path=None):
        """{path: Entry}, for the whole registry or for a single path."""
        rows = self.db.execute(
            "SELECT path, remote, size, mtime, fingerprint, parent, managed, items"
            " FROM files WHERE destination = ? AND (? IS NULL OR path = ?)",
            (self.destination, path, path),
        )
        return {r[0]: Entry(*r[:6], managed=bool(r[6]), items=_load_items(r[7])) for r in rows}

    def record(self, file, remote, size, mtime, managed=True, replaces=None):
        """Records a file that is on the cloud. `replaces`: its old local path."""
        self.db.execute("BEGIN")
        try:
            if replaces and replaces != file.path:
                self._delete("files", replaces)
            self.db.execute(
                "INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (self.destination, file.path, remote, size, mtime, file.fingerprint, file.parent,
                 int(managed), _dump_items(file.items), time.time()),
            )
            self._delete("failures", file.path)
            self._delete("pending", file.path)
            self.db.execute("COMMIT")
        except BaseException:
            self.db.execute("ROLLBACK")
            raise

    def expect(self, file, remote, size, mtime, size_before=None, source=None):
        """Records what is about to be uploaded or moved, before starting. `record` clears it."""
        self.db.execute(
            "INSERT OR REPLACE INTO pending VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (self.destination, file.path, remote, size, mtime, file.fingerprint, file.parent,
             _dump_items(file.items), size_before, source),
        )

    def pending(self):
        rows = self.db.execute(
            "SELECT path, remote, size, mtime, fingerprint, parent, items, size_before, source"
            " FROM pending WHERE destination = ?", (self.destination,)
        )
        return [Pending(Entry(*r[:6], items=_load_items(r[6])), r[7], r[8]) for r in rows]

    def settle(self, finished):
        """Records what had succeeded, and forgets the rest: the plan will do it again."""
        for p in finished:
            self.record(p.entry, p.entry.remote, p.entry.size, p.entry.mtime, replaces=p.source)
        self.db.execute("DELETE FROM pending WHERE destination = ?", (self.destination,))

    def speed(self):
        """Last measured speed, in bytes per second, or None."""
        row = self.db.execute(
            "SELECT bytes_per_second FROM speeds WHERE destination = ?", (self.destination,)
        ).fetchone()
        return row and row[0]

    def save_speed(self, value):
        self.db.execute("INSERT OR REPLACE INTO speeds VALUES (?, ?)", (self.destination, value))

    def forget(self, path):
        self._delete("files", path)

    def fail(self, file, error):
        self.db.execute(
            "INSERT OR REPLACE INTO failures VALUES (?, ?, ?, ?, ?)",
            (self.destination, file.path, _dump_items(file.items), str(error), time.time()),
        )

    def failures(self):
        rows = self.db.execute(
            "SELECT path, items, error FROM failures WHERE destination = ?", (self.destination,)
        )
        return {r[0]: {"items": _load_items(r[1]), "error": r[2]} for r in rows}

    def clear_failures(self, keep):
        """Forgets the failures of files that no longer need uploading."""
        for path in set(self.failures()) - set(keep):
            self._delete("failures", path)

    def _delete(self, table, path):
        self.db.execute(
            "DELETE FROM %s WHERE destination = ? AND path = ?" % table, (self.destination, path)
        )


def count_wanted(selection, missing=()):
    """Number of wanted files per item in the last run.

    `missing`: those that cannot be found on disk, also counted separately.
    """
    def count(files):
        counts = {k: {} for k in rules_mod.KINDS}
        for file in files:
            for kind, item_id in file.items:
                counts[kind][item_id] = counts[kind].get(item_id, 0) + 1
        return counts

    return dict(count(selection.files.values()), missing=count(selection.files[p] for p in missing))


def build_status(entries, failures, wanted, rules):
    """What the interface reads to draw the badges.

    For each item: [backed up, wanted, failed, removable, not found]. A file that
    was on the cloud before us is backed up, but never removable.
    """
    missing = wanted.get("missing", {})
    items = {k: {i: [0, n, 0, 0, missing.get(k, {}).get(i, 0)] for i, n in wanted.get(k, {}).items()}
             for k in rules_mod.KINDS}

    def bump(owners, index):
        for kind, item_id in owners:
            items[kind].setdefault(item_id, [0, 0, 0, 0, 0])[index] += 1

    for entry in entries.values():
        bump(entry.items, 0)
        if entry.managed:
            bump(entry.items, 3)
    for failure in failures.values():
        bump(failure["items"], 2)
    return {"version": STATUS_VERSION, "items": items, "rules": rules}


def publish_status(folder, assets, registry, wanted=None):
    """Writes the badge file to the folder served by Stash.

    Everything is read again under a lock: a sync and a click on a card may publish
    at the same time, and the last one always writes a complete state.
    """
    path = os.path.join(folder, "wanted.json")
    with Lock(folder, "rules.lock", wait=10, busy=RULES_BUSY):
        if wanted is not None:
            write_json(path, wanted)
        else:
            wanted = _read_json(path)
        status = build_status(registry.entries(), registry.failures(), wanted, load_rules(folder))
        os.makedirs(assets, exist_ok=True)
        write_json(os.path.join(assets, "status.json"), status)
    return status


def publish_progress(assets, value):
    """Upload progress, for the page. `None` clears it: it is only valid during the sync."""
    path = os.path.join(assets, "progress.json")
    try:
        if value is not None:
            os.makedirs(assets, exist_ok=True)
            # Rewritten all the time: losing it in a power cut does not matter.
            write_json(path, value, durable=False)
        elif os.path.exists(path):
            os.unlink(path)
    except OSError:
        pass  # display only: the sync goes on
