"""Scan routes: POST /scan, GET /scan/status, the Hermes/CannaAI scan jobs, and GET /overview."""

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

from . import core as _core
from . import errors as _errors
from . import guard as _guard  # noqa: F401
from .core import *  # noqa: F401,F403
from .snapshot import *  # noqa: F401,F403
from .routes_actions import *  # noqa: F401,F403
from . import core as _core
from . import routes_actions as _routes_actions
from . import snapshot as _snapshot

router = APIRouter()

_SCAN_STATE_PATH = Path.home() / ".hermes" / "cache" / "cannaai-scans" / "latest-scan-job.json"
_scan_lock = threading.Lock()
_scan_state: dict = {"jobId": None, "status": "idle", "scanning": False}
_scan_tools_mod = None
_scan_tools_mod_lock = threading.Lock()


def _host_module_name() -> str:
    """'hermes_dashboard_plugin_cannaai_system' from our own '<that>__parts.routes_scan'."""
    package = __package__ or __name__
    return package.split("__parts", 1)[0]


def _load_scan_tools():
    """Load the sibling plugin tools.py (same directory tree) once, lazily."""
    global _scan_tools_mod
    if _scan_tools_mod is not None:
        return _scan_tools_mod
    with _scan_tools_mod_lock:
        if _scan_tools_mod is not None:
            return _scan_tools_mod
        import importlib.util
        import sys as _sys
        root = _core._PLUGIN_ROOT
        tools_path = root / "tools.py"
        spec = importlib.util.spec_from_file_location("hermes_cannaai_scan_tools", tools_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"cannot load tools.py at {tools_path}")
        mod = importlib.util.module_from_spec(spec)
        # Register before exec so a re-entrant import sees the same module and the
        # load is not repeated per scan (tools.py lives outside dashboard/, so the
        # plugin remount does not swap it — a tools-only edit still needs a restart).
        _sys.modules.setdefault("hermes_cannaai_scan_tools", mod)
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
        import sys as _sys

        module_path = _core._PLUGIN_ROOT / "dashboard" / "analysis_pack.py"
        # Named under the dashboard module's own prefix (and it lives in dashboard/)
        # so Hermes' plugin remount pops it together with the rest of the API.
        pack_name = _host_module_name() + "__analysis_pack"
        spec = importlib.util.spec_from_file_location(pack_name, module_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"cannot load analysis_pack.py at {module_path}")
        mod = importlib.util.module_from_spec(spec)
        _sys.modules.setdefault(pack_name, mod)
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



def _persist_scan_state(state: dict) -> None:
    try:
        _core._write_private_json(_SCAN_STATE_PATH, state)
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
                saved["errorCode"] = "SCAN_NOT_READY"
                saved["errorHint"] = _errors.hint_for("SCAN_NOT_READY")
            with _scan_lock:
                _scan_state.update(saved)
    except Exception:
        pass


def _scan_public(state: dict) -> dict:
    out = {k: v for k, v in state.items() if k != "result"}
    if state.get("status") == "done" and isinstance(state.get("result"), dict):
        out["result"] = state["result"]
    return out


_REPORT_MAX_BYTES = 2 * 1024 * 1024
_pillow_warned = False


