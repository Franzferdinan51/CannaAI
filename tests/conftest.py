"""Shared fixtures for the CannaAI System plugin test suite.

The plugin is not an installed package in CI — modules are loaded by path so the
suite runs from a plain checkout (`pytest -q`) with only pytest + fastapi +
Pillow (and urllib from the stdlib).
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader, f"cannot load {path}"
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="session")
def api():
    """dashboard/plugin_api.py (imports fastapi)."""
    return load_module("cannaai_plugin_api_under_test", ROOT / "dashboard" / "plugin_api.py")


@pytest.fixture(scope="session")
def pack():
    """dashboard/analysis_pack.py (imports Pillow lazily)."""
    return load_module("cannaai_analysis_pack_under_test", ROOT / "dashboard" / "analysis_pack.py")


@pytest.fixture(scope="session")
def tools_mod():
    """tools.py — the Hermes tool implementations."""
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    return load_module("cannaai_tools_under_test", ROOT / "tools.py")


@pytest.fixture(autouse=True)
def _isolate_plugin_state(api, tmp_path_factory, monkeypatch):
    """Never let a test touch the live plugin's cache / scan-state files.

    The suite once overwrote ~/.hermes/cache/cannaai-system-last-snapshot.json
    with a stubbed payload, so every test run is now pinned to a throwaway dir.
    """
    state = tmp_path_factory.mktemp("plugin-state")
    monkeypatch.setattr(api.core, "_DISK_CACHE_PATH", state / "last-snapshot.json")
    monkeypatch.setattr(api.routes_scan, "_SCAN_STATE_PATH", state / "latest-scan-job.json")
    # ...and the rotating log: the handler opens its file on first emit, so
    # pinning the path here keeps test lines out of the live plugin log.
    monkeypatch.setattr(api.core, "_LOG_PATH", state / "plugin.log")
    yield

# --------------------------------------------------------------------------- routes
# FastAPI changed how `APIRouter.include_router` stores what it included: up to
# 0.133 the included routes are flattened into `router.routes`, from ~0.168 each
# inclusion is one lazy `_IncludedRouter` with no `.path`/`.methods`. The plugin
# must work with both (the Hermes host pins its own FastAPI), so tests read
# routes through this adapter instead of assuming one layout.


def route_info(router):
    """Flattened [{path, methods, websocket, deps}] for a router, any FastAPI."""
    routes = list(router.routes)
    try:
        from fastapi.routing import iter_route_contexts  # FastAPI >= 0.168
    except ImportError:
        contexts = routes
    else:
        contexts = list(iter_route_contexts(routes))
    out = []
    for item in contexts:
        route = getattr(item, "route", item)
        path = getattr(item, "path", None) or getattr(route, "path", None) or ""
        methods = set(getattr(route, "methods", None) or set())
        is_ws = ("websocket" in type(route).__name__.lower()) or bool(getattr(route, "websocket", None))
        deps = getattr(getattr(route, "dependant", None), "dependencies", None) or []
        out.append({
            "path": path,
            "methods": methods,
            "websocket": is_ws,
            "deps": [getattr(getattr(d, "call", None), "__name__", "") for d in deps],
        })
    return out
