"""Item 5: every failure has a code, a hint and a retryable flag."""

from __future__ import annotations

import json

import pytest


def test_plugin_error_shape(api):
    out = api.errors.plugin_error("CANNAAI_UNREACHABLE", "CannaAI did not answer at http://x:3000")
    assert out["success"] is False
    assert out["error"].startswith("CannaAI did not answer")
    assert out["code"] == "CANNAAI_UNREACHABLE"
    assert out["retryable"] is True and out["hint"], out
    # An unknown code degrades to UNKNOWN instead of inventing one.
    unknown = api.errors.plugin_error("NOT_A_CODE", "boom")
    assert unknown["code"] == "UNKNOWN" and unknown["hint"]
    # Callers can override hint/retryable.
    custom = api.errors.plugin_error("TIMEOUT", "slow", hint="wait", retryable=False)
    assert custom["hint"] == "wait" and custom["retryable"] is False


def test_every_code_has_a_hint_and_a_retry_flag(api):
    for code, (retryable, hint) in api.errors.CODES.items():
        assert isinstance(retryable, bool), code
        assert hint and len(hint) > 20, code


def test_code_for_status_and_text(api):
    e = api.errors
    assert e.code_for_status(0) == "CANNAAI_UNREACHABLE"
    assert e.code_for_status(401) == "CANNAAI_AUTH"
    assert e.code_for_status(403) == "CANNAAI_AUTH"
    assert e.code_for_status(302) == "CANNAAI_REDIRECT"
    assert e.code_for_status(500) == "CANNAAI_HTTP_ERROR"
    assert e.code_for_status(404, not_found_build=True) == "CANNAAI_OLD_BUILD"
    assert e.classify_text("plants: TimeoutError: timed out") == "TIMEOUT"
    assert e.classify_text("health: CannaAI unreachable at http://x") == "CANNAAI_UNREACHABLE"
    assert e.classify_text("HTTP 403 forbidden") == "CANNAAI_AUTH"
    assert e.classify_text("something odd") == "UNKNOWN"
    assert e.classify_exception(TimeoutError("x")) == "TIMEOUT"
    assert e.classify_exception(OSError("refused")) == "CANNAAI_UNREACHABLE"


def test_probe_carries_a_code_in_every_branch(api, monkeypatch):
    # Success branch
    class Resp:
        status = 200

        def read(self):
            return b'{"service": "cannaai"}'

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    class Opener:
        def open(self, req, timeout=0):
            return Resp()

    monkeypatch.setattr(api.urls.urllib.request, "build_opener", lambda *h: Opener())
    res = api.urls._probe_cannai("http://127.0.0.1:3000")
    assert res["verified"] is True and res["code"] is None, res

    # Unreachable branch
    class BoomOpener:
        def open(self, req, timeout=0):
            raise OSError("Connection refused")

    monkeypatch.setattr(api.urls.urllib.request, "build_opener", lambda *h: BoomOpener())
    res = api.urls._probe_cannai("http://127.0.0.1:3000")
    assert res["reachable"] is False and res["code"] == "CANNAAI_UNREACHABLE", res


def test_set_config_bad_url_returns_a_code_and_hint(api, tmp_path, monkeypatch):
    monkeypatch.setattr(api.core, "_CONFIG_PATH", tmp_path / "local_config.json")
    out = api.routes_config.set_config({"cannaiUrl": "ftp://nope"})
    assert out["success"] is False and out["code"] == "BAD_URL", out
    assert "address" in out["hint"].lower() and out["retryable"] is False
    out = api.routes_config.set_config({})
    assert out["code"] == "BAD_URL", out


def test_set_config_unreadable_config_file_gets_its_own_code(api, tmp_path, monkeypatch):
    bad = tmp_path / "local_config.json"
    bad.write_text("{not json")
    monkeypatch.setattr(api.core, "_CONFIG_PATH", bad)
    out = api.routes_config.set_config({"cannaiUrl": "10.0.0.5:3000"})
    assert out["success"] is False and out["code"] == "CONFIG_FILE", out
    assert "not valid JSON" in out["error"] and out["retryable"] is False
    assert bad.read_text() == "{not json", "the file must not be overwritten"


def test_scan_refuses_a_bad_camera_with_a_code(api):
    out = api.routes_scan.start_scan({"camera": "sideways"})
    assert out["success"] is False and out["code"] == "BAD_REQUEST", out
    assert out["hint"] and out["retryable"] is False


