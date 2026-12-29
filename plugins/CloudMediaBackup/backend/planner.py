"""Compares what is wanted, what was uploaded and what is there.

No disk, network or database access here: everything comes in as parameters. The
dry run and the real sync share this computation, so they cannot diverge.
"""

import datetime
import os

# The file system and Stash do not store dates with the same precision.
MTIME_TOLERANCE = 2.0


class Limits:
    def __init__(self, max_removals=20, max_percent=10, percent_from=5, confirmed=False):
        self.max_removals = max_removals
        self.max_percent = max_percent
        # Below this number, a percentage is meaningless: removing 1 file out of 3
        # would be 33%.
        self.percent_from = percent_from
        self.confirmed = confirmed  # removals confirmed by the user


class Entry:
    """A file of the registry."""

    def __init__(self, path, remote, size, mtime, fingerprint=None, parent=None, managed=True, items=()):
        self.path = path
        self.remote = remote
        self.size = size
        self.mtime = mtime
        self.fingerprint = fingerprint
        self.parent = parent
        # False: on the cloud before us. Counts as backed up, but is
        # never moved, replaced or removed.
        self.managed = managed
        self.items = set(items)


class Pending:
    """An upload or a move that was started, and whose end was not recorded."""

    def __init__(self, entry, size_before=None, source=None):
        self.entry = entry  # what the registry must contain if it succeeded
        self.size_before = size_before  # size of the replaced copy, None if there was none
        self.source = source  # for a move: the old local path


class Upload:
    def __init__(self, file, remote, size, mtime, replaces=False):
        self.file = file
        self.remote = remote
        self.size = size
        self.mtime = mtime
        self.replaces = replaces


class Move:
    def __init__(self, entry, file, remote, mtime):
        self.entry = entry
        self.file = file
        self.remote = remote
        self.mtime = mtime


class Plan:
    def __init__(self):
        self.uploads = []  # Upload, in upload order
        self.no_space = []  # Upload that do not fit
        self.moves = []  # Move
        self.removals = []  # Entry
        self.held = []  # Entry whose removal is on hold
        self.held_reason = None
        self.can_confirm = False  # merely exceeding a limit can be confirmed
        self.orphans = []  # Entry: copy kept from a file that is gone
        self.unavailable = []  # Entry: library or folder that cannot be reached
        self.kept = []  # Entry: set to "always", but its item is gone from Stash
        self.unchanged = []  # (SelectedFile, Entry)
        self.adopted = []  # (SelectedFile, remote, size, mtime): there before us
        self.missing = []  # selected paths, missing from both the disk and the cloud
        self.conflicts = []  # (path, remote): spot taken by a file that is not ours
        self.outside = []  # paths outside any library
        self.forgotten = []  # Entry missing from the cloud and no longer wanted

    @property
    def upload_bytes(self):
        return sum(u.size for u in self.uploads)

    @property
    def up_to_date(self):
        """Sizes of the files already on the cloud, whether we uploaded them or not."""
        return [entry.size for _, entry in self.unchanged] + [size for _, _, size, _ in self.adopted]


def parse_time(text):
    if not text:
        return None
    try:
        # Python < 3.11 rejects the final "Z" and fractions of arbitrary length.
        text = text.replace("Z", "+00:00")
        if "." in text:
            head, tail = text.split(".", 1)
            cut = next((i for i, c in enumerate(tail) if not c.isdigit()), len(tail))
            text = head + tail[cut:]
        return datetime.datetime.fromisoformat(text).timestamp()
    except ValueError:
        return None


def _same_time(a, b):
    return a is not None and b is not None and abs(a - b) <= MTIME_TOLERANCE


def _unmodified(file, entry, size, mtime):
    if size != entry.size:
        return False
    if _same_time(mtime, entry.mtime):
        return True
    # Date changed but not the content (copy, restore...). The fingerprint is
    # only trusted if Stash computed it on this version of the file.
    return (
        file.fingerprint is not None
        and file.fingerprint == entry.fingerprint
        and _same_time(parse_time(file.mod_time), mtime)
    )


def settle(pending, registry, remote):
    """Returns what had succeeded before an interruption, and updates `registry`.

    Without this, our own copy would look like a file that was there before us, and
    would never be replaced or removed again.
    """
    finished = []
    for p in pending:
        entry = p.entry
        # Replaced by a file of the same size: no way to tell which one is there, upload again.
        if remote.get(entry.remote) != entry.size or entry.size == p.size_before:
            continue
        if p.source is not None:
            if p.source in registry and registry[p.source].remote in remote:
                continue  # the original did not move
            registry.pop(p.source, None)
        registry[entry.path] = entry
        finished.append(p)
    return finished


