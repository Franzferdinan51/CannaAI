"""Cross-module wiring after the split: a patch on the defining module must reach every caller.

The split loads parts with `from .core import *`, which binds a name into the
importing module once. Every cross-module call site is therefore written
`_core._helper(...)`; these tests fail if one slips back to a bare copy.
"""

from __future__ import annotations

import pathlib
import sys


def test_ping_and_image_url_see_a_patched_core_url(api, monkeypatch):
    monkeypatch.setattr(api.core, "_cannai_url", lambda: "http://10.9.9.9:3000")
    assert api.routes_config.ping()["url"] == "http://10.9.9.9:3000"
    assert api.compact._image_url("/uploads/a.jpg") == "http://10.9.9.9:3000/uploads/a.jpg"
    assert api.compact._image_url("http://other/x.jpg") == "http://other/x.jpg"


def test_get_config_uses_the_patched_connection_state(api, monkeypatch):
    sentinel = {"cannaiUrl": "http://sentinel:3000", "source": "config"}
    monkeypatch.setattr(api.urls, "_connection_state", lambda: sentinel)
    assert api.routes_config.get_config()["connection"] is sentinel


def test_action_routes_invalidate_the_shared_cache(api, monkeypatch):
    """Patching core._invalidate_cache must be seen by the action routes."""
    calls = []
    monkeypatch.setattr(api.core, "_invalidate_cache", lambda: calls.append("inv"))
    monkeypatch.setattr(api.core, "_send_json", lambda *a, **k: {"success": True})
    api.routes_actions.clear_alerts({"confirm": "CLEAR"})
    assert calls, "clear_alerts did not invalidate through core"


def test_snapshot_writes_the_cache_through_core_and_reads_a_restart_baseline(api, monkeypatch):
    """Patching core must reach the snapshot's disk writes — and, after a restart
    (empty in-memory cache), its health baseline must come from the disk file."""
    saved = {}
    monkeypatch.setattr(api.core, "_save_disk_cache", lambda data: saved.update(data))
    monkeypatch.setattr(api.core, "_load_disk_cache",
                        lambda: {"fetchedAt": "2026-12-16T03:00:00+00:00", "plants": [{"id": "p1", "healthScore": 70}]})
    payload = {"reachable": True, "today": {}, "plants": [{"id": "p1", "healthScore": 75}], "alerts": [], "sensors": {}}
    monkeypatch.setattr(api.snapshot, "_fetch_snapshot", lambda: payload)
    with api.core._lock:
        api.core._cache.update({"data": None, "at": 0.0, "refreshing": False, "generation": 0, "syncing": False})
    api.snapshot._refresh_worker()
    written = api.core._cache["data"]
    assert saved.get("reachable") is True, saved
    assert written["plants"][0]["healthDelta"] == 5, written["plants"][0]


def test_overview_refreshes_through_the_snapshot_module(api, monkeypatch):
    """A STALE cache must reach snapshot._start_refresh (a bare copy would not)."""
    touched = []
    monkeypatch.setattr(api.snapshot, "_start_refresh", lambda: touched.append("start") or True)
    monkeypatch.setattr(api.snapshot, "_refresh_worker", lambda: touched.append("work"))
    with api.core._lock:
        api.core._cache.update({"data": {"reachable": True, "today": {}, "plants": [], "alerts": [],
                                        "sensors": {}, "stale": False},
                                "at": 0.0, "refreshing": False, "generation": 0, "syncing": False})
    out = api.routes_scan.overview()
    assert touched == ["start"], touched
    assert out["cached"] is False
    # ...and a fresh cache must NOT start another refresh.
    touched.clear()
    with api.core._lock:
        api.core._cache.update({"at": 9_999_999_999.0})
    api.routes_scan.overview()
    assert touched == [], touched


def test_parts_package_carries_a_file_under_dashboard_so_remount_swaps_it(api):
    pkg = sys.modules[api.__name__ + "__parts"]
    assert pkg.__file__.endswith("cannaai_api/__init__.py"), pkg.__file__
    leaves = [n for n in sys.modules if n.startswith(api.__name__ + "__parts.")]
    on_disk = {f.stem for f in (pathlib.Path(pkg.__path__[0])).glob("*.py") if f.name != "__init__.py"}
    assert {n.rsplit(".", 1)[-1] for n in leaves} == on_disk, leaves


def test_lazy_loaders_register_their_module(api):
    tools = api.routes_scan._load_scan_tools()
    assert sys.modules.get("hermes_cannaai_scan_tools") is tools

    pack = api.routes_scan._load_analysis_pack()
    loaded = [n for n in sys.modules if n.endswith("__analysis_pack")]
    assert loaded, sorted(n for n in sys.modules if "analysis_pack" in n)
    assert sys.modules[loaded[0]] is pack
    # The pack lives in dashboard/, so it is named under the host prefix and the
    # plugin remount swaps it with the rest of the API.
    assert loaded[0].startswith(api.__name__), loaded