def test_snapshot_reports_error_codes_with_its_error_strings(api, monkeypatch):
    def fake_get(path, timeout=0):
        if path == "/api/health":
            raise OSError("Connection refused")
        return {"success": True, "data": {"plants": []}}

    monkeypatch.setattr(api.core, "_get_json", fake_get)
    data = api.snapshot._fetch_snapshot()
    assert data["errors"], data
    assert data["errorCodes"] and all(c in api.errors.CODES for c in data["errorCodes"]), data["errorCodes"]
    assert "CANNAAI_UNREACHABLE" in data["errorCodes"], data["errorCodes"]


def test_scan_state_error_carries_code_and_hint(api, monkeypatch, tmp_path):
    """A failed scan records what to do about it, not just the string."""
    monkeypatch.setattr(api.routes_scan, "_persist_scan_state", lambda state: None)
    monkeypatch.setattr(api.routes_scan, "_SCAN_STATE_PATH", tmp_path / "latest-scan-job.json")

    class ToolsStub:
        @staticmethod
        def cannaai_scan(args):
            return json.dumps({"success": False, "error": "Spectron camera did not answer (timeout)"})

    monkeypatch.setattr(api.routes_scan, "_load_scan_tools", lambda: ToolsStub)
    api.routes_scan._scan_state.clear()
    api.routes_scan._run_scan_job("job-err", {"camera": "main"})
    state = dict(api.routes_scan._scan_state)
    assert state["status"] == "error", state
    assert state["errorCode"] == "TIMEOUT", state
    assert "timed out" in state["errorHint"].lower() or "timed out" in state["error"].lower(), state

    # And the code reaches the pane through /scan/status.
    public = api.routes_scan._scan_public(state)
    assert public["errorCode"] == "TIMEOUT" and public["errorHint"], public


def test_classification_survives_ports_and_bare_statuses(api):
    """'401' inside a port must not be read as an auth failure."""
    e = api.errors
    assert e.classify_text("health: HTTP 500 from http://198.51.100.10:4010/api/health") == "CANNAAI_HTTP_ERROR"
    assert e.classify_text('HTTP 404: {"error":"Not Found"}') == "CANNAAI_ROUTE_MISSING"
    assert e.classify_text("404 Not Found") == "CANNAAI_ROUTE_MISSING"
    assert e.classify_text("HTTPError 404: Not Found") == "CANNAAI_ROUTE_MISSING"
    assert e.classify_text("HTTP 401") == "CANNAAI_AUTH"
    assert e.classify_text("HTTP 302") == "CANNAAI_REDIRECT"
    assert e.classify_text("Spectron snapshot failed: camera offline") == "SCAN_NO_CAMERA"
    assert e.classify_text("Expecting value: line 1 column 1") == "CANNAAI_NOT_CANNAAI"
    assert api.errors.retryable_for("CANNAAI_ROUTE_MISSING") is False


def test_classify_exception_only_blames_the_network_for_transport_errors(api):
    e = api.errors
    assert e.classify_exception(OSError("Connection refused")) == "CANNAAI_UNREACHABLE"
    assert e.classify_exception(TimeoutError("slow")) == "TIMEOUT"
    assert e.classify_exception(ValueError("Expecting value: line 1 column 1 (char 0)")) == "CANNAAI_NOT_CANNAAI"
    assert e.classify_exception(RuntimeError("something else")) == "UNKNOWN"


def test_an_empty_hint_falls_back_to_the_code_hint(api):
    out = api.errors.plugin_error("TIMEOUT", "slow", hint="")
    assert out["hint"] == api.errors.hint_for("TIMEOUT"), out


def test_scan_error_message_is_recorded_unmodified(api, monkeypatch, tmp_path):
    monkeypatch.setattr(api.routes_scan, "_persist_scan_state", lambda state: None)
    monkeypatch.setattr(api.routes_scan, "_SCAN_STATE_PATH", tmp_path / "latest-scan-job.json")

    class ToolsStub:
        @staticmethod
        def cannaai_scan(args):
            return json.dumps({"success": False, "error": "HTTP 404: Not Found"})

    monkeypatch.setattr(api.routes_scan, "_load_scan_tools", lambda: ToolsStub)
    api.routes_scan._scan_state.clear()
    api.routes_scan._run_scan_job("job-404", {"camera": "main"})
    state = dict(api.routes_scan._scan_state)
    assert state["error"] == "HTTP 404: Not Found", state
    assert state["errorCode"] == "CANNAAI_ROUTE_MISSING" and "not help" in state["errorHint"], state


def test_an_interrupted_scan_from_disk_carries_a_code(api, monkeypatch, tmp_path):
    path = tmp_path / "latest-scan-job.json"
    path.write_text(json.dumps({"jobId": "old", "status": "running", "startedAt": "2026-12-16T04:00:00+00:00"}))
    monkeypatch.setattr(api.routes_scan, "_SCAN_STATE_PATH", path)
    api.routes_scan._scan_state.clear()
    api.routes_scan._load_scan_state_from_disk()
    state = dict(api.routes_scan._scan_state)
    assert state["status"] == "error" and state["errorCode"] == "SCAN_NOT_READY" and state["errorHint"], state


