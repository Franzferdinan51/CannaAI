"""CannaAI System tool schemas and handlers.

One plugin for the whole grow system, two halves:

- **ACI half** — AC Infinity controllers + the Spectron camera, driven by
  the installed `aci` CLI tools (and the ACI MCP server for on-demand
  snapshots) as subprocesses. From
  https://github.com/Franzferdinan51/ACI-CannaAI-System
- **CannaAI half** — the grow-assistant app (plants, sensors, alerts,
  vision analysis) over its HTTP API. From
  https://github.com/Franzferdinan51/CannaAI

Handlers take (args, **kwargs) and always return a JSON string; they
never raise into the agent loop. Stdlib only.

Configuration (first hit wins, nothing personal ships in this repo):
- CannaAI base URL: $CANNAI_URL, else `cannai_url` in local_config.json
  next to this file, else http://localhost:3000
- ACI tools home: $ACI_HOME, else `aci_home` in local_config.json, else
  ~/ac-infinity-tools, else `aci` on PATH
- ACI MCP server (snapshots): $ACI_MCP_SERVER, else `aci_mcp_server` in
  local_config.json, else <aci home>/mcp/server.py
- ACI account token: read by the aci tools themselves from their own
  token file; this plugin never sees or stores it.
"""

from __future__ import annotations

import base64
import json
import mimetypes
import os
import shutil
import subprocess
import urllib.error
import urllib.request
from pathlib import Path

MAX_TEXT = 12000


# ---------------------------------------------------------------- config

def _local_config() -> dict:
    try:
        p = Path(__file__).parent / "local_config.json"
        if p.exists():
            return json.loads(p.read_text())
    except Exception:
        pass
    return {}


def _cannai_url() -> str:
    url = os.environ.get("CANNAI_URL") or _local_config().get("cannai_url")
    return (url or "http://localhost:3000").rstrip("/")


def _aci_home() -> Path | None:
    home = os.environ.get("ACI_HOME") or _local_config().get("aci_home")
    if home:
        p = Path(home).expanduser()
        if (p / "aci.py").exists():
            return p
    p = Path.home() / "ac-infinity-tools"
    if (p / "aci.py").exists():
        return p
    return None


def _aci_cmd() -> list[str] | None:
    home = _aci_home()
    if home:
        return ["/usr/bin/python3", str(home / "aci.py")]
    wrapper = Path.home() / "bin" / "aci"
    if wrapper.exists():
        return [str(wrapper)]
    found = shutil.which("aci")
    return [found] if found else None


def _aci_photos_cmd() -> list[str] | None:
    home = _aci_home()
    if home and (home / "aci-photos.py").exists():
        return ["/usr/bin/python3", str(home / "aci-photos.py")]
    wrapper = Path.home() / "bin" / "aci-photos"
    if wrapper.exists():
        return [str(wrapper)]
    found = shutil.which("aci-photos")
    return [found] if found else None


def _aci_mcp_server() -> Path | None:
    srv = os.environ.get("ACI_MCP_SERVER") or _local_config().get("aci_mcp_server")
    if srv:
        p = Path(srv).expanduser()
        if p.exists():
            return p
    home = _aci_home()
    if home and (home / "mcp" / "server.py").exists():
        return home / "mcp" / "server.py"
    return None


# ---------------------------------------------------------------- helpers

def _err(msg: str) -> str:
    return json.dumps({"error": msg})


def _clip(text: str) -> str:
    if len(text) > MAX_TEXT:
        return text[:MAX_TEXT] + f"\n... [truncated, {len(text)} chars total]"
    return text


