"""GET /diagnostics and the rotating debug log."""

from __future__ import annotations

import json
import logging

import pytest


def _fake_probe(**kwargs):
    return {"reachable": True, "verified": True, "status": 200, "url": "http://127.0.0.1:3000/api/health",
            "authRequired": False, "service": "cannaai"}


def test_diagnostics_has_the_fields_needed_to_debug(api, monkeypatch):
    monkeypatch.delenv("CANNAAI_API_TOKEN", raising=False)
    monkeypatch.setattr(api.urls, "_probe_cannai", lambda *a, **k: _fake_probe())
    out = api.routes_config.diagnostics()
    assert out["success"] is True
    for key in ("plugin", "python", "pillow", "connection", "probe", "cache", "scan", "log", "config", "generatedAt"):
        assert key in out, key
    assert out["plugin"]["version"], "plugin version should be read from plugin.yaml"
    assert out["connection"]["cannaiUrl"].startswith("http")
    assert out["probe"]["verified"] is True
    assert set(out["cache"]) >= {"hasData", "refreshing", "generation", "errors"}
    assert out["log"]["path"].endswith(".log") and out["log"]["maxBytes"] > 0
    # JSON-serialisable end to end (the pane renders it raw).
    json.dumps(out)


def test_diagnostics_never_leaks_the_api_token(api, monkeypatch):
    monkeypatch.setenv("CANNAAI_API_TOKEN", "super-secret-token-value")
    monkeypatch.setattr(api.urls, "_probe_cannai", lambda *a, **k: _fake_probe())
    blob = json.dumps(api.routes_config.diagnostics(), default=str)
    assert "super-secret-token-value" not in blob


def test_diagnostics_survives_a_failing_probe(api, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("probe exploded")

    monkeypatch.setattr(api.urls, "_probe_cannai", boom)
    out = api.routes_config.diagnostics()
    # Fixed wording + a code; the exception detail goes to the log, not the payload.
    assert out["probe"]["error"] == "probe could not run", out["probe"]
    assert out["probe"]["code"] in api.errors.CODES, out["probe"]
    assert "probe exploded" not in str(out), "the exception text must not leak into the payload"


def test_refresh_failure_is_written_to_the_log(api, monkeypatch):
    records = []

    class Capture(logging.Handler):
        def emit(self, record):
            records.append(record.getMessage())

    logger = logging.getLogger("hermes.cannaai_system")
    handler = Capture()
    logger.addHandler(handler)
    try:
        monkeypatch.setattr(api.snapshot, "_fetch_snapshot", lambda: (_ for _ in ()).throw(RuntimeError("cannaai down")))
        monkeypatch.setattr(api.core, "_load_disk_cache", lambda: None, raising=False)
        with api.core._lock:
            api.core._cache.update({"data": None, "at": 0.0, "refreshing": False, "generation": 0, "syncing": False})
        api.snapshot._refresh_worker()
    finally:
        logger.removeHandler(handler)
    assert any("refresh failed" in r and "cannaai down" in r for r in records), records


def test_successful_refresh_logs_reachability(api, monkeypatch):
    records = []

    class Capture(logging.Handler):
        def emit(self, record):
            records.append(record.getMessage())

    logger = logging.getLogger("hermes.cannaai_system")
    handler = Capture()
    logger.addHandler(handler)
    payload = {"reachable": True, "today": {}, "plants": [{"id": "p"}], "alerts": [], "sensors": {},
               "healthEndpoint": True}
    try:
        monkeypatch.setattr(api.snapshot, "_fetch_snapshot", lambda: payload)
        monkeypatch.setattr(api.core, "_save_disk_cache", lambda data: None)
        with api.core._lock:
            api.core._cache.update({"data": None, "at": 0.0, "refreshing": False, "generation": 0, "syncing": False})
        api.snapshot._refresh_worker()
    finally:
        logger.removeHandler(handler)
    assert any("refresh ok" in r and "plants=1" in r for r in records), records


def test_log_file_is_created_and_rotating(api, tmp_path):
    # The logger is configured at import; just assert its handler target is sane.
    assert api.core._LOG_PATH.name.endswith(".log")
    assert api.core._LOG_BACKUPS >= 1 and api.core._LOG_MAX_BYTES >= 64 * 1024
    assert api.core._log.level <= logging.INFO
