"""CannaAI System — desktop sidebar backend routes.

Mounted at /api/plugins/cannaai-system/. Snapshot proxy + small action surface
for the CannaAI grow backend (configured in ../local_config.json or CANNAAI_URL).

Design: the read route always answers from an in-memory cache and refreshes in a
daemon thread, so a slow or unreachable CannaAI never times out the desktop
pane. The last good snapshot is also persisted to disk and served with
`stale: true` when CannaAI is unreachable. Every failure is reported in
`errors` instead of raising 500.
"""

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

from fastapi import APIRouter, Body

router = APIRouter()

_CONFIG_PATH = Path(__file__).resolve().parent.parent / "local_config.json"
_CACHE_TTL_S = 10.0
_HTTP_TIMEOUT_S = 7.0
_DISK_CACHE_PATH = Path.home() / ".hermes" / "cache" / "cannaai-system-last-snapshot.json"

_lock = threading.Lock()
_cache: dict = {"data": None, "at": 0.0, "refreshing": False, "generation": 0, "syncing": False}
_config_write_lock = threading.Lock()

_REVENUE_CATEGORIES = {"revenue", "sale", "sales", "income"}

# --------------------------------------------------------------- logging
# A small rotating debug log next to the snapshot cache. Diagnostics questions
# ("why isn't it updating?") should be answerable from this file, not from a
# capture of the plugin host's stdout.
_LOG_PATH = Path.home() / ".hermes" / "cache" / "cannaai-system-plugin.log"
_LOG_MAX_BYTES = 512 * 1024
_LOG_BACKUPS = 2


def _setup_logging():
    import logging
    from logging.handlers import RotatingFileHandler

    logger = logging.getLogger("hermes.cannaai_system")
    if getattr(logger, "_cannaai_configured", False):
        return logger
    logger.setLevel(logging.INFO)
    logger.propagate = False
    handler = None
    try:
        _LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        handler = RotatingFileHandler(str(_LOG_PATH), maxBytes=_LOG_MAX_BYTES, backupCount=_LOG_BACKUPS)
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    except Exception:  # noqa: BLE001 - a read-only home must not break the plugin
        handler = logging.NullHandler()
    logger.addHandler(handler)
    logger._cannaai_configured = True  # type: ignore[attr-defined]
    return logger


_log = _setup_logging()


def _config() -> dict:
    try:
        cfg = json.loads(_CONFIG_PATH.read_text())
        return cfg if isinstance(cfg, dict) else {}
    except Exception:
        return {}


def _cannai_url() -> str:
    env = (os.environ.get("CANNAAI_URL") or os.environ.get("CANNAI_URL") or "").strip()
    if env:
        return env.rstrip("/")
    cfg = _config()
    for key in ("cannai_url", "cannaai_url", "url"):
        value = str(cfg.get(key) or "").strip()
        if value:
            return value.rstrip("/")
    return "http://127.0.0.1:3000"


def _cannai_web_url() -> str:
    env = (os.environ.get("CANNAAI_WEB_URL") or "").strip()
    if env:
        return env.rstrip("/")
    cfg = _config()
    for key in ("cannai_web_url", "cannaai_web_url", "web_url"):
        value = str(cfg.get(key) or "").strip()
        if value:
            return value.rstrip("/")
    base = _cannai_url()
    if base.endswith(":3000"):
        return base[:-5] + ":5174"
    return base


def _auth_headers(url: str = "") -> dict:
    """Bearer headers for CannaAI, only over a channel that can carry them.

    The token goes out for https anywhere, and for plain http only to this
    machine — never in clear text across a LAN/Tailscale hop to a configured
    http:// address."""
    token = (os.environ.get("CANNAAI_API_TOKEN") or "").strip()
    if not token:
        return {}
    target = url or _cannai_url()
    try:
        parts = urllib.parse.urlsplit(target)
        scheme, host = parts.scheme, (parts.hostname or "").lower()
    except Exception:  # noqa: BLE001 - an unparsable URL gets no credentials
        return {}
    if scheme == "https" or host in ("localhost", "127.0.0.1", "::1"):
        return {"Authorization": f"Bearer {token}", "X-CannaAI-API-Token": token}
    return {}


def _get_json(path: str, timeout: float = _HTTP_TIMEOUT_S):
    url = _cannai_url() + path
    req = urllib.request.Request(url, headers={"Accept": "application/json", **_auth_headers(url)})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def _send_json(method: str, path: str, body: dict | None = None, timeout: float = _HTTP_TIMEOUT_S):
    url = _cannai_url() + path
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Accept": "application/json", **_auth_headers(url)}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", "replace")
        try:
            return json.loads(raw) if raw.strip() else {}
        except Exception:
            return {"raw": raw}


def _safe(fetch):
    try:
        return fetch(), None
    except urllib.error.HTTPError as exc:
        return None, f"HTTP {exc.code}"
    except Exception as exc:  # noqa: BLE001 — surfaced in the payload
        reason = getattr(exc, "reason", None) or str(exc)
        return None, str(reason)[:160]


def _invalidate_cache() -> None:
    with _lock:
        _cache["data"] = None
        _cache["at"] = 0.0
        # Bump the generation so an in-flight refresh that started BEFORE the
        # mutation cannot commit its pre-mutation snapshot as fresh.
        _cache["generation"] = int(_cache.get("generation") or 0) + 1


def _save_disk_cache(data: dict) -> None:
    try:
        _DISK_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        _DISK_CACHE_PATH.write_text(json.dumps(data, default=str))
    except Exception:
        pass


def _load_disk_cache() -> dict | None:
    try:
        raw = json.loads(_DISK_CACHE_PATH.read_text())
        return raw if isinstance(raw, dict) else None
    except Exception:
        return None


# ------------------------------------------------------------------ compaction

def _image_url(url) -> str:
    value = str(url or "")
    if not value:
        return ""
    if value.startswith("http://") or value.startswith("https://") or value.startswith("data:"):
        return value
    return _cannai_url() + (value if value.startswith("/") else "/" + value)


def _compact_image(image) -> dict:
    if not isinstance(image, dict):
        return {}
    return {
        "id": image.get("id"),
        "url": _image_url(image.get("url")),
        "capturedAt": image.get("capturedAt") or image.get("uploadedAt"),
        "description": (image.get("description") or "")[:240] or None,
        "isPrimary": bool(image.get("isPrimary")),
    }


def _compact_images(images) -> list:
    if not isinstance(images, list):
        return []
    out = [_compact_image(i) for i in images if isinstance(i, dict)]
    out.sort(key=lambda i: (not i.get("isPrimary"), str(i.get("capturedAt") or "")), reverse=False)
    return out[:6]


def _compact_plant(p) -> dict:
    if not isinstance(p, dict):
        return {}
    health = p.get("health") if isinstance(p.get("health"), dict) else {}
    strain = p.get("strain") if isinstance(p.get("strain"), dict) else {}
    room = p.get("room") if isinstance(p.get("room"), dict) else {}
    loc = p.get("location") if isinstance(p.get("location"), dict) else {}
    return {
        "id": p.get("id"),
        "name": p.get("name") or "Unnamed",
        "stage": p.get("stage") or None,
        "active": p.get("isActive", True),
        "strain": strain.get("name") or None,
        "room": room.get("name") or loc.get("name") or None,
        "plantedDate": p.get("plantedDate"),
        "age": p.get("age"),
        "healthScore": health.get("score"),
        "healthStatus": health.get("status") or None,
        "notes": (p.get("notes") or "")[:240],
        "images": _compact_images(p.get("images")),
    }


