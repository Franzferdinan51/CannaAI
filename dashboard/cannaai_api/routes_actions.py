"""Action routes: alerts, tasks, journal, AI model picker and settings."""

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
from .compact import *  # noqa: F401,F403
from . import core as _core
from . import errors as _errors
from . import guard as _guard

router = APIRouter()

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
        code = _errors.code_for_status(exc.code)
        return _errors.plugin_error(code, msg)
    reason = getattr(exc, "reason", None) or str(exc)
    return _errors.plugin_error(_errors.classify_exception(exc), (str(reason)[:160] or fallback))


@router.post("/alerts/clear", dependencies=[Depends(_guard.check_write)])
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
        body = _core._send_json("DELETE", path)
        deleted = body.get("deleted", body.get("cleared", 0)) if isinstance(body, dict) else 0
        _core._invalidate_cache()
        return {"success": True, "deleted": deleted if isinstance(deleted, int) else 0, "scope": scope}
    except Exception as exc:  # noqa: BLE001
        return {**_mutate_error(exc, "clear failed"), "deleted": 0, "scope": scope}


@router.post("/alerts/{alert_id}/acknowledge", dependencies=[Depends(_guard.check_write)])
def acknowledge_alert(alert_id: str, payload: dict | None = Body(default=None)):
    payload = payload if isinstance(payload, dict) else {}
    acknowledged = payload.get("acknowledged", True)
    if not isinstance(acknowledged, bool):
        acknowledged = True
    try:
        body = _core._send_json("PUT", "/api/alerts/" + urllib.parse.quote(alert_id, safe=""), {"acknowledged": acknowledged})
        _core._invalidate_cache()
        return {"success": True, "acknowledged": acknowledged, "alert": (body or {}).get("data") if isinstance(body, dict) else None}
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "acknowledge failed")


@router.delete("/alerts/{alert_id}", dependencies=[Depends(_guard.check_write)])
def delete_alert(alert_id: str):
    try:
        _core._send_json("DELETE", "/api/alerts/" + urllib.parse.quote(alert_id, safe=""))
        _core._invalidate_cache()
        return {"success": True, "deleted": alert_id}
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "delete failed")


@router.post("/tasks", dependencies=[Depends(_guard.check_write)])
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
        result = _core._send_json("POST", "/api/tasks", body)
        _core._invalidate_cache()
        task = (result or {}).get("data") if isinstance(result, dict) else None
        return {"success": True, "task": task}
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "create task failed")


@router.post("/tasks/{task_id}/complete", dependencies=[Depends(_guard.check_write)])
def complete_task(task_id: str, payload: dict | None = Body(default=None)):
    payload = payload if isinstance(payload, dict) else {}
    body = {"notes": str(payload.get("notes"))[:5000]} if payload.get("notes") else {}
    try:
        result = _core._send_json("POST", "/api/tasks/" + urllib.parse.quote(task_id, safe="") + "/complete", body)
        _core._invalidate_cache()
        task = (result or {}).get("data") if isinstance(result, dict) else None
        return {"success": True, "task": task}
    except Exception as exc:  # noqa: BLE001
        return _mutate_error(exc, "complete task failed")


@router.post("/journal", dependencies=[Depends(_guard.check_write)])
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
        result = _core._send_json("POST", "/api/actions", body)
        _core._invalidate_cache()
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
    resp = _core._send_json("GET", "/api/settings", timeout=12.0)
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
            models_resp = _core._send_json("POST", "/api/settings", {"action": "get_models", "provider": provider}, timeout=20.0)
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


@router.post("/ai/models", dependencies=[Depends(_guard.check_write)])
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
        result = _core._send_json("POST", "/api/settings", {"action": "update_job_models", "config": config}, timeout=15.0)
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

__all__ = [
    "HERMES_MODEL_ID",
    "HERMES_MODEL_LABEL",
    "_AI_MODE_PATH",
    "_ai_mode_is_hermes",
    "_ai_payload",
    "_ai_settings",
    "_mutate_error",
    "_set_ai_mode",
    "acknowledge_alert",
    "ai_models",
    "clear_alerts",
    "complete_task",
    "create_task",
    "delete_alert",
    "log_journal",
    "set_ai_model",
]
