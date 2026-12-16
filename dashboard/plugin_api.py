"""CannaAI System — desktop sidebar backend routes.

Mounted at /api/plugins/cannaai-system/. Snapshot proxy + small action surface
for the CannaAI grow backend (configured in ../local_config.json or CANNAAI_URL).

Design: the read route always answers from an in-memory cache and refreshes in a
daemon thread, so a slow or unreachable CannaAI never times out the desktop
pane. The last good snapshot is also persisted to disk and served with
`stale: true` when CannaAI is unreachable. Every failure is reported in
`errors` instead of raising 500.

The implementation lives in dashboard/cannaai_api/:

    errors.py         error taxonomy: code / message / hint / retryable
    guard.py          loopback/private-network guard for the write routes
    core.py           config + effective address, logging, cache, HTTP helpers
    compact.py        payload -> pane shapes (plants, alerts, today, finances)
    urls.py           address normalisation, connection state, reachability probe
    snapshot.py       snapshot fetch + cache refresh
    routes_config.py  GET /ping, GET/POST /config, GET /diagnostics
    routes_actions.py alerts, tasks, journal, AI model picker/settings
    routes_scan.py    POST /scan, GET /scan/status, GET /overview

This module only loads that package and assembles one APIRouter. The loader
imports the package under ``<this module name>__parts`` so Hermes' plugin
remount (hermes_cli/web_server_plugin_remount.py) recognises every submodule
loaded from this dashboard directory and swaps them together.
"""

from __future__ import annotations

import importlib
import sys
import types
from pathlib import Path

from fastapi import APIRouter

_API_DIR = Path(__file__).resolve().parent / "cannaai_api"
_PARTS_PACKAGE = __name__ + "__parts"

if _PARTS_PACKAGE not in sys.modules:
    _package = types.ModuleType(_PARTS_PACKAGE)
    _package.__path__ = [str(_API_DIR)]
    _package.__package__ = _PARTS_PACKAGE
    # __file__ inside the dashboard dir: hermes' api_module_names() only claims a
    # module whose origin is under the plugin's dashboard, so without this the
    # package itself survived a remount while its leaves were swapped.
    _package.__file__ = str(_API_DIR / "__init__.py")
    sys.modules[_PARTS_PACKAGE] = _package


def _part(name: str):
    return importlib.import_module(f"{_PARTS_PACKAGE}.{name}")


# Import order matters only in that routes_scan pulls in routes_actions; every
# module tolerates being imported first.
core = _part("core")
errors = _part("errors")
guard = _part("guard")
compact = _part("compact")
urls = _part("urls")
snapshot = _part("snapshot")
routes_actions = _part("routes_actions")
routes_scan = _part("routes_scan")
routes_config = _part("routes_config")
routes_events = _part("routes_events")

router = APIRouter()
for _module in (routes_config, routes_actions, routes_scan, routes_events):
    router.include_router(_module.router)
