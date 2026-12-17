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
import copy
import json
import math
import mimetypes
import os
import shutil
import sys
import subprocess
import urllib.error
import urllib.parse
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


_URL_KEYS = ("cannai_url", "cannaai_url", "url")
_DEFAULT_URL = "http://127.0.0.1:3000"


def _cannai_url() -> str:
    """Effective CannaAI base URL. Same precedence as dashboard/plugin_api.py:
    CANNAAI_URL | CANNAI_URL  >  local_config.json  >  default."""
    env = (os.environ.get("CANNAAI_URL") or os.environ.get("CANNAI_URL") or "").strip()
    if env:
        return env.rstrip("/")
    cfg = _local_config()
    for key in _URL_KEYS:
        value = str(cfg.get(key) or "").strip()
        if value:
            return value.rstrip("/")
    return _DEFAULT_URL


_TRUST_PLAINTEXT_ENV = ("CANNAAI_TRUST_PLAINTEXT_TOKEN", "CANNAAI_TRUST_PLAINTEXT")


def _api_token() -> str:
    """The CannaAI API token, from env or a 0600 secrets file.

    Order: CANNAAI_API_TOKEN (or CANNAI_API_TOKEN) in the environment — which is
    how Hermes' .env is injected — then ~/.hermes/secrets/cannaai_api_token.
    The value is never logged, never returned in an API payload and never
    written into local_config.json.
    """
    for key in ("CANNAAI_API_TOKEN", "CANNAI_API_TOKEN"):
        value = (os.environ.get(key) or "").strip()
        if value:
            return value
    try:
        path = Path.home() / ".hermes" / "secrets" / "cannaai_api_token"
        if path.is_file():
            return path.read_text(encoding="utf-8").strip()
    except OSError:
        pass
    return ""


def _plaintext_token_allowed(url: str) -> bool:
    """Opt-in for sending the token over plain http:// to a host the owner trusts.

    Off by default: the token is for https and loopback only. An owner who runs
    CannaAI behind Tailscale on plain http can set CANNAAI_TRUST_PLAINTEXT_TOKEN=1
    (optionally with CANNAAI_TRUST_PLAINTEXT_HOSTS="host:port,host2" to name the
    hosts; unset means any host).
    """
    if not any((os.environ.get(k) or "").strip().lower() in ("1", "true", "yes", "on") for k in _TRUST_PLAINTEXT_ENV):
        return False
    allowed = (os.environ.get("CANNAAI_TRUST_PLAINTEXT_HOSTS") or "").strip().lower()
    if not allowed:
        return True
    try:
        netloc = urllib.parse.urlsplit(url).netloc.lower()
        host = (urllib.parse.urlsplit(url).hostname or "").lower()
    except Exception:  # noqa: BLE001
        return False
    names = {part.strip() for part in allowed.split(",") if part.strip()}
    return netloc in names or host in names


def _auth_headers(url: str = "") -> dict:
    """Bearer headers for CannaAI, only over a channel that can carry them.

    The token goes out for https anywhere and for plain http only to this
    machine — never in clear text across a LAN/Tailscale hop unless the owner
    explicitly opted in (CANNAAI_TRUST_PLAINTEXT_TOKEN=1).
    """
    token = _api_token()
    if not token:
        return {}
    target = url or _cannai_url()
    try:
        parts = urllib.parse.urlsplit(target)
        scheme, host = parts.scheme, (parts.hostname or "").lower()
    except Exception:  # noqa: BLE001 - an unparsable URL gets no credentials
        return {}
    if scheme == "https" or host in ("localhost", "127.0.0.1", "::1") or _plaintext_token_allowed(target):
        return {"Authorization": f"Bearer {token}", "X-CannaAI-API-Token": token}
    return {}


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


def _python3() -> str:
    """Interpreter for the AC Infinity / Spectron helper scripts.

    Prefer a python3 on PATH (Homebrew, pyenv, conda) and fall back to
    /usr/bin/python3 only when PATH has none — a hardcoded macOS path turned
    every aci_*/spectron_* call into a spawn error on other setups."""
    found = shutil.which("python3")
    if found:
        return found
    return "/usr/bin/python3" if Path("/usr/bin/python3").exists() else sys.executable


def _aci_cmd() -> list[str] | None:
    home = _aci_home()
    if home:
        return [_python3(), str(home / "aci.py")]
    wrapper = Path.home() / "bin" / "aci"
    if wrapper.exists():
        return [str(wrapper)]
    found = shutil.which("aci")
    return [found] if found else None


def _aci_photos_cmd() -> list[str] | None:
    home = _aci_home()
    if home and (home / "aci-photos.py").exists():
        return [_python3(), str(home / "aci-photos.py")]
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


# Honesty fields that must survive truncation of cannaai_analyze output:
# environmentCap (the backend's deterministic climate cap) and
# cannedSuspected (repeat-verdict flag). _clip head-slices at MAX_TEXT, so
# a large report blob serialized first used to push both fields past the
# cut entirely. _clip_analyze instead pins them at the top level and trims
# lower-priority bulk (long strings, then whole non-pinned keys) until the
# payload fits — the pinned fields are trimmed only as a last resort and
# their keys are never removed.
_PINNED_KEYS = ("environmentCap", "cannedSuspected")


