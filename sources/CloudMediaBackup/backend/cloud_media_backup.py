#!/usr/bin/env python3
"""Cloud Media Backup - tasks of the Stash plugin (Python 3.9 or later, no dependencies)."""

import json
import sys

if sys.version_info < (3, 9):
    # Tells the page, which then knows what to explain.
    print(json.dumps({"error": "Python 3.9 or later is required, Stash uses %d.%d" % sys.version_info[:2]}))
    sys.exit()

import getpass
import os
import platform
import re
import secrets
import sqlite3
import tempfile
import time

import layout as layout_mod
import log
import planner
import rules as rules_mod
import store
import text
from destinations.base import DestinationError
from destinations.rclone import (
    RcloneDestination, find_rclone, rclone_config_path, rclone_remotes, rclone_version)
from executor import Executor
from selection import Selector, known_paths
from stash_api import StashApi, StashApiError

PLUGIN_ID = "CloudMediaBackup"
# Oldest series checked: the Mega session is reused from one launch to the next.
MIN_RCLONE = (1, 76)
TEST_SIZE = 20 * 1024 * 1024
# A diagnostic killed by Stop leaves these files behind.
TEST_LOCAL = re.compile(r"test-\w+\.bin")
TEST_REMOTE = re.compile(r"\.cloud-media-backup-test-[0-9a-f]{8}\.bin")


# The tests replace Mega with a local folder.
ALLOW_LOCAL = "CLOUD_MEDIA_BACKUP_ALLOW_LOCAL"


class TaskError(Exception):
    pass


class Settings:
    def __init__(self, raw):
        def number(key, default, low, high):
            value = raw.get(key)
            if value is None or value == "":
                return default
            try:
                value = float(value)
            except (TypeError, ValueError):
                raise TaskError("setting %s: number expected" % key)
            if not low <= value <= high:
                raise TaskError("setting %s: value between %g and %g expected" % (key, low, high))
            return value

        def string(key, default=""):
            return str(raw.get(key) or "").strip() or default

        self.remote = string("remote1", "mega")
        self.folder = string("folder", "Stash").replace("\\", "/").strip("/")
        if not self.folder or ".." in self.folder.split("/"):
            raise TaskError("setting folder: invalid folder")
        self.max_minutes = number("maxMinutes", 0, 0, 100000)
        self.bandwidth = number("bandwidth", 0, 0, 100000)
        self.transfers = int(number("transfers", 2, 1, 8))
        self.hard_delete = raw.get("hardDelete") is True
        self.max_removals = int(number("maxRemovals", 20, 0, 1000000))
        self.max_percent = number("maxPercent", 10, 0, 100)
        self.rclone_path = string("rclonePath")
        self.rclone_config = string("rcloneConfig")


def stat_file(path):
    try:
        info = os.stat(path)
    except OSError:
        return None
    return info.st_size, info.st_mtime


