"""Snapshot compaction: turn CannaAI API payloads into the small shapes the desktop pane renders."""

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

from .core import *  # noqa: F401,F403 - move-only refactor keeps original call sites
from . import core as _core

def _image_url(url) -> str:
    value = str(url or "")
    if not value:
        return ""
    if value.startswith("http://") or value.startswith("https://") or value.startswith("data:"):
        return value
    return _core._cannai_url() + (value if value.startswith("/") else "/" + value)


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
        if category.lower() in _core._REVENUE_CATEGORIES:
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

__all__ = [
    "_compact_alerts",
    "_compact_controllers",
    "_compact_finances",
    "_compact_image",
    "_compact_images",
    "_compact_plant",
    "_compact_plants",
    "_compact_sensors",
    "_compact_today",
    "_downsample",
    "_image_url",
    "_num",
]
