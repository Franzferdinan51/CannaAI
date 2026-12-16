"""Config + status routes: GET /ping, GET/POST /config, GET /diagnostics."""

from __future__ import annotations

import json
import math
import os
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, Body, Depends

from .core import *  # noqa: F401,F403
from . import core as _core
from . import errors as _errors
from . import guard as _guard
from . import routes_scan as _routes_scan
from . import urls as _urls
from . import core as _core
from . import urls as _urls
from .urls import *  # noqa: F401,F403
from .routes_scan import *  # noqa: F401,F403

router = APIRouter()

@router.get("/ping")
def ping():
    return {"success": True, "service": "cannaai-system", "url": _core._cannai_url()}


@router.get("/diagnostics")
def diagnostics():
    """One-glance state for "why isn't it updating?" — no secrets, no writes."""
    import platform
    import sys

    _routes_scan._load_scan_state_from_disk()
    conn = _urls._connection_state()
    with _core._lock:
        data = _core._cache["data"]
        at = _core._cache["at"]
        generation = int(_core._cache.get("generation") or 0)
        refreshing = bool(_core._cache.get("refreshing"))
    scan = _routes_scan._scan_public(dict(_routes_scan._scan_state)) if "_scan_public" in globals() else dict(_routes_scan._scan_state)
    pillow = None
    try:
        import PIL  # noqa: F401
        pillow = getattr(PIL, "__version__", "installed")
    except Exception:  # noqa: BLE001
        pillow = None
    # An explicit live probe (2 s) so a stale "it's not answering" is never
    # reported from memory alone. Skipped when the address is an env override
    # that is empty, which cannot happen, or if the probe itself throws.
    probe = None
    try:
        probe = _urls._probe_cannai(conn["cannaiUrl"], timeout=2.0)
    except Exception as exc:  # noqa: BLE001
        _core._log.warning("diagnostics probe failed: %s: %s", type(exc).__name__, exc)
        probe = {"error": "probe could not run", "code": _errors.classify_exception(exc)}
    log_info = {"path": str(_core._LOG_PATH), "bytes": _core._LOG_PATH.stat().st_size if _core._LOG_PATH.exists() else 0,
                "maxBytes": _core._LOG_MAX_BYTES, "backups": _core._LOG_BACKUPS}
    try:
        version = None
        yaml_path = _core._PLUGIN_ROOT / "plugin.yaml"
        for line in yaml_path.read_text().splitlines():
            if line.startswith("version:"):
                version = line.split(":", 1)[1].strip()
                break
    except Exception:  # noqa: BLE001
        version = None
    return {
        "success": True,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "plugin": {"version": version, "root": str(_core._PLUGIN_ROOT)},
        "python": {"version": sys.version.split()[0], "executable": sys.executable, "platform": platform.platform()},
        "pillow": pillow,
        "connection": conn,
        "probe": probe,
        "cache": {
            "hasData": data is not None,
            "ageSeconds": round(time.time() - at, 1) if data is not None and at else None,
            "stale": bool(data.get("stale")) if isinstance(data, dict) else None,
            "reachable": bool(data.get("reachable")) if isinstance(data, dict) else None,
            "healthEndpoint": data.get("healthEndpoint") if isinstance(data, dict) else None,
            "refreshing": refreshing,
            "generation": generation,
            "errors": (data.get("errors") or [])[:10] if isinstance(data, dict) else [],
        },
        "scan": scan,
        "log": log_info,
        "config": {"path": conn.get("configPath"), "writable": conn.get("configWritable")},
    }


@router.get("/config")
def get_config():
    """Connection settings for the Options panel (CannaAI address + its source)."""
    return {"success": True, "connection": _urls._connection_state()}


@router.post("/config", dependencies=[Depends(_guard.check_write)])
def set_config(payload: dict | None = Body(default=None)):
    """Save the CannaAI address into local_config.json and probe it.

    payload: {"cannaiUrl": "192.168.1.50:3000"} (empty string clears the saved
    value and falls back to the default). Never touches env overrides.
    """
    payload = payload if isinstance(payload, dict) else {}
    if "cannaiUrl" not in payload:
        return _errors.plugin_error("BAD_URL", "nothing to update — send cannaiUrl")
    url, err = _urls._normalize_cannai_url(str(payload.get("cannaiUrl") or ""))
    if err:
        return _errors.plugin_error("BAD_URL", err)
    with _core._config_write_lock:
        try:
            raw_cfg = _core._CONFIG_PATH.read_text() if _core._CONFIG_PATH.exists() else ""
        except OSError as exc:  # noqa: BLE001 - reported to the panel
            _core._log.warning("could not read local_config.json: %s", exc)
            return _errors.plugin_error("CONFIG_FILE", "could not read local_config.json")
        if raw_cfg.strip():
            try:
                cfg = json.loads(raw_cfg)
            except Exception:  # noqa: BLE001 - refuse rather than overwrite someone's settings
                return _errors.plugin_error(
                    "CONFIG_FILE",
                    "local_config.json is not valid JSON — repair or remove it before changing the address "
                    "(it was not overwritten)")
            if not isinstance(cfg, dict):
                return _errors.plugin_error(
                    "CONFIG_FILE",
                    "local_config.json is not a JSON object — repair or remove it (it was not overwritten)")
        else:
            cfg = {}
        for key in _urls._CANNAI_URL_KEYS:
            cfg.pop(key, None)
        if url:
            cfg["cannai_url"] = url
        tmp_path = None
        try:
            _core._CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
            # mkstemp: unique name (no two writers share a temp file) created 0600
            # BEFORE any bytes land, then an atomic replace.
            fd, tmp_path = tempfile.mkstemp(prefix=".local_config.", suffix=".tmp", dir=str(_core._CONFIG_PATH.parent))
            try:
                os.fchmod(fd, 0o600)
                os.write(fd, (json.dumps(cfg, indent=2) + "\n").encode("utf-8"))
            finally:
                os.close(fd)
            os.replace(tmp_path, _core._CONFIG_PATH)
            tmp_path = None
        except Exception as exc:  # noqa: BLE001 - reported to the panel
            _core._log.warning("could not write local_config.json: %s", exc)
            return _errors.plugin_error("CONFIG_FILE", "could not write local_config.json — the address was not changed")
        finally:
            if tmp_path:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
    _core._invalidate_cache()
    state = _urls._connection_state()
    probe = _urls._probe_cannai(state["cannaiUrl"]) if url else None
    _core._log.info("config saved url=%s source=%s probe=%s", state["cannaiUrl"], state["source"],
              {k: probe.get(k) for k in ("reachable", "verified", "authRequired", "status")} if probe else None)
    if state["envOverride"]:
        message = "Saved. Overridden by CANNAAI_URL in the environment."
    elif not probe:
        message = "Saved."
    elif probe.get("verified") and not probe.get("authRequired"):
        message = "Saved and reachable."
    elif probe.get("authRequired"):
        message = "Saved, but CannaAI rejected the credentials."
    elif probe.get("reachable"):
        message = "Saved, but that address does not look like CannaAI."
    else:
        message = "Saved, but nothing answered at that address."
    return {"success": True, "connection": state, "probe": probe, "message": message}

__all__ = [
    "diagnostics",
    "get_config",
    "ping",
    "set_config",
]
