"""Item-11 leftovers: lookup errors surface, scan report is bounded and optional."""

from __future__ import annotations

import json

import pytest


# ---------------------------------------------------------- lookup diagnostics


def test_find_plant_records_why_it_found_nothing(tools_mod, monkeypatch):
    monkeypatch.setattr(tools_mod, "_http", lambda *a, **k: (0, "connection refused"))
    plant, active = tools_mod._find_plant({"plantName": "PK2-2"})
    assert plant is None and active == []
    assert "could not reach CannaAI" in tools_mod._plants_lookup_error

    monkeypatch.setattr(tools_mod, "_http", lambda *a, **k: (500, "boom"))
    tools_mod._find_plant({})
    assert "HTTP 500" in tools_mod._plants_lookup_error

    # An older build / changed shape: answered, but no plant list.
    monkeypatch.setattr(tools_mod, "_http", lambda *a, **k: (200, {"success": True, "data": {"weird": 1}}))
    tools_mod._find_plant({})
    assert "no plant list" in tools_mod._plants_lookup_error

    # A good lookup clears the error.
    monkeypatch.setattr(tools_mod, "_http", lambda *a, **k: (200, {"success": True, "data": [{"id": "p1", "name": "PK2-2"}]}))
    plant, active = tools_mod._find_plant({"plantId": "p1"})
    assert plant and plant["id"] == "p1" and len(active) == 1
    assert tools_mod._plants_lookup_error == ""


def test_latest_environment_records_why_it_found_nothing(tools_mod, monkeypatch):
    monkeypatch.setattr(tools_mod, "_http", lambda *a, **k: (0, "down"))
    assert tools_mod._latest_environment() == (None, None)
    assert "unreachable" in tools_mod._environment_lookup_error

    monkeypatch.setattr(tools_mod, "_http", lambda *a, **k: (404, "nope"))
    assert tools_mod._latest_environment() == (None, None)
    assert "HTTP 404" in tools_mod._environment_lookup_error

    good = {"success": True, "data": {"s1": {"data": {"temperature": 74.5, "humidity": 44}}}}
    monkeypatch.setattr(tools_mod, "_http", lambda *a, **k: (200, good))
    assert tools_mod._latest_environment() == (74.5, 44.0)
    assert tools_mod._environment_lookup_error == ""


# ---------------------------------------------------------- scan report


def test_scan_report_is_written_private_and_can_be_switched_off(api, tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("CANNAAI_SCAN_REPORT", raising=False)
    monkeypatch.setattr(api.core, "_config", lambda: {})
    report = {"job": "scan-1", "analysisPack": {"tiles": [{"path": "/x.jpg"}]}}
    path = api.routes_scan._write_scan_report("scan-1", report)
    assert path and path.exists()
    import os
    import stat

    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert json.loads(path.read_text())["job"] == "scan-1"

    # Env opt-out
    monkeypatch.setenv("CANNAAI_SCAN_REPORT", "0")
    assert api.routes_scan._write_scan_report("scan-2", report) is None
    assert not list(path.parent.glob("*scan-2*"))
    monkeypatch.delenv("CANNAAI_SCAN_REPORT")

    # Config opt-out
    monkeypatch.setattr(api.core, "_config", lambda: {"scan_report": False})
    assert api.routes_scan._write_scan_report("scan-3", report) is None


def test_scan_report_trims_huge_payloads(api, tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("CANNAAI_SCAN_REPORT", raising=False)
    monkeypatch.setattr(api.core, "_config", lambda: {})
    monkeypatch.setattr(api.routes_scan, "_REPORT_MAX_BYTES", 2000)
    tiles = [{"path": "/photos/tile-%d.jpg" % i, "bytes": 200_000, "box": [0, 0, 960, 720]} for i in range(40)]
    report = {"job": "scan-big", "analysisPack": {"tiles": tiles}, "plant": {"name": "PK2-2"}}
    path = api.routes_scan._write_scan_report("scan-big", report)
    assert path and path.exists()
    saved = json.loads(path.read_text())
    assert len(saved["analysisPack"]["tiles"]) == 4
    assert saved["analysisPack"]["tilesTruncated"] == 36
    assert "truncated" in saved and saved["plant"]["name"] == "PK2-2"