def make_plan(selection, registry, remote, layout, stat, known, free=None, limits=None):
    """Computes what has to be done.

    selection: selection.Selection
    registry : {local path: Entry}
    remote   : {remote path: size}, actual content of the cloud
    layout   : layout.Layout, for remote paths and missing disks
    stat     : path -> (size, mtime), or None if the file does not exist
    known    : paths of the registry that Stash still knows
    free     : free bytes on the cloud, None if unknown
    """
    limits = limits or Limits()
    plan = Plan()
    candidates = []  # Upload
    unselected = {p: e for p, e in registry.items() if p not in selection.files}

    # The remote spots already taken, so as never to overwrite a neighbor.
    owned = {e.remote: p for p, e in registry.items()}

    for path, file in sorted(selection.files.items()):
        entry = registry.get(path)
        backed_up = entry is not None and entry.remote in remote
        on_disk = stat(path)
        if on_disk is None:
            if backed_up:
                (plan.unavailable if layout.is_offline(path) else plan.orphans).append(entry)
            else:
                plan.missing.append(path)
            continue

        size, mtime = on_disk
        target = layout.remote_path(path)
        if target is None:
            if backed_up:
                plan.unchanged.append((file, entry))
            else:
                plan.outside.append(path)
            continue

        if backed_up and remote[entry.remote] == entry.size and _unmodified(file, entry, size, mtime):
            if entry.remote == target or not entry.managed or target in remote:
                plan.unchanged.append((file, entry))
            else:
                plan.moves.append(Move(entry, file, target, mtime))
            continue

        if entry is None or not entry.managed or entry.remote != target:
            occupied = target in remote and owned.get(target) != path
            if occupied and target in owned:
                # Spot held by another file of the registry: the next
                # sync will find it free.
                plan.conflicts.append((path, target))
                continue
            if occupied and remote[target] == size:
                plan.adopted.append((file, target, size, mtime))
                continue
            if occupied or (entry is not None and not entry.managed and entry.remote in remote):
                plan.conflicts.append((path, target))
                continue
        candidates.append(Upload(file, target, size, mtime, replaces=target in remote))

    def unread(entry):
        # A sidecar file that does exist, in a folder that was unreadable a moment ago: not abandoned.
        return entry.parent and os.path.split(entry.parent)[0] in selection.unread and stat(entry.path) is not None

    def chosen(entry):
        return entry.items & selection.lost and stat(entry.path) is not None

    # A moved or renamed file is not uploaded again: it is moved over there too.
    movable = {}
    for path, entry in sorted(unselected.items()):
        # Unplugged disk or failed rule: this file may not really be
        # abandoned, so its copy must stay where it is.
        if layout.is_offline(path) or (selection.errors and stat(path) is not None) or unread(entry) or chosen(entry):
            continue
        if entry.managed and entry.fingerprint and remote.get(entry.remote) == entry.size:
            movable.setdefault((entry.fingerprint, entry.size), []).append(path)
    uploads = []
    for upload in candidates:
        sources = movable.get((upload.file.fingerprint, upload.size))
        fresh = _same_time(parse_time(upload.file.mod_time), upload.mtime)
        if sources and fresh and not upload.replaces:
            entry = unselected.pop(sources.pop(0))
            plan.moves.append(Move(entry, upload.file, upload.remote, upload.mtime))
        else:
            uploads.append(upload)

    removals = []
    for path, entry in sorted(unselected.items()):
        if entry.remote not in remote:
            plan.forgotten.append(entry)
        elif not entry.managed:
            continue
        elif layout.is_offline(path) or unread(entry):
            plan.unavailable.append(entry)
        elif chosen(entry):
            plan.kept.append(entry)
        elif stat(path) is None or (entry.parent or path) not in known:
            plan.orphans.append(entry)
        else:
            removals.append(entry)

    plan.held_reason = _hold_reason(removals, registry, selection, layout, limits)
    if plan.held_reason:
        plan.held = removals
        plan.can_confirm = not selection.errors and not layout.offline
    else:
        plan.removals = removals

    uploads.sort(key=lambda u: (u.file.priority, u.file.path))
    for upload in uploads:
        # A replacement counts for its full size: the old version is only
        # freed after the upload, and goes through the rubbish bin first.
        if free is not None and upload.size > free:
            plan.no_space.append(upload)
            continue
        if free is not None:
            free -= upload.size
        plan.uploads.append(upload)
    return plan


def _hold_reason(removals, registry, selection, layout, limits):
    if not removals:
        return None
    # These two cases cannot be confirmed: the selection itself is in doubt.
    if selection.errors:
        return "the selection is incomplete, see the errors"
    if layout.offline:
        return "unreachable library: %s" % ", ".join(layout.offline)
    if limits.confirmed:
        return None
    count = len(removals)
    if count > limits.max_removals:
        return "%d removals requested, the limit is %d" % (count, limits.max_removals)
    managed = sum(1 for e in registry.values() if e.managed)
    if count >= limits.percent_from and count * 100 > managed * limits.max_percent:
        return "%d removals out of %d files, the limit is %d%%" % (count, managed, limits.max_percent)
    return None
