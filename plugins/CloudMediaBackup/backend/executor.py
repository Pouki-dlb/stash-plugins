"""Runs a plan: moves, removals, then uploads."""

import collections
import time

import log
import text
from destinations.base import DestinationError, DestinationLost

ATTEMPTS = 3
RETRY_DELAYS = (5, 30)
POLL = 0.2
STATUS_EVERY = 60
LIVE_EVERY = 5
# The speed is a moving average, long enough not to jump around.
SPEED_WINDOW = 60
SPEED_MIN = 10  # nothing to show before that, the measure would be meaningless
# This many failures in a row: the connection is the problem, not the files.
MAX_CONSECUTIVE_FAILURES = 5
QUOTA_WORDS = ("quota", "insufficient storage", "no space left")


class Report:
    def __init__(self):
        self.sent = self.sent_bytes = self.moved = self.removed = self.failed = self.remaining = 0
        self.stopped = None  # reason for stopping before the end


class _Speed:
    """Average speed over the last minute."""

    def __init__(self, now):
        self.samples = collections.deque([(now, 0)])
        self.span = 0  # how long the measure covers

    def measure(self, now, sent):
        """In bytes per second, None if it is too early to tell."""
        self.samples.append((now, sent))
        while len(self.samples) > 2 and now - self.samples[1][0] >= SPEED_WINDOW:
            self.samples.popleft()
        start, before = self.samples[0]
        self.span = now - start
        return (sent - before) / self.span if self.span >= SPEED_MIN else None


class _Running:
    def __init__(self, index, upload):
        self.index = index
        self.upload = upload
        self.attempt = 0
        self.transfer = None
        self.retry_at = 0
        self.started = 0
        self.counted = 0  # bytes of this attempt already counted in the speed
        self.speed = None  # _Speed of this attempt