def _compact_plants(raw) -> list:
    plants = ((raw or {}).get("data") or {}).get("plants") if isinstance(raw, dict) else None
    if not isinstance(plants, list):
        return []
    return [_compact_plant(p) for p in plants if isinstance(p, dict)]


def _compact_alerts(raw) -> list:
    alerts = raw.get("data") if isinstance(raw, dict) else None
    if isinstance(alerts, dict):
        alerts = alerts.get("alerts") or alerts.get("data") or []
    if not isinstance(alerts, list):
        return []
    out = []
    for a in alerts:
        if not isinstance(a, dict):
            continue
        out.append({
            "id": a.get("id"),
            "type": a.get("type"),
            "sensorId": a.get("sensorId"),
            "severity": a.get("severity") or "info",
            "message": a.get("message") or "",
            "acknowledged": bool(a.get("acknowledged")),
            "createdAt": a.get("createdAt"),
            "updatedAt": a.get("updatedAt"),
        })
    out.sort(key=lambda a: a["acknowledged"])
    return out[:50]


def _compact_sensors(raw) -> list:
    data = (raw or {}).get("data") if isinstance(raw, dict) else None
    sensors = list(data.values()) if isinstance(data, dict) else (data if isinstance(data, list) else [])
    out = []
    for s in sensors:
        if not isinstance(s, dict):
            continue
        reading = s.get("reading")
        if isinstance(reading, dict):
            reading = None
        out.append({
            "id": s.get("sensorId") or s.get("id"),
            "name": s.get("name") or s.get("sensorId") or "Sensor",
            "temperature": s.get("temperature"),
            "humidity": s.get("humidity"),
            "vpd": s.get("vpd"),
            "reading": reading,
            "lastUpdated": s.get("lastUpdated") or s.get("updatedAt"),
        })
    return out


def _num(value):
    return value if isinstance(value, (int, float)) and math.isfinite(value) else None


def _downsample(points: list, limit: int = 60) -> list:
    if len(points) <= limit:
        return points
    step = math.ceil(len(points) / limit)
    sampled = points[::step]
    if sampled and sampled[-1] is not points[-1]:
        sampled.append(points[-1])
    return sampled


def _compact_today(raw) -> dict:
    data = (raw or {}).get("data") if isinstance(raw, dict) else None
    if not isinstance(data, dict):
        return {}
    rooms = []
    for r in data.get("rooms") or []:
        if isinstance(r, dict):
            rooms.append({
                "id": r.get("id"),
                "name": r.get("name") or "Room",
                "temp": r.get("temp"),
                "humidity": r.get("humidity"),
                "active": bool(r.get("active")),
            })
    tasks = []
    for t in data.get("tasks") or []:
        if isinstance(t, dict):
            tasks.append({
                "id": t.get("id"),
                "title": t.get("title") or "Task",
                "description": (t.get("description") or "")[:240] or None,
                "type": t.get("type"),
                "priority": t.get("priority"),
                "status": t.get("status") or "pending",
                "plantId": t.get("plantId"),
                "scheduledAt": t.get("scheduledAt"),
                "createdAt": t.get("createdAt"),
            })
    climate_raw = data.get("climate") if isinstance(data.get("climate"), dict) else None
    climate = None
    if climate_raw:
        ports = []
        for port in climate_raw.get("ports") or []:
            if isinstance(port, dict):
                ports.append({
                    "port": port.get("port"),
                    "name": port.get("name") or f"Port {port.get('port')}",
                    "speed": port.get("speed"),
                    "mode": port.get("mode"),
                    "on": bool(port.get("on")),
                })
        climate = {
            "sensorId": climate_raw.get("sensorId"),
            "sensorName": climate_raw.get("sensorName") or "Grow sensor",
            "timestamp": climate_raw.get("timestamp"),
            "temperature": climate_raw.get("temperature"),
            "humidity": climate_raw.get("humidity"),
            "vpd": climate_raw.get("vpd"),
            "vpdDevice": climate_raw.get("vpdDevice"),
            "vpdCalculated": climate_raw.get("vpdCalculated"),
            "source": climate_raw.get("source"),
            "ports": ports,
        }

    history = data.get("last24Hours") if isinstance(data.get("last24Hours"), dict) else {}
    raw_points = history.get("points") if isinstance(history.get("points"), list) else []
    points = []
    for p in raw_points:
        if isinstance(p, dict):
            points.append({
                "timestamp": p.get("timestamp"),
                "temperature": _num(p.get("temperature")),
                "humidity": _num(p.get("humidity")),
                "vpd": _num(p.get("vpd")),
            })
    stats = {}
    for key in ("temperature", "humidity", "vpd"):
        s = history.get(key) if isinstance(history.get(key), dict) else {}
        stats[key] = {
            "min": _num(s.get("min")),
            "max": _num(s.get("max")),
            "average": _num(s.get("average")),
            "count": s.get("count") if isinstance(s.get("count"), int) else None,
        }

    plant_names = {p.get("id"): p.get("name") for p in data.get("plants") or [] if isinstance(p, dict)}
    analyses = []
    for a in data.get("analyses") or []:
        if not isinstance(a, dict):
            continue
        result = a.get("result")
        if isinstance(result, str):
            try:
                result = json.loads(result)
            except Exception:
                result = {}
        result = result if isinstance(result, dict) else {}
        analyses.append({
            "id": a.get("id"),
            "plantId": a.get("plantId"),
            "plantName": a.get("plantName") or plant_names.get(a.get("plantId")),
            "provider": a.get("provider"),
            "createdAt": a.get("createdAt"),
            "diagnosis": (result.get("diagnosis") or "")[:200] or None,
            "summary": (result.get("summary") or "")[:320] or None,
            "healthScore": _num(result.get("healthScore")),
            "severity": result.get("severity"),
            "urgency": result.get("urgency"),
        })

    actions = []
    for act in data.get("actions") or []:
        if isinstance(act, dict):
            actions.append({
                "id": act.get("id"),
                "plantId": act.get("plantId"),
                "plantName": plant_names.get(act.get("plantId")),
                "type": act.get("type") or "observation",
                "description": (act.get("description") or "")[:300],
                "status": act.get("status"),
                "createdAt": act.get("createdAt"),
            })
        if len(actions) >= 10:
            break

    latest = data.get("latestPhoto") if isinstance(data.get("latestPhoto"), dict) else None
    latest_photo = None
    if latest and isinstance(latest.get("image"), dict):
        img = _compact_image(latest.get("image"))
        if img.get("url"):
            latest_photo = {
                "plantId": latest.get("plantId"),
                "plantName": latest.get("plantName") or "Plant",
                "image": img,
            }

    return {
        "generatedAt": data.get("generatedAt"),
        "rooms": rooms,
        "taskCount": len(tasks),
        "tasksDue": sum(1 for t in tasks if t.get("status") not in ("completed", "cancelled")),
        "tasks": tasks,
        "climate": climate,
        "last24Hours": {"stats": stats, "points": _downsample(points)},
        "analyses": analyses,
        "actions": actions,
        "latestPhoto": latest_photo,
        "targets": data.get("targets") if isinstance(data.get("targets"), dict) else {},
    }


