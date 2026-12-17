"""Snapshot fetch + in-memory/disk cache refresh for GET /overview."""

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

from .core import *  # noqa: F401,F403
from .compact import *  # noqa: F401,F403
from . import compact as _compact
from . import core as _core
from . import errors as _errors

def _fetch_snapshot() -> dict:
    calls = {
        "health": "/api/health",
        "today": "/api/grow/today",
        "plants": "/api/plants?limit=50",
        "sensors": "/api/sensors/data/latest",
        "alerts": "/api/alerts",
        "controllers": "/api/sensors/ac-infinity",
        "costs": "/api/costs",
        "harvest": "/api/harvest",
    }
    errors: list[str] = []
    results: dict = {}
    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        futures = {name: pool.submit(_core._safe, lambda p=path: _core._get_json(p)) for name, path in calls.items()}
        for name, fut in futures.items():
            value, error = fut.result()
            results[name] = value
            if error:
                errors.append(f"{name}: {error}")
    health = results.get("health") if isinstance(results.get("health"), dict) else {}
    # Reachability must not hinge on /api/health alone: an older CannaAI build
    # without that route answers /api/plants, /api/grow/today, etc. happily, and
    # the pane used to call it unreachable just because health 404'd.
    health_ok = results.get("health") is not None
    data_ok = any(results.get(name) is not None for name in ("today", "plants", "sensors", "alerts"))
    reachable = health_ok or data_ok
    providers = health.get("providers") if isinstance(health.get("providers"), dict) else {}
    memory = health.get("memory") if isinstance(health.get("memory"), dict) else {}
    cache = health.get("analyzeCache") if isinstance(health.get("analyzeCache"), dict) else {}
    today = _compact._compact_today(results.get("today"))
    today_raw = results.get("today") if isinstance(results.get("today"), dict) else {}
    today_plants = ((today_raw.get("data") or {}).get("plants") if isinstance(today_raw.get("data"), dict) else None) or []
    plants = [_compact._compact_plant(p) for p in today_plants if isinstance(p, dict)] if today_plants else _compact._compact_plants(results.get("plants"))
    codes = sorted({_errors.classify_text(e) for e in errors}) if errors else []
    return {
        "success": True,
        "url": _core._cannai_url(),
        "webUrl": _core._cannai_web_url(),
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "reachable": reachable,
        "healthEndpoint": health_ok,
        "stale": False,
        "errors": errors,
        "errorCodes": codes,
        "errorHints": _errors.hints_for(codes),
        "health": {
            "status": health.get("status"),
            "environment": health.get("environment"),
            "version": health.get("version"),
            "uptimeSeconds": health.get("uptime"),
            "providers": {
                "primary": providers.get("primary"),
                "available": providers.get("available") or [],
                "visionModel": providers.get("visionModel") or None,
                "visionModelSource": providers.get("visionModelSource") or None,
            },
            "memory": {
                "rssMB": memory.get("rssMB"),
                "heapUsedMB": memory.get("heapUsedMB"),
            },
            "analyzeCache": {
                "enabled": cache.get("enabled"),
                "entries": cache.get("entries"),
                "hitRate": cache.get("hitRate"),
            },
        },
        "today": today,
        "plants": plants,
        "sensors": _compact._compact_sensors(results.get("sensors")),
        "alerts": _compact._compact_alerts(results.get("alerts")),
        "controllers": _compact._compact_controllers(results.get("controllers")),
        "finances": _compact._compact_finances(results.get("costs"), results.get("harvest")),
    }


def _attach_health_deltas(data: dict, previous: dict | None) -> dict:
    """Compare each plant's health score with the previous snapshot's score.

    `plant.healthDelta` is the change since the last refresh that had a score
    (negative = worse), `healthDeltaFrom` the timestamp it was taken from.
    Nothing is invented: without a previous numeric score no delta is added.
    """
    plants = data.get("plants")
    if not isinstance(plants, list):
        return data
    prior = {}
    if isinstance(previous, dict) and isinstance(previous.get("plants"), list):
        for p in previous["plants"]:
            if isinstance(p, dict) and p.get("id") and isinstance(p.get("healthScore"), (int, float)):
                prior[p["id"]] = p["healthScore"]
    when = previous.get("fetchedAt") if isinstance(previous, dict) else None
    changed = False
    for plant in plants:
        if not isinstance(plant, dict):
            continue
        score, was = plant.get("healthScore"), prior.get(plant.get("id"))
        if isinstance(score, (int, float)) and isinstance(was, (int, float)):
            plant["healthDelta"] = round(score - was, 1)
            if when:
                plant["healthDeltaFrom"] = when
            changed = True
    if changed:
        data["healthDeltaAt"] = datetime.now(timezone.utc).isoformat()
    return data


