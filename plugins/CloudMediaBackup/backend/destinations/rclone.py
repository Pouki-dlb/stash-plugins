"""Destination driven by rclone.

A single `rclone rcd` process serves the whole sync: Mega blocks accounts that
open too many sessions, which one rclone command per file would do.
"""

import base64
import glob
import http.client
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

from destinations.base import Destination, DestinationError, DestinationLost, Transfer

START_TIMEOUT = 30
# After a block, Mega can take several minutes to accept a connection.
SLOW_TIMEOUT = 900
CALL_TIMEOUT = 300
# An upload that sends nothing at all for this long is considered dead.
STALL_TIMEOUT = 600


class RcError(DestinationError):
    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


class _UnixConnection(http.client.HTTPConnection):
    def __init__(self, path, timeout):
        super().__init__("localhost", timeout=timeout)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


def _die_with_parent():
    """Stash stops a plugin with SIGKILL: without this, rclone would outlive it."""
    import ctypes

    PR_SET_PDEATHSIG = 1
    ctypes.CDLL(None).prctl(PR_SET_PDEATHSIG, signal.SIGTERM)


# Waits for its parent to die (end of stdin), then stops rclone.
GUARD = "import os, signal, sys; sys.stdin.read(); os.kill(int(sys.argv[1]), signal.SIGTERM)"

# Where rclone gets installed when the PATH of Stash does not tell: macOS app
# launched from the Finder, or Stash started before rclone was installed.
USUAL_PLACES = (
    "/usr/local/bin/rclone",
    "/opt/homebrew/bin/rclone",
    "$LOCALAPPDATA/Microsoft/WinGet/Links/rclone.exe",
    "$LOCALAPPDATA/Microsoft/WinGet/Packages/Rclone.Rclone_*/rclone-*/rclone.exe",
)


def _usual_rclone():
    for place in USUAL_PLACES:
        found = sorted(glob.glob(os.path.expandvars(place)))
        if found:
            return found[-1]
    return None


def rclone_env(config=""):
    """Environment in which rclone finds the right configuration."""
    env = dict(os.environ)
    if not env.get("HOME") and os.name != "nt":
        # systemd service without HOME: rclone would not find its configuration.
        import pwd

        env["HOME"] = pwd.getpwuid(os.getuid()).pw_dir
    if config:
        env["RCLONE_CONFIG"] = config
    return env


def _ask_rclone(binary, config, *args):
    try:
        done = subprocess.run(
            (binary,) + args + ("--ask-password=false",), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, timeout=60, env=rclone_env(config))
    except (OSError, subprocess.SubprocessError) as e:
        raise DestinationError("cannot start rclone: %s" % e)
    if done.returncode:
        raise DestinationError(" ".join(done.stderr.decode("utf-8", "replace").split())[-500:])
    return done.stdout.decode("utf-8", "replace")


def rclone_remotes(binary, config=""):
    """{name: type} of the existing connections. Rclone gives no password here."""
    try:
        return {r["name"]: r["type"] for r in json.loads(_ask_rclone(binary, config, "listremotes", "--json")) or []}
    except (ValueError, KeyError, TypeError):
        raise DestinationError("unreadable list of rclone remotes")


def rclone_config_path(binary, config=""):
    """The configuration file rclone reads when launched by Stash."""
    lines = _ask_rclone(binary, config, "config", "file").strip().splitlines()
    return lines[-1].strip() if lines else ""


def find_rclone(configured=""):
    path = configured or shutil.which("rclone") or _usual_rclone()
    if not path:
        raise DestinationError("rclone was not found. Install it, or set its path in the settings")
    if not os.path.isfile(path):
        raise DestinationError("rclone was not found at %s" % path)
    return path


def rclone_version(binary):
    """"1.76.1" -> (1, 76)."""
    try:
        text = subprocess.run([binary, "version"], stdout=subprocess.PIPE, timeout=60).stdout.decode("utf-8", "replace")
    except (OSError, subprocess.SubprocessError) as e:
        raise DestinationError("cannot start rclone: %s" % e)
    match = re.search(r"v(\d+)\.(\d+)", text)
    if not match:
        raise DestinationError("unreadable rclone version")
    return int(match.group(1)), int(match.group(2))


