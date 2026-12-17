"""Item 7: write-route guard, token sourcing, and the plain-http opt-in."""

from __future__ import annotations

import os
import stat

import pytest

from conftest import route_info


# ------------------------------------------------------------ token sourcing


def test_token_comes_from_env_then_secret_file(api, tmp_path, monkeypatch):
    monkeypatch.delenv("CANNAAI_API_TOKEN", raising=False)
    monkeypatch.delenv("CANNAI_API_TOKEN", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert api.core._api_token() == ""

    secret = tmp_path / ".hermes" / "secrets" / "cannaai_api_token"
    secret.parent.mkdir(parents=True)
    secret.write_text("file-token\n")
    os.chmod(secret, 0o600)
    assert api.core._api_token() == "file-token"

    monkeypatch.setenv("CANNAAI_API_TOKEN", "env-token")
    assert api.core._api_token() == "env-token", "env must win over the file"
    monkeypatch.delenv("CANNAAI_API_TOKEN")
    monkeypatch.setenv("CANNAI_API_TOKEN", "alt-token")
    assert api.core._api_token() == "alt-token"


# ------------------------------------------------------------ plain-http rule


def test_plaintext_token_requires_an_explicit_opt_in(api, tools_mod, monkeypatch):
    monkeypatch.setenv("CANNAAI_API_TOKEN", "tok-1")
    for key in ("CANNAAI_TRUST_PLAINTEXT_TOKEN", "CANNAAI_TRUST_PLAINTEXT", "CANNAAI_TRUST_PLAINTEXT_HOSTS"):
        monkeypatch.delenv(key, raising=False)

    lan = "http://198.51.100.10:3000/api/x"
    assert api.core._auth_headers(lan) == {}
    assert tools_mod._auth_headers(lan) == {}
    assert api.core._auth_headers("https://canna.example/x")["Authorization"] == "Bearer tok-1"
    assert api.core._auth_headers("http://127.0.0.1:3000/api/x")["Authorization"] == "Bearer tok-1"

    monkeypatch.setenv("CANNAAI_TRUST_PLAINTEXT_TOKEN", "1")
    assert api.core._auth_headers(lan)["Authorization"] == "Bearer tok-1"
    assert tools_mod._auth_headers(lan)["Authorization"] == "Bearer tok-1"

    monkeypatch.setenv("CANNAAI_TRUST_PLAINTEXT_HOSTS", "198.51.100.10:3000")
    assert api.core._auth_headers(lan)["Authorization"] == "Bearer tok-1"
    assert api.core._auth_headers("http://198.51.100.11:3000/api/x") == {}, "only the named host is trusted"
    assert tools_mod._auth_headers("http://198.51.100.11:3000/api/x") == {}


# ------------------------------------------------------------ write guard


@pytest.mark.parametrize("host,allowed", [
    ("127.0.0.1", True), ("::1", True), ("localhost", True), ("testclient", True),
    ("10.0.0.5", True), ("192.168.1.20", True), ("172.16.5.4", True), ("169.254.1.1", True),
    ("100.88.161.36", True),   # tailnet (100.64.0.0/10)
    ("::ffff:100.88.161.36", True),  # tailnet peer seen through `--host ::`
    ("::ffff:10.0.0.5", True),
    ("fc00::1", True), ("fe80::1", True),
    ("", False), ("not-an-ip", False),  # fail closed, like the host's own boundary gate
    ("8.8.8.8", False), ("1.1.1.1", False), ("2001:4860:4860::8888", False), ("::ffff:8.8.8.8", False),
    # ipaddress.is_private is wider than this owner's network on newer Pythons —
    # TEST-NET, benchmark, 0/8 and 240/4 must NOT count as local.
    ("203.0.113.9", False), ("198.18.0.1", False), ("0.0.0.0", False), ("240.0.0.1", False),
])
def test_guard_classifies_client_hosts(api, host, allowed):
    assert api.guard._host_is_local_or_private(host) is allowed


def test_write_guard_refuses_a_public_client_with_the_error_shape(api, monkeypatch):
    from fastapi import HTTPException

    class Client:
        host = "8.8.8.8"

    class Req:
        client = Client()

    monkeypatch.delenv("CANNAAI_ALLOW_REMOTE_WRITES", raising=False)
    with pytest.raises(HTTPException) as exc:
        api.guard.check_write(Req())
    assert exc.value.status_code == 403
    detail = exc.value.detail
    assert detail["code"] == "REMOTE_WRITE_BLOCKED" and detail["retryable"] is False
    assert "CANNAAI_ALLOW_REMOTE_WRITES" in detail["hint"]

    # Loopback and tailnet pass.
    class Local:
        host = "127.0.0.1"

    class LocalReq:
        client = Local()

    assert api.guard.check_write(LocalReq()) is None

    # A request with no client info fails CLOSED, like the host's own boundary
    # gate: an empty peer can come from a proxy header.
    class Bare:
        client = None

    with pytest.raises(HTTPException) as bare:
        api.guard.check_write(Bare())
    assert bare.value.status_code == 403

    class TestClientReq:
        class client:
            host = "testclient"

    assert api.guard.check_write(TestClientReq()) is None

    # The opt-out env allows a remote write.
    monkeypatch.setenv("CANNAAI_ALLOW_REMOTE_WRITES", "1")
    assert api.guard.check_write(Req()) is None


def test_every_write_route_carries_the_guard(api):
    guarded, writes = [], []
    for route in route_info(api.router):
        if route["methods"] & {"POST", "PUT", "PATCH", "DELETE"}:
            writes.append(route["path"])
            if "check_write" in route["deps"]:
                guarded.append(route["path"])
    assert writes, "no write routes found"
    assert sorted(guarded) == sorted(writes), (sorted(writes), sorted(guarded))


def test_a_redirect_never_carries_the_token(api, monkeypatch):
    """urllib re-sends headers to a redirect target — the data path must refuse it."""
    import http.server
    import json
    import threading

    seen = []

    class Target(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            seen.append(dict(self.headers))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"service": "cannaai"}).encode())

        def log_message(self, *a):
            pass

    def redirector(target_port):
        class Redirect(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                self.send_response(302)
                self.send_header("Location", f"http://localhost:{target_port}/api/plants")
                self.end_headers()

            def log_message(self, *a):
                pass

        return Redirect

    target = http.server.HTTPServer(("127.0.0.1", 0), Target)
    threading.Thread(target=target.serve_forever, daemon=True).start()
    redirect = http.server.HTTPServer(("127.0.0.1", 0), redirector(target.server_address[1]))
    threading.Thread(target=redirect.serve_forever, daemon=True).start()
    try:
        monkeypatch.setenv("CANNAAI_API_TOKEN", "tok-redirect")
        monkeypatch.setenv("CANNAAI_URL", f"http://127.0.0.1:{redirect.server_address[1]}")
        assert api.core._auth_headers("http://127.0.0.1:1/x")["Authorization"] == "Bearer tok-redirect"
        with pytest.raises(Exception):
            api.core._get_json("/api/plants", timeout=3)
        assert seen == [], "the redirect target received a request at all"
    finally:
        redirect.shutdown()
        target.shutdown()


def test_plaintext_host_allowlist_matches_the_origin_it_names(api, monkeypatch):
    monkeypatch.setenv("CANNAAI_API_TOKEN", "tok-hosts")
    monkeypatch.setenv("CANNAAI_TRUST_PLAINTEXT_TOKEN", "1")
    monkeypatch.setenv("CANNAAI_TRUST_PLAINTEXT_HOSTS", "198.51.100.10:3000,cannai.lan")
    assert api.core._auth_headers("http://198.51.100.10:3000/api/x")["Authorization"].startswith("Bearer")
    assert api.core._auth_headers("http://198.51.100.10:9999/api/x") == {}, "host:port names one origin"
    assert api.core._auth_headers("http://cannai.lan:9999/api/x")["Authorization"].startswith("Bearer")
    assert api.core._auth_headers("http://198.51.100.11:3000/api/x") == {}


def test_a_failing_refresh_backs_off_instead_of_hammering(api, monkeypatch):
    import time as _time

    calls = []
    monkeypatch.setattr(api.snapshot, "_fetch_snapshot", lambda: (calls.append(1), {
        "reachable": False, "today": {}, "plants": [], "alerts": [], "sensors": [],
        "errors": ["health: Connection refused"], "errorCodes": ["CANNAAI_UNREACHABLE"],
    })[1])
    monkeypatch.setattr(api.core, "_load_disk_cache", lambda: None)
    monkeypatch.setattr(api.core, "_save_disk_cache", lambda d: None)
    with api.core._lock:
        api.core._cache.update({"data": None, "at": 0.0, "refreshing": False, "generation": 0, "syncing": False,
                                "failAt": 0.0, "failBackoff": 0.0})
    api.snapshot._refresh_worker()          # fails, records the backoff
    assert api.core._cache["failBackoff"] >= api.core._CACHE_TTL_S
    # The event tick calls overview() every 1.5 s; the backoff must refuse a new fetch.
    api.routes_scan.overview()
    api.routes_scan.overview()
    assert len(calls) == 1, f"{len(calls)} upstream fetches after one failure"
    # ...and a success resets it.
    monkeypatch.setattr(api.snapshot, "_fetch_snapshot", lambda: {
        "reachable": True, "today": {"ok": 1}, "plants": [], "alerts": [], "sensors": [],
        "errors": [], "errorCodes": [], "fetchedAt": "2026-12-16T06:00:00+00:00",
    })
    with api.core._lock:
        api.core._cache["failAt"] = 0.0
    api.snapshot._refresh_worker()
    assert api.core._cache["failBackoff"] == 0.0


def test_the_tool_path_also_refuses_redirects(tools_mod):
    """tools.py is standalone, so its opener must carry its own redirect refusal."""
    assert any(isinstance(h, tools_mod._NoRedirect) for h in tools_mod._opener().handlers), tools_mod._opener().handlers
    assert "urlopen(req" not in open(tools_mod.__file__, encoding="utf-8").read()


def test_tool_http_does_not_hand_the_token_to_a_redirect_target(tools_mod, monkeypatch):
    import http.server
    import json
    import threading

    seen = []

    class Target(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            seen.append(dict(self.headers))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"success": True}).encode())

        def log_message(self, *a):
            pass

    def make_redirector(port):
        class Redirect(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                self.send_response(302)
                self.send_header("Location", f"http://localhost:{port}/api/plants")
                self.end_headers()

            def log_message(self, *a):
                pass

        return Redirect

    target = http.server.HTTPServer(("127.0.0.1", 0), Target)
    threading.Thread(target=target.serve_forever, daemon=True).start()
    redirect = http.server.HTTPServer(("127.0.0.1", 0), make_redirector(target.server_address[1]))
    threading.Thread(target=redirect.serve_forever, daemon=True).start()
    try:
        monkeypatch.setenv("CANNAAI_API_TOKEN", "tok-tool-redirect")
        monkeypatch.setenv("CANNAAI_URL", f"http://127.0.0.1:{redirect.server_address[1]}")
        assert tools_mod._auth_headers("http://127.0.0.1:1/x")["Authorization"].startswith("Bearer")
        status, payload = tools_mod._http("GET", "/api/plants", timeout=3)
        assert seen == [], "the redirect target received a request"
        assert status in (0, 302) or (isinstance(payload, (str, dict)) and status != 200), (status, payload)
    finally:
        redirect.shutdown()
        target.shutdown()