def _compact_controllers(raw) -> list:
    controllers = raw.get("controllers") if isinstance(raw, dict) else None
    if not isinstance(controllers, list):
        return []
    out = []
    for c in controllers:
        if not isinstance(c, dict):
            continue
        devices = []
        for d in c.get("devices") or []:
            if isinstance(d, dict):
                current_on = bool(d.get("currentOn"))
                mode = d.get("mode")
                # AC Infinity controllers under program/AI control report
                # mode "OFF"/loadState 0 even while a port is driving; the
                # speed-derived currentOn is the truthful signal. Don't
                # forward an "OFF" label that contradicts an active port.
                if current_on and isinstance(mode, str) and mode.strip().upper() == "OFF":
                    mode = None
                devices.append({
                    "port": d.get("port"),
                    "name": d.get("name") or f"Port {d.get('port')}",
                    "mode": mode,
                    "currentOn": current_on,
                    "currentSpeed": d.get("currentSpeed"),
                    "dutyPct": d.get("dutyPct"),
                    "avgSpeed": d.get("avgSpeed"),
                })
        out.append({
            "sensorId": c.get("sensorId"),
            "name": c.get("name") or "Controller",
            "lastValue": c.get("lastValue"),
            "lastUpdated": c.get("lastUpdated"),
            "devices": devices,
        })
    return out


def _compact_finances(costs_raw, harvest_raw) -> dict:
    records = []
    if isinstance(costs_raw, dict):
        data = costs_raw.get("data")
        if isinstance(data, dict):
            records = data.get("costRecords") or []
        elif isinstance(data, list):
            records = data
    clean = []
    revenue = 0.0
    expenses = 0.0
    weekly_spend = 0.0
    by_category: dict[str, float] = {}
    now = datetime.now(timezone.utc)
    week_ago = now - timedelta(days=7)
    for r in records:
        if not isinstance(r, dict):
            continue
        amount = _num(r.get("amount"))
        if amount is None:
            continue
        category = str(r.get("category") or "other")
        occurred = r.get("occurredAt") or r.get("createdAt")
        clean.append({
            "id": r.get("id"),
            "category": category,
            "amount": round(amount, 2),
            "occurredAt": occurred,
            "note": (r.get("note") or "")[:200] or None,
        })
        if category.lower() in _REVENUE_CATEGORIES:
            revenue += amount
        else:
            expenses += amount
            by_category[category] = round(by_category.get(category, 0.0) + amount, 2)
            if occurred:
                try:
                    dt = datetime.fromisoformat(str(occurred).replace("Z", "+00:00"))
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)
                    if dt >= week_ago:
                        weekly_spend += amount
                except Exception:
                    pass
    clean.sort(key=lambda r: str(r.get("occurredAt") or ""), reverse=True)

    harvests = []
    if isinstance(harvest_raw, dict):
        data = harvest_raw.get("data")
        if isinstance(data, dict):
            harvests = data.get("harvests") or []
        elif isinstance(data, list):
            harvests = data
    dry_grams = 0.0
    wet_grams = 0.0
    harvest_count = 0
    for h in harvests:
        if not isinstance(h, dict):
            continue
        harvest_count += 1
        d = _num(h.get("dryWeightGrams"))
        w = _num(h.get("wetWeightGrams"))
        if d is not None:
            dry_grams += d
        if w is not None:
            wet_grams += w
    net = revenue - expenses
    margin = round((net / revenue) * 100, 2) if revenue > 0 else None
    cost_per_gram = round(expenses / dry_grams, 2) if dry_grams > 0 else None
    return {
        "recordCount": len(clean),
        "totals": {
            "revenue": round(revenue, 2),
            "expenses": round(expenses, 2),
            "net": round(net, 2),
            "marginPct": margin,
            "weeklySpend": round(weekly_spend, 2),
        },
        "byCategory": dict(sorted(by_category.items(), key=lambda kv: abs(kv[1]), reverse=True)[:8]),
        "recent": clean[:10],
        "harvest": {
            "count": harvest_count,
            "dryGrams": round(dry_grams, 1),
            "wetGrams": round(wet_grams, 1),
            "costPerGram": cost_per_gram,
        },
    }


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
        futures = {name: pool.submit(_safe, lambda p=path: _get_json(p)) for name, path in calls.items()}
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
    today = _compact_today(results.get("today"))
    today_raw = results.get("today") if isinstance(results.get("today"), dict) else {}
    today_plants = ((today_raw.get("data") or {}).get("plants") if isinstance(today_raw.get("data"), dict) else None) or []
    plants = [_compact_plant(p) for p in today_plants if isinstance(p, dict)] if today_plants else _compact_plants(results.get("plants"))
    return {
        "success": True,
        "url": _cannai_url(),
        "webUrl": _cannai_web_url(),
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "reachable": reachable,
        "healthEndpoint": health_ok,
        "stale": False,
        "errors": errors,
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
        "sensors": _compact_sensors(results.get("sensors")),
        "alerts": _compact_alerts(results.get("alerts")),
        "controllers": _compact_controllers(results.get("controllers")),
        "finances": _compact_finances(results.get("costs"), results.get("harvest")),
    }


def _refresh_worker() -> None:
    with _lock:
        generation = int(_cache.get("generation") or 0)
    try:
        data = _fetch_snapshot()
        has_payload = bool(data.get("today") or data.get("plants") or data.get("alerts") or data.get("sensors"))
        if not data.get("reachable") and not has_payload:
            # Total outage: raise so the fallback below serves the last good
            # snapshot from disk with stale=true instead of an empty shell.
            raise RuntimeError("; ".join(data.get("errors") or ["CannaAI unreachable"])[:160])
        with _lock:
            if int(_cache.get("generation") or 0) != generation:
                return  # invalidated mid-flight: this snapshot predates the change
            _cache["data"] = data
            _cache["at"] = time.time()
        _save_disk_cache(data)
        if data.get("reachable"):
            _log.info("refresh ok url=%s plants=%d alerts=%d health=%s", _cannai_url(),
                      len(data.get("plants") or []), len(data.get("alerts") or []),
                      data.get("healthEndpoint"))
        else:
            _log.warning("refresh unreachable url=%s errors=%s", _cannai_url(),
                         "; ".join(data.get("errors") or [])[:300])
    except Exception as exc:  # noqa: BLE001
        with _lock:
            previous = _cache.get("data")
        if not isinstance(previous, dict):
            previous = _load_disk_cache() or {}
        fallback = {
            **previous,
            "success": True,
            "reachable": False,
            "stale": True,
            "staleReason": str(exc)[:160],
            "errors": [f"snapshot: {str(exc)[:160]}"],
            "fetchedAt": previous.get("fetchedAt") or datetime.now(timezone.utc).isoformat(),
        }
        _log.warning("refresh failed url=%s error=%s", _cannai_url(), str(exc)[:300])
        with _lock:
            if int(_cache.get("generation") or 0) == generation and _cache.get("data") is None:
                _cache["data"] = fallback
                _cache["at"] = time.time()
    finally:
        with _lock:
            _cache["refreshing"] = False


def _start_refresh() -> bool:
    with _lock:
        if _cache["refreshing"]:
            return False
        _cache["refreshing"] = True
    threading.Thread(target=_refresh_worker, daemon=True, name="cannaai-overview-refresh").start()
    return True


# ------------------------------------------------------------------- routes

@router.get("/ping")
def ping():
    return {"success": True, "service": "cannaai-system", "url": _cannai_url()}