def test_snapshot_outage_keeps_the_real_codes(api, monkeypatch):
    monkeypatch.setattr(api.snapshot, "_fetch_snapshot", lambda: {
        "reachable": False, "today": {}, "plants": [], "alerts": [], "sensors": [],
        "errors": ["health: HTTP 401 unauthorized", "plants: HTTP 500"], "errorCodes": ["CANNAAI_AUTH"],
    })
    monkeypatch.setattr(api.core, "_load_disk_cache", lambda: None)
    monkeypatch.setattr(api.core, "_save_disk_cache", lambda data: None)
    with api.core._lock:
        api.core._cache.update({"data": None, "at": 0.0, "refreshing": False, "generation": 0, "syncing": False})
    api.snapshot._refresh_worker()
    codes = api.core._cache["data"].get("errorCodes")
    assert "CANNAAI_AUTH" in codes, codes


def test_hints_for_dedupes_and_keeps_order(api):
    hints = api.errors.hints_for(["CANNAAI_AUTH", "CANNAAI_AUTH", "CANNAAI_UNREACHABLE", "NOPE"])
    assert len(hints) == 3 and hints[0] == api.errors.hint_for("CANNAAI_AUTH"), hints
    assert hints[-1] == api.errors.hint_for("UNKNOWN")
    assert api.errors.hints_for([]) == []
    assert api.errors.hints_for(None) == []


def test_snapshot_sends_a_hint_with_each_code(api, monkeypatch):
    def fake_get(path, timeout=0):
        if path == "/api/health":
            raise OSError("Connection refused")
        return {"success": True, "data": {"plants": []}}

    monkeypatch.setattr(api.core, "_get_json", fake_get)
    data = api.snapshot._fetch_snapshot()
    assert data["errorCodes"] and data["errorHints"], data
    assert data["errorHints"][0] == api.errors.hint_for(data["errorCodes"][0])
    # The outage fallback carries them too.
    monkeypatch.setattr(api.core, "_load_disk_cache", lambda: None)
    monkeypatch.setattr(api.core, "_save_disk_cache", lambda d: None)
    monkeypatch.setattr(api.snapshot, "_fetch_snapshot", lambda: {
        "reachable": False, "today": {}, "plants": [], "alerts": [], "sensors": [],
        "errors": ["health: HTTP 401 unauthorized"], "errorCodes": ["CANNAAI_AUTH"],
    })
    with api.core._lock:
        api.core._cache.update({"data": None, "at": 0.0, "refreshing": False, "generation": 0, "syncing": False})
    api.snapshot._refresh_worker()
    stale = api.core._cache["data"]
    assert stale["errorHints"] == [api.errors.hint_for("CANNAAI_AUTH")], stale


def test_a_second_scan_request_says_it_is_already_running(api, monkeypatch):
    monkeypatch.setattr(api.routes_scan, "_persist_scan_state", lambda state: None)
    monkeypatch.setattr(api.routes_scan, "_load_scan_tools", lambda: type("T", (), {"cannaai_scan": staticmethod(lambda a: "{}")}))
    monkeypatch.setattr(api.routes_scan, "_run_scan_job", lambda job, args: None)
    monkeypatch.setattr(api.routes_scan, "_run_hermes_scan_job", lambda job, args: None)
    api.routes_scan._scan_state.clear()
    api.routes_scan._scan_state.update({"jobId": "j1", "status": "running", "scanning": True})
    out = api.routes_scan.start_scan({"camera": "main"})
    assert out["success"] is True and out["alreadyRunning"] is True, out
    assert out["code"] == "SCAN_IN_PROGRESS" and out["hint"], out


def test_no_code_is_defined_that_nothing_emits(api):
    """A code with no producer is documentation that lies — PLUGIN_ROUTE_MISSING was one.

    errors.py itself is where every code is *declared*, so its CODES table is
    stripped before scanning: otherwise the dict keys satisfy the assertion and
    the test proves nothing (it passed even with the producer removed).
    """
    import pathlib

    root = pathlib.Path(api.__file__).resolve().parent
    parts = []
    for path in root.rglob("*.py"):
        text = path.read_text()
        if path.name == "errors.py":
            start = text.index("CODES: dict")
            end = text.index("\n}\n", start) + 3
            text = text[:start] + text[end:]
        parts.append(text)
    sources = "\n".join(parts)
    missing = [code for code in api.errors.CODES
               if code != "UNKNOWN" and code not in sources]
    assert missing == [], f"{missing} are in CODES but no module can emit them"