def _honesty_fields(data):
    """Extract (environmentCap, cannedSuspected) from an analyze payload.

    Mirrors cannaai_scan: fields may sit on the analysis object or the
    response top level. Defaults match scan semantics ({} / False) so the
    keys are present in agent-visible output even when the backend omits
    them. Values are preserved verbatim when present.
    """
    if not isinstance(data, dict):
        return {}, False
    analysis = data.get("analysis") if isinstance(data.get("analysis"), dict) else {}
    env_cap = analysis.get("environmentCap")
    if not isinstance(env_cap, dict) and isinstance(data.get("environmentCap"), dict):
        env_cap = data["environmentCap"]
    if not isinstance(env_cap, dict):
        env_cap = {}
    canned = analysis.get("cannedSuspected")
    if canned is None:
        canned = data.get("cannedSuspected")
    if canned is None:
        canned = False
    return env_cap, canned


def _get_at_path(obj, path):
    for part in path:
        obj = obj[part]
    return obj


def _set_at_path(obj, path, value):
    parent = _get_at_path(obj, path[:-1])
    parent[path[-1]] = value


def _largest_string_path(obj, path=()):
    """Path of the longest string value, skipping pinned subtrees."""
    best = None

    def walk(node, cur):
        nonlocal best
        if isinstance(node, str):
            if cur and (cur[0] in _PINNED_KEYS or cur[-1] in _PINNED_KEYS):
                return
            if best is None or len(node) > best[0]:
                best = (len(node), cur)
        elif isinstance(node, dict):
            for k, v in node.items():
                walk(v, cur + (k,))
        elif isinstance(node, list):
            for i, v in enumerate(node):
                walk(v, cur + (i,))

    walk(obj, path)
    return best[1] if best else None