@router.get("/diagnostics")
def diagnostics():
    """One-glance state for "why isn't it updating?" — no secrets, no writes."""
    import platform
    import sys

    _load_scan_state_from_disk()
    conn = _connection_state()
    with _lock:
        data = _cache["data"]
        at = _cache["at"]
        generation = int(_cache.get("generation") or 0)
        refreshing = bool(_cache.get("refreshing"))
    scan = _scan_public(dict(_scan_state)) if "_scan_public" in globals() else dict(_scan_state)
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
        probe = _probe_cannai(conn["cannaiUrl"], timeout=2.0)
    except Exception as exc:  # noqa: BLE001
        probe = {"error": f"probe failed: {type(exc).__name__}: {exc}"}
    log_info = {"path": str(_LOG_PATH), "bytes": _LOG_PATH.stat().st_size if _LOG_PATH.exists() else 0,
                "maxBytes": _LOG_MAX_BYTES, "backups": _LOG_BACKUPS}
    try:
        version = None
        yaml_path = Path(__file__).resolve().parent.parent / "plugin.yaml"
        for line in yaml_path.read_text().splitlines():
            if line.startswith("version:"):
                version = line.split(":", 1)[1].strip()
                break
    except Exception:  # noqa: BLE001
        version = None
    return {
        "success": True,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "plugin": {"version": version, "root": str(Path(__file__).resolve().parent.parent)},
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


_CANNAI_URL_KEYS = ("cannai_url", "cannaai_url", "url")


def _env_cannai_url() -> str:
    """The CANNAAI_URL env override, when set (it wins over the saved config)."""
    return (os.environ.get("CANNAAI_URL") or os.environ.get("CANNAI_URL") or "").strip()


def _normalize_cannai_url(raw: str) -> tuple[str | None, str | None]:
    """Normalise a user-typed CannaAI address; returns (url, error).

    Accepts bare ``host:port`` (the common LAN form) and adds ``http://``.
    Only http/https with a host, no query/fragment — this value becomes the
    base of every request the plugin makes, so nothing exotic is allowed.
    """
    text = (raw or "").strip()
    if not text:
        return "", None
    if len(text) > 300:
        return None, "URL is too long"
    if any(ch.isspace() or ord(ch) < 32 for ch in text):
        return None, "URL must not contain spaces or control characters"
    if "@" in text.split("://", 1)[-1].split("/", 1)[0]:
        return None, "URL must not embed a username or password — put credentials in CANNAAI_API_TOKEN"
    if "://" not in text:
        text = "http://" + text
    try:
        parsed = urllib.parse.urlsplit(text)
        port = parsed.port  # raises ValueError on a non-numeric / out-of-range port
    except ValueError:
        return None, "URL is malformed (check the brackets and the port number)"
    if parsed.scheme not in ("http", "https"):
        return None, "URL must start with http:// or https://"
    if not parsed.hostname:
        return None, "URL has no host (try 192.168.1.50:3000)"
    if port is not None and not (0 < port < 65536):
        return None, "Port must be between 1 and 65535"
    if parsed.query or parsed.fragment:
        return None, "URL must not include a query string or fragment"
    path = parsed.path.rstrip("/")
    host = parsed.hostname
    if ":" in host and not host.startswith("["):
        host = "[" + host + "]"  # IPv6 literal
    netloc = host + (f":{port}" if port else "")
    return f"{parsed.scheme}://{netloc}{path}", None


def _connection_state() -> dict:
    """Where the CannaAI address comes from right now (env > config > default)."""
    env_url = _env_cannai_url()
    cfg = _config()
    saved = ""
    for key in _CANNAI_URL_KEYS:
        value = str(cfg.get(key) or "").strip()
        if value:
            saved = value.rstrip("/")
            break
    source = "env" if env_url else ("config" if saved else "default")
    return {
        "cannaiUrl": _cannai_url(),
        "savedUrl": saved,
        "envOverride": bool(env_url),
        "source": source,
        "defaultUrl": "http://127.0.0.1:3000",
        "configPath": str(_CONFIG_PATH),
        "configWritable": os.access(_CONFIG_PATH.parent, os.W_OK),
    }


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse redirects for the probe: a redirect would forward the configured
    API token headers to whatever host answered (urllib re-sends them)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


def _probe_cannai(base_url: str, timeout: float = 4.0) -> dict:
    """Probe ``base_url`` for CannaAI — answers, never raises.

    Distinguishes three things the UI must not conflate: nothing answered
    (reachable False), something answered but not as CannaAI / not authorised
    (reachable True, verified False, with authRequired / note), and a verified
    CannaAI (2xx on /api/health, or a 404 health on an older build followed by
    a 2xx/401 on a known CannaAI route)."""
    probe_url = base_url.rstrip("/") + "/api/health"
    req = urllib.request.Request(probe_url, headers={"Accept": "application/json", **_auth_headers(probe_url)})
    opener = urllib.request.build_opener(_NoRedirect())
    try:
        with opener.open(req, timeout=timeout) as resp:
            payload = None
            try:
                payload = json.loads(resp.read().decode("utf-8", "replace"))
            except Exception:  # noqa: BLE001 - a non-JSON 200 still means reachable
                payload = None
            return {"reachable": True, "verified": True, "status": resp.status, "url": probe_url,
                    "authRequired": False,
                    "service": (payload or {}).get("service") if isinstance(payload, dict) else None}
    except urllib.error.HTTPError as exc:
        code = exc.code
        if 300 <= code < 400:
            return {"reachable": True, "verified": False, "status": code, "url": probe_url, "authRequired": False,
                    "error": "That address redirects (HTTP %d) — enter the final URL instead." % code}
        if code in (401, 403):
            return {"reachable": True, "verified": True, "status": code, "url": probe_url,
                    "authRequired": True,
                    "error": "CannaAI answered but rejected the credentials (HTTP %d) — set CANNAAI_API_TOKEN." % code}
        if code == 404:
            # An older CannaAI has no /api/health; any known route answering proves it.
            fallback_url = base_url.rstrip("/") + "/api/plants"
            fb = urllib.request.Request(fallback_url, headers={"Accept": "application/json", **_auth_headers(fallback_url)})
            try:
                with opener.open(fb, timeout=timeout) as resp2:
                    return {"reachable": True, "verified": True, "status": resp2.status, "url": fallback_url,
                            "authRequired": False, "note": "CannaAI build without /api/health; /api/plants answered"}
            except urllib.error.HTTPError as exc2:
                if exc2.code in (401, 403):
                    return {"reachable": True, "verified": True, "status": exc2.code, "url": fallback_url,
                            "authRequired": True,
                            "error": "CannaAI answered but rejected the credentials (HTTP %d) — set CANNAAI_API_TOKEN." % exc2.code}
                return {"reachable": True, "verified": False, "status": code, "url": probe_url, "authRequired": False,
                        "error": "Something answered at this address, but it does not look like CannaAI (%s → HTTP %d / %d)." % (probe_url, code, exc2.code)}
            except Exception:  # noqa: BLE001
                return {"reachable": True, "verified": False, "status": code, "url": probe_url, "authRequired": False,
                        "error": "Something answered at this address, but it does not look like CannaAI (HTTP 404 on %s)." % probe_url}
        return {"reachable": code < 500, "verified": False, "status": code, "url": probe_url,
                "authRequired": False, "error": f"HTTP {code} from {probe_url}"}
    except Exception as exc:  # noqa: BLE001 - surfaced in the payload
        reason = getattr(exc, "reason", None) or str(exc)
        return {"reachable": False, "verified": False, "status": None, "url": probe_url, "authRequired": False,
                "error": str(reason)[:160]}


@router.get("/config")
def get_config():
    """Connection settings for the Options panel (CannaAI address + its source)."""
    return {"success": True, "connection": _connection_state()}


@router.post("/config")
def set_config(payload: dict | None = Body(default=None)):
    """Save the CannaAI address into local_config.json and probe it.

    payload: {"cannaiUrl": "192.168.1.50:3000"} (empty string clears the saved
    value and falls back to the default). Never touches env overrides.
    """
    payload = payload if isinstance(payload, dict) else {}
    if "cannaiUrl" not in payload:
        return {"success": False, "error": "nothing to update — send cannaiUrl"}
    url, err = _normalize_cannai_url(str(payload.get("cannaiUrl") or ""))
    if err:
        return {"success": False, "error": err}
    with _config_write_lock:
        try:
            raw_cfg = _CONFIG_PATH.read_text() if _CONFIG_PATH.exists() else ""
        except OSError as exc:  # noqa: BLE001 - reported to the panel
            return {"success": False, "error": f"could not read local_config.json: {exc}"}
        if raw_cfg.strip():
            try:
                cfg = json.loads(raw_cfg)
            except Exception:  # noqa: BLE001 - refuse rather than overwrite someone's settings
                return {"success": False,
                        "error": "local_config.json is not valid JSON — repair or remove it before changing the address (it was not overwritten)"}
            if not isinstance(cfg, dict):
                return {"success": False, "error": "local_config.json is not a JSON object — repair or remove it (it was not overwritten)"}
        else:
            cfg = {}
        for key in _CANNAI_URL_KEYS:
            cfg.pop(key, None)
        if url:
            cfg["cannai_url"] = url
        tmp_path = None
        try:
            _CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
            # mkstemp: unique name (no two writers share a temp file) created 0600
            # BEFORE any bytes land, then an atomic replace.
            fd, tmp_path = tempfile.mkstemp(prefix=".local_config.", suffix=".tmp", dir=str(_CONFIG_PATH.parent))
            try:
                os.fchmod(fd, 0o600)
                os.write(fd, (json.dumps(cfg, indent=2) + "\n").encode("utf-8"))
            finally:
                os.close(fd)
            os.replace(tmp_path, _CONFIG_PATH)
            tmp_path = None
        except Exception as exc:  # noqa: BLE001 - reported to the panel
            return {"success": False, "error": f"could not write local_config.json: {exc}"}
        finally:
            if tmp_path:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
    _invalidate_cache()
    state = _connection_state()
    probe = _probe_cannai(state["cannaiUrl"]) if url else None
    _log.info("config saved url=%s source=%s probe=%s", state["cannaiUrl"], state["source"],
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


def _mutate_error(exc: Exception, fallback: str) -> dict:
    if isinstance(exc, urllib.error.HTTPError):
        detail = ""
        try:
            raw = exc.read().decode("utf-8", "replace")
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    detail = str(parsed.get("error") or parsed.get("message") or parsed.get("detail") or "")
                else:
                    detail = raw
            except Exception:
                detail = raw
        except Exception:
            detail = ""
        msg = f"HTTP {exc.code}" + (f": {detail.strip()[:160]}" if detail.strip() else "")
        return {"success": False, "error": msg}
    reason = getattr(exc, "reason", None) or str(exc)
    return {"success": False, "error": (str(reason)[:160] or fallback)}


@router.post("/alerts/clear")
def clear_alerts(payload: dict | None = Body(default=None)):
    """Clear alerts on the CannaAI backend.

    payload: {"scope": "all" | "open", "ids": ["..."]} (all optional; defaults to all).
    """
    payload = payload if isinstance(payload, dict) else {}
    scope = "open" if str(payload.get("scope") or "all").lower() == "open" else "all"
    ids = payload.get("ids")
    params = []
    if isinstance(ids, list) and ids:
        params.append("ids=" + urllib.parse.quote(",".join(str(i) for i in ids), safe=","))
    elif scope == "open":
        params.append("acknowledged=false")
    path = "/api/alerts" + ("?" + "&".join(params) if params else "")
    try:
        body = _send_json("DELETE", path)
        deleted = body.get("deleted", body.get("cleared", 0)) if isinstance(body, dict) else 0
        _invalidate_cache()
        return {"success": True, "deleted": deleted if isinstance(deleted, int) else 0, "scope": scope}
    except Exception as exc:  # noqa: BLE001
        return {**_mutate_error(exc, "clear failed"), "deleted": 0, "scope": scope}


@router.post("/alerts/{alert_id}/acknowledge")
def acknowledge_alert(alert_id: str, payload: dict | None = Body(default=None)):
    payload = payload if isinstance(payload, dict) else {}
    acknowledged = payload.get("acknowledged", True)
    if not isinstance(acknowledged, bool):
        acknowledged = True
    try:
        body = _send_json("PUT", "/api/alerts/" + urllib.parse.quote(alert_id, safe=""), {"acknowledged": acknowledged})
        _invalidate_cache()
        return {"success": True, "acknowledged": acknowledged, "alert": (body or {}).get("data") if isinstance(body, dict) else None}
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "acknowledge failed")


@router.delete("/alerts/{alert_id}")
def delete_alert(alert_id: str):
    try:
        _send_json("DELETE", "/api/alerts/" + urllib.parse.quote(alert_id, safe=""))
        _invalidate_cache()
        return {"success": True, "deleted": alert_id}
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "delete failed")


