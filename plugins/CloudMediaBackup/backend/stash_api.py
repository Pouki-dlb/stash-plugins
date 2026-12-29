"""Minimal GraphQL client, without dependencies.

The engine only relies on the `call` method, so the tests can replace it with a
fake server.
"""

import json
import ssl
import urllib.error
import urllib.request

# A broad rule on a large library can keep a small server busy for a while.
TIMEOUT = 300


class StashApiError(Exception):
    pass


class StashApi:
    def __init__(self, conn):
        scheme = conn.get("Scheme") or "http"
        host = conn.get("Host") or "localhost"
        port = conn.get("Port") or 9999

        # Stash gives the address it listens on, which is often a wildcard.
        if host in ("0.0.0.0", "::", "[::]"):
            host = "localhost"
        if ":" in host and not host.startswith("["):
            host = "[%s]" % host

        self.url = "%s://%s:%s/graphql" % (scheme, host, port)
        self.headers = {"Content-Type": "application/json", "Accept": "application/json"}

        cookie = conn.get("SessionCookie")
        if cookie and cookie.get("Value"):
            self.headers["Cookie"] = "%s=%s" % (cookie.get("Name") or "session", cookie["Value"])

        # None: normal verification. See call().
        self._context = None

    def call(self, query, variables=None):
        request = urllib.request.Request(
            self.url,
            data=json.dumps({"query": query, "variables": variables or {}}).encode("utf-8"),
            headers=self.headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT, context=self._context) as response:
                result = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise StashApiError("HTTP %s: %s" % (e.code, e.read().decode("utf-8", "replace")))
        except urllib.error.URLError as e:
            # Self-signed certificate of Stash: we are talking to the server that
            # just launched us, with the session it gave us.
            if self._context is None and isinstance(e.reason, ssl.SSLError):
                context = ssl.create_default_context()
                context.check_hostname = False
                context.verify_mode = ssl.CERT_NONE
                self._context = context
                return self.call(query, variables)
            raise StashApiError("Stash is unreachable (%s): %s" % (self.url, e.reason))
        except (OSError, ValueError) as e:
            raise StashApiError("unusable answer from Stash: %s" % e)

        if result.get("errors"):
            raise StashApiError("; ".join(e.get("message", str(e)) for e in result["errors"]))
        return result.get("data") or {}
