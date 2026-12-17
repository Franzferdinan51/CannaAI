"""Plain-python smoke tests for the cannaai-system Hermes plugin.

Run: python3 tests/test_plugin.py   (no pytest, no Hermes install needed)
Covers: registration shape, the gated write refusing without confirm,
the Spectron ipc extraction, and config defaults carrying nothing
site-specific.
"""
import importlib.util
import json
import os
import sys
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PLUGIN_DIR.parent))  # so `cannaai-system` pkg loads


def load_pkg():
    # The directory name has a hyphen; load it as a package explicitly.
    spec = importlib.util.spec_from_file_location(
        "cannaai_system_pkg", PLUGIN_DIR / "__init__.py",
        submodule_search_locations=[str(PLUGIN_DIR)])
    mod = importlib.util.module_from_spec(spec)
    sys.modules["cannaai_system_pkg"] = mod
    spec.loader.exec_module(mod)
    return mod


class FakeCtx:
    def __init__(self):
        self.tools = {}
        self.skills = {}

    def register_tool(self, name, toolset, schema, handler, description, emoji=None):
        assert schema["name"] == name, f"schema name mismatch for {name}"
        assert callable(handler)
        self.tools[name] = (toolset, schema, handler)

    def register_skill(self, name, path):
        assert Path(path).exists()
        self.skills[name] = path