@router.post("/tasks")
def create_task(payload: dict | None = Body(default=None)):
    payload = payload if isinstance(payload, dict) else {}
    title = str(payload.get("title") or "").strip()
    if not title:
        return {"success": False, "error": "title is required"}
    body: dict = {"title": title[:200]}
    for field in ("description", "type", "priority", "plantId"):
        if payload.get(field):
            body[field] = str(payload.get(field))[:200]
    try:
        result = _send_json("POST", "/api/tasks", body)
        _invalidate_cache()
        task = (result or {}).get("data") if isinstance(result, dict) else None
        return {"success": True, "task": task}
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "create task failed")


@router.post("/tasks/{task_id}/complete")
def complete_task(task_id: str, payload: dict | None = Body(default=None)):
    payload = payload if isinstance(payload, dict) else {}
    body = {"notes": str(payload.get("notes"))[:5000]} if payload.get("notes") else {}
    try:
        result = _send_json("POST", "/api/tasks/" + urllib.parse.quote(task_id, safe="") + "/complete", body)
        _invalidate_cache()
        task = (result or {}).get("data") if isinstance(result, dict) else None
        return {"success": True, "task": task}
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "complete task failed")


@router.post("/journal")
def log_journal(payload: dict | None = Body(default=None)):
    payload = payload if isinstance(payload, dict) else {}
    description = str(payload.get("description") or "").strip()
    if not description:
        return {"success": False, "error": "description is required"}
    entry_type = str(payload.get("type") or "observation").strip() or "observation"
    body: dict = {"type": entry_type[:60], "description": description[:4000], "status": "completed"}
    if payload.get("plantId"):
        body["plantId"] = str(payload.get("plantId"))
    try:
        result = _send_json("POST", "/api/actions", body)
        _invalidate_cache()
        return {"success": True, "action": (result or {}).get("data") if isinstance(result, dict) else None}
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "journal entry failed")


# Optional "Hermes" analysis mode: the active Hermes agent (whatever model the
# session is on) analyzes scans itself instead of CannaAI's LM Studio model.
# Stored plugin-side because CannaAI has no such model/provider entry.
HERMES_MODEL_ID = "__hermes__"
HERMES_MODEL_LABEL = "Hermes (this agent)"
_AI_MODE_PATH = Path.home() / ".hermes" / "cache" / "cannaai-system-ai-mode.json"


def _ai_mode_is_hermes() -> bool:
    try:
        saved = json.loads(_AI_MODE_PATH.read_text())
        return isinstance(saved, dict) and saved.get("visionMode") == "hermes"
    except Exception:
        return False


def _set_ai_mode(mode: str) -> None:
    try:
        _AI_MODE_PATH.parent.mkdir(parents=True, exist_ok=True)
        _AI_MODE_PATH.write_text(json.dumps({"visionMode": "hermes" if mode == "hermes" else "cannaai"}))
    except Exception:
        pass