class Executor:
    def __init__(self, destination, registry, remote, max_seconds=0, transfers=2, on_status=None, on_progress=None,
                 on_report=None, clock=time.monotonic, sleep=time.sleep):
        self.destination = destination
        self.registry = registry
        self.remote = dict(remote)  # kept up to date, to spot the folders that become empty
        self.deadline = clock() + max_seconds if max_seconds else None
        self.transfers = transfers
        self.on_status = on_status or (lambda: None)
        self.on_progress = on_progress or (lambda _: None)
        self.on_report = on_report or (lambda _: None)  # after each finished action
        self.clock = clock
        self.sleep = sleep
        self.report = Report()
        self._failures_in_a_row = 0
        self._last_status = clock()

    def run(self, plan):
        self._bookkeeping(plan)
        self.report.remaining = len(plan.uploads)
        self.on_report(self.report)
        try:
            self._moves(plan.moves)
            self._removals(plan.removals)
            self._uploads(plan.uploads)
        except DestinationError as e:
            # Lost or silent: the report of what was done must still be written.
            self.report.stopped = str(e)
        return self.report

    def _out_of_time(self):
        if self.deadline is not None and self.clock() >= self.deadline:
            self.report.stopped = self.report.stopped or "maximum duration reached"
        return self.report.stopped is not None

    def _bookkeeping(self, plan):
        for file, entry in plan.unchanged:
            if entry.items != file.items or (entry.parent, entry.fingerprint) != (file.parent, file.fingerprint):
                self.registry.record(file, entry.remote, entry.size, entry.mtime, entry.managed)
        for file, remote, size, mtime in plan.adopted:
            self.registry.record(file, remote, size, mtime, managed=False)
        for entry in plan.forgotten:
            self.registry.forget(entry.path)

    def _moves(self, moves):
        for i, move in enumerate(moves, 1):
            if self._out_of_time():
                return
            old = move.entry.remote
            self.registry.expect(move.file, move.remote, move.entry.size, move.mtime, source=move.entry.path)
            try:
                self.destination.move(old, move.remote)
            except DestinationLost:
                raise
            except DestinationError as e:
                self._failed(move.file, "Move", e)
                continue
            self.remote[move.remote] = self.remote.pop(old)
            self.registry.record(move.file, move.remote, move.entry.size, move.mtime, replaces=move.entry.path)
            self.report.moved += 1
            self._failures_in_a_row = 0
            self.on_report(self.report)
            log.LogInfo("[move %d/%d] %s -> %s" % (i, len(moves), old, move.remote))
            self._prune(old)

    def _removals(self, removals):
        for i, entry in enumerate(removals, 1):
            if self._out_of_time():
                return
            try:
                self.destination.delete(entry.remote)
            except DestinationLost:
                raise
            except DestinationError as e:
                log.LogError("Removal failed: %s (%s)" % (entry.remote, e))
                self._count_failure()
                continue
            self.remote.pop(entry.remote, None)
            self.registry.forget(entry.path)
            self.report.removed += 1
            self._failures_in_a_row = 0
            self.on_report(self.report)
            log.LogInfo("[removal %d/%d] %s (%s)" % (i, len(removals), entry.remote, text.size(entry.size)))
            self._prune(entry.remote)

    def _prune(self, remote):
        """Deletes the folders we just emptied, working upwards."""
        folder = remote.rpartition("/")[0]
        while folder and not any(p.startswith(folder + "/") for p in self.remote):
            try:
                self.destination.remove_empty_dir(folder)
            except DestinationLost:
                raise
            except DestinationError:
                return  # not that empty, or already gone: harmless
            folder = folder.rpartition("/")[0]

    # --- uploads --------------------------------------------------------------

    def _uploads(self, uploads):
        waiting = [_Running(i, u) for i, u in enumerate(uploads, 1)]
        self.total = len(waiting)
        self.total_bytes = sum(u.size for u in uploads)
        running = []
        done_bytes = 0
        self._moved = 0
        self._speed = _Speed(self.clock())
        last_live = None
        try:
            while waiting or running:
                now = self.clock()
                while waiting and len(running) < self.transfers and not self._out_of_time():
                    running.append(waiting.pop(0))
                if self.report.stopped:
                    # A file waiting for another attempt is not "in progress".
                    waiting = [r for r in running if r.transfer is None] + waiting
                    running = [r for r in running if r.transfer is not None]
                    if not running:
                        break

                for run in list(running):
                    if run.transfer is None:
                        if now >= run.retry_at:
                            self._start(run)
                            if run.transfer is None and run.attempt >= ATTEMPTS:
                                running.remove(run)
                                done_bytes += run.upload.size
                        continue
                    if not run.transfer.poll():
                        self._count(run, run.transfer.sent)
                        continue
                    error = run.transfer.error
                    if error is None:
                        self._count(run, run.upload.size)
                        self._succeeded(run)
                    elif not self._retry(run, error):
                        self._upload_failed(run, error)
                    else:
                        continue
                    running.remove(run)
                    done_bytes += run.upload.size

                if len(waiting) + len(running) != self.report.remaining:
                    self.report.remaining = len(waiting) + len(running)
                    self.on_report(self.report)
                if self.total_bytes:
                    partial = sum(min(r.transfer.sent, r.upload.size) for r in running if r.transfer)
                    now = self.clock()
                    if last_live is None or now - last_live >= LIVE_EVERY:
                        last_live = now
                        self.on_progress(self._live(now, running, partial, self.total_bytes - done_bytes - partial))
                    log.LogProgress((done_bytes + partial) / self.total_bytes)
                if self.clock() - self._last_status >= STATUS_EVERY:
                    self._last_status = self.clock()
                    self.on_status()
                if running:
                    self.sleep(POLL)
        finally:
            self.report.remaining = len(waiting) + len(running)

    def _count(self, run, sent):
        """Adds to the speed what was sent since last time, all uploads together."""
        sent = min(sent, run.upload.size)
        self._moved += max(0, sent - run.counted)
        run.counted = sent

    def _live(self, now, running, partial, left):
        """What the page shows during uploads. A failed file no longer counts as remaining."""
        speed = self._speed.measure(now, self._moved)
        return {
            "sent": self.report.sent_bytes + partial, "left": left,
            "files": self.report.sent, "total_files": self.total,
            "speed": speed,
            # The first few seconds say nothing about the rest.
            "seconds_left": left / speed if speed and self._speed.span >= SPEED_WINDOW else None,
            "stops_in": None if self.deadline is None else max(0, self.deadline - now),
            "ending": self.report.stopped is not None,
            "uploads": [
                {"path": r.upload.remote, "sent": r.counted, "size": r.upload.size, "speed": r.speed.measure(now, r.counted)}
                for r in running if r.transfer],
        }

    def _tag(self, run):
        return "[%d/%d]" % (run.index, self.total)

    def _start(self, run):
        run.attempt += 1
        run.counted = 0
        run.started = self.clock()
        run.speed = _Speed(run.started)
        verb = "Replacing" if run.upload.replaces else "Uploading"
        again = " (attempt %d)" % run.attempt if run.attempt > 1 else ""
        log.LogInfo("%s %s%s: %s (%s)" % (
            self._tag(run), verb, again, run.upload.remote, text.size(run.upload.size)))
        # A failure does not clear it: the file may have arrived anyway.
        upload = run.upload
        self.registry.expect(upload.file, upload.remote, upload.size, upload.mtime, self.remote.get(upload.remote))
        try:
            run.transfer = self.destination.upload(upload.file.path, upload.remote)
        except DestinationLost:
            raise
        except DestinationError as e:
            if not self._retry(run, str(e)):
                run.attempt = ATTEMPTS
                self._upload_failed(run, str(e))

    def _retry(self, run, error):
        run.transfer = None
        if run.attempt >= ATTEMPTS or self._is_quota(error):
            return False
        delay = RETRY_DELAYS[run.attempt - 1]
        run.retry_at = self.clock() + delay
        log.LogWarning("%s Failed: %s. Retrying in %ds" % (self._tag(run), error, delay))
        return True

    def _succeeded(self, run):
        upload = run.upload
        elapsed = max(self.clock() - run.started, 0.001)
        previous = self.registry.entries(upload.file.path).get(upload.file.path)
        self.registry.record(upload.file, upload.remote, upload.size, upload.mtime)
        self.remote[upload.remote] = upload.size
        self.report.sent += 1
        self.report.sent_bytes += upload.size
        self._failures_in_a_row = 0
        log.LogInfo("%s OK: %s, %s in %s (%s)" % (
            self._tag(run), upload.remote.rpartition("/")[2], text.size(upload.size), text.duration(elapsed),
            text.speed(upload.size / elapsed)))
        # The library has a new remote name: the old copy is ours.
        if previous and previous.managed and previous.remote != upload.remote and previous.remote in self.remote:
            try:
                self.destination.delete(previous.remote)
                del self.remote[previous.remote]
                self._prune(previous.remote)
            except DestinationLost:
                raise
            except DestinationError as e:
                log.LogWarning("Old copy not removed: %s (%s)" % (previous.remote, e))

    @staticmethod
    def _is_quota(error):
        return any(word in error.lower() for word in QUOTA_WORDS)

    def _upload_failed(self, run, error):
        self._failed(run.upload.file, "%s Upload" % self._tag(run), error)
        if self._is_quota(error):
            self.report.stopped = "not enough space on the destination"

    def _failed(self, file, what, error):
        self.registry.fail(file, error)
        log.LogError("%s failed: %s (%s)" % (what, file.path, error))
        self._count_failure()

    def _count_failure(self):
        self.report.failed += 1
        self._failures_in_a_row += 1
        if self._failures_in_a_row >= MAX_CONSECUTIVE_FAILURES:
            self.report.stopped = "%d failures in a row, the connection seems lost" % self._failures_in_a_row