class App:
    def __init__(self, connection):
        self.api = StashApi(connection)
        self.data = os.path.join(connection["Dir"], store.FOLDER)
        self.plugin_dir = connection["PluginDir"]
        os.makedirs(self.data, exist_ok=True)
        config = self.api.call(
            "query ($ids: [ID!]) { version { version } configuration { general { stashes { path } }"
            " plugins(include: $ids) } }", {"ids": [PLUGIN_ID]},
        )
        self.stash_version = config["version"]["version"]
        self.roots = [s["path"] for s in config["configuration"]["general"]["stashes"]]
        self.checks = []
        self.settings = Settings((config["configuration"]["plugins"] or {}).get(PLUGIN_ID) or {})

    def destination(self):
        s = self.settings
        binary = find_rclone(s.rclone_path)
        version = rclone_version(binary)
        if version < MIN_RCLONE:
            raise DestinationError(
                "rclone %d.%d is too old, version %d.%d or later is required" % (version + MIN_RCLONE))
        # The name is free: only the type tells which service we are about to touch.
        name, kind = s.remote.rstrip(":"), self._remote_type(rclone_remotes(binary, s.rclone_config))
        if kind is None:
            raise DestinationError("rclone has no connection named %s. Create it with \"rclone config\"" % name)
        if kind != "mega" and not (kind == "local" and os.environ.get(ALLOW_LOCAL)):
            raise DestinationError("%s is not a Mega connection (type: %s). Only Mega is supported" % (name, kind))
        return RcloneDestination(
            s.remote, s.folder, binary, s.rclone_config, s.hard_delete, s.bandwidth,
            os.path.join(self.data, "rclone.log"),
        )

    def _remote_type(self, remotes):
        """Type of the chosen connection, None if it does not exist."""
        name = self.settings.remote
        return "local" if "/" in name or "\\" in name else remotes.get(name.rstrip(":"))

    def _space(self, destination):
        """Reads the cloud space and saves it for the page.

        The page never asks for it itself: Mega blocks accounts that open too
        many sessions.
        """
        space = destination.space()
        used, total, free = space.get("used"), space.get("total"), space.get("free")
        if used is None and None not in (total, free):
            used = total - free
        if used is not None:
            store.save_space(self.data, destination.key, {
                "at": time.time(), "used": used, "total": total, "url": destination.account_url(),
            })
        return space

    def _refresh_space(self, destination):
        """After changes. This is display only, so it never makes the task fail."""
        try:
            self._space(destination)
        except (DestinationError, OSError) as e:
            log.LogWarning("Used space not updated: %s" % e)

    # --- sync and dry run -----------------------------------------------------

    def sync(self, dry_run=False, confirmed=False):
        start = time.monotonic()
        doc = store.load_rules(self.data)
        if not any(r["enabled"] for r in doc["rules"]) and not any(doc["marks"].values()):
            log.LogWarning("No enabled rule in %s" % os.path.join(self.data, "rules.json"))

        log.LogInfo("%s: reading the rules and the library" % ("Dry run" if dry_run else "Sync"))
        # All the requests to Stash come first: the plugin session expires after
        # an hour, long before a large upload is done.
        selection = Selector(self.api, doc).run()
        for error in selection.errors:
            log.LogError(error)
        log.LogInfo("%s" % text.count(len(selection.files), "file selected", "files selected"))

        destination = self.destination()
        registry = store.Registry(self.data, destination.key)
        try:
            entries = registry.entries()
            pending = registry.pending()  # left over from an interrupted sync
            unselected = [e.parent or p for p, e in entries.items() if p not in selection.files]
            unselected += [p.entry.parent or p.entry.path for p in pending]
            known = known_paths(self.api, set(unselected))

            names = layout_mod.assign_names(self.roots, registry.roots())
            if not dry_run:
                registry.save_roots(names)
            layout = layout_mod.Layout(self.roots, names)
            for root in layout.offline:
                log.LogWarning("Library empty or unreachable: %s" % root)

            with destination:
                log.LogInfo("Reading the contents of %s" % destination.key)
                remote = destination.list()
                finished = planner.settle(pending, entries, remote)
                if not dry_run:
                    registry.settle(finished)
                if entries and not remote:
                    log.LogWarning("The destination is empty although %s had been uploaded to it" % text.count(
                        len(entries), "file"))
                free = self._space(destination).get("free")
                s = self.settings
                limits = planner.Limits(s.max_removals, s.max_percent, confirmed=confirmed)
                plan = planner.make_plan(selection, entries, remote, layout, stat_file, known, free, limits)
                self._describe(plan, free, registry.speed(), dry_run)
                # An unplugged disk will come back: its files stay "waiting".
                wanted = store.count_wanted(selection, [p for p in plan.missing if not layout.is_offline(p)])
                if dry_run:
                    self._publish_safely(registry, wanted)
                    store.save_run(self.data, "dry_run", self._run_summary(plan, selection))
                    log.LogInfo("Dry run finished in %s, nothing was changed" % text.duration(
                        time.monotonic() - start))
                    return None
                return self._execute(plan, destination, registry, remote, selection, wanted, start)
        finally:
            registry.close()

    def _execute(self, plan, destination, registry, remote, selection, wanted, start):
        store.keep_partial_run(self.data)
        registry.clear_failures({u.file.path for u in plan.uploads + plan.no_space})

        def write_status():
            self._publish_safely(registry, wanted)

        def write_progress(value):
            store.publish_progress(os.path.join(self.plugin_dir, "assets"), value)

        summary = self._run_summary(plan, selection)

        def write_report(report):
            store.save_partial_run(
                self.data, dict(summary, **dict(vars(report), at=time.time(), stopped=report.stopped or "interrupted")))

        executor = Executor(
            destination, registry, remote, self.settings.max_minutes * 60, self.settings.transfers, write_status,
            write_progress, write_report)
        sending = time.monotonic()
        write_progress(None)  # a killed task may have left one
        try:
            report = executor.run(plan)
        finally:
            write_progress(None)
        if report.sent_bytes > TEST_SIZE:
            registry.save_speed(report.sent_bytes / max(time.monotonic() - sending, 0.001))
        write_status()
        store.save_run(self.data, "sync", dict(summary, **dict(vars(report), at=time.time())))
        if report.sent or report.removed:
            self._refresh_space(destination)

        message = "%s in %s: %s (%s), %s, %s, %s, %s" % (
            "Stopped" if report.stopped else "Finished",
            text.duration(time.monotonic() - start),
            "%d uploaded" % report.sent, text.size(report.sent_bytes),
            "%d removed" % report.removed, "%d moved" % report.moved,
            text.count(report.failed, "error"),
            text.count(len(plan.orphans), "orphan kept", "orphans kept"),
        )
        if report.stopped:
            message += ". Reason: %s, %s left to upload" % (report.stopped, text.count(report.remaining, "file"))
        (log.LogWarning if report.stopped or report.failed else log.LogInfo)(message)
        return "%s, see the messages above" % text.count(report.failed, "error") if report.failed else None

    @staticmethod
    def _run_summary(plan, selection):
        def total(items):
            return {"count": len(items), "bytes": sum(i.size for i in items)}

        skipped = (
            ["File not found on disk: %s" % p for p in plan.missing]
            + ["Outside the Stash libraries: %s" % p for p in plan.outside]
            + ["Another file already has this place on the cloud: %s" % p for p, _ in plan.conflicts])

        return {
            "at": time.time(),
            "uploads": total(plan.uploads),
            "no_space": total(plan.no_space),
            "removals": total(plan.removals),
            "held": total(plan.held),
            "held_reason": plan.held_reason,
            "can_confirm": plan.can_confirm,
            "moves": len(plan.moves),
            "up_to_date": len(plan.up_to_date),
            "up_to_date_bytes": sum(plan.up_to_date),
            "orphans": [e.path for e in plan.orphans],
            "errors": selection.errors,
            # The full details are in the logs, the page only shows a preview.
            "skipped": {"count": len(skipped), "examples": skipped[:5]},
        }

    @staticmethod
    def _describe(plan, free, speed, dry_run):
        if dry_run:
            for move in plan.moves:
                log.LogInfo("[dry run] Move: %s -> %s" % (move.entry.remote, move.remote))
            for entry in plan.removals:
                log.LogInfo("[dry run] Remove: %s (%s)" % (entry.remote, text.size(entry.size)))
            for i, u in enumerate(plan.uploads, 1):
                log.LogInfo("[dry run %d/%d] %s: %s (%s)" % (
                    i, len(plan.uploads), "Replace" if u.replaces else "Upload", u.remote, text.size(u.size)))

        for entry in plan.orphans:
            log.LogInfo("Orphan kept on the cloud, gone from the library: %s" % entry.remote)
        for entry in plan.kept:
            log.LogWarning(
                "Kept: marked Always, but no longer in Stash under the same item (deleted or merged): %s. "
                "To let your rules decide, forget this choice in Individual choices" % entry.remote)
        for path in plan.missing:
            log.LogWarning("File not found on disk: %s" % path)
        for path in plan.outside:
            log.LogWarning("File outside the Stash libraries, ignored: %s" % path)
        for path, remote in plan.conflicts:
            log.LogWarning("Not uploaded, another file already occupies %s: %s" % (remote, path))
        for u in plan.no_space:
            log.LogWarning("Not enough space: %s (%s)" % (u.remote, text.size(u.size)))
        if plan.held:
            log.LogWarning("%s: %s" % (
                text.count(len(plan.held), "removal on hold", "removals on hold"), plan.held_reason))
            for entry in plan.held:
                log.LogWarning("Removal on hold: %s" % entry.remote)

        log.LogInfo("Plan: %s (%s), %s, %s, %s already up to date (%s)" % (
            text.count(len(plan.uploads), "upload"), text.size(plan.upload_bytes),
            text.count(len(plan.removals), "removal"), text.count(len(plan.moves), "move"),
            text.count(len(plan.up_to_date), "file"), text.size(sum(plan.up_to_date))))
        if plan.no_space:
            log.LogWarning("Not enough free space for %s (%s missing)" % (
                text.count(len(plan.no_space), "file"), text.size(sum(u.size for u in plan.no_space))))
        if free is not None:
            log.LogInfo("Free space on the destination: %s" % text.size(free))
        if speed and plan.uploads:
            log.LogInfo("Estimated duration: %s at the last measured speed (%s)" % (
                text.duration(plan.upload_bytes / speed), text.speed(speed)))

    def _publish(self, registry, wanted=None):
        return store.publish_status(self.data, os.path.join(self.plugin_dir, "assets"), registry, wanted)

    def _publish_safely(self, registry, wanted):
        """An outdated badge is not worth interrupting hours of uploading."""
        try:
            self._publish(registry, wanted)
        except (store.Busy, rules_mod.RulesError, sqlite3.Error, OSError) as e:
            log.LogWarning("Badges not updated: %s" % e)

    # --- operations called by the page ----------------------------------------

    def _registry(self):
        # No rclone needed: only the identity of the destination matters here.
        s = self.settings
        return store.Registry(self.data, RcloneDestination(s.remote, s.folder, "").key)

    def get_state(self):
        registry = self._registry()
        try:
            entries, failures = registry.entries(), registry.failures()
        finally:
            registry.close()
        runs = store.load_runs(self.data)
        latest = max(runs.values(), key=lambda r: r["at"], default={})
        space = store.load_space(self.data, registry.destination)
        orphans = [entries[p] for p in latest.get("orphans", []) if p in entries]
        return {
            "rules": store.load_rules(self.data),
            "destination": registry.destination,
            "space": space,
            "max_minutes": self.settings.max_minutes,
            # Once the cloud has been reached, there is nothing left to install.
            "setup": None if space else self.setup(),
            "orphans": [{"path": e.path, "size": e.size} for e in orphans],
            "failures": [{"path": p, "error": f["error"]} for p, f in sorted(failures.items())],
            "runs": {m: {k: v for k, v in r.items() if k != "orphans"} for m, r in runs.items()},
            "last_task": store.load_task(self.data),
        }

    def setup(self):
        """What is already installed, for the setup guide. Does not contact the cloud."""
        s = self.settings
        found = {
            "docker": os.path.exists("/.dockerenv"), "user": None,
            "min_rclone": "%d.%d" % MIN_RCLONE, "rclone": None, "rclone_ok": False,
            "remote": s.remote.rstrip(":"), "remote_type": None, "mega_remotes": [],
            "config": None, "error": None,
        }
        try:
            found["user"] = getpass.getuser()
        except Exception:  # depends on the system: ImportError, KeyError or OSError
            pass
        try:
            binary = find_rclone(s.rclone_path)
            version = rclone_version(binary)
            found.update(rclone="%d.%d" % version, rclone_ok=version >= MIN_RCLONE)
            if not found["rclone_ok"]:
                return found
            found["config"] = rclone_config_path(binary, s.rclone_config)
            remotes = rclone_remotes(binary, s.rclone_config)
            found["remote_type"] = self._remote_type(remotes)
            found["mega_remotes"] = sorted(n for n, kind in remotes.items() if kind == "mega")
        except DestinationError as e:
            found["error"] = str(e)
        return found

    def refresh_status(self):
        """Rebuilds the badge file, erased when the plugin is reinstalled."""
        registry = self._registry()
        try:
            return self._publish(registry)
        finally:
            registry.close()

    def save_rules(self, args):
        # The page saves the rules and the options separately.
        def change(doc):
            doc.update({key: args[key] for key in ("rules", "options") if key in args})

        doc = store.update_rules(self.data, change)
        self.refresh_status()
        return doc

    def set_mark(self, args):
        kind, item_id, mark = args["kind"], str(args["id"]), args.get("mark")
        if kind not in rules_mod.KINDS:
            raise TaskError("unknown type: %s" % kind)

        def change(doc):
            doc["marks"][kind].pop(item_id, None)
            if mark:
                doc["marks"][kind][item_id] = mark

        doc = store.update_rules(self.data, change)
        self.refresh_status()
        return doc

    def delete_orphans(self, paths):
        """Removes from the cloud the copies the user picked one by one."""
        destination = self.destination()
        registry = store.Registry(self.data, destination.key)
        removed = 0
        try:
            entries = registry.entries()
            layout = layout_mod.Layout(self.roots, layout_mod.assign_names(self.roots, registry.roots()))
            chosen = [entries[p] for p in paths if p in entries and entries[p].managed]
            known = known_paths(self.api, {e.parent or e.path for e in chosen})
            with destination:
                remote = destination.list()
                for entry in chosen:
                    # Things may have changed since the page was displayed.
                    back = stat_file(entry.path) is not None and (entry.parent or entry.path) in known
                    if back or layout.is_offline(entry.path):
                        log.LogWarning("Kept, the file is no longer an orphan: %s" % entry.remote)
                        continue
                    if entry.remote in remote:
                        destination.delete(entry.remote)
                    registry.forget(entry.path)
                    removed += 1
                    log.LogInfo("Orphan removed: %s (%s)" % (entry.remote, text.size(entry.size)))
                if removed:
                    self._refresh_space(destination)
            self._publish(registry)
        finally:
            registry.close()
        log.LogInfo("Finished: %s" % text.count(removed, "orphan removed", "orphans removed"))
        return None

    # --- diagnostic -----------------------------------------------------------

    def diagnostic(self):
        problems = []

        def check(label, action):
            try:
                detail = action()
                self.checks.append({"label": label, "ok": True, "detail": detail})
                log.LogInfo("OK - %s: %s" % (label, detail))
                return True
            except (TaskError, DestinationError, StashApiError, rules_mod.RulesError, OSError) as e:
                problems.append(label)
                self.checks.append({"label": label, "ok": False, "detail": str(e)})
                log.LogError("FAILED - %s: %s" % (label, e))
                return False

        log.LogInfo("Cloud Media Backup diagnostic")
        log.LogInfo("Stash %s, Python %s, %s %s" % (
            self.stash_version, platform.python_version(), platform.system(), platform.machine()))

        def libraries():
            offline = [r for r in self.roots if not layout_mod.root_available(r)]
            if offline:
                raise TaskError("empty or unreachable: %s" % ", ".join(offline))
            return ", ".join(self.roots) or "none"

        def selection():
            path = os.path.join(self.data, "rules.json")
            if not os.path.exists(path):
                return "no %s file yet" % path
            doc = store.load_rules(self.data)
            result = Selector(self.api, doc).run()
            if result.errors:
                raise TaskError("; ".join(result.errors))
            return "%s, %s" % (
                text.count(len(doc["rules"]), "rule"),
                text.count(len(result.files), "file selected", "files selected"))

        def binary():
            path = find_rclone(self.settings.rclone_path)
            return "%s, version %d.%d" % ((path,) + rclone_version(path))

        # Always fine here: a version that is too old stops the plugin right at launch.
        check("Python", lambda: "version %s" % platform.python_version())
        check("Libraries", libraries)
        check("Rules", selection)
        if check("rclone", binary):
            check("Destination", self._check_destination)

        if problems:
            return "Diagnostic: needs fixing, %s" % ", ".join(problems)
        log.LogInfo("Diagnostic finished: everything is ready")
        return None

    def _check_destination(self):
        destination = self.destination()
        with destination:
            space = self._space(destination)
            if space.get("free") is not None:
                log.LogInfo("Space: %s free out of %s" % (
                    text.size(space["free"]), text.size(space.get("total") or 0)))
            if space.get("trashed"):
                log.LogInfo("Rubbish bin: %s" % text.size(space["trashed"]))

            for name in os.listdir(self.data):
                if TEST_LOCAL.fullmatch(name):
                    os.unlink(os.path.join(self.data, name))
            fd, local = tempfile.mkstemp(dir=self.data, prefix="test-", suffix=".bin")
            remote = ".cloud-media-backup-test-%s.bin" % secrets.token_hex(4)
            try:
                with os.fdopen(fd, "wb") as f:
                    f.write(os.urandom(TEST_SIZE))
                start = time.monotonic()
                transfer = destination.upload(local, remote)
                while not transfer.poll():
                    time.sleep(0.1)
                if transfer.error:
                    raise DestinationError("uploading the test file: %s" % transfer.error)
                rate = TEST_SIZE / max(time.monotonic() - start, 0.001)
                try:
                    found = destination.list()
                    for name in found:
                        if name != remote and TEST_REMOTE.fullmatch(name):
                            destination.delete(name)
                    if found.get(remote) != TEST_SIZE:
                        raise DestinationError("the test file did not arrive complete")
                finally:
                    destination.delete(remote)
            finally:
                os.unlink(local)
        registry = store.Registry(self.data, destination.key)
        try:
            registry.save_speed(rate)
        finally:
            registry.close()
        return "%s, upload and deletion succeeded, %s" % (destination.key, text.speed(rate))