def _ai_settings() -> tuple[dict, dict]:
    resp = _send_json("GET", "/api/settings", timeout=12.0)
    data = resp if isinstance(resp, dict) else {}
    settings = data.get("settings") if isinstance(data.get("settings"), dict) else {}
    return settings, data


def _ai_payload(*, include_models: bool) -> dict:
    settings, raw = _ai_settings()
    provider = str(settings.get("aiProvider") or "lm-studio")
    job_models = settings.get("jobModels") if isinstance(settings.get("jobModels"), dict) else {}
    provider_key = {
        "lm-studio": "lmStudio",
        "openrouter": "openRouter",
        "openai": "openai",
        "gemini": "gemini",
        "groq": "groq",
        "anthropic": "anthropic",
        "grok": "grok",
        "openclaw": "openclaw",
        "hermes": "hermes",
        "custom": "custom",
    }.get(provider, provider)
    provider_config = settings.get(provider_key) if isinstance(settings.get(provider_key), dict) else {}
    effective = raw.get("effectiveVisionModel") if isinstance(raw.get("effectiveVisionModel"), dict) else {}
    out: dict = {
        "success": True,
        "provider": provider,
        "providerLabel": str(provider_config.get("displayName") or provider.replace("-", " ").title()),
        "current": {
            "visionModel": str(job_models.get("visionModel") or ""),
            "chatModel": str(job_models.get("chatModel") or ""),
            "agentModel": str(job_models.get("agentModel") or ""),
            "providerModel": str(provider_config.get("model") or ""),
        },
        "effectiveVisionModel": {
            "model": str(effective.get("model") or ""),
            "source": str(effective.get("source") or "none"),
        },
        "providerHealth": settings.get("providerHealth") if isinstance(settings.get("providerHealth"), dict) else {},
    }
    if include_models:
        models: list[dict] = []
        models_message = ""
        models_success = False
        try:
            models_resp = _send_json("POST", "/api/settings", {"action": "get_models", "provider": provider}, timeout=20.0)
            if isinstance(models_resp, dict):
                models_success = bool(models_resp.get("success"))
                models_message = str(models_resp.get("message") or "")
                raw_models = models_resp.get("models")
                if isinstance(raw_models, list):
                    for entry in raw_models:
                        if not isinstance(entry, dict):
                            continue
                        mid = str(entry.get("id") or "").strip()
                        if not mid or mid.lower().startswith("text-embedding"):
                            continue
                        caps = [str(c) for c in (entry.get("capabilities") or []) if isinstance(c, str)]
                        models.append({"id": mid, "name": str(entry.get("name") or mid), "capabilities": caps})
        except Exception as exc:  # noqa: BLE001
            models_message = str(getattr(exc, "reason", None) or exc)[:160]
        # Make sure the currently effective model is selectable even if the
        # provider probe omits it (e.g. env-pinned LM Studio model).
        effective_id = str(effective.get("model") or "")
        seen = {m["id"] for m in models}
        if effective_id and effective_id not in seen:
            models.insert(0, {"id": effective_id, "name": effective_id, "capabilities": ["vision"]})
        # Always offer Hermes itself as an extra choice: scans then run on the
        # active Hermes agent (the session's current model), not a CannaAI model.
        models.insert(0, {"id": HERMES_MODEL_ID, "name": HERMES_MODEL_LABEL,
                          "capabilities": ["vision", "image-analysis"]})
        if _ai_mode_is_hermes():
            out["current"]["visionModel"] = HERMES_MODEL_ID
            out["effectiveVisionModel"] = {"model": HERMES_MODEL_ID, "source": "hermes-agent"}
        out["models"] = models
        out["modelsSuccess"] = models_success
        out["modelsMessage"] = models_message
    return out


@router.get("/ai/models")
def ai_models():
    try:
        return _ai_payload(include_models=True)
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "could not load AI models")


@router.post("/ai/models")
def set_ai_model(payload: dict | None = Body(default=None)):
    payload = payload if isinstance(payload, dict) else {}
    updates: dict = {}
    for field in ("visionModel", "chatModel"):
        if field in payload:
            value = payload.get(field)
            if value is None:
                value = ""
            if not isinstance(value, str):
                return {"success": False, "error": field + " must be a string"}
            value = value.strip()
            if len(value) > 200:
                return {"success": False, "error": field + " is too long"}
            updates[field] = value
    if not updates:
        return {"success": False, "error": "nothing to update — send visionModel and/or chatModel"}
    if updates.get("visionModel") == HERMES_MODEL_ID:
        # Plugin-side only: CannaAI has no such model; scans will be handed
        # to the active Hermes agent for analysis instead of CannaAI vision.
        _set_ai_mode("hermes")
        settings, _raw = _ai_settings()
        current = settings.get("jobModels") if isinstance(settings.get("jobModels"), dict) else {}
        return {
            "success": True,
            "provider": "hermes",
            "jobModels": {
                "chatModel": str(current.get("chatModel") or ""),
                "visionModel": HERMES_MODEL_ID,
                "agentModel": str(current.get("agentModel") or ""),
            },
            "effectiveVisionModel": {"model": HERMES_MODEL_ID, "source": "hermes-agent"},
            "message": "Hermes agent will analyze scans",
        }
    if "visionModel" in updates:
        # Any explicit model choice leaves Hermes mode and restores CannaAI vision.
        _set_ai_mode("cannaai")
    try:
        settings, _raw = _ai_settings()
        current = settings.get("jobModels") if isinstance(settings.get("jobModels"), dict) else {}
        config = {
            "chatModel": str(current.get("chatModel") or ""),
            "visionModel": str(current.get("visionModel") or ""),
            "agentModel": str(current.get("agentModel") or ""),
        }
        config.update(updates)
        result = _send_json("POST", "/api/settings", {"action": "update_job_models", "config": config}, timeout=15.0)
        if not isinstance(result, dict) or not result.get("success"):
            msg = result.get("error") if isinstance(result, dict) else "model update failed"
            return {"success": False, "error": str(msg or "model update failed")[:200]}
        effective = result.get("effectiveVisionModel") if isinstance(result.get("effectiveVisionModel"), dict) else {}
        return {
            "success": True,
            "provider": str(settings.get("aiProvider") or "lm-studio"),
            "jobModels": result.get("jobModels") if isinstance(result.get("jobModels"), dict) else config,
            "effectiveVisionModel": {
                "model": str(effective.get("model") or ""),
                "source": str(effective.get("source") or "none"),
            },
            "message": str(result.get("message") or "Model updated"),
        }
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "model update failed")


# --------------------------------------------------------------------------
# One-click CannaAI scan (Spectron still -> vision analysis -> full report)
# --------------------------------------------------------------------------

_SCAN_STATE_PATH = Path.home() / ".hermes" / "cache" / "cannaai-scans" / "latest-scan-job.json"
_scan_lock = threading.Lock()
_scan_state: dict = {"jobId": None, "status": "idle", "scanning": False}
_scan_tools_mod = None
_scan_tools_mod_lock = threading.Lock()


def _load_scan_tools():
    """Load the sibling plugin tools.py (same directory tree) once, lazily."""
    global _scan_tools_mod
    if _scan_tools_mod is not None:
        return _scan_tools_mod
    with _scan_tools_mod_lock:
        if _scan_tools_mod is not None:
            return _scan_tools_mod
        import importlib.util
        root = Path(__file__).resolve().parent.parent
        tools_path = root / "tools.py"
        spec = importlib.util.spec_from_file_location("hermes_cannaai_scan_tools", tools_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"cannot load tools.py at {tools_path}")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _scan_tools_mod = mod
        return mod


_analysis_pack_mod = None
_analysis_pack_mod_lock = threading.Lock()