def _run(cmd: list[str] | None, argv: list[str], timeout: int = 60) -> tuple[int, str, str]:
    if cmd is None:
        return 127, "", ("the ACI tools are not installed (or not found). "
                         "Install them from https://github.com/Franzferdinan51/ACI-CannaAI-System "
                         "or set ACI_HOME to the tools directory.")
    try:
        p = subprocess.run(cmd + argv, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired:
        return 124, "", f"{' '.join(argv)} timed out after {timeout}s"
    except Exception as e:  # never raise into the agent loop
        return 127, "", f"{type(e).__name__}: {e}"


def _http(method: str, path: str, body: dict | None = None, timeout: int = 60):
    """One HTTP call to the CannaAI backend. Returns (status, parsed-or-text)."""
    url = _cannai_url() + path
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            text = resp.read().decode("utf-8", "replace")
            try:
                return resp.status, json.loads(text)
            except Exception:
                return resp.status, text
    except urllib.error.HTTPError as e:
        text = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(text)
        except Exception:
            return e.code, text
    except Exception as e:
        return 0, f"{type(e).__name__}: {e}"


def _http_tool(path: str, timeout: int = 60) -> str:
    status, data = _http("GET", path, timeout=timeout)
    if status == 0:
        return _err(f"CannaAI backend unreachable at {_cannai_url()} ({data}). "
                    "Is the backend running? Set CANNAI_URL or cannai_url in "
                    "local_config.json to its base URL.")
    if status >= 400:
        return _err(f"GET {path} returned HTTP {status}: {_clip(str(data))}")
    return _clip(json.dumps(data, default=str)) if not isinstance(data, str) else _clip(data)


def _find_ipc(node):
    """Recursively find the Spectron camera object (the `ipc` child of a
    controller) in an `aci raw` device list."""
    if isinstance(node, dict):
        if "ipc" in node and isinstance(node["ipc"], dict):
            return node["ipc"]
        for v in node.values():
            found = _find_ipc(v)
            if found is not None:
                return found
    elif isinstance(node, list):
        for v in node:
            found = _find_ipc(v)
            if found is not None:
                return found
    return None


def _c100(v):
    """ACI readings are x100 ints; pass through anything else untouched."""
    return v / 100.0 if isinstance(v, (int, float)) and abs(v) >= 100 else v


# ---------------------------------------------------------------- ACI half

def aci_status(args, **kwargs) -> str:
    rc, out, err = _run(_aci_cmd(), ["status"], timeout=60)
    if rc != 0:
        return _err((err or out).strip()[:800] or f"aci status failed rc={rc}")
    return json.dumps({"output": _clip(out.strip())})


def _first_controller_code() -> str | None:
    """`aci ml` needs a controller match; take the first controller's
    [CODE] from `aci status` when the caller didn't name one."""
    import re
    rc, out, _ = _run(_aci_cmd(), ["status"], timeout=60)
    if rc != 0:
        return None
    m = re.search(r"\[([A-Za-z0-9]+)\]", out)
    return m.group(1) if m else None


def aci_program(args, **kwargs) -> str:
    match = (args.get("controller") or "").strip()
    if not match:
        match = _first_controller_code() or ""
    if not match:
        return _err("aci ml needs a controller and none could be discovered "
                    "from aci status — pass the controller argument")
    rc, out, err = _run(_aci_cmd(), ["ml", match], timeout=60)
    if rc != 0:
        return _err((err or out).strip()[:800] or f"aci ml failed rc={rc}")
    return json.dumps({"output": _clip(out.strip())})


def spectron_sensors(args, **kwargs) -> str:
    rc, out, err = _run(_aci_cmd(), ["raw"], timeout=60)
    if rc != 0:
        return _err((err or out).strip()[:800] or f"aci raw failed rc={rc}")
    try:
        data = json.loads(out)
    except Exception:
        return _err("aci raw did not return JSON")
    ipc = _find_ipc(data)
    if ipc is None:
        return _err("no Spectron camera (ipc object) found in the device list")
    info = ipc.get("deviceInfo") or ipc
    sensors = {
        "thermal_online": info.get("thermalImagingSensorOnline"),
        "climate_online": info.get("climateSensorOnline"),
        "leaf_temp_c": _c100(info.get("thermalCenter")),
        "thermal_avg_c": _c100(info.get("thermalAvg")),
        "thermal_min_c": _c100(info.get("thermalMin")),
        "thermal_max_c": _c100(info.get("thermalMax")),
        "air_temp_f": _c100(info.get("temperatureF")),
        "humidity_pct": _c100(info.get("humidity")),
        "leaf_vpd_kpa": _c100(info.get("vpdnums")),
    }
    return json.dumps({"spectron": sensors})


def spectron_photos(args, **kwargs) -> str:
    days = int(args.get("days") or 1)
    argv = ["--days", str(max(1, min(days, 31)))]
    if args.get("download_dir"):
        argv += ["--download", str(Path(str(args["download_dir"])).expanduser())]
    rc, out, err = _run(_aci_photos_cmd(), argv, timeout=180)
    if rc != 0:
        return _err((err or out).strip()[:800] or f"aci-photos failed rc={rc}")
    return json.dumps({"output": _clip(out.strip())})


def spectron_snapshot(args, **kwargs) -> str:
    server = _aci_mcp_server()
    if server is None:
        return _err("the ACI MCP server (mcp/server.py) was not found, so "
                    "on-demand snapshots are unavailable. Set ACI_MCP_SERVER "
                    "or aci_mcp_server in local_config.json.")
    # Minimal stdio JSON-RPC client: initialize, then one tools/call.
    proc = subprocess.Popen(
        ["/usr/bin/python3", str(server)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
    )
    try:
        def send(obj):
            proc.stdin.write(json.dumps(obj) + "\n")
            proc.stdin.flush()

        def read_msg():
            line = proc.stdout.readline()
            return json.loads(line) if line else None

        send({"jsonrpc": "2.0", "id": 1, "method": "initialize",
              "params": {"protocolVersion": "2024-11-05", "capabilities": {},
                         "clientInfo": {"name": "hermes-cannaai-system", "version": "1.0.0"}}})
        read_msg()
        send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        send({"jsonrpc": "2.0", "id": 2, "method": "tools/call",
              "params": {"name": "spectron_snapshot", "arguments": {}}})
        # The rig boots an emulator; allow up to ~5 minutes.
        import concurrent.futures
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as ex:
            msg = ex.submit(read_msg).result(timeout=330)
        if not msg:
            return _err("snapshot MCP server closed the stream")
        result = msg.get("result") or {}
        texts = [c.get("text", "") for c in result.get("content", []) if c.get("type") == "text"]
        return _clip("\n".join(texts) or json.dumps(result, default=str))
    except Exception as e:
        return _err(f"spectron_snapshot failed: {type(e).__name__}: {e}")
    finally:
        try:
            proc.terminate()
        except Exception:
            pass


def aci_set_port(args, **kwargs) -> str:
    if args.get("confirm") != "SET":
        return _err("aci_set_port changes real grow equipment and requires "
                    "confirm='SET' — pass it only when the user has explicitly "
                    "ordered this exact change. Nothing was run.")
    controller = (args.get("controller") or "").strip()
    port = args.get("port")
    if not controller or port is None:
        return _err("controller and port are required")
    argv = ["set", controller, str(port)]
    if args.get("level") is not None:
        argv += ["--level", str(int(args["level"]))]
    elif args.get("on"):
        argv += ["--on"]
    elif args.get("off"):
        argv += ["--off"]
    elif args.get("auto"):
        argv += ["--auto"]
    else:
        return _err("one of level / on / off / auto is required")
    rc, out, err = _run(_aci_cmd(), argv, timeout=180)
    if rc != 0:
        return _err((err or out).strip()[:800] or f"aci set failed rc={rc}")
    return json.dumps({"output": _clip(out.strip()),
                       "note": "trust the read-back in this output, not the write itself"})


# ---------------------------------------------------------------- CannaAI half

def cannaai_health(args, **kwargs) -> str:
    return _http_tool("/api/health-check", timeout=30)


def cannaai_today(args, **kwargs) -> str:
    return _http_tool("/api/grow/today", timeout=30)


def cannaai_plants(args, **kwargs) -> str:
    return _http_tool("/api/plants", timeout=30)


def cannaai_sensors_latest(args, **kwargs) -> str:
    return _http_tool("/api/sensors/data/latest", timeout=30)


def cannaai_alerts(args, **kwargs) -> str:
    return _http_tool("/api/alerts", timeout=30)


def cannaai_analyze(args, **kwargs) -> str:
    image_path = (args.get("image_path") or "").strip()
    if not image_path:
        return _err("image_path is required (a photo file on this machine)")
    p = Path(image_path).expanduser()
    if not p.exists():
        return _err(f"image not found: {p}")
    mime = mimetypes.guess_type(p.name)[0] or "image/jpeg"
    data_url = f"data:{mime};base64," + base64.b64encode(p.read_bytes()).decode()
    # leafSymptoms is a REQUIRED field in the analyze route's schema
    # (z.string(), no .optional()) — omitting it is an HTTP 400, which
    # is exactly what the first live plugin run hit (2026-12-05). The
    # route maps an empty value to 'No symptoms specified'; send that
    # default explicitly when the caller reports none.
    body: dict = {
        "plantImage": data_url,
        "leafSymptoms": (args.get("leafSymptoms") or "").strip()
        or "No symptoms specified",
    }
    for key in ("strain", "growthStage", "plantId"):
        if args.get(key):
            body[key] = args[key]
    # Environment context (v1.0.2): the analyze route scores an
    # environmentOptimal category, and without temperature/humidity it
    # scores conservatively ("inputs were limited") — Hermes measured
    # 75 via the plugin vs 92 with env data passed directly on
    # 2026-12-05. Forward whatever the caller measured (it usually
    # just read cannaai_aci_status / cannaai_spectron_sensors in the
    # same battery).
    for key in ("temperature", "humidity", "phLevel"):
        if args.get(key) is not None:
            body[key] = args[key]
    if args.get("medium"):
        body["medium"] = args["medium"]
    status, data = _http("POST", "/api/analyze", body=body, timeout=420)
    if status == 0:
        return _err(f"CannaAI backend unreachable at {_cannai_url()} ({data})")
    if status >= 400:
        return _err(f"POST /api/analyze returned HTTP {status}: {_clip(str(data))}")
    return _clip(json.dumps(data, default=str)) if not isinstance(data, str) else _clip(data)


# ---------------------------------------------------------------- schemas

_MATCH = {"type": "string", "description": "Controller name/code substring, e.g. 'tent'. Omit to target the first controller."}

ACI_STATUS = {
    "name": "cannaai_aci_status",
    "description": "AC Infinity controller status: inside/outside temperature, humidity and VPD for every controller, plus each port's name, current level and on/off state. Read-only; call this for current tent conditions.",
    "parameters": {"type": "object", "properties": {}, "required": []},
}

ACI_PROGRAM = {
    "name": "cannaai_aci_program",
    "description": "The controller's AI program: state (paused / AI running / timed work session), climate targets and selected ports. Read-only. Note: while the AI program runs it overrides individual port modes.",
    "parameters": {"type": "object", "properties": {"controller": _MATCH}, "required": []},
}

SPECTRON_SENSORS = {
    "name": "cannaai_spectron_sensors",
    "description": "Spectron camera sensors: leaf temperature (thermal center), thermal avg/min/max, the camera's own air temperature and humidity, and leaf-aware VPD. Read-only.",
    "parameters": {"type": "object", "properties": {}, "required": []},
}

SPECTRON_PHOTOS = {
    "name": "cannaai_spectron_photos",
    "description": "List the Spectron camera's cloud photos (timed shots) for the last N days (default 1). Pass download_dir to also download them there. Note: the cloud photo log only answers one calendar day per query; this tool already iterates days.",
    "parameters": {"type": "object", "properties": {
        "days": {"type": "integer", "description": "Days back to list (1-31, default 1)."},
        "download_dir": {"type": "string", "description": "Optional directory to download the photos into."},
    }, "required": []},
}

SPECTRON_SNAPSHOT = {
    "name": "cannaai_spectron_snapshot",
    "description": "Take an on-demand Spectron snapshot RIGHT NOW (main 4K + sub camera stills) via the vendor SDK rig. Takes ~1-5 minutes (emulator boot). The stills are session-only and do not appear in the cloud photo log.",
    "parameters": {"type": "object", "properties": {}, "required": []},
}

ACI_SET_PORT = {
    "name": "cannaai_aci_set_port",
    "description": "Change one controller port (level 0-10, on, off, or auto). SAFETY: this changes real grow equipment — a wrong light/fan change costs plants. Requires confirm='SET', passed only when the user explicitly ordered this exact change. The tool re-reads the port after writing; trust that read-back. On an AI-program controller, the program may override port modes while it runs.",
    "parameters": {"type": "object", "properties": {
        "controller": {"type": "string", "description": "Controller name/code substring."},
        "port": {"type": "integer", "description": "Port number."},
        "level": {"type": "integer", "description": "Level 0-10 (mutually exclusive with on/off/auto)."},
        "on": {"type": "boolean"}, "off": {"type": "boolean"}, "auto": {"type": "boolean"},
        "confirm": {"type": "string", "description": "Must be exactly 'SET'."},
    }, "required": ["controller", "port", "confirm"]},
}

CANNAI_HEALTH = {
    "name": "cannaai_health",
    "description": "CannaAI backend health: database, model-server reachability, scheduler status.",
    "parameters": {"type": "object", "properties": {}, "required": []},
}

CANNAI_TODAY = {
    "name": "cannaai_today",
    "description": "Today's grow overview from CannaAI: current crop, live climate, 24h stats, tasks, alerts, journal actions, recent analyses and the latest primary tent photo.",
    "parameters": {"type": "object", "properties": {}, "required": []},
}

CANNAI_PLANTS = {
    "name": "cannaai_plants",
    "description": "All plant records in CannaAI (strain, room, growth stage, health). Growth-stage records are kept in sync by the twice-daily grow checks.",
    "parameters": {"type": "object", "properties": {}, "required": []},
}

CANNAI_SENSORS_LATEST = {
    "name": "cannaai_sensors_latest",
    "description": "The latest stored sensor readings in CannaAI (climate + port states as ingested from the AC Infinity controllers).",
    "parameters": {"type": "object", "properties": {}, "required": []},
}

CANNAI_ALERTS = {
    "name": "cannaai_alerts",
    "description": "CannaAI alerts (climate out-of-band evaluations and other raised alerts).",
    "parameters": {"type": "object", "properties": {}, "required": []},
}

CANNAI_ANALYZE = {
    "name": "cannaai_analyze",
    "description": "Run CannaAI's vision analysis on a plant photo stored on this machine. Returns the structured diagnosis (health score, issues, recommendations). Can take up to a few minutes. If the model returns near-valid JSON with small syntax defects, the app's repair pass salvages it; a score-0 result with an 'Unstructured AI response' issue means the response could not be parsed — report that plainly instead of treating 0 as a health score.",
    "parameters": {"type": "object", "properties": {
        "image_path": {"type": "string", "description": "Path to the photo file on this machine."},
        "leafSymptoms": {"type": "string", "description": "What the grower is seeing on the leaves, if anything. The analyze API requires this field; it defaults to 'No symptoms specified' when omitted."},
        "temperature": {"type": "number", "description": "Optional current air temperature in °F at the plant. Pass it when you have it (e.g. from cannaai_aci_status in the same check) — the analysis scores environment optimality and scores conservatively without env data."},
        "humidity": {"type": "number", "description": "Optional current relative humidity % at the plant. Same note as temperature."},
        "phLevel": {"type": "number", "description": "Optional current pH, if measured."},
        "medium": {"type": "string", "description": "Optional growing medium, e.g. 'soil', 'coco'."},
        "strain": {"type": "string", "description": "Optional strain name for context."},
        "growthStage": {"type": "string", "description": "Optional growth stage for context, e.g. 'vegetative'."},
        "plantId": {"type": "string", "description": "Optional CannaAI plant id to attach the analysis to."},
    }, "required": ["image_path"]},
}


def make_handlers():
    return (aci_status, aci_program, spectron_sensors, spectron_photos,
            spectron_snapshot, aci_set_port, cannaai_health, cannaai_today,
            cannaai_plants, cannaai_sensors_latest, cannaai_alerts,
            cannaai_analyze)
