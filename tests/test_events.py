"""Item 4: the /events push channel the pane listens on instead of polling."""

from __future__ import annotations

import sys
import types


def test_router_exposes_an_events_websocket(api):
    paths = [(getattr(r, "path", None), "websocket" in type(r).__name__.lower() or bool(getattr(r, "websocket", False)))
             for r in api.router.routes]
    assert ("/events", True) in paths, paths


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