def _load_analysis_pack():
    """Load the sibling dashboard/analysis_pack.py once, lazily."""
    global _analysis_pack_mod
    if _analysis_pack_mod is not None:
        return _analysis_pack_mod
    with _analysis_pack_mod_lock:
        if _analysis_pack_mod is not None:
            return _analysis_pack_mod
        import importlib.util

        module_path = Path(__file__).resolve().parent / "analysis_pack.py"
        spec = importlib.util.spec_from_file_location("hermes_cannaai_analysis_pack", module_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"cannot load analysis_pack.py at {module_path}")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _analysis_pack_mod = mod
        return mod


def _analysis_pack_for(chosen: str, sub_path: str | None) -> dict:
    """Vision-ready derivatives of the captured still(s) for the Hermes-agent turn.

    Done at scan time because Hermes downsizes whatever ``vision_analyze``
    embeds to ``vision.embed_target_bytes`` (256 KiB default) and a 1568 px long
    edge: pre-sized overview + native grid tiles already fit, so the model sees
    full detail without a global config change. Never raises — a missing Pillow
    or an unwritable directory is reported in the dict.
    """
    try:
        mod = _load_analysis_pack()
    except Exception as exc:  # noqa: BLE001
        return {"available": False, "reason": f"analysis_pack unavailable: {exc}"}
    try:
        pack = mod.build_analysis_pack(chosen)
    except Exception as exc:  # noqa: BLE001 - a derivative failure must not abort the scan
        return {"available": False, "reason": f"analysis pack failed: {type(exc).__name__}: {exc}"}
    # Under-canopy view only when it is a DIFFERENT file: an under-canopy capture
    # (camera=sub) has chosen == sub_path, so it must not be packed twice and
    # mislabelled as the canopy view.
    if pack.get("available") and sub_path and str(Path(sub_path).resolve()) != str(Path(chosen).resolve()):
        try:
            pack["underCanopy"] = mod.build_analysis_pack(sub_path)
        except Exception as exc:  # noqa: BLE001
            pack["underCanopy"] = {"available": False, "reason": f"under-canopy pack failed: {type(exc).__name__}: {exc}"}
    return pack


