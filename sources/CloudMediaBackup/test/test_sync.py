"""Full sync: real rclone, real process, fake Stash, local folder.

Needs the RCLONE_BIN variable (path of rclone), otherwise the tests are skipped.
"""

import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from test_engine import FakeStash, rule  # noqa: E402

import datetime  # noqa: E402

import executor  # noqa: E402
import planner  # noqa: E402
from destinations.base import Destination, DestinationError, DestinationLost, Transfer  # noqa: E402
from destinations.rclone import RcloneDestination  # noqa: E402
from selection import SelectedFile  # noqa: E402

RCLONE = os.environ.get("RCLONE_BIN")
os.environ["CLOUD_MEDIA_BACKUP_ALLOW_LOCAL"] = "1"


@unittest.skipUnless(RCLONE, "RCLONE_BIN is not set")
class SyncTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = os.path.realpath(tmp.name).replace("\\", "/")
        self.lib, self.cloud, self.conf = base + "/Vidéos", base + "/cloud", base + "/conf"
        self.plugin = base + "/plugin"
        for d in (self.lib, self.cloud, self.conf + "/cloud-media-backup", self.plugin):
            os.makedirs(d)
        self.rclone_conf = base + "/rclone.conf"
        open(self.rclone_conf, "w").close()
        self.settings = {"remote1": self.cloud, "rclonePath": RCLONE, "rcloneConfig": self.rclone_conf}
        self.stash = FakeStash()
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), self.handler())
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def handler(test):
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if "configuration" in body["query"]:
                    data = {"version": {"version": "test"}, "configuration": {
                        "general": {"stashes": [{"path": test.lib}]}, "plugins": {"CloudMediaBackup": test.settings}}}
                else:
                    data = test.stash.call(body["query"], body["variables"])
                out = json.dumps({"data": data}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)
        return Handler

    def file(self, name, content, fp=None):
        path = self.lib + "/" + name
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(content)
        when = datetime.datetime.fromtimestamp(os.stat(path).st_mtime, datetime.timezone.utc).isoformat()
        self.stash.paths.add(path)
        return {"path": path, "size": len(content), "mod_time": when,
                "fingerprints": [{"type": "oshash", "value": fp}] if fp else []}

    def rules(self, *rule_list, **options):
        with open(self.conf + "/cloud-media-backup/rules.json", "w", encoding="utf-8") as f:
            json.dump({"version": 1, "rules": rule_list, "options": options}, f)

    def crash(self):
        """Sync killed right after its first action on the cloud."""
        backend = os.path.join(HERE, "..", "backend")
        code = ("import os, runpy, sys; sys.path.insert(0, sys.argv[1]); import store; "
                "store.Registry.record = lambda *_, **__: os._exit(9); "
                "runpy.run_path(os.path.join(sys.argv[1], 'cloud_media_backup.py'), run_name='__main__')")
        done = subprocess.run([sys.executable, "-c", code, backend], input=json.dumps(self.payload("sync")).encode(),
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
        self.assertEqual(done.returncode, 9, done.stderr.decode("utf-8"))

    def payload(self, mode, **args):
        return {"args": dict(args, mode=mode), "server_connection": {
            "Scheme": "http", "Host": "127.0.0.1", "Port": self.server.server_port,
            "Dir": self.conf, "PluginDir": self.plugin}}

    def run_task(self, mode, ok=True, **args):
        payload = self.payload(mode, **args)
        done = subprocess.run(
            [sys.executable, os.path.join(HERE, "..", "backend", "cloud_media_backup.py")],
            input=json.dumps(payload).encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
        logs = done.stderr.decode("utf-8")
        self.assertNotIn("Traceback", logs)
        result = json.loads(done.stdout)
        self.assertEqual("error" not in result, ok, (result, logs))
        self.output = result.get("output")
        return logs

    def cloud_files(self):
        found = {}
        for folder, _, names in os.walk(self.cloud):
            for name in names:
                path = os.path.join(folder, name)
                with open(path, "rb") as f:
                    found[os.path.relpath(path, self.cloud).replace("\\", "/")] = f.read()
        return found

    def test_full_cycle(self):
        self.stash.scene("1", self.file("Studio é/film [1] 😀.mp4", b"un", "a1"))
        self.stash.scene("2", self.file("b.mp4", b"deux", "b2"))
        self.stash.scene("3", self.file("c.mp4", b"trois", "c3"))
        with open(self.lib + "/b.fr.srt", "wb") as f:
            f.write(b"sous-titre")
        self.stash.gallery("7", self.file("g.zip", b"zip"))
        self.rules(rule(["1", "2"]), rule(["2", "3"]), rule(["7"], kind="gallery"))

        logs = self.run_task("dry_run")
        self.assertEqual(self.cloud_files(), {})
        self.assertIn("5 uploads", logs)

        logs = self.run_task("sync")
        prefix = "Stash/Vidéos/"
        everything = {prefix + "Studio é/film [1] 😀.mp4": b"un", prefix + "b.mp4": b"deux", prefix + "c.mp4": b"trois",
                      prefix + "b.fr.srt": b"sous-titre", prefix + "g.zip": b"zip"}
        self.assertEqual(self.cloud_files(), everything)
        self.assertIn("Finished in", logs)
        self.assertIn("0 uploads (", self.run_task("sync"))
        with open(self.plugin + "/assets/status.json", encoding="utf-8") as f:
            self.assertEqual(json.load(f)["items"]["scene"]["2"], [2, 2, 0, 2, 0])

        # Content changed, same size.
        self.stash.scene("2", self.file("b.mp4", b"DEUX", "b9"))
        os.utime(self.lib + "/b.mp4", (1, 1))
        self.run_task("sync")
        self.assertEqual(self.cloud_files()[prefix + "b.mp4"], b"DEUX")

        # Renamed: moved on the cloud, the old empty folder goes away.
        os.unlink(self.lib + "/Studio é/film [1] 😀.mp4")
        self.stash.paths.clear()
        self.stash.scene("1", self.file("neuf/film.mp4", b"un", "a1"))
        self.stash.paths.update({self.lib + "/b.mp4", self.lib + "/c.mp4", self.lib + "/g.zip"})
        self.assertIn("1 moved", self.run_task("sync"))
        self.assertIn(prefix + "neuf/film.mp4", self.cloud_files())
        self.assertFalse(os.path.exists(self.cloud + "/Stash/Vidéos/Studio é"))

        # No longer selected: removed. Gone from the disk: kept.
        os.unlink(self.lib + "/neuf/film.mp4")
        self.rules(rule(["3"]))
        logs = self.run_task("sync")
        self.assertEqual(sorted(self.cloud_files()), [prefix + "c.mp4", prefix + "neuf/film.mp4"])
        self.assertIn("1 orphan kept", logs)

    def test_crash_before_the_registry(self):
        """Upload, replacement and move that succeeded but were not recorded: the copy is still ours."""
        remote = "Stash/Vidéos/"
        self.stash.scene("1", self.file("a.mp4", b"un", "a1"))
        self.rules(rule(["1"]))
        self.crash()
        self.assertEqual(self.cloud_files(), {remote + "a.mp4": b"un"})
        for mode in ("dry_run", "dry_run", "sync"):  # the dry run does not erase the trace
            self.assertIn("0 uploads (", self.run_task(mode))

        self.stash.scene("1", self.file("a.mp4", b"plus long", "a2"))
        self.crash()
        self.assertEqual(self.cloud_files(), {remote + "a.mp4": b"plus long"})
        self.assertIn("0 uploads (", self.run_task("sync"))

        os.unlink(self.lib + "/a.mp4")
        self.stash.paths.clear()
        self.stash.scene("1", self.file("b.mp4", b"plus long", "a2"))
        self.crash()
        self.assertEqual(self.cloud_files(), {remote + "b.mp4": b"plus long"})
        self.assertIn("0 uploads (", self.run_task("sync"))

        self.rules()
        self.assertIn("1 removed", self.run_task("sync"))
        self.assertEqual(self.cloud_files(), {})

    def test_stop_keeps_a_report(self):
        """Killed in the middle of an upload, the sync leaves a report, which the next one replaces."""
        for i in ("1", "2", "3"):
            self.stash.scene(i, self.file("%s.mp4" % i, bytes(500000), fp="f" + i))
        self.settings.update(transfers=1, bandwidth=0.2)
        self.rules(rule(["1", "2", "3"]))
        plugin = subprocess.Popen(
            [sys.executable, os.path.join(HERE, "..", "backend", "cloud_media_backup.py")],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        plugin.stdin.write(json.dumps(self.payload("sync")).encode())
        plugin.stdin.close()
        path = self.conf + "/cloud-media-backup/last_run.json"

        def partial():
            try:
                with open(path, encoding="utf-8") as f:
                    return json.load(f)["partial"]
            except (OSError, KeyError):
                return {"sent": 0}

        limit = time.monotonic() + 60
        while not partial()["sent"] and time.monotonic() < limit:
            time.sleep(0.05)
        plugin.kill()
        plugin.wait()

        self.run_task("get_state")
        self.assertFalse(self.output["last_task"]["done"])
        runs = self.output["runs"]
        self.assertNotIn("sync", runs)
        run = runs["partial"]
        self.assertEqual((run["sent"], run["sent_bytes"], run["remaining"], run["stopped"]), (1, 500000, 2, "interrupted"))

        # A dry run does not erase it, and says the same thing.
        self.settings.update(transfers=2, bandwidth=0)
        self.run_task("dry_run")
        self.run_task("get_state")
        runs = self.output["runs"]
        self.assertEqual((runs["partial"]["sent"], runs["dry_run"]["up_to_date"]), (1, 1))
        self.run_task("sync")
        self.run_task("get_state")
        runs = self.output["runs"]
        self.assertNotIn("partial", runs)
        self.assertEqual((runs["sync"]["sent"], runs["sync"]["remaining"], runs["sync"]["stopped"]), (2, 0, None))

    def test_foreign_files_survive(self):
        os.makedirs(self.cloud + "/Stash/Vidéos")
        with open(self.cloud + "/Stash/Vidéos/perso.txt", "wb") as f:
            f.write(b"moi")
        self.stash.scene("1", self.file("a.mp4", b"a"))
        self.rules(rule(["1"]))
        self.run_task("sync")
        self.rules()
        self.run_task("sync")
        self.assertEqual(self.cloud_files(), {"Stash/Vidéos/perso.txt": b"moi"})

    def test_page_operations(self):
        for i in "12":
            self.stash.scene(i, self.file("%s.mp4" % i, b"x" * int(i)))
        self.run_task("set_mark", kind="scene", id="1", mark="always")
        self.run_task("save_rules", rules=[rule(["2"])], options={"sidecars": False})
        self.run_task("get_state")
        self.assertEqual(self.output["rules"]["marks"]["scene"], {"1": "always"})
        self.assertEqual(self.output["rules"]["options"]["sidecars"], False)
        self.assertEqual((self.output["runs"], self.output["space"], self.output["destination"]), ({}, None, self.cloud + "/Stash"))
        self.run_task("save_rules", options={"sidecars": True})
        self.assertEqual(len(self.output["rules"]), 1)
        self.assertEqual(self.output["options"]["sidecars"], True)
        self.run_task("save_rules", rules=[])
        self.assertEqual(self.output["rules"], [])
        self.assertEqual(self.output["options"]["sidecars"], True)
        self.run_task("save_rules", rules=[rule(["2"])], options={"sidecars": False})
        self.run_task("save_rules", ok=False, rules=[{"action": "x"}], options={})
        self.run_task("sync")

        # 1 goes away, 2 stays: only the orphan can be deleted on request.
        os.unlink(self.lib + "/1.mp4")
        self.run_task("dry_run")
        self.run_task("get_state")
        self.assertEqual(self.output["runs"]["dry_run"]["skipped"], {"count": 0, "examples": []})
        self.assertEqual(self.output["orphans"], [{"path": self.lib + "/1.mp4", "size": 1}])
        self.assertEqual(self.output["runs"]["sync"]["sent"], 2)
        space = self.output["space"]
        self.assertTrue(0 < space["used"] <= space["total"])
        self.assertIsNone(space["url"])  # a local folder has no account

        # The space recorded for one destination does not apply to another.
        self.settings["folder"] = "Autre"
        self.run_task("get_state")
        self.assertIsNone(self.output["space"])
        del self.settings["folder"]

        # The badges: a reinstall erases the file, and we can rebuild it.
        self.assertFalse(os.path.exists(self.plugin + "/assets/progress.json"))
        path = self.plugin + "/assets/status.json"
        with open(path, encoding="utf-8") as f:
            before = json.load(f)
        self.assertEqual(before["items"]["scene"], {"1": [1, 1, 0, 1, 0], "2": [1, 1, 0, 1, 0]})
        os.unlink(path)
        self.run_task("refresh_status")
        self.assertEqual(self.output, before)
        self.run_task("set_mark", kind="scene", id="2", mark="never")
        with open(path, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["rules"]["marks"]["scene"], {"1": "always", "2": "never"})
        self.run_task("set_mark", kind="scene", id="2", mark=None)
        self.run_task("delete_orphans", paths=[self.lib + "/1.mp4", self.lib + "/2.mp4", "/inconnu"])
        self.assertEqual(list(self.cloud_files()), ["Stash/Vidéos/2.mp4"])
        self.run_task("get_state")
        self.assertEqual(self.output["orphans"], [])

        # Wanted but not found: the page must say so, instead of a plain 0.
        self.run_task("dry_run")
        self.run_task("get_state")
        self.assertEqual(self.output["runs"]["dry_run"]["skipped"], {
            "count": 1, "examples": ["File not found on disk: " + self.lib + "/1.mp4"]})
        with open(path, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["items"]["scene"]["1"], [0, 1, 0, 0, 1])
        self.run_task("set_mark", kind="scene", id="1", mark=None)
        self.assertEqual(self.output["marks"]["scene"], {})

    def test_restore_guide(self):
        """The procedure in RESTORE.md: lose everything, then get everything back with rclone."""
        names = {"1": "Studio/a.mp4", "2": "Studio/été.mp4", "3": "c.mp4"}
        for i, name in names.items():
            self.stash.scene(i, self.file(name, b"x" * (int(i) * 1000), fp="f" + i))
        self.rules(rule(["1", "2", "3"]))
        self.run_task("sync")

        def restore():
            subprocess.run(
                [RCLONE, "copy", self.cloud + "/Stash/Vidéos", self.lib, "--ignore-existing",
                 "--config", self.rclone_conf], check=True, timeout=60)

        shutil.rmtree(self.lib)
        os.makedirs(self.lib)
        # Resuming after an interruption, with a more recent file that must not be overwritten.
        with open(self.lib + "/c.mp4", "wb") as f:
            f.write(b"nouveau")
        restore()
        with open(self.lib + "/c.mp4", "rb") as f:
            self.assertEqual(f.read(), b"nouveau")
        os.unlink(self.lib + "/c.mp4")
        restore()

        # Mega does not give back the original dates, then Stash reads the files again.
        for i, name in names.items():
            path = self.lib + "/" + name
            os.utime(path, (1700000000, 1700000000))
            with open(path, "rb") as f:
                content = f.read()
            self.assertEqual(content, b"x" * (int(i) * 1000))
            self.stash.scene(i, self.file(name, content, fp="f" + i))
        self.run_task("dry_run")
        self.run_task("get_state")
        run = self.output["runs"]["dry_run"]
        self.assertEqual((run["uploads"]["count"], run["removals"]["count"], run["up_to_date"]), (0, 0, 3))
        self.assertEqual(run["up_to_date_bytes"], 6000)

        # Server lost too: without a registry, nothing is uploaded again either.
        os.unlink(self.conf + "/cloud-media-backup/state.sqlite")
        self.run_task("dry_run")
        self.run_task("get_state")
        run = self.output["runs"]["dry_run"]
        self.assertEqual((run["uploads"]["count"], run["up_to_date"], run["up_to_date_bytes"]), (0, 3, 6000))

    def test_diagnostic(self):
        self.stash.scene("1", self.file("a.mp4", b"a"))
        self.rules(rule(["1"]))
        self.assertIn("everything is ready", self.run_task("diagnostic"))
        self.run_task("get_state")
        self.assertGreater(self.output["space"]["used"], 0)
        task = self.output["last_task"]
        self.assertEqual((task["mode"], task["done"], task["error"]), ("diagnostic", True, None))
        self.assertEqual([(c["label"], c["ok"]) for c in task["checks"]], [
            ("Python", True), ("Libraries", True), ("Rules", True), ("rclone", True), ("Destination", True)])
        self.assertEqual(self.cloud_files(), {})
        self.assertEqual([n for n in os.listdir(self.conf + "/cloud-media-backup") if n.startswith("test-")], [])

    def test_setup_finds_what_is_missing(self):
        self.settings.update({"remote1": "mega", "rclonePath": self.lib + "/absent"})
        self.run_task("get_state")
        setup = self.output["setup"]
        self.assertIsNone(setup["rclone"])
        self.assertIn("was not found", setup["error"])

        self.settings["rclonePath"] = RCLONE
        self.run_task("get_state")
        setup = self.output["setup"]
        self.assertTrue(setup["rclone_ok"])
        self.assertIsNone(setup["remote_type"])
        self.assertEqual(os.path.normcase(os.path.realpath(setup["config"])),
                         os.path.normcase(os.path.realpath(self.rclone_conf)))

        with open(self.rclone_conf, "w") as f:
            f.write("[other]\ntype = mega\nuser = me\npass = secret\n")
        self.run_task("get_state")
        setup = self.output["setup"]
        self.assertEqual((setup["remote_type"], setup["mega_remotes"]), (None, ["other"]))
        self.assertNotIn("secret", json.dumps(self.output))

        self.settings["remote1"] = "other:"
        self.run_task("get_state")
        self.assertEqual(self.output["setup"]["remote_type"], "mega")

        self.settings["remote1"] = self.cloud
        self.file("a.mp4", b"a")  # an empty library is treated as unreachable
        self.run_task("diagnostic")
        self.run_task("get_state")
        self.assertIsNone(self.output["setup"])
        self.assertEqual(self.output["max_minutes"], 0)

    def test_only_mega_is_accepted(self):
        """The name is not enough: another service called "mega" is refused everywhere."""
        self.stash.scene("1", self.file("a.mp4", b"a"))
        self.rules(rule(["1"]))
        with open(self.rclone_conf, "w") as f:
            f.write("[mega]\ntype = alias\nremote = %s\n" % self.cloud)
        self.settings["remote1"] = "mega"
        for mode in ("dry_run", "sync", "sync_confirmed"):
            self.run_task(mode, ok=False)
            self.run_task("get_state")
            self.assertIn("mega is not a Mega connection (type: alias)", self.output["last_task"]["error"])
        self.assertIn("FAILED - Destination: mega is not a Mega", self.run_task("diagnostic", ok=False))
        self.assertEqual(self.cloud_files(), {})

        os.environ.pop("CLOUD_MEDIA_BACKUP_ALLOW_LOCAL")
        self.addCleanup(os.environ.__setitem__, "CLOUD_MEDIA_BACKUP_ALLOW_LOCAL", "1")
        self.settings["remote1"] = self.cloud
        self.run_task("sync", ok=False)
        self.assertEqual(self.cloud_files(), {})

    def test_unknown_remote_is_a_clean_error(self):
        self.stash.scene("1", self.file("a.mp4", b"a"))
        self.rules(rule(["1"]))
        self.settings["remote1"] = "absent"
        self.run_task("sync", ok=False)
        self.assertIn("FAILED - Destination", self.run_task("diagnostic", ok=False))
        self.run_task("sync", ok=False)
        self.run_task("get_state")
        self.assertTrue(self.output["last_task"]["done"])
        self.assertTrue(self.output["last_task"]["error"])


@unittest.skipUnless(RCLONE, "RCLONE_BIN is not set")
class RcloneTest(unittest.TestCase):
    def test_rclone_stops_with_the_plugin(self):
        """Stop kills the plugin without warning: rclone must not carry on alone."""
        script = (
            "import sys, time; sys.path.insert(0, sys.argv[1])\n"
            "from destinations.rclone import RcloneDestination\n"
            "with RcloneDestination(sys.argv[2] + '/cloud', 'Stash', sys.argv[3], sys.argv[2] + '/conf') as d:\n"
            "    print(d._port or d._socket, flush=True); time.sleep(60)\n")
        backend = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend")
        with tempfile.TemporaryDirectory() as d:
            plugin = subprocess.Popen(
                [sys.executable, "-c", script, backend, d.replace("\\", "/"), RCLONE],
                stdout=subprocess.PIPE, text=True)
            address = plugin.stdout.readline().strip()

            def alive():
                unix = not address.isdigit()
                with socket.socket(socket.AF_UNIX if unix else socket.AF_INET) as s:
                    return s.connect_ex(address if unix else ("127.0.0.1", int(address))) == 0

            self.assertTrue(alive())
            plugin.kill()
            plugin.communicate()
            deadline = time.monotonic() + 15
            while alive() and time.monotonic() < deadline:
                time.sleep(0.1)
            self.assertFalse(alive())

    def test_finished_job_survives_a_long_pause(self):
        """rclone forgets an upload finished over a minute ago: we must still know it succeeded."""
        with tempfile.TemporaryDirectory() as d:
            with open(d + "/a.bin", "wb") as f:
                f.write(b"x")
            open(d + "/conf", "w").close()
            destination = RcloneDestination(d.replace("\\", "/") + "/cloud", "Stash", RCLONE, d + "/conf")
            os.environ["RCLONE_RC_JOB_EXPIRE_INTERVAL"] = "1s"
            self.addCleanup(os.environ.pop, "RCLONE_RC_JOB_EXPIRE_INTERVAL")
            with destination:
                transfer = destination.upload(d + "/a.bin", "a.bin")
                time.sleep(63)
                self.assertTrue(transfer.poll())
                self.assertIsNone(transfer.error)
                transfer.job = 999
                self.assertTrue(transfer.poll())
                self.assertTrue(transfer.error)


class FakeTransfer(Transfer):
    def __init__(self, error, crash=None):
        self.error = error
        self.crash = crash

    def poll(self):
        if self.crash:
            raise self.crash
        return True


class FakeDestination(Destination):
    def __init__(self, errors=()):
        self.errors = list(errors)
        self.uploaded = []

    def upload(self, local, remote):
        error = self.errors.pop(0) if self.errors else None
        if isinstance(error, Exception):
            raise error
        if error is None:
            self.uploaded.append(remote)
        return FakeTransfer(error)


class FakeRegistry:
    def __init__(self):
        self.saved, self.failed = [], []

    def entries(self, path=None):
        return {}

    def expect(self, *_, **__):
        pass

    def record(self, file, *_, **__):
        self.saved.append(file.path)

    def fail(self, file, error):
        self.failed.append(file.path)


class ExecutorTest(unittest.TestCase):
    def run_plan(self, count, errors=(), max_seconds=0, transfers=1):
        self.now = 0.0

        def sleep(seconds):
            self.now += seconds

        plan = planner.Plan()
        plan.uploads = [planner.Upload(SelectedFile("/%d" % i, 10, None, None, 1), "r%d" % i, 10, 0)
                        for i in range(count)]
        self.dest, self.reg = FakeDestination(errors), FakeRegistry()
        return executor.Executor(self.dest, self.reg, {}, max_seconds, transfers,
                                 clock=lambda: self.now, sleep=sleep).run(plan)

    def test_retry_then_success(self):
        report = self.run_plan(1, ["coupure", DestinationError("refus"), None])
        self.assertEqual((report.sent, report.failed, report.stopped), (1, 0, None))
        self.assertGreaterEqual(self.now, 35)

    def test_failure_does_not_block_the_rest(self):
        report = self.run_plan(2, ["x"] * 3)
        self.assertEqual((report.sent, report.failed, self.reg.failed), (1, 1, ["/0"]))

    def test_quota_stops_at_once(self):
        report = self.run_plan(3, ["Over quota"])
        self.assertEqual((report.sent, report.failed, report.remaining), (0, 1, 2))
        self.assertIn("space", report.stopped)

    def test_repeated_failures_stop(self):
        report = self.run_plan(9, ["x"] * 99)
        self.assertEqual((report.failed, report.remaining), (5, 4))

    def test_lost_destination_stops(self):
        report = self.run_plan(3, [None, DestinationLost("parti")])
        self.assertEqual((report.sent, report.remaining, report.stopped), (1, 2, "parti"))

    def test_silent_rclone_stops_cleanly(self):
        """The report and the badges must be written even if rclone no longer responds."""
        plan = planner.Plan()
        plan.uploads = [planner.Upload(SelectedFile("/a", 10, None, None, 1), "a", 10, 0)]
        dest = FakeDestination()
        dest.upload = lambda *_: FakeTransfer(None, DestinationError("rclone is not responding"))
        report = executor.Executor(dest, FakeRegistry(), {}).run(plan)
        self.assertEqual((report.stopped, report.remaining), ("rclone is not responding", 1))

    def test_live_adds_up_all_uploads(self):
        """Four uploads at 5 B/s make 20 B/s, and a failed attempt gives its share back to what remains."""
        now, seen, started = [0.0], [], []

        class Steady(FakeTransfer):
            def __init__(self, size, breaks_at=None):
                super().__init__(None)
                self.size, self.breaks_at, self.start = size, breaks_at, now[0]

            def poll(self):
                self.sent = min(self.size, 5 * (now[0] - self.start))
                if self.breaks_at and self.sent >= self.breaks_at:
                    self.error = "coupure"
                return bool(self.error) or self.sent >= self.size

        def upload(local, remote):
            started.append(remote)
            return Steady(1000, 500 if len(started) == 1 else None)

        def sleep(seconds):
            now[0] += seconds

        plan = planner.Plan()
        plan.uploads = [planner.Upload(SelectedFile("/%d" % i, 1000, None, None, 1), "r%d" % i, 1000, 0)
                        for i in range(8)]
        dest = FakeDestination()
        dest.upload = upload
        report = executor.Executor(dest, FakeRegistry(), {}, 3600, 4, on_progress=lambda v: seen.append((now[0], v)),
                                   clock=lambda: now[0], sleep=sleep).run(plan)
        self.assertEqual(report.sent, 8)

        def at(t):
            return next(v for when, v in seen if when >= t)

        self.assertIsNone(at(4)["speed"])
        self.assertIsNone(at(30)["seconds_left"])
        self.assertAlmostEqual(at(30)["speed"], 20, delta=1)
        self.assertAlmostEqual(at(80)["seconds_left"], (8000 - 1600) / 20, delta=15)
        self.assertAlmostEqual(at(80)["stops_in"], 3520, delta=3)
        self.assertGreater(at(102)["left"], at(93)["left"])
        for when, v in seen:
            self.assertAlmostEqual(v["sent"] + v["left"], 8000)
            self.assertLessEqual(v["speed"] or 0, 21)
            self.assertLessEqual(len(v["uploads"]), 4)
        uploads = at(30)["uploads"]
        self.assertEqual([u["path"] for u in uploads], ["r0", "r1", "r2", "r3"])
        self.assertAlmostEqual(sum(u["speed"] for u in uploads), at(30)["speed"], delta=1)
        self.assertEqual(sum(u["sent"] for u in uploads), at(30)["sent"])

    def moves(self, count, bad):
        plan = planner.Plan()
        for i in range(count):
            entry = planner.Entry("/o%d" % i, "o%d" % i, 1, 0)
            plan.moves.append(planner.Move(entry, SelectedFile("/n%d" % i, 1, None, None, 1), "n%d" % i, 0))
        dest = FakeDestination()

        def move(source, target):
            if int(source[1:]) in bad:
                raise DestinationError("refus")

        dest.move = move
        return executor.Executor(dest, FakeRegistry(), {"o%d" % i: 1 for i in range(count)}).run(plan)

    def test_scattered_failures_are_not_in_a_row(self):
        report = self.moves(20, {0, 3, 6, 9, 12, 15})
        self.assertEqual((report.moved, report.failed, report.stopped), (14, 6, None))
        self.assertIn("in a row", self.moves(20, set(range(5))).stopped)

    def test_removal_failures_in_a_row_stop(self):
        plan = planner.Plan()
        plan.removals = [planner.Entry("/%d" % i, "%d" % i, 1, 0) for i in range(50)]
        dest = FakeDestination()

        def delete(_):
            raise DestinationError("refus")

        dest.delete = delete
        report = executor.Executor(dest, FakeRegistry(), {}).run(plan)
        self.assertEqual(report.failed, 5)
        self.assertIn("in a row", report.stopped)

    def test_time_limit(self):
        report = self.run_plan(100, max_seconds=1)
        self.assertEqual(report.stopped, "maximum duration reached")
        self.assertEqual(report.sent + report.remaining, 100)
        self.assertTrue(0 < report.sent < 100)


if __name__ == "__main__":
    unittest.main()