def _write_scan_report(job_id: str, report: dict) -> Path | None:
    """Persist the scan context JSON — bounded, and switchable off.

    A scan report carries every tile path/size/quality plus the compacts, which
    grows with the tent; the cache dir should not fill with unbounded history.
    Set CANNAAI_SCAN_REPORT=0 (or scan_report: false in local_config.json) to
    skip writing it — the pane prompt simply omits the path.
    """
    opt_out = (os.environ.get("CANNAAI_SCAN_REPORT") or "").strip().lower() in ("0", "false", "no", "off")
    try:
        opt_out = opt_out or _core._config().get("scan_report") is False
    except Exception:  # noqa: BLE001
        pass
    if opt_out:
        return None
    report_dir = Path.home() / ".hermes" / "cache" / "cannaai-scans"
    try:
        report_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(report_dir, 0o700)
        report_path = report_dir / f"hermes-scan-{job_id}.json"
        payload = report
        size = len(json.dumps(report, default=str, indent=2).encode("utf-8"))
        if size > _REPORT_MAX_BYTES:
            # Keep the diagnosis-relevant head; drop the bulky arrays of paths.
            trimmed = dict(report)
            pack = dict(trimmed.get("analysisPack") or {})
            tiles = pack.get("tiles") or []
            pack["tiles"] = tiles[:4]
            pack["tilesTruncated"] = max(0, len(tiles) - 4)
            trimmed["analysisPack"] = pack
            trimmed["truncated"] = f"report was {size} bytes; tiles trimmed to fit {_REPORT_MAX_BYTES}"
            payload = trimmed
            _core._log.warning("scan report trimmed job=%s bytes=%d", job_id, size)
        _pcore = _core
        _pcore._write_private_json(report_path, payload)
        return report_path
    except Exception as exc:  # noqa: BLE001 - a report write must never fail the scan
        _core._log.warning("scan report write failed job=%s error=%s", job_id, str(exc)[:200])
        return None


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
        # Surface WHY a lookup came back empty instead of quietly scanning "the tent".
        lookup_warnings: list[str] = []
        if getattr(tools, "_plants_lookup_error", ""):
            lookup_warnings.append("plants: " + str(tools._plants_lookup_error)[:200])
        if getattr(tools, "_environment_lookup_error", ""):
            lookup_warnings.append("environment: " + str(tools._environment_lookup_error)[:200])
        if lookup_warnings and not isinstance(plant, dict) and (args.get("plantId") or args.get("plantName")):
            # The grower named a plant and we could not match it: say so, do not
            # silently attach this scan to "the tent".
            raise RuntimeError("could not match the requested plant ("
                               + "; ".join(lookup_warnings) + ")")
        analysis_pack = _analysis_pack_for(chosen, sub_path)
        pack_howto = analysis_pack.get("howToRead") if isinstance(analysis_pack, dict) else None
        if isinstance(analysis_pack, dict) and analysis_pack.get("available") is False:
            global _pillow_warned
            reason = str(analysis_pack.get("reason") or "")
            if "Pillow" in reason and not _pillow_warned:
                _pillow_warned = True
                _core._log.warning("analysis pack unavailable: %s — install it with: pip install pillow "
                             "(the scan still works; vision gets the plain photo only)", reason)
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
                             "node for node-level detail (pistils vs. pollen sacs)."
                             + ("\n" + pack_howto if pack_howto else "")),
            "warnings": lookup_warnings,
        }
        report_path = _write_scan_report(job_id, report)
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
            "fullReportPath": str(report_path) if report_path else None,
            "warnings": lookup_warnings,
        }
        with _scan_lock:
            if _scan_state.get("jobId") not in (None, job_id):
                return  # a newer job replaced this one
            _core._log.info("scan done job=%s duration=%.1fs", job_id, time.time() - started)
            _scan_state.update({
                "status": "done",
                "scanning": False,
                "finishedAt": datetime.now(timezone.utc).isoformat(),
                "durationSeconds": round(time.time() - started, 1),
                "result": result,
                "error": None,
            })
            _persist_scan_state(_scan_state)
        _core._invalidate_cache()
    except Exception as exc:  # noqa: BLE001
        with _scan_lock:
            if _scan_state.get("jobId") not in (None, job_id):
                return  # a newer job replaced this one
            _core._log.error("scan failed job=%s error=%s", job_id, str(exc)[:300])
            _scan_state.update({
                "status": "error",
                "scanning": False,
                "finishedAt": datetime.now(timezone.utc).isoformat(),
                "durationSeconds": round(time.time() - started, 1),
                "error": (str(exc) or "scan failed")[:500],
                "errorCode": _errors.classify_text(str(exc)),
                "errorHint": _errors.hint_for(_errors.classify_text(str(exc))),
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
            _core._log.info("scan done job=%s duration=%.1fs", job_id, time.time() - started)
            _scan_state.update({
                "status": "done",
                "scanning": False,
                "finishedAt": datetime.now(timezone.utc).isoformat(),
                "durationSeconds": round(time.time() - started, 1),
                "result": parsed,
                "error": None,
            })
            _persist_scan_state(_scan_state)
        _core._invalidate_cache()
    except Exception as exc:  # noqa: BLE001
        with _scan_lock:
            if _scan_state.get("jobId") not in (None, job_id):
                return  # a newer job replaced this one
            _scan_state.update({
                "status": "error",
                "scanning": False,
                "finishedAt": datetime.now(timezone.utc).isoformat(),
                "durationSeconds": round(time.time() - started, 1),
                "error": (str(exc) or "scan failed")[:500],
                "errorCode": _errors.classify_text(str(exc)),
                "errorHint": _errors.hint_for(_errors.classify_text(str(exc))),
            })
            _persist_scan_state(_scan_state)


@router.post("/scan", dependencies=[Depends(_guard.check_write)])
def start_scan(payload: dict | None = Body(default=None)):
    """Start a fresh Spectron + CannaAI analysis in the background; poll /scan/status."""
    _load_scan_state_from_disk()
    payload = payload if isinstance(payload, dict) else {}
    camera = str(payload.get("camera") or "main").strip().lower()
    if camera not in ("main", "sub"):
        return _errors.plugin_error("BAD_REQUEST", "camera must be 'main' or 'sub'")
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
            return {"success": True, "scanning": True, "alreadyRunning": True, "jobId": _scan_state.get("jobId"),
                    "code": "SCAN_IN_PROGRESS", "hint": _errors.hint_for("SCAN_IN_PROGRESS")}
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
    hermes_mode = _routes_actions._ai_mode_is_hermes()
    target = _run_hermes_scan_job if hermes_mode else _run_scan_job
    _core._log.info("scan start job=%s camera=%s mode=%s plant=%s", job_id, camera,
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
    with _core._lock:
        data = _core._cache["data"]
        at = _core._cache["at"]
    fresh = data is not None and (time.time() - at) < _core._CACHE_TTL_S
    if not fresh:
        if data is None:
            # Cold cache: ONE request performs the bounded synchronous fetch so
            # the first paint has real data; concurrent first-paint requests wait
            # for that one instead of each launching their own eight calls.
            with _core._lock:
                owner = not _core._cache.get("syncing")
                if owner:
                    _core._cache["syncing"] = True
            if owner:
                try:
                    _snapshot._refresh_worker()
                finally:
                    with _core._lock:
                        _core._cache["syncing"] = False
            else:
                deadline = time.time() + _core._HTTP_TIMEOUT_S + 1.0
                while time.time() < deadline:
                    with _core._lock:
                        if _core._cache["data"] is not None:
                            break
                    time.sleep(0.05)
            with _core._lock:
                data = _core._cache["data"]
        else:
            _snapshot._start_refresh()
    return {
        **(data or {"success": True, "reachable": False, "errors": ["no data yet"]}),
        "cached": fresh,
        "refreshing": bool(_core._cache.get("refreshing")),
        "cacheAgeSeconds": round(max(0.0, time.time() - (_core._cache.get("at") or time.time())), 1),
    }

__all__ = [
    "_SCAN_STATE_PATH",
    "_analysis_pack_for",
    "_analysis_pack_mod",
    "_analysis_pack_mod_lock",
    "_load_analysis_pack",
    "_load_scan_state_from_disk",
    "_load_scan_tools",
    "_persist_scan_state",
    "_run_hermes_scan_job",
    "_run_scan_job",
    "_scan_lock",
    "_scan_public",
    "_scan_state",
    "_scan_tools_mod",
    "_scan_tools_mod_lock",
    "overview",
    "scan_status",
    "start_scan",
]