def main():
    pkg = load_pkg()
    tools = sys.modules["cannaai_system_pkg.tools"] if "cannaai_system_pkg.tools" in sys.modules else None
    import importlib
    tools = importlib.import_module("cannaai_system_pkg.tools")

    ctx = FakeCtx()
    pkg.register(ctx)
    expected = {
        "cannaai_aci_status", "cannaai_aci_program", "cannaai_spectron_sensors",
        "cannaai_spectron_photos", "cannaai_spectron_snapshot", "cannaai_aci_set_port",
        "cannaai_health", "cannaai_today", "cannaai_plants",
        "cannaai_sensors_latest", "cannaai_alerts", "cannaai_scan", "cannaai_analyze",
        "cannaai_clear_alerts", "cannaai_ack_alert", "cannaai_add_task",
        "cannaai_complete_task", "cannaai_log_journal", "cannaai_record_verdict",
    }
    assert set(ctx.tools) == expected, f"tool set mismatch: {set(ctx.tools) ^ expected}"
    assert "cannaai-system" in ctx.skills, "skill not registered"
    print(f"registration OK: {len(ctx.tools)} tools + skill")

    # The gated write must refuse without confirm='SET' and run nothing.
    out = json.loads(ctx.tools["cannaai_aci_set_port"][2](
        {"controller": "tent", "port": 1, "level": 5}))
    assert "error" in out and "SET" in out["error"], out
    print("gated write OK: refuses without confirm='SET'")

    # ipc extraction finds the camera object anywhere in the tree.
    raw = {"data": [{"name": "controller", "ipc": {"deviceInfo": {
        "thermalCenter": 2550, "temperatureF": 7810, "humidity": 6270,
        "vpdnums": 120, "thermalImagingSensorOnline": 1,
        "climateSensorOnline": 1}}}]}
    ipc = tools._find_ipc(raw)
    assert ipc is not None and ipc["deviceInfo"]["thermalCenter"] == 2550
    assert tools._c100(2550) == 25.5 and tools._c100(120) == 1.2
    print("spectron ipc extraction OK")

    # cannaai_analyze must always send leafSymptoms — the analyze route
    # requires it and 400s without it (the v1.0.0 live bug, 2026-12-05).
    import tempfile
    captured = {}

    def fake_http(method, path, body=None, timeout=60):
        captured.update(method=method, path=path, body=body)
        return 200, {"success": True}

    orig_http = tools._http
    tools._http = fake_http
    try:
        with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as f:
            f.write(b"\xff\xd8\xff\xe0fake-jpeg")
            img = f.name
        out = json.loads(tools.cannaai_analyze({"image_path": img}))
        assert captured["body"]["leafSymptoms"] == "No symptoms specified", captured
        assert captured["body"]["plantImage"].startswith("data:image/jpeg;base64,")
        out = json.loads(tools.cannaai_analyze(
            {"image_path": img, "leafSymptoms": "yellowing lower leaves"}))
        assert captured["body"]["leafSymptoms"] == "yellowing lower leaves"
        # v1.0.2: environment context forwards when provided.
        out = json.loads(tools.cannaai_analyze(
            {"image_path": img, "temperature": 77.2, "humidity": 59}))
        assert captured["body"]["temperature"] == 77.2, captured
        assert captured["body"]["humidity"] == 59, captured
    finally:
        tools._http = orig_http
    print("analyze leafSymptoms contract OK")

    # New action tools: clear is gated, mutations hit the right CannaAI paths.
    out = json.loads(ctx.tools["cannaai_clear_alerts"][2]({}))
    assert "error" in out and "CLEAR" in out["error"], out
    captured.clear()
    tools._http = fake_http
    try:
        out = json.loads(ctx.tools["cannaai_clear_alerts"][2]({"scope": "open", "confirm": "CLEAR"}))
        assert captured["method"] == "DELETE" and captured["path"] == "/api/alerts?acknowledged=false", captured
        out = json.loads(ctx.tools["cannaai_ack_alert"][2]({"alert_id": "a/1"}))
        assert captured["method"] == "PUT" and captured["path"] == "/api/alerts/a%2F1", captured
        assert captured["body"] == {"acknowledged": True}
        out = json.loads(ctx.tools["cannaai_add_task"][2]({"title": "Water tent"}))
        assert captured["method"] == "POST" and captured["path"] == "/api/tasks"
        assert captured["body"] == {"title": "Water tent"}
        out = json.loads(ctx.tools["cannaai_complete_task"][2]({"task_id": "t1"}))
        assert captured["path"] == "/api/tasks/t1/complete", captured
        out = json.loads(ctx.tools["cannaai_log_journal"][2](
            {"description": "Watered", "type": "watering", "plantId": "p1"}))
        assert captured["path"] == "/api/actions"
        assert captured["body"] == {"type": "watering", "description": "Watered", "status": "completed", "plantId": "p1"}

        # Verdict write-back: validation, path encoding, confidence normalisation.
        out = json.loads(ctx.tools["cannaai_record_verdict"][2]({}))
        assert "error" in out and "plant_id" in out["error"], out
        out = json.loads(ctx.tools["cannaai_record_verdict"][2]({"plant_id": "p1"}))
        assert "error" in out, out
        out = json.loads(ctx.tools["cannaai_record_verdict"][2]({"plant_id": "p1", "health_score": 140}))
        assert "error" in out and "0 and 100" in out["error"], out
        out = json.loads(ctx.tools["cannaai_record_verdict"][2]({"plant_id": "p1", "confidence": "abc", "health_score": 50}))
        assert "error" in out, out
        out = json.loads(ctx.tools["cannaai_record_verdict"][2]({
            "plant_id": "p/1", "health_score": 85, "diagnosis": "Healthy early flower",
            "urgency": "NONE", "confidence": 70, "issues": ["High VPD"],
            "recommendations": "Raise RH to 50%", "scan_id": "scan-1", "model": "m"}))
        assert captured["method"] == "POST" and captured["path"] == "/api/plants/p%2F1/analyses", captured
        assert captured["body"]["provider"] == "hermes-agent", captured["body"]
        assert captured["body"]["confidence"] == 0.7, captured["body"]
        assert captured["body"]["urgency"] == "none", captured["body"]
        assert captured["body"]["recommendations"] == ["Raise RH to 50%"], captured["body"]
        assert captured["body"]["scanId"] == "scan-1" and captured["body"]["issues"] == ["High VPD"], captured["body"]
    finally:
        tools._http = orig_http
    print("action tools contract OK")

    # Analysis pack: derivatives must already sit inside Hermes' embed budget
    # (256 KiB default, 1568 px long edge) so the scan's photos reach the
    # analysis model without a global vision config change.
    import importlib.util as _ilu
    _pack_spec = _ilu.spec_from_file_location(
        "cannaai_analysis_pack", PLUGIN_DIR / "dashboard" / "analysis_pack.py")
    _pack = _ilu.module_from_spec(_pack_spec)
    _pack_spec.loader.exec_module(_pack)
    from PIL import Image as _Image
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / "frame-4k.jpg"
        _Image.new("RGB", (3840, 2160), (60, 120, 60)).save(src, "JPEG", quality=92)
        pack = _pack.build_analysis_pack(src, out_dir=Path(td) / "pack")
        assert pack["available"] is True, pack
        assert pack["overview"]["width"] == 1568, pack["overview"]
        assert pack["overview"]["bytes"] <= _pack.DEFAULT_BUDGET_BYTES
        assert Path(pack["overview"]["path"]).exists()
        assert len(pack["tiles"]) == 12, len(pack["tiles"])
        assert max(t["bytes"] for t in pack["tiles"]) <= _pack.DEFAULT_BUDGET_BYTES
        boxes = [t["box"] for t in pack["tiles"]]
        assert boxes[0] == [0, 0, 960, 720] and boxes[-1] == [2880, 1440, 3840, 2160], boxes
        assert all(Path(t["path"]).exists() for t in pack["tiles"])
        assert pack["exposure"]["warning"] is None, pack["exposure"]
        # A clipped (blown-out) frame must be called out, not silently analyzed.
        blown = Path(td) / "blown.jpg"
        _Image.new("RGB", (1920, 1080), (255, 255, 255)).save(blown, "JPEG")
        blown_pack = _pack.build_analysis_pack(blown, out_dir=Path(td) / "pack2")
        assert blown_pack["exposure"]["warning"], blown_pack["exposure"]
        # An unreadable path answers a dict instead of raising.
        missing = _pack.build_analysis_pack(Path(td) / "nope.jpg")
        assert missing["available"] is False and "reason" in missing, missing
    # A source smaller than the 4x3 grid must not produce zero-size crops.
    with tempfile.TemporaryDirectory() as td:
        small = Path(td) / "tiny.jpg"
        _Image.new("RGB", (2, 2), (30, 120, 40)).save(small)
        tiny_pack = _pack.build_analysis_pack(small)
        assert tiny_pack["available"] is True, tiny_pack
        assert all(t["width"] > 0 and t["height"] > 0 for t in tiny_pack["tiles"]), tiny_pack["tiles"]
        assert tiny_pack["grid"]["cols"] <= 2 and tiny_pack["grid"]["rows"] <= 2, tiny_pack["grid"]
        # A file that is not an image answers available: False instead of raising.
        bad = Path(td) / "bad.jpg"
        bad.write_bytes(b"not a jpeg")
        assert _pack.build_analysis_pack(bad)["available"] is False
    print("analysis pack OK: overview + 12 native tiles under the embed budget, exposure warning, no-raise on bad input, tiny source clamped")

    # Connection config: the Options panel can point the plugin at any CannaAI,
    # so a fresh install talks to its own server without editing files by hand.
    _api_spec = _ilu.spec_from_file_location("cannaai_plugin_api", PLUGIN_DIR / "dashboard" / "plugin_api.py")
    _api = _ilu.module_from_spec(_api_spec)
    _api_spec.loader.exec_module(_api)
    assert _api.urls._normalize_cannai_url("192.168.1.50:3000") == ("http://192.168.1.50:3000", None)
    assert _api.urls._normalize_cannai_url("https://grow.example.com/") == ("https://grow.example.com", None)
    assert _api.urls._normalize_cannai_url("ftp://nope")[0] is None
    assert _api.urls._normalize_cannai_url("") == ("", None)
    with tempfile.TemporaryDirectory() as td:
        orig_cfg, orig_probe = _api.core._CONFIG_PATH, _api.urls._probe_cannai
        _api.core._CONFIG_PATH = Path(td) / "local_config.json"
        _api.urls._probe_cannai = lambda url, timeout=4.0: {"reachable": True, "status": 200, "url": url + "/api/health"}
        try:
            _api.core._CONFIG_PATH.write_text(json.dumps({"aci_home": "/opt/aci"}))
            res = _api.routes_config.set_config({"cannaiUrl": "grow.lan:3000"})
            assert res["success"] and res["connection"]["cannaiUrl"] == "http://grow.lan:3000", res
            assert res["probe"]["reachable"] is True, res
            saved = json.loads(_api.core._CONFIG_PATH.read_text())
            assert saved["cannai_url"] == "http://grow.lan:3000", saved
            assert saved["aci_home"] == "/opt/aci", "other config keys must survive"
            # Clearing falls back to the default and drops the saved key.
            res = _api.routes_config.set_config({"cannaiUrl": ""})
            assert res["success"] and "cannai_url" not in json.loads(_api.core._CONFIG_PATH.read_text()), res
            # Bad schemes / missing fields are refused without touching the file.
            assert _api.routes_config.set_config({"cannaiUrl": "ftp://nope"})["success"] is False
            assert _api.routes_config.set_config({})["success"] is False
            assert _api.routes_config.get_config()["connection"]["cannaiUrl"]
        finally:
            _api.core._CONFIG_PATH, _api.urls._probe_cannai = orig_cfg, orig_probe
    assert _api.urls._normalize_cannai_url("http://user:pw@grow.lan:3000")[1], "userinfo must be rejected"
    assert _api.urls._normalize_cannai_url("http://grow.lan:99999")[1], "out-of-range port must be rejected"
    assert _api.urls._normalize_cannai_url("http://[::1")[1], "malformed IPv6 must be rejected, not raise"
    assert _api.urls._normalize_cannai_url("grow.lan:3000\nrm -rf /")[1], "control characters must be rejected"
    print("connection config OK: normalise, save (keeps other keys), clear, refuse bad URL")
    # Honesty fields must survive _clip truncation of cannaai_analyze:
    # a maximal payload whose bulk serializes before environmentCap /
    # cannedSuspected must still surface both, verbatim, within MAX_TEXT.
    import copy as _copy
    import tempfile as _tf

    def _analyze_with(payload):
        def _fake(method, path, body=None, timeout=60):
            return 200, _copy.deepcopy(payload)
        _orig = tools._http
        tools._http = _fake
        try:
            with _tf.NamedTemporaryFile(suffix=".jpg", delete=False) as f:
                f.write(b"\xff\xd8\xff\xe0fake-jpeg")
                img = f.name
            return tools.cannaai_analyze({"image_path": img})
        finally:
            tools._http = _orig

    _env = {"capApplied": True, "modelScore": 88, "cappedScore": 61}
    # Maximal payload, flags nested late behind a 30k report blob.
    _out = _analyze_with({"success": True, "analysis": {
        "diagnosis": "big", "reportBlob": "x" * 30000,
        "environmentCap": _env, "cannedSuspected": True},
        "metadata": {"model": "m"}})
    _parsed = json.loads(_out)
    assert _parsed["environmentCap"] == _env, _parsed.get("environmentCap")
    assert _parsed["cannedSuspected"] is True
    assert len(_out) <= tools.MAX_TEXT, len(_out)
    assert "_truncated" in _parsed
    # Flags at top level only, many medium strings (no single huge one).
    _out = _analyze_with({"success": True, "environmentCap": _env,
        "cannedSuspected": True,
        "analysis": {f"k{i}": "y" * 500 for i in range(60)}})
    _parsed = json.loads(_out)
    assert _parsed["environmentCap"] == _env and _parsed["cannedSuspected"] is True
    assert len(_out) <= tools.MAX_TEXT, len(_out)
    # Flags absent entirely: keys still always appear (scan defaults).
    _out = _analyze_with({"success": True, "analysis": {"diagnosis": "ok"}})
    _parsed = json.loads(_out)
    assert _parsed["environmentCap"] == {} and _parsed["cannedSuspected"] is False
    assert _parsed["analysis"]["diagnosis"] == "ok"
    # Gigantic environmentCap value: last-resort shrink, key survives.
    _out = _analyze_with({"success": True, "cannedSuspected": True,
        "environmentCap": {"capApplied": True, "blob": "z" * 50000},
        "analysis": {"diagnosis": "ok"}})
    _parsed = json.loads(_out)
    assert "environmentCap" in _parsed and _parsed["cannedSuspected"] is True
    assert len(_out) <= tools.MAX_TEXT, len(_out)
    print("analyze honesty-flag survival OK")

    # Defaults must be generic — no site-specific values in the repo copy.
    _saved = {k: os.environ.pop(k) for k in ("CANNAAI_URL", "CANNAI_URL") if k in os.environ}
    _saved_local = tools._local_config
    _saved_core_cfg = _api.core._config
    try:
        # Stub both halves' config readers: an installed copy legitimately has a
        # local_config.json with this site's address, and the repo copy must not.
        tools._local_config = lambda: {}
        _api.core._config = lambda: {}
        assert tools._cannai_url() == "http://127.0.0.1:3000", tools._cannai_url()
        assert _api.core._cannai_url() == "http://127.0.0.1:3000", _api.core._cannai_url()
    finally:
        tools._local_config = _saved_local
        _api.core._config = _saved_core_cfg
        os.environ.update(_saved)
    print("ALL PASS")


if __name__ == "__main__":
    main()