def _refresh_worker() -> None:
    with _core._lock:
        generation = int(_core._cache.get("generation") or 0)
    try:
        data = _fetch_snapshot()
        has_payload = bool(data.get("today") or data.get("plants") or data.get("alerts") or data.get("sensors"))
        if not data.get("reachable") and not has_payload:
            # Total outage: raise so the fallback below serves the last good
            # snapshot from disk with stale=true instead of an empty shell.
            outage = RuntimeError("; ".join(data.get("errors") or ["CannaAI unreachable"])[:160])
            # Carry the real per-call codes through the raise: classifying the
            # RuntimeError afterwards would collapse an AUTH or HTTP error into
            # CANNAAI_UNREACHABLE.
            outage.codes = tuple(sorted({_errors.classify_text(e) for e in (data.get("errors") or [])})
                               or {"CANNAAI_UNREACHABLE"})
            raise outage
        with _core._lock:
            if int(_core._cache.get("generation") or 0) != generation:
                return  # invalidated mid-flight: this snapshot predates the change
            previous_snapshot = _core._cache.get("data")
            _core._cache["data"] = data
            _core._cache["at"] = time.time()
            _core._cache["failAt"] = 0.0
            _core._cache["failBackoff"] = 0.0
        # Deltas are computed against the snapshot we just replaced (or, after a
        # restart, the one on disk) so 'health 85 (-4)' has a real baseline.
        if not isinstance(previous_snapshot, dict):
            previous_snapshot = _core._load_disk_cache()
        _attach_health_deltas(data, previous_snapshot)
        _core._save_disk_cache(data)
        if data.get("reachable"):
            _core._log.info("refresh ok url=%s plants=%d alerts=%d health=%s", _core._cannai_url(),
                      len(data.get("plants") or []), len(data.get("alerts") or []),
                      data.get("healthEndpoint"))
        else:
            _core._log.warning("refresh unreachable url=%s errors=%s", _core._cannai_url(),
                         "; ".join(data.get("errors") or [])[:300])
    except Exception as exc:  # noqa: BLE001
        with _core._lock:
            previous = _core._cache.get("data")
        if not isinstance(previous, dict):
            previous = _core._load_disk_cache() or {}
        codes = list(getattr(exc, "codes", None) or [_errors.classify_exception(exc)])
        fallback = {
            **previous,
            "success": True,
            "reachable": False,
            "stale": True,
            "staleReason": str(exc)[:160],
            "errors": [f"snapshot: {str(exc)[:160]}"],
            "errorCodes": codes,
            "errorHints": _errors.hints_for(codes),
            "fetchedAt": previous.get("fetchedAt") or datetime.now(timezone.utc).isoformat(),
        }
        _core._log.warning("refresh failed url=%s error=%s", _core._cannai_url(), str(exc)[:300])
        with _core._lock:
            previous_backoff = float(_core._cache.get("failBackoff") or 0.0)
            _core._cache["failAt"] = time.time()
            _core._cache["failBackoff"] = min(60.0, (previous_backoff * 2) if previous_backoff else _core._CACHE_TTL_S)
        with _core._lock:
            if int(_core._cache.get("generation") or 0) == generation and _core._cache.get("data") is None:
                _core._cache["data"] = fallback
                _core._cache["at"] = time.time()
    finally:
        with _core._lock:
            _core._cache["refreshing"] = False


def _start_refresh() -> bool:
    """Start a background refresh unless one is running or the last one just failed.

    A failed refresh clears `refreshing` in milliseconds (a refused connection
    fails fast), so without this the pane's 1.5 s event tick plus every open tab
    turned a dead CannaAI into a ~6-10x request storm. Backoff doubles from the
    cache TTL to 60 s and resets on the first successful refresh.
    """
    with _core._lock:
        if _core._cache["refreshing"]:
            return False
        backoff = float(_core._cache.get("failBackoff") or 0.0)
        failed_at = float(_core._cache.get("failAt") or 0.0)
        if backoff and failed_at and (time.time() - failed_at) < backoff:
            return False
        _core._cache["refreshing"] = True
    threading.Thread(target=_refresh_worker, daemon=True, name="cannaai-overview-refresh").start()
    return True


# ------------------------------------------------------------------- routes

__all__ = [
    "_fetch_snapshot",
    "_refresh_worker",
    "_start_refresh",
]
