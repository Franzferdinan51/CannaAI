"""Probe behaviour against real local HTTP servers (no CannaAI needed).

Each case starts a throwaway http.server on 127.0.0.1 and checks how
_probe_cannai classifies what answered — this is what the Options panel shows
when someone points the plugin at their own CannaAI.
"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest


def _serve(routes):
    """Start a server; routes maps path -> (status, headers, body_bytes)."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            status, headers, body = routes.get(self.path, (404, {}, b"not found"))
            self.send_response(status)
            for key, value in headers.items():
                self.send_header(key, value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):  # keep pytest output clean
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


@pytest.fixture
def server():
    started = []

    def start(routes):
        srv = _serve(routes)
        started.append(srv)
        return f"http://127.0.0.1:{srv.server_address[1]}"

    yield start
    for srv in started:
        srv.shutdown()
        srv.server_close()


def test_healthy_cannai_is_verified(api, server):
    url = server({"/api/health": (200, {"Content-Type": "application/json"},
                                 json.dumps({"success": True, "service": "cannaai"}).encode())})
    res = api.urls._probe_cannai(url)
    assert res["reachable"] and res["verified"] is True and res["authRequired"] is False, res
    assert res["status"] == 200 and res["service"] == "cannaai", res
    assert res["code"] is None, res


def test_non_json_200_still_counts_as_answered(api, server):
    url = server({"/api/health": (200, {"Content-Type": "text/html"}, b"<html>hello</html>")})
    res = api.urls._probe_cannai(url)
    assert res["reachable"] and res["verified"] is True, res
    assert res["code"] is None, res


@pytest.mark.parametrize("code", [401, 403])
def test_auth_rejection_is_reported_as_auth_not_success(api, server, code):
    url = server({"/api/health": (code, {}, b"{}")})
    res = api.urls._probe_cannai(url)
    assert res["reachable"] is True and res["authRequired"] is True, res
    assert res["code"] == "CANNAAI_AUTH", res
    assert "CANNAAI_API_TOKEN" in res["error"], res


def test_older_build_without_health_falls_back_to_plants(api, server):
    url = server({"/api/plants": (200, {"Content-Type": "application/json"}, b'{"success":true,"data":[]}')})
    res = api.urls._probe_cannai(url)
    assert res["reachable"] and res["verified"] is True, res
    assert "/api/plants" in res["url"] and "without /api/health" in res.get("note", ""), res
    assert res["code"] is None and res.get("buildCode") == "CANNAAI_OLD_BUILD", res


def test_older_build_with_auth_on_plants(api, server):
    url = server({"/api/plants": (401, {}, b"{}")})
    res = api.urls._probe_cannai(url)
    assert res["verified"] is True and res["authRequired"] is True and "CANNAAI_API_TOKEN" in res["error"], res
    assert res["code"] == "CANNAAI_AUTH", res


def test_unrelated_server_is_reachable_but_not_verified(api, server):
    url = server({})
    res = api.urls._probe_cannai(url)
    assert res["reachable"] is True and res["verified"] is False, res
    assert "does not look like CannaAI" in res["error"], res
    assert res["code"] == "CANNAAI_NOT_CANNAAI", res


def test_redirect_is_refused_and_not_followed(api, server):
    other = server({"/api/health": (200, {"Content-Type": "application/json"}, b'{"service":"cannaai"}')})
    url = server({"/api/health": (302, {"Location": other + "/api/health"}, b"")})
    res = api.urls._probe_cannai(url)
    assert res["reachable"] is True and res["verified"] is False, res
    assert "redirect" in res["error"].lower(), res
    assert res["status"] == 302, res
    assert res["code"] == "CANNAAI_REDIRECT", res


def test_nothing_listening_is_reachable_false(api):
    # Keep the socket bound (never listen()ing) so no other process can take the
    # port between picking it and the probe: a bound-but-not-listening port
    # refuses connections deterministically.
    import socket

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    try:
        port = sock.getsockname()[1]
        res = api.urls._probe_cannai(f"http://127.0.0.1:{port}", timeout=1.0)
    finally:
        sock.close()
    assert res["reachable"] is False and res["verified"] is False and res["error"], res
    # A bound-but-not-listening port never answers, so the 1s timeout is what the
    # probe reports; an actively refused connection would be CANNAAI_UNREACHABLE.
    assert res["code"] in ("TIMEOUT", "CANNAAI_UNREACHABLE"), res


def test_probe_never_forwards_the_token_off_box(api, server, monkeypatch):
    """With a token set, a loopback probe may send it; a non-loopback name must not."""
    monkeypatch.setenv("CANNAAI_API_TOKEN", "tok-123")
    seen = {}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            seen["auth"] = self.headers.get("Authorization")
            body = b'{"service":"cannaai"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            return

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        api.urls._probe_cannai(f"http://127.0.0.1:{srv.server_address[1]}")
        assert seen.get("auth") == "Bearer tok-123", seen
        # A non-loopback http address gets no Authorization header from _auth_headers.
        assert api.urls._auth_headers("http://grow.lan:3000/api/health") == {}
    finally:
        srv.shutdown()
        srv.server_close()


def test_token_hint_names_the_transport_rule(api):
    """A plain-http LAN user cannot act on 'set CANNAAI_API_TOKEN' — say why."""
    loop = api.urls._token_hint("http://127.0.0.1:3000")
    assert "CANNAAI_API_TOKEN" in loop and "https" not in loop, loop
    lan = api.urls._token_hint("http://198.51.100.10:3000")
    assert "only sent over https" in lan and "127.0.0.1" in lan, lan
    tls = api.urls._token_hint("https://canna.example.com")
    assert "CANNAAI_API_TOKEN" in tls, tls