# The same address for everyone: the site shows the account that is signed in.
ACCOUNT_URLS = {"mega": "https://mega.nz/fm/account"}


class RcloneDestination(Destination):
    def __init__(self, remote, folder, binary, config="", hard_delete=False, bandwidth=0, log_path=None):
        folder = folder.strip("/")
        if "/" in remote or "\\" in remote:  # a local folder
            self.root = remote.rstrip("/\\") + "/"
        else:
            self.root = remote.rstrip(":") + ":"
        self.fs = self.root + folder
        self.key = self.fs
        self.binary = binary
        self.config = config
        self.hard_delete = hard_delete
        self.bandwidth = bandwidth
        self.log_path = log_path or os.devnull
        self.process = None
        self._guard = None
        self._groups = 0

    # --- process --------------------------------------------------------------

    def __enter__(self):
        user, password = secrets.token_hex(8), secrets.token_hex(24)
        self._auth = "Basic " + base64.b64encode(("%s:%s" % (user, password)).encode()).decode()

        env = rclone_env(self.config)
        # Through the environment: anyone can read the command line.
        env.update(RCLONE_RC_USER=user, RCLONE_RC_PASS=password, RCLONE_COPY_LINKS="true",
                   # One minute by default: too short if another operation holds us up.
                   RCLONE_RC_JOB_EXPIRE_DURATION="1h")
        if self.hard_delete:
            env["RCLONE_MEGA_HARD_DELETE"] = "true"
        if self.bandwidth:
            env["RCLONE_BWLIMIT"] = "%gM" % self.bandwidth

        self._dir = tempfile.mkdtemp(prefix="cloud-media-backup-")
        self._socket = self._port = None
        if os.name == "nt":
            with socket.socket() as probe:
                probe.bind(("127.0.0.1", 0))
                self._port = probe.getsockname()[1]
            address = "127.0.0.1:%d" % self._port
        else:
            self._socket = os.path.join(self._dir, "rc.sock")
            address = "unix://" + self._socket

        self._log = open(self.log_path, "wb")
        try:
            self.process = subprocess.Popen(
                [self.binary, "rcd", "--rc-addr", address, "--log-level", "NOTICE"],
                stdin=subprocess.DEVNULL, stdout=self._log, stderr=self._log, env=env,
                preexec_fn=_die_with_parent if sys.platform.startswith("linux") else None,
            )
            if not sys.platform.startswith("linux"):
                # Windows and macOS have no equivalent: a small process keeps watch.
                self._guard = subprocess.Popen(
                    [sys.executable, "-c", GUARD, str(self.process.pid)],
                    stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self._wait_ready()
        except BaseException as e:
            self.__exit__()
            if isinstance(e, OSError):
                raise DestinationError("cannot start rclone: %s" % e)
            raise
        return self

    def _wait_ready(self):
        deadline = time.monotonic() + START_TIMEOUT
        while True:
            try:
                self.call("rc/noop", timeout=5)
                return
            except DestinationLost:
                if self.process.poll() is not None or time.monotonic() > deadline:
                    raise DestinationError("rclone did not start. %s" % self._log_tail())
                time.sleep(0.1)

    def _log_tail(self):
        try:
            with open(self.log_path, encoding="utf-8", errors="replace") as f:
                return " ".join(f.read()[-500:].split())
        except OSError:
            return ""

    def __exit__(self, *_):
        if self._guard:
            # Before rclone: its process id could otherwise be someone else's.
            self._guard.kill()
            self._guard.wait()
            self._guard.stdin.close()
            self._guard = None
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(15)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self._log.close()
        shutil.rmtree(self._dir, ignore_errors=True)

    # --- calls ----------------------------------------------------------------

    def call(self, method, timeout=CALL_TIMEOUT, **params):
        if self._socket:
            conn = _UnixConnection(self._socket, timeout)
        else:
            conn = http.client.HTTPConnection("127.0.0.1", self._port, timeout=timeout)
        try:
            conn.request("POST", "/" + method, json.dumps(params),
                         {"Content-Type": "application/json", "Authorization": self._auth})
            response = conn.getresponse()
            status, body = response.status, response.read()
        except socket.timeout:
            raise DestinationError("rclone is not responding (%s)" % method)
        except (OSError, http.client.HTTPException) as e:
            raise DestinationLost("rclone stopped: %s. %s" % (e, self._log_tail()))
        finally:
            conn.close()
        try:
            result = json.loads(body)
        except ValueError:
            result = {"error": body.decode("utf-8", "replace")}
        if status != 200:
            raise RcError(result.get("error") or "error %d" % status, status)
        return result

    def list(self):
        try:
            result = self.call(
                "operations/list", SLOW_TIMEOUT, fs=self.fs, remote="",
                opt={"recurse": True, "filesOnly": True, "noModTime": True, "noMimeType": True},
            )
        except RcError as e:
            # Folder not created yet. Any other error must be raised: taking it
            # for an empty cloud would upload everything again.
            if e.status == 404 and "directory not found" in str(e):
                return {}
            raise
        return {f["Path"]: f["Size"] for f in result["list"] or []}

    def space(self):
        # At the root: the backup folder may not exist yet.
        return self.call("operations/about", SLOW_TIMEOUT, fs=self.root)

    def account_url(self):
        # The remote name is free, and its configuration contains the password:
        # we recognize the service by the description rclone gives of it.
        try:
            name = self.call("operations/fsinfo", fs=self.root).get("String") or ""
        except DestinationError:
            return None
        return ACCOUNT_URLS.get(name.split(" ")[0].lower())

    def upload(self, local, remote):
        # On Linux, "\" is allowed in a name: leave it alone.
        if os.name == "nt":
            local = local.replace("\\", "/")
        drive, rest = os.path.splitdrive(local)
        self._groups += 1
        group = "cloud-media-backup/%d" % self._groups
        job = self.call(
            "operations/copyfile",
            srcFs=drive + "/", srcRemote=rest.lstrip("/"), dstFs=self.fs, dstRemote=remote,
            _async=True, _group=group,
            # Mega does not provide dates: without this, rclone would skip a modified
            # file whose size did not change. The planner is the one that decides.
            _config={"IgnoreTimes": True},
        )
        return RcloneTransfer(self, job["jobid"], group)

    def move(self, source, target):
        self.call("operations/movefile", srcFs=self.fs, srcRemote=source, dstFs=self.fs, dstRemote=target)

    def delete(self, remote):
        self.call("operations/deletefile", fs=self.fs, remote=remote)

    def remove_empty_dir(self, remote):
        self.call("operations/rmdir", fs=self.fs, remote=remote)


class RcloneTransfer(Transfer):
    def __init__(self, destination, job, group):
        self.destination = destination
        self.job = job
        self.group = group
        self.sent = 0
        self.error = None
        self._last_change = time.monotonic()

    def poll(self):
        try:
            status = self.destination.call("job/status", jobid=self.job)
        except RcError as e:
            self.error = str(e)
            return True
        if status["finished"]:
            if not status["success"]:
                self.error = status.get("error") or "unknown error"
            self._cleanup()
            return True
        sent = self.destination.call("core/stats", group=self.group).get("bytes") or 0
        now = time.monotonic()
        if sent != self.sent:
            self.sent, self._last_change = sent, now
        elif now - self._last_change > STALL_TIMEOUT:
            self.cancel()
            self.error = "no data sent for %d minutes" % (STALL_TIMEOUT // 60)
            return True
        return False

    def cancel(self):
        try:
            self.destination.call("job/stop", jobid=self.job)
        except DestinationError:
            pass

    def _cleanup(self):
        try:
            self.destination.call("core/stats-delete", group=self.group)
        except DestinationError:
            pass