def _write_private_json(path: Path, payload) -> None:
    """Atomic write of a private artifact: unique 0600 temp file, then replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix="." + path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        os.fchmod(fd, 0o600)
        os.write(fd, json.dumps(payload, default=str, indent=2).encode("utf-8"))
        os.close(fd)
        fd = -1
        os.replace(tmp, path)
    finally:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass


def _persist_scan_state(state: dict) -> None:
    try:
        _write_private_json(_SCAN_STATE_PATH, state)
    except Exception:
        pass


def _load_scan_state_from_disk() -> None:
    if _scan_state.get("jobId") or _scan_state.get("status") not in (None, "idle"):
        return
    try:
        saved = json.loads(_SCAN_STATE_PATH.read_text())
        if isinstance(saved, dict) and saved.get("jobId"):
            # Never resume a "running" job from a previous process; it cannot still be alive.
            if saved.get("status") == "running":
                saved["status"] = "error"
                saved["scanning"] = False
                saved["error"] = "Scan was interrupted when the backend restarted. Run the scan again."
            with _scan_lock:
                _scan_state.update(saved)
    except Exception:
        pass


def _scan_public(state: dict) -> dict:
    out = {k: v for k, v in state.items() if k != "result"}
    if state.get("status") == "done" and isinstance(state.get("result"), dict):
        out["result"] = state["result"]
    return out


def _run_hermes_scan_job(job_id: str, args: dict) -> None:
    """Hermes analysis mode: capture fresh Spectron still(s) only; the active
    Hermes agent analyzes them itself (whatever model the session is on)."""
    started = time.time()
    with _scan_lock:
        _scan_state.update({
            "jobId": job_id,
            "status": "running",
            "scanning": True,
            "startedAt": _scan_state.get("startedAt"),
            "plantName": args.get("plantName") or "",
            "camera": args.get("camera") or "main",
            "error": None,
            "progress": "Hermes mode: capturing a fresh Spectron photo for your agent to analyze. This takes 1–5 minutes.",
        })
        _persist_scan_state(_scan_state)
    try:
        tools = _load_scan_tools()
        structured, snap_text, snap_err = tools._spectron_snapshot_structured()
        if snap_err:
            raise RuntimeError("Spectron snapshot failed: " + str(snap_err)[:300])
        camera = args.get("camera") or "main"
        main_path = tools._extract_snapshot_path(structured, snap_text, "main")
        sub_path = tools._extract_snapshot_path(structured, snap_text, "sub")
        chosen = main_path if camera == "main" else sub_path
        if not chosen:
            raise RuntimeError("Spectron snapshot returned no " + camera + " photo path")
        plant, active = tools._find_plant(args)
        plant_name = (plant or {}).get("name") or args.get("plantName") or "tent"
        # The Spectron main/sub cameras frame the whole grow space, not one pot.
        # When the selected plant shares its location with other active plants,
        # label the scan for the whole tent instead of one plant.
        scan_scope = "single"
        co_plants: list[str] = []
        if isinstance(plant, dict) and plant.get("locationId"):
            loc = plant.get("locationId")
            names = sorted({str(p.get("name")) for p in active
                            if p.get("locationId") == loc and p.get("name")})
            if len(names) > 1:
                scan_scope = "tent"
                co_plants = names
                plant_name = " + ".join(names)
        elif not isinstance(plant, dict) and len(active) > 1:
            names = sorted({str(p.get("name")) for p in active if p.get("name")})
            if len(names) > 1:
                scan_scope = "tent"
                co_plants = names
                plant_name = " + ".join(names)
        temperature, humidity = tools._latest_environment()
        analysis_pack = _analysis_pack_for(chosen, sub_path)
        # Attach the fresh still to the plant as its primary photo — without
        # this the pane's "Latest photo" card (CannaAI /api/grow/today picks a
        # plant's isPrimary image first) stayed on the last CannaAI-model scan.
        image_upload = {"skipped": True, "reason": "no plant matched this scan"}
        if isinstance(plant, dict) and plant.get("id"):
            try:
                image_upload = tools._upload_plant_image(
                    str(plant["id"]), Path(chosen),
                    f"Spectron {camera} scan — {plant_name} — Hermes agent analysis pending")
            except Exception as exc:  # noqa: BLE001 - the scan itself still succeeds
                image_upload = {"success": False, "error": str(exc)[:200]}
        report = {
            "mode": "hermes-agent",
            "capturedAt": datetime.now(timezone.utc).isoformat(),
            "camera": camera,
            "plantName": plant_name,
            "scanScope": scan_scope,
            "coPlants": co_plants,
            "plant": ({"id": plant.get("id"), "name": plant.get("name"),
                       "stage": plant.get("stage"), "strain": plant.get("strain")}
                      if isinstance(plant, dict) else None),
            "photos": {"main": main_path, "sub": sub_path, "chosen": chosen},
            "analysisPack": analysis_pack,
            "imageUpload": image_upload,
            "environment": {"temperatureF": temperature, "humidity": humidity},
            "requested": {
                "leafSymptoms": args.get("leafSymptoms") or "",
                "additionalNotes": args.get("additionalNotes") or "",
            },
            "instructions": ("Analyze the captured photo(s) with the current Hermes agent model; provide a detailed "
                             "grower assessment. analysisPack holds vision-ready derivatives: overview (1568 px, under "
                             "the embed budget) plus native-resolution grid tiles — use the tile(s) covering an apex "
                             "node for node-level detail (pistils vs. pollen sacs)."),
        }
        report_dir = Path.home() / ".hermes" / "cache" / "cannaai-scans"
        report_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(report_dir, 0o700)
        except OSError:
            pass
        report_path = report_dir / f"hermes-scan-{job_id}.json"
        _write_private_json(report_path, report)
        result = {
            "success": True,
            "agentAnalyze": True,
            "provider": "hermes",
            "model": "Hermes agent (current session model)",
            "plant": {"name": plant_name},
            "photo": {"main": main_path, "sub": sub_path, "chosen": chosen},
            "analysisPack": analysis_pack,
            "imageUpload": image_upload,
            "environment": {"temperatureF": temperature, "humidity": humidity},
            "summary": {
                "diagnosis": "Awaiting analysis by the active Hermes agent",
                "healthScore": None,
                "severity": None,
                "urgency": None,
                "confidence": None,
                "issues": [],
            },
            "report": report,
            "fullReportPath": str(report_path),
        }
        with _scan_lock:
            if _scan_state.get("jobId") not in (None, job_id):
                return  # a newer job replaced this one
            _log.info("scan done job=%s duration=%.1fs", job_id, time.time() - started)
            _scan_state.update({
                "status": "done",
                "scanning": False,
                "finishedAt": datetime.now(timezone.utc).isoformat(),
                "durationSeconds": round(time.time() - started, 1),
                "result": result,
                "error": None,
            })
            _persist_scan_state(_scan_state)
        _invalidate_cache()
    except Exception as exc:  # noqa: BLE001
        with _scan_lock:
            if _scan_state.get("jobId") not in (None, job_id):
                return  # a newer job replaced this one
            _log.error("scan failed job=%s error=%s", job_id, str(exc)[:300])
            _scan_state.update({
                "status": "error",
                "scanning": False,
                "finishedAt": datetime.now(timezone.utc).isoformat(),
                "durationSeconds": round(time.time() - started, 1),
                "error": (str(exc).replace("HTTP ", "") or "scan failed")[:500],
            })
            _persist_scan_state(_scan_state)


def _run_scan_job(job_id: str, args: dict) -> None:
    started = time.time()
    with _scan_lock:
        _scan_state.update({
            "jobId": job_id,
            "status": "running",
            "scanning": True,
            "startedAt": _scan_state.get("startedAt"),
            "plantName": args.get("plantName") or "",
            "camera": args.get("camera") or "main",
            "error": None,
        })
        progress = "Taking a fresh Spectron photo, then running CannaAI vision analysis. This usually takes 1–6 minutes."
        _scan_state["progress"] = progress
        _persist_scan_state(_scan_state)
    try:
        tools = _load_scan_tools()
        raw = tools.cannaai_scan(args)
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = None
        if not isinstance(parsed, dict):
            raise RuntimeError(str(raw)[:300] or "scan returned an unreadable response")
        if not parsed.get("success"):
            raise RuntimeError(str(parsed.get("error") or "scan failed")[:400])
        with _scan_lock:
            if _scan_state.get("jobId") not in (None, job_id):
                return  # a newer job replaced this one
            _log.info("scan done job=%s duration=%.1fs", job_id, time.time() - started)
            _scan_state.update({
                "status": "done",
                "scanning": False,
                "finishedAt": datetime.now(timezone.utc).isoformat(),
                "durationSeconds": round(time.time() - started, 1),
                "result": parsed,
                "error": None,
            })
            _persist_scan_state(_scan_state)
        _invalidate_cache()
    except Exception as exc:  # noqa: BLE001
        with _scan_lock:
            if _scan_state.get("jobId") not in (None, job_id):
                return  # a newer job replaced this one
            _scan_state.update({
                "status": "error",
                "scanning": False,
                "finishedAt": datetime.now(timezone.utc).isoformat(),
                "durationSeconds": round(time.time() - started, 1),
                "error": (str(exc).replace("HTTP ", "") or "scan failed")[:500],
            })
            _persist_scan_state(_scan_state)


@router.post("/scan")
def start_scan(payload: dict | None = Body(default=None)):
    """Start a fresh Spectron + CannaAI analysis in the background; poll /scan/status."""
    _load_scan_state_from_disk()
    payload = payload if isinstance(payload, dict) else {}
    camera = str(payload.get("camera") or "main").strip().lower()
    if camera not in ("main", "sub"):
        return {"success": False, "error": "camera must be 'main' or 'sub'"}
    args: dict = {"camera": camera}
    for key, max_len in (("plantName", 80), ("plantId", 80), ("leafSymptoms", 500),
                         ("additionalNotes", 1000), ("model", 120), ("strain", 80), ("growthStage", 80)):
        value = str(payload.get(key) or "").strip()
        if value:
            args[key] = value[:max_len]
    job_id = "scan-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S") + "-" + os.urandom(2).hex()
    # The running check and the reservation happen under ONE lock hold, so two
    # simultaneous POST /scan cannot both start a worker.
    with _scan_lock:
        if _scan_state.get("status") == "running" and _scan_state.get("scanning"):
            return {"success": True, "scanning": True, "alreadyRunning": True, "jobId": _scan_state.get("jobId")}
        _scan_state.clear()
        _scan_state.update({
            "jobId": job_id,
            "status": "running",
            "scanning": True,
            "startedAt": datetime.now(timezone.utc).isoformat(),
            "plantName": args.get("plantName") or "",
            "camera": camera,
            "progress": "Starting scan…",
            "error": None,
        })
        _persist_scan_state(_scan_state)
    hermes_mode = _ai_mode_is_hermes()
    target = _run_hermes_scan_job if hermes_mode else _run_scan_job
    _log.info("scan start job=%s camera=%s mode=%s plant=%s", job_id, camera,
              "hermes" if hermes_mode else "cannaai", args.get("plantName") or "-")
    threading.Thread(target=target, args=(job_id, args), daemon=True, name="cannaai-scan").start()
    return {"success": True, "scanning": True, "jobId": job_id}


@router.get("/scan/status")
def scan_status():
    _load_scan_state_from_disk()
    with _scan_lock:
        state = dict(_scan_state)
    if state.get("status") == "running" and state.get("startedAt"):
        try:
            started = datetime.fromisoformat(str(state["startedAt"]).replace("Z", "+00:00"))
            state["elapsedSeconds"] = round((datetime.now(timezone.utc) - started).total_seconds(), 1)
        except Exception:
            pass
    return {"success": True, **_scan_public(state)}


@router.get("/overview")
def overview():
    with _lock:
        data = _cache["data"]
        at = _cache["at"]
    fresh = data is not None and (time.time() - at) < _CACHE_TTL_S
    if not fresh:
        if data is None:
            # Cold cache: ONE request performs the bounded synchronous fetch so
            # the first paint has real data; concurrent first-paint requests wait
            # for that one instead of each launching their own eight calls.
            with _lock:
                owner = not _cache.get("syncing")
                if owner:
                    _cache["syncing"] = True
            if owner:
                try:
                    _refresh_worker()
                finally:
                    with _lock:
                        _cache["syncing"] = False
            else:
                deadline = time.time() + _HTTP_TIMEOUT_S + 1.0
                while time.time() < deadline:
                    with _lock:
                        if _cache["data"] is not None:
                            break
                    time.sleep(0.05)
            with _lock:
                data = _cache["data"]
        else:
            _start_refresh()
    return {
        **(data or {"success": True, "reachable": False, "errors": ["no data yet"]}),
        "cached": fresh,
        "refreshing": bool(_cache.get("refreshing")),
        "cacheAgeSeconds": round(max(0.0, time.time() - (_cache.get("at") or time.time())), 1),
    }