def _clip_analyze(data) -> str:
    """Serialize an /api/analyze payload guaranteeing the honesty fields.

    Payloads that already fit are returned with only the pinned top-level
    keys added/setdefaulted (nested originals untouched). Oversize
    payloads are trimmed structurally — largest non-pinned strings first
    (halved each pass), then largest non-pinned top-level keys — until the
    JSON fits MAX_TEXT, so environmentCap/cannedSuspected survive at any
    payload size. They are shrunk only if nothing else remains, and their
    keys are never dropped.
    """
    if isinstance(data, str):
        try:
            parsed = json.loads(data)
        except Exception:
            parsed = None
        if not isinstance(parsed, dict):
            if len(data) <= MAX_TEXT:
                return data
            return json.dumps({
                "environmentCap": {}, "cannedSuspected": False,
                "_truncated": True,
                "rawTruncated": data[: max(0, MAX_TEXT - 200)],
            }, default=str)
        data = parsed

    if not isinstance(data, dict):
        return _clip(json.dumps(data, default=str))

    env_cap, canned = _honesty_fields(data)
    working = copy.deepcopy(data)
    working["environmentCap"] = copy.deepcopy(env_cap)
    working["cannedSuspected"] = copy.deepcopy(canned)
    text = json.dumps(working, default=str)
    if len(text) <= MAX_TEXT:
        return text

    working["_truncated"] = (
        f"payload exceeded {MAX_TEXT} chars ({len(text)} total); "
        "bulk fields trimmed, environmentCap/cannedSuspected preserved verbatim")

    def _size() -> int:
        return len(json.dumps(working, default=str))

    # Phase 1: halve the largest non-pinned string until it fits or no
    # meaningfully large string remains.
    while _size() > MAX_TEXT:
        path = _largest_string_path(working)
        if path is None:
            break
        value = _get_at_path(working, path)
        if len(value) <= 64:
            break
        _set_at_path(working, path, value[: max(64, len(value) // 2)])

    # Phase 2: drop the largest non-pinned top-level keys one at a time.
    while _size() > MAX_TEXT:
        droppable = [k for k in working
                     if k not in _PINNED_KEYS and k != "_truncated"]
        if not droppable:
            break
        biggest = max(droppable,
                      key=lambda k: len(json.dumps(working[k], default=str)))
        del working[biggest]

    # Phase 3 (last resort): only the pinned keys remain and still do not
    # fit (e.g. a gigantic environmentCap value). Shrink their contents —
    # keys always stay.
    if _size() > MAX_TEXT:
        working["cannedSuspected"] = bool(working["cannedSuspected"])
        env = working.get("environmentCap")
        if isinstance(env, dict):
            for k, v in list(env.items()):
                if isinstance(v, str) and len(v) > 32:
                    env[k] = v[:32]
                elif isinstance(v, list):
                    env[k] = v[:1]
        while _size() > MAX_TEXT and isinstance(working.get("environmentCap"), dict) \
                and working["environmentCap"]:
            working["environmentCap"].pop(next(iter(working["environmentCap"])))
        if _size() > MAX_TEXT:
            working["environmentCap"] = {}

    return json.dumps(working, default=str)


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


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse redirects on the tool path too.

    urllib re-sends the request headers to a redirect target, so a CannaAI that
    answers 302 would hand the API token to whatever host it names — over plain
    http, with no opt-in. The dashboard half (dashboard/cannaai_api/core.py) uses
    the same class; tools.py stays standalone so the two copies must match.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


def _opener():
    return urllib.request.build_opener(_NoRedirect())


def _http(method: str, path: str, body: dict | None = None, timeout: int = 60):
    """One HTTP call to the CannaAI backend. Returns (status, parsed-or-text)."""
    url = _cannai_url() + path
    data = None
    headers = {"Accept": "application/json", **_auth_headers(url)}
    if body is not None:
        try:
            data = json.dumps(body, default=str).encode()
        except Exception as e:  # noqa: BLE001 - never raise into the agent loop
            return 0, f"could not encode request body: {type(e).__name__}: {e}"
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with _opener().open(req, timeout=timeout) as resp:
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
    try:
        days = int(args.get("days") or 1)
    except (TypeError, ValueError):
        return _err("days must be a whole number between 1 and 31")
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
        [_python3(), str(server)],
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
        texts = [c.get("text", "") for c in result.get("content", [])
                 if isinstance(c, dict) and c.get("type") == "text"]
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
        try:
            level = int(args["level"])
        except (TypeError, ValueError):
            return _err("level must be a whole number (e.g. 5)")
        if level < 0 or level > 10:
            return _err("level must be between 0 and 10")
        argv += ["--level", str(level)]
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


def _mcp_call(tool_name: str, arguments: dict | None = None, timeout: int = 330):
    """Call one ACI MCP tool over stdio. Returns (structured, text, error)."""
    server = _aci_mcp_server()
    if server is None:
        return None, "", "the ACI MCP server (mcp/server.py) was not found. Set ACI_MCP_SERVER or aci_mcp_server in local_config.json."
    proc = subprocess.Popen(
        [_python3(), str(server)],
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
              "params": {"name": tool_name, "arguments": arguments or {}}})
        import concurrent.futures
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as ex:
            msg = ex.submit(read_msg).result(timeout=timeout)
        if not msg:
            return None, "", f"{tool_name} MCP server closed the stream"
        result = msg.get("result") or {}
        texts = [c.get("text", "") for c in result.get("content", []) if isinstance(c, dict) and c.get("type") == "text"]
        text = "\n".join(texts)
        if result.get("isError"):
            return None, text, text or f"{tool_name} failed"
        structured = result.get("structuredContent")
        return structured if isinstance(structured, dict) else None, text, None
    except Exception as e:
        return None, "", f"{tool_name} failed: {type(e).__name__}: {e}"
    finally:
        try:
            proc.terminate()
        except Exception:
            pass


def _spectron_snapshot_structured():
    """Run the on-demand Spectron snapshot and return (structured, text, error)."""
    # The rig boots an ephemeral Android emulator; allow up to ~5.5 minutes.
    return _mcp_call("spectron_snapshot", {}, timeout=340)


def _extract_snapshot_path(structured: dict | None, text: str, camera: str) -> str | None:
    if isinstance(structured, dict):
        shot = structured.get("snapshot") if isinstance(structured.get("snapshot"), dict) else {}
        for key in (camera, "main", "sub"):
            item = shot.get(key)
            if isinstance(item, dict) and item.get("path"):
                return str(item["path"])
    # Fallback: parse the human text lines ("main: /path (...)").
    prefix = camera + ":"
    for line in (text or "").splitlines():
        stripped = line.strip()
        if stripped.startswith(prefix):
            rest = stripped[len(prefix):].strip()
            path = rest.split(" (", 1)[0].strip()
            if path:
                return path
    return None


# Why the last _find_plant / _latest_environment came back empty — cleared on a
# good lookup, read by the scan job so "no plant found" can say what happened
# instead of silently scanning "the tent".
_plants_lookup_error: str = ""
_environment_lookup_error: str = ""


def _find_plant(args: dict) -> tuple[dict | None, list[dict]]:
    global _plants_lookup_error
    _plants_lookup_error = ""
    status, data = _http("GET", "/api/plants", timeout=30)
    plants: list[dict] = []
    if not status:
        _plants_lookup_error = f"could not reach CannaAI at {_cannai_url()}: {str(data)[:160]}"
    elif status >= 400:
        _plants_lookup_error = f"GET /api/plants returned HTTP {status}: {str(data)[:160]}"
    elif not isinstance(data, dict):
        _plants_lookup_error = f"GET /api/plants returned an unexpected body ({type(data).__name__})"
    else:
        payload = data.get("data") if isinstance(data.get("data"), dict) else data
        raw = payload.get("plants") if isinstance(payload, dict) else None
        if not isinstance(raw, list) and isinstance(data.get("data"), list):
            raw = data.get("data")
        if isinstance(raw, list):
            plants = [p for p in raw if isinstance(p, dict)]
        if not plants:
            _plants_lookup_error = ("GET /api/plants answered but returned no plant list "
                                    "(older CannaAI build or a changed response shape)" if not isinstance(raw, list)
                                    else "CannaAI reports no plants")
    active = [p for p in plants if p.get("isActive", p.get("active", True)) is not False]
    wanted_id = str(args.get("plantId") or "").strip()
    wanted_name = str(args.get("plantName") or "").strip().lower()
    match = None
    if wanted_id:
        match = next((p for p in plants if str(p.get("id")) == wanted_id), None)
    elif wanted_name:
        match = next((p for p in plants if str(p.get("name") or "").strip().lower() == wanted_name), None)
        if match is None:
            match = next((p for p in plants if wanted_name in str(p.get("name") or "").strip().lower()), None)
    if match is None and not wanted_id and not wanted_name and len(active) == 1:
        match = active[0]
    return match, active


def _latest_environment() -> tuple[float | None, float | None]:
    global _environment_lookup_error
    _environment_lookup_error = ""
    status, data = _http("GET", "/api/sensors/data/latest", timeout=30)
    if not status:
        _environment_lookup_error = f"sensor endpoint unreachable at {_cannai_url()}"
        return None, None
    if status >= 400:
        _environment_lookup_error = f"GET /api/sensors/data/latest returned HTTP {status}"
        return None, None
    if not isinstance(data, dict):
        _environment_lookup_error = "GET /api/sensors/data/latest returned an unexpected body"
        return None, None
    payload = data.get("data") if isinstance(data.get("data"), dict) else {}
    for sensor in payload.values():
        if not isinstance(sensor, dict):
            continue
        d = sensor.get("data") if isinstance(sensor.get("data"), dict) else {}
        temp = d.get("temperature", sensor.get("reading"))
        hum = d.get("humidity")
        if isinstance(temp, (int, float)) or isinstance(hum, (int, float)):
            return (float(temp) if isinstance(temp, (int, float)) else None,
                    float(hum) if isinstance(hum, (int, float)) else None)
    return None, None


def _upload_plant_image(plant_id: str, image_path: Path, description: str) -> dict:
    """Best-effort multipart upload of a captured still to a CannaAI plant."""
    import uuid
    boundary = "----hermescannaai" + uuid.uuid4().hex
    mime = mimetypes.guess_type(image_path.name)[0] or "image/jpeg"
    try:
        raw = image_path.read_bytes()
    except Exception as e:
        return {"success": False, "error": f"could not read photo: {e}"}
    parts: list[bytes] = []

    def clean(value: str) -> str:
        """A CR/LF or a quote in a header value would corrupt the multipart body."""
        return str(value).replace("\r", " ").replace("\n", " ").replace('"', "'")[:500]

    def field(name: str, value: str):
        parts.append((f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{clean(value)}\r\n").encode())
    field("description", description[:500])
    field("type", "overview")
    field("isPrimary", "true")
    parts.append((f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{clean(image_path.name)}\"\r\nContent-Type: {mime}\r\n\r\n").encode() + raw + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    body = b"".join(parts)
    url = _cannai_url() + "/api/plants/" + urllib.parse.quote(plant_id, safe="") + "/images"
    req = urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": f"multipart/form-data; boundary={boundary}",
        "Accept": "application/json",
        **_auth_headers(url),
    })
    try:
        with _opener().open(req, timeout=120) as resp:
            txt = resp.read().decode("utf-8", "replace")
            try:
                return json.loads(txt)
            except Exception:
                return {"success": True, "status": resp.status}
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", "replace")[:300]
        except Exception:
            pass
        return {"success": False, "error": f"HTTP {e.code}: {detail}"}
    except Exception as e:
        return {"success": False, "error": str(e)[:300]}


def _image_data_url(p: Path) -> str:
    mime = mimetypes.guess_type(p.name)[0] or "image/jpeg"
    return f"data:{mime};base64," + base64.b64encode(p.read_bytes()).decode()


def cannaai_scan(args, **kwargs) -> str:
    """Take a fresh Spectron photo, analyze it in CannaAI, return the full report."""
    camera = str(args.get("camera") or "main").strip().lower()
    if camera not in ("main", "sub"):
        return _err("camera must be 'main' or 'sub'")
    structured, snap_text, snap_err = _spectron_snapshot_structured()
    if snap_err:
        return _err("Spectron snapshot failed: " + snap_err)
    image_path_str = _extract_snapshot_path(structured, snap_text, camera)
    if not image_path_str:
        return _err("Spectron snapshot returned no " + camera + " photo path. Output: " + _clip(snap_text))
    image_path = Path(image_path_str).expanduser()
    if not image_path.exists():
        return _err(f"snapshot photo missing on disk: {image_path}")

    # Two-view (v1.2.3): a main scan also carries the under-canopy still.
    # The snapshot rig captures main + sub in one call, so the sub path is
    # already in this result — no second snapshot needed. A missing or
    # unreadable sub still degrades to a single-view scan with a note,
    # never a failed scan.
    under_canopy_path: Path | None = None
    under_canopy_note = None
    if camera == "main":
        sub_str = _extract_snapshot_path(structured, snap_text, "sub")
        if sub_str:
            sub_path = Path(sub_str).expanduser()
            if sub_path.exists():
                under_canopy_path = sub_path
            else:
                under_canopy_note = f"under-canopy photo missing on disk: {sub_path}; single-view scan"
        else:
            under_canopy_note = "snapshot returned no under-canopy (sub) photo; single-view scan"

    plant, active_plants = _find_plant(args)
    temperature, humidity = _latest_environment()
    if args.get("temperature") is not None:
        temperature = args.get("temperature")
    if args.get("humidity") is not None:
        humidity = args.get("humidity")

    mime = mimetypes.guess_type(image_path.name)[0] or "image/jpeg"
    photo_bytes = base64.b64encode(image_path.read_bytes())
    photo_size = image_path.stat().st_size  # snapshot now: the file may vanish mid-POST
    data_url = f"data:{mime};base64," + photo_bytes.decode()
    body: dict = {
        "plantImage": data_url,
        "leafSymptoms": (args.get("leafSymptoms") or "").strip() or "No symptoms specified",
        "observationScope": "single-plant" if plant else "multiple-plants",
    }
    if under_canopy_path is not None:
        try:
            body["underCanopyImage"] = _image_data_url(under_canopy_path)
        except Exception as e:
            under_canopy_note = f"could not read under-canopy photo {under_canopy_path}: {e}; single-view scan"
    if plant:
        body["plantId"] = plant.get("id")
        strain_val = plant.get("strain")
        if isinstance(strain_val, dict):
            strain_val = strain_val.get("name")
        if strain_val:
            body["strain"] = str(strain_val)
        if plant.get("stage"):
            body["growthStage"] = str(plant["stage"])
    for key in ("strain", "growthStage", "medium", "additionalNotes", "model"):
        if args.get(key):
            val = args[key]
            if isinstance(val, dict):
                val = val.get("name")
            if val:
                body[key] = str(val)
    if temperature is not None:
        body["temperature"] = temperature
    if humidity is not None:
        body["humidity"] = humidity
    if args.get("phLevel") is not None:
        body["phLevel"] = args["phLevel"]
    if args.get("urgency"):
        body["urgency"] = args["urgency"]

    status, data = _http("POST", "/api/analyze", body=body, timeout=420)
    if status == 0:
        return _err(f"CannaAI backend unreachable at {_cannai_url()} ({data})")
    if status >= 400:
        return _err(f"POST /api/analyze returned HTTP {status}: {_clip(str(data))}")

    analysis = data.get("analysis") if isinstance(data, dict) and isinstance(data.get("analysis"), dict) else {}
    meta = data.get("metadata") if isinstance(data, dict) and isinstance(data.get("metadata"), dict) else {}
    provider_block = data.get("provider") if isinstance(data, dict) and isinstance(data.get("provider"), dict) else {}

    # Best-effort: attach the fresh photo to the plant so it shows in CannaAI.
    image_upload = {"skipped": True}
    if plant and plant.get("id"):
        image_upload = _upload_plant_image(
            str(plant["id"]), image_path,
            f"Spectron {camera} scan — {analysis.get('diagnosis') or 'plant analysis'}"[:400],
        )

    issues_out = []
    for key in ("detectedIssues", "potentialIssues", "issues", "causes"):
        val = analysis.get(key)
        if isinstance(val, list):
            for item in val:
                if isinstance(item, dict):
                    name = item.get("name") or item.get("issue") or item.get("title")
                    if name and not str(name).strip().lower().startswith("healthy"):
                        issues_out.append(str(name))
                elif item and not str(item).strip().lower().startswith("healthy"):
                    issues_out.append(str(item))
            if issues_out:
                break

    # Score-integrity fields (CannaAI backend fix, 2026-12-15): surface the
    # canned-verdict flag, and when the deterministic environment cap moved
    # the score, the model's raw score next to the capped healthScore. The
    # fields may sit on the analysis object or the response top level.
    env_cap = analysis.get("environmentCap")
    if not isinstance(env_cap, dict) and isinstance(data, dict):
        env_cap = data.get("environmentCap")
    if not isinstance(env_cap, dict):
        env_cap = {}
    canned = analysis.get("cannedSuspected")
    if canned is None and isinstance(data, dict):
        canned = data.get("cannedSuspected")

    summary = {
        "diagnosis": analysis.get("diagnosis"),
        "healthScore": analysis.get("healthScore"),
        "severity": analysis.get("severity"),
        "urgency": analysis.get("urgency"),
        "confidence": analysis.get("confidence"),
        "issues": issues_out[:12],
        "model": meta.get("model"),
        "provider": provider_block.get("used"),
        "cannedSuspected": bool(canned),
    }
    if env_cap.get("capApplied"):
        summary["modelScore"] = env_cap.get("modelScore")
        summary["healthScoreNote"] = (
            "healthScore was capped by the deterministic environment cap; "
            "modelScore is the model's raw (uncapped) score")

    plant_out = None
    if plant:
        strain_name = plant.get("strain")
        if isinstance(strain_name, dict):
            strain_name = strain_name.get("name")
        plant_out = {
            "id": plant.get("id"),
            "name": plant.get("name"),
            "strain": str(strain_name) if strain_name else None,
            "stage": plant.get("stage"),
        }

    import datetime as _dt
    now = _dt.datetime.now(_dt.timezone.utc)
    scan_id = "scan-" + now.strftime("%Y%m%dT%H%M%SZ")
    scan_dir = Path.home() / ".hermes" / "cache" / "cannaai-scans"
    report_path = None
    try:
        scan_dir.mkdir(parents=True, exist_ok=True)
        report_path = scan_dir / (scan_id + ".json")
        report_path.write_text(json.dumps({
            "scanId": scan_id,
            "capturedAt": now.isoformat(),
            "camera": camera,
            "photo": {"path": str(image_path), "bytes": photo_size,
                      "underCanopyPath": str(under_canopy_path) if under_canopy_path else None,
                      "underCanopyNote": under_canopy_note},
            "plant": plant_out,
            "environment": {"temperature": temperature, "humidity": humidity},
            "summary": summary,
            "fullResponse": data,
        }, indent=2, default=str))
    except Exception:
        report_path = None

    out = {
        "success": True,
        "scanId": scan_id,
        "capturedAt": now.isoformat(),
        "camera": camera,
        "photo": {"mainPath": image_path_str, "path": str(image_path), "bytes": photo_size,
                  "underCanopyPath": str(under_canopy_path) if under_canopy_path else None},
        "underCanopyNote": under_canopy_note,
        "plant": plant_out,
        "activePlants": [{"id": p.get("id"), "name": p.get("name")} for p in active_plants],
        "environment": {"temperature": temperature, "humidity": humidity},
        "model": meta.get("model"),
        "provider": provider_block.get("used"),
        "summary": summary,
        "report": analysis,
        "fullReportPath": str(report_path) if report_path else None,
        "photoAttachedToPlant": image_upload,
        "analysisSavedInCannaAI": bool(plant),
    }
    # Full report to the agent — do not clip the parsed report. If the combined
    # payload is enormous, the full JSON is also on disk at fullReportPath.
    text = json.dumps(out, default=str, indent=1)
    if len(text) > 60000:
        out["report"] = {k: analysis.get(k) for k in list(analysis.keys())[:30]}
        out["note"] = f"Full report JSON saved to {report_path} (payload exceeded 60k inline cap)."
        text = json.dumps(out, default=str, indent=1)
    return text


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
    # Two-view (v1.2.3): the backend analyzes an under-canopy companion
    # photo alongside the main one when it gets `underCanopyImage`. An
    # explicit under_canopy_image_path wins; otherwise auto-pair by the
    # Spectron naming convention — '<name>-spectron.jpg' sits next to
    # '<name>-spectron-bottom.jpg'. A missing sibling is not an error:
    # the analysis just runs single-view.
    under_arg = (args.get("under_canopy_image_path") or "").strip()
    under_path: Path | None = None
    if under_arg:
        under_path = Path(under_arg).expanduser()
        if not under_path.exists():
            return _err(f"under-canopy image not found: {under_path}")
    elif p.name.endswith("-spectron.jpg"):
        sibling = p.with_name(p.name[: -len("-spectron.jpg")] + "-spectron-bottom.jpg")
        if sibling.exists():
            under_path = sibling
    if under_path is not None:
        body["underCanopyImage"] = _image_data_url(under_path)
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
    return _clip_analyze(data)


_URGENCIES = ("none", "low", "moderate", "high", "critical")


def _clip_json(value, limit: int) -> str:
    """A JSON-or-str shorthand for one list entry, clipped to `limit` chars."""
    try:
        text = json.dumps(value, default=str, sort_keys=True)
    except Exception:  # noqa: BLE001
        text = str(value)
    return text[:limit]


def _mutate_tool(method: str, path: str, body: dict | None = None, timeout: int = 30) -> str:
    status, data = _http(method, path, body=body, timeout=timeout)
    if status == 0:
        return _err(f"CannaAI backend unreachable at {_cannai_url()} ({data})")
    if status >= 400:
        return _err(f"{method} {path} returned HTTP {status}: {_clip(str(data))}")
    return _clip(json.dumps(data, default=str)) if not isinstance(data, str) else _clip(data)


def cannaai_clear_alerts(args, **kwargs) -> str:
    if args.get("confirm") != "CLEAR":
        return _err("cannaai_clear_alerts deletes alerts and requires confirm='CLEAR' — "
                    "pass it only when the user explicitly asked to clear CannaAI alerts. "
                    "Nothing was cleared.")
    scope = "open" if str(args.get("scope") or "all").strip().lower() == "open" else "all"
    path = "/api/alerts" + ("?acknowledged=false" if scope == "open" else "")
    return _mutate_tool("DELETE", path)


def cannaai_ack_alert(args, **kwargs) -> str:
    alert_id = str(args.get("alert_id") or "").strip()
    if not alert_id:
        return _err("alert_id is required")
    acknowledged = args.get("acknowledged", True)
    if not isinstance(acknowledged, bool):
        acknowledged = True
    return _mutate_tool("PUT", "/api/alerts/" + urllib.parse.quote(alert_id, safe=""),
                        {"acknowledged": acknowledged})


def cannaai_add_task(args, **kwargs) -> str:
    title = str(args.get("title") or "").strip()
    if not title:
        return _err("title is required")
    body: dict = {"title": title[:200]}
    for key in ("description", "type", "priority", "plantId"):
        if args.get(key):
            body[key] = str(args[key])[:200]
    return _mutate_tool("POST", "/api/tasks", body)


def cannaai_complete_task(args, **kwargs) -> str:
    task_id = str(args.get("task_id") or "").strip()
    if not task_id:
        return _err("task_id is required")
    body = {"notes": str(args["notes"])[:5000]} if args.get("notes") else {}
    return _mutate_tool("POST", "/api/tasks/" + urllib.parse.quote(task_id, safe="") + "/complete", body)


def cannaai_log_journal(args, **kwargs) -> str:
    description = str(args.get("description") or "").strip()
    if not description:
        return _err("description is required")
    entry_type = str(args.get("type") or "observation").strip() or "observation"
    body: dict = {"type": entry_type[:60], "description": description[:4000], "status": "completed"}
    if args.get("plantId"):
        body["plantId"] = str(args.get("plantId"))
    return _mutate_tool("POST", "/api/actions", body)


def cannaai_record_verdict(args, **kwargs) -> str:
    """Record an external agent's plant assessment on CannaAI's timeline.

    POST /api/plants/<id>/analyses — the write half the Hermes-agent scan was
    missing: without it the plant's newest analysis stayed the last LM Studio
    run and /api/grow/today never showed the agent's reading.
    """
    plant_id = str(args.get("plant_id") or "").strip()
    if not plant_id:
        return _err("plant_id is required — call cannaai_plants to get the plant's id")
    if plant_id in (".", ".."):
        # quote(safe="") leaves '.' alone, and /api/plants/../analyses normalises
        # to a different route on the server.
        return _err("plant_id must be the plant's id, not '.' or '..'")
    diagnosis = str(args.get("diagnosis") or "").strip()
    score_raw = args.get("health_score")
    score = None
    if score_raw is not None and score_raw != "":
        if isinstance(score_raw, bool):
            return _err("health_score must be a number between 0 and 100, not true/false")
        try:
            score = float(score_raw)
        except (TypeError, ValueError):
            return _err("health_score must be a number between 0 and 100")
        if not math.isfinite(score) or not 0 <= score <= 100:
            return _err("health_score must be between 0 and 100")
    if not diagnosis and score is None:
        return _err("give a diagnosis and/or a health_score (0-100) so the record is useful")
    body: dict = {"provider": "hermes-agent"}
    if diagnosis:
        body["diagnosis"] = diagnosis[:8000]
    if score is not None:
        body["healthScore"] = score
    urgency = str(args.get("urgency") or "").strip().lower()
    if urgency:
        if urgency not in _URGENCIES:
            return _err("urgency must be one of: " + ", ".join(_URGENCIES))
        body["urgency"] = urgency
    conf_raw = args.get("confidence")
    if conf_raw is not None and conf_raw != "":
        if isinstance(conf_raw, bool):
            return _err("confidence must be a number (0-1 or 0-100), not true/false")
        try:
            conf = float(conf_raw)
        except (TypeError, ValueError):
            return _err("confidence must be a number (0-1 or 0-100)")
        if not math.isfinite(conf) or conf < 0 or conf > 100:
            return _err("confidence must be between 0 and 1 (or 0 and 100)")
        body["confidence"] = conf if conf <= 1 else conf / 100.0
    issues = args.get("issues")
    if isinstance(issues, str) and issues.strip():
        issues = [issues.strip()]
    if isinstance(issues, list):
        clean: list = []
        for item in issues[:50]:
            if isinstance(item, dict):
                clean.append(_clip_json(item, 500))
            else:
                clean.append(str(item)[:500])
        body["issues"] = clean
    recs = args.get("recommendations")
    if isinstance(recs, str) and recs.strip():
        recs = [recs.strip()]
    if isinstance(recs, list):
        body["recommendations"] = [str(r)[:2000] for r in recs][:25]
    if args.get("scan_id"):
        body["scanId"] = str(args.get("scan_id"))[:120]
    if args.get("model"):
        body["model"] = str(args.get("model"))[:120]
    path = "/api/plants/" + urllib.parse.quote(plant_id, safe="") + "/analyses"
    status, data = _http("POST", path, body=body, timeout=30)
    if status == 0:
        return _err(f"CannaAI backend unreachable at {_cannai_url()} ({data}) — verdict NOT recorded")
    if status == 404:
        return _err(f"POST {path} returned HTTP 404 — either no plant has that id, or this CannaAI "
                    "build has no /api/plants/<id>/analyses route (it needs the build with POST "
                    "/api/plants/[id]/analyses). The verdict was NOT recorded.")
    if status >= 400:
        return _err(f"POST {path} returned HTTP {status}: {_clip(str(data))} — verdict NOT recorded")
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

CANNAI_SCAN = {
    "name": "cannaai_scan",
    "description": "One-step CannaAI plant scan: takes a FRESH on-demand photo with the Spectron tent camera, sends it to CannaAI's vision analysis (using the currently selected analysis model and live tent temp/RH), attaches the photo and result to the plant, and returns the FULL structured health report to you (diagnosis, health score, severity, confidence, detected issues, detailed report fields, recommendations, photo path, and a saved full-report JSON path). A 'main' scan is two-view: the under-canopy (sub) still from the same snapshot rides along as a second view so lower-canopy symptoms are visible to the model (noted in the result if the sub still is unavailable). The summary carries cannedSuspected (true when the model's verdict looks like a repeat of previous runs) and, when the backend's deterministic environment cap moved the score, modelScore with a note that healthScore was climate-capped. Takes about 1–6 minutes because the camera rig boots an emulator and the vision model runs. Use when the user asks to scan a plant, scan the tent, take a photo and analyze it, or run a CannaAI health check.",
    "parameters": {"type": "object", "properties": {
        "plantName": {"type": "string", "description": "Optional plant name to target (e.g. 'PK2-4'). Exact or partial match. If omitted and only one plant is active, that plant is used; otherwise the scan runs unattached and returns the active plant list."},
        "plantId": {"type": "string", "description": "Optional CannaAI plant id to target (takes priority over plantName)."},
        "camera": {"type": "string", "enum": ["main", "sub"], "description": "Spectron camera still to analyze: main (default, top/canopy view) or sub (under-canopy view)."},
        "leafSymptoms": {"type": "string", "description": "Optional symptoms the grower reports. Defaults to 'No symptoms specified'."},
        "additionalNotes": {"type": "string", "description": "Optional extra context for the analysis."},
        "model": {"type": "string", "description": "Optional model id override. Normally omit — CannaAI uses the analysis model selected in CannaAI / the Hermes model picker."},
        "urgency": {"type": "string", "enum": ["low", "medium", "high", "critical"], "description": "Optional urgency hint."},
        "temperature": {"type": "number", "description": "Optional air temperature °F override; otherwise the latest CannaAI sensor reading is used."},
        "humidity": {"type": "number", "description": "Optional relative humidity % override; otherwise the latest CannaAI sensor reading is used."},
        "phLevel": {"type": "number", "description": "Optional pH reading."},
        "medium": {"type": "string", "description": "Optional grow medium."},
    }, "required": []},
}

CANNAI_ANALYZE = {
    "name": "cannaai_analyze",
    "description": "Run CannaAI's vision analysis on a plant photo stored on this machine. Returns the structured diagnosis (health score, issues, recommendations). Two-view: pass under_canopy_image_path for an under-canopy companion photo and both views are analyzed together; a Spectron '<name>-spectron.jpg' photo also auto-pairs its '<name>-spectron-bottom.jpg' sibling when one sits next to it. Can take up to a few minutes. If the model returns near-valid JSON with small syntax defects, the app's repair pass salvages it; a score-0 result with an 'Unstructured AI response' issue means the response could not be parsed — report that plainly instead of treating 0 as a health score.",
    "parameters": {"type": "object", "properties": {
        "image_path": {"type": "string", "description": "Path to the photo file on this machine."},
        "under_canopy_image_path": {"type": "string", "description": "Optional path to an under-canopy companion photo of the same plants; sent with the main photo for a two-view analysis. Spectron '-spectron.jpg' photos auto-pair their '-spectron-bottom.jpg' sibling even without this arg."},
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


CANNAI_CLEAR_ALERTS = {
    "name": "cannaai_clear_alerts",
    "description": "Clear CannaAI alerts. DESTRUCTIVE: deletes alert rows (scope='open' clears only unacknowledged ones, scope='all' — the default — clears every alert). Requires confirm='CLEAR', passed only when the user explicitly asked to clear alerts.",
    "parameters": {"type": "object", "properties": {
        "scope": {"type": "string", "enum": ["all", "open"], "description": "Which alerts to clear (default all)."},
        "confirm": {"type": "string", "description": "Must be exactly 'CLEAR'."},
    }, "required": ["confirm"]},
}

CANNAI_ACK_ALERT = {
    "name": "cannaai_ack_alert",
    "description": "Acknowledge (or un-acknowledge) one CannaAI alert by id so it leaves the open-alert count.",
    "parameters": {"type": "object", "properties": {
        "alert_id": {"type": "string", "description": "Alert id."},
        "acknowledged": {"type": "boolean", "description": "True to acknowledge (default), false to reopen."},
    }, "required": ["alert_id"]},
}

CANNAI_ADD_TASK = {
    "name": "cannaai_add_task",
    "description": "Add a task to CannaAI's grow task list (e.g. 'Water the 3x3 tent').",
    "parameters": {"type": "object", "properties": {
        "title": {"type": "string", "description": "Task title."},
        "description": {"type": "string", "description": "Optional notes."},
        "type": {"type": "string", "description": "Optional task type (watering, feeding, maintenance, ...)."},
        "priority": {"type": "string", "description": "Optional priority (low, medium, high, urgent)."},
        "plantId": {"type": "string", "description": "Optional plant id to attach the task to."},
    }, "required": ["title"]},
}

CANNAI_COMPLETE_TASK = {
    "name": "cannaai_complete_task",
    "description": "Mark a CannaAI grow task as completed by id.",
    "parameters": {"type": "object", "properties": {
        "task_id": {"type": "string", "description": "Task id."},
        "notes": {"type": "string", "description": "Optional completion notes."},
    }, "required": ["task_id"]},
}

CANNAI_LOG_JOURNAL = {
    "name": "cannaai_log_journal",
    "description": "Add a grow journal entry (watering, feeding, observation, defoliation, ...) to CannaAI's grow log.",
    "parameters": {"type": "object", "properties": {
        "description": {"type": "string", "description": "What happened / what was observed."},
        "type": {"type": "string", "description": "Entry type: observation (default), watering, feeding, defoliation, transplant, training, harvest."},
        "plantId": {"type": "string", "description": "Optional plant id; omit for the whole crop."},
    }, "required": ["description"]},
}


CANNAI_RECORD_VERDICT = {
    "name": "cannaai_record_verdict",
    "description": "Record your own visual assessment of a plant on CannaAI's timeline (POST /api/plants/<id>/analyses). Call this after a Hermes-mode scan so the plant's newest analysis, health trend and /api/grow/today show your reading instead of the last local-LLM run. Writes one analysis record; does not change alerts or equipment.",
    "parameters": {"type": "object", "properties": {
        "plant_id": {"type": "string", "description": "Target plant id (cannaai_plants lists ids)."},
        "health_score": {"type": "number", "description": "Overall health 0-100."},
        "diagnosis": {"type": "string", "description": "Your grower-style verdict: health, visible issues, bud development, limitations."},
        "urgency": {"type": "string", "description": "none, low, moderate, high or critical."},
        "confidence": {"type": "number", "description": "Confidence 0-1 (or 0-100); a photo-only read is often 0.6-0.8."},
        "issues": {"type": "array", "items": {"type": "string"}, "description": "Short issue strings or {type, name, severity, description} objects."},
        "recommendations": {"type": "array", "items": {"type": "string"}, "description": "What to do next."},
        "scan_id": {"type": "string", "description": "The Hermes scan job id this verdict belongs to."},
        "model": {"type": "string", "description": "Model that produced the assessment."},
    }, "required": ["plant_id"]},
}


def make_handlers():
    return (aci_status, aci_program, spectron_sensors, spectron_photos,
            spectron_snapshot, aci_set_port, cannaai_health, cannaai_today,
            cannaai_plants, cannaai_sensors_latest, cannaai_alerts,
            cannaai_scan, cannaai_analyze, cannaai_clear_alerts, cannaai_ack_alert,
            cannaai_add_task, cannaai_complete_task, cannaai_log_journal,
            cannaai_record_verdict)
