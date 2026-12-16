"""Item 4: the /events push channel the pane listens on instead of polling."""

from __future__ import annotations

import sys
import types

from conftest import route_info


def test_router_exposes_an_events_websocket(api):
    routes = route_info(api.router)
    assert any(r["path"] == "/events" and r["websocket"] for r in routes), routes
    # ...and the promoted REST routes are still there beside it.
    paths = {r["path"] for r in routes}
    assert {"/ping", "/overview", "/scan", "/config"} <= paths, paths


def test_ws_upgrade_uses_the_host_auth_gates(api, monkeypatch):
    calls = []

    class Gates:
        @staticmethod
        def _ws_auth_ok(ws):
            calls.append("auth")
            return True

        @staticmethod
        def _ws_request_is_allowed(ws):
            calls.append("origin")
            return True

    fake_pkg = types.ModuleType("hermes_cli")
    fake_mod = types.ModuleType("hermes_cli.web_server_chat")
    fake_mod._ws_auth_ok = Gates._ws_auth_ok
    fake_mod._ws_request_is_allowed = Gates._ws_request_is_allowed
    fake_pkg.web_server_chat = fake_mod
    monkeypatch.setitem(sys.modules, "hermes_cli", fake_pkg)
    monkeypatch.setitem(sys.modules, "hermes_cli.web_server_chat", fake_mod)

    assert api.routes_events._ws_authorized(object()) is True
    assert calls == ["auth", "origin"]

    # Either gate refusing is enough to refuse the upgrade.
    fake_mod._ws_request_is_allowed = staticmethod(lambda ws: False)
    assert api.routes_events._ws_authorized(object()) is False
    fake_mod._ws_request_is_allowed = staticmethod(lambda ws: True)
    fake_mod._ws_auth_ok = staticmethod(lambda ws: False)
    assert api.routes_events._ws_authorized(object()) is False


def test_ws_upgrade_refuses_when_the_gates_are_missing(api, monkeypatch):
    """An older host without the gates must refuse, never accept blindly."""
    monkeypatch.setitem(sys.modules, "hermes_cli", None)
    monkeypatch.setitem(sys.modules, "hermes_cli.web_server_chat", None)
    assert api.routes_events._ws_authorized(object()) is False


def test_payloads_come_from_the_cached_overview_and_scan_status(api, monkeypatch):
    monkeypatch.setattr(api.routes_scan, "overview", lambda: {"reachable": True, "plants": []})
    monkeypatch.setattr(api.routes_scan, "scan_status", lambda: {"status": "idle"})
    out = api.routes_events._current_payloads()
    assert out == {"overview": {"reachable": True, "plants": []}, "scan": {"status": "idle"}}


def test_one_failing_half_does_not_kill_the_other(api, monkeypatch):
    monkeypatch.setattr(api.routes_scan, "overview", lambda: (_ for _ in ()).throw(RuntimeError("boom")))
    monkeypatch.setattr(api.routes_scan, "scan_status", lambda: {"status": "running"})
    out = api.routes_events._current_payloads()
    assert "overview" not in out and out["scan"] == {"status": "running"}


def test_clock_derived_fields_do_not_count_as_a_change(api):
    """Otherwise the socket would push a snapshot every tick (worse than polling)."""
    fp = api.routes_events._fingerprint
    a = {"reachable": True, "plants": [{"id": "p1", "healthScore": 80}], "cacheAgeSeconds": 1.2, "refreshing": False}
    b = dict(a, cacheAgeSeconds=2.7)
    assert fp("overview", a) == fp("overview", b), "cacheAgeSeconds must not trigger a push"
    assert fp("overview", a) == fp("overview", dict(a, refreshing=True)), "refreshing is volatile too"
    assert fp("overview", a) != fp("overview", dict(a, plants=[{"id": "p1", "healthScore": 81}]))

    scan_a = {"status": "running", "jobId": "j1", "elapsedSeconds": 1.0}
    scan_b = {"status": "running", "jobId": "j1", "elapsedSeconds": 4.5}
    assert fp("scan", scan_a) == fp("scan", scan_b), "elapsedSeconds must not trigger a push"
    done = {"status": "done", "jobId": "j1", "result": {"ok": True}}
    assert fp("scan", scan_a) != fp("scan", done)


def test_fingerprint_is_order_independent(api):
    fp = api.routes_events._fingerprint
    assert fp("overview", {"a": 1, "b": 2}) == fp("overview", {"b": 2, "a": 1})