TASK_ERRORS = (TaskError, StashApiError, DestinationError, rules_mod.RulesError, store.Busy, sqlite3.Error, OSError)


def run_task(app, mode, action):
    """Runs a task and saves its result for the page. Returns the error."""
    task = {"mode": mode, "at": time.time(), "done": False}
    # Stays "not finished" if Stop kills the plugin.
    store.save_task(app.data, task)
    try:
        error = action()
    except TASK_ERRORS as e:
        error = str(e)
    store.save_task(app.data, dict(task, done=True, error=error, checks=app.checks))
    return error


def main():
    """Returns (error, result)."""
    payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    args = payload.get("args") or {}
    mode = args.get("mode")
    try:
        app = App(payload["server_connection"])
        # Immediate calls from the interface, allowed during a sync.
        if mode == "get_state":
            return None, app.get_state()
        if mode == "save_rules":
            return None, app.save_rules(args)
        if mode == "refresh_status":
            return None, app.refresh_status()
        if mode == "set_mark":
            return None, app.set_mark(args)

        tasks = {
            "diagnostic": app.diagnostic,
            "dry_run": lambda: app.sync(dry_run=True),
            "sync": app.sync,
            "sync_confirmed": lambda: app.sync(confirmed=True),
            "delete_orphans": lambda: app.delete_orphans(args.get("paths") or []),
        }
        if mode not in tasks:
            return "unknown mode: %s" % mode, None
        with store.Lock(app.data):
            return run_task(app, mode, tasks[mode]), "ok"
    except TASK_ERRORS as e:
        return str(e), None


if __name__ == "__main__":
    # A service started without a locale speaks ASCII: accents would make everything fail.
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    error, output = main()
    print(json.dumps({"error": error} if error else {"output": output}))
