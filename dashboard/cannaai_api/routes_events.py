"""Push channel for the pane: one WebSocket instead of two polling timers.

The pane used to poll `/overview` every `autoRefresh` seconds and `/scan/status`
every 3 s. On the Hermes desktop that is wasteful and jerky — the pane only
learns about a finished scan on its next tick.

`/events` is the same mechanism the bundled kanban plugin uses: an authorised
WebSocket (host auth gates) that pushes a snapshot whenever the cached overview
or the scan state actually changes. The pane keeps its REST calls for actions
and uses the slow poll only as a safety net when the socket is quiet.

Failures are contained: an unauthorised upgrade is closed with 1008 (the pane
then just keeps polling), and a stream error never propagates into the host's
dashboard worker.
"""

from __future__ import annotations

import asyncio
import json
import logging

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette import status as http_status

from . import routes_scan as _routes_scan

log = logging.getLogger("hermes.cannaai_system")
router = APIRouter()

# How often the stream checks for a change. The data itself is served from the
# module cache, so a check is a dict compare, not a round trip to CannaAI.
_TICK_SECONDS = 1.5

# Fields that move on their own (derived from the clock) and must not count as
# "changed" — otherwise every tick would look like news and the socket would
# push a full snapshot 40 times a minute, which is worse than the polling it
# replaced. They are still sent in the payload; they just don't trigger a send.
_VOLATILE = {
    "overview": ("cacheAgeSeconds", "refreshing"),
    "scan": ("elapsedSeconds",),
}


def _fingerprint(kind: str, payload: dict) -> str:
    """Stable identity of a payload, ignoring clock-derived fields."""
    drop = _VOLATILE.get(kind, ())
    return json.dumps({k: v for k, v in payload.items() if k not in drop}, sort_keys=True, default=str)


def _ws_authorized(ws: WebSocket) -> bool:
    """Authorise with the dashboard's canonical WS gates, like every core route."""
    try:
        from hermes_cli import web_server_chat as _ws
    except Exception:  # noqa: BLE001 - an older host without the gates: refuse
        return False
    try:
        return bool(_ws._ws_auth_ok(ws)) and bool(_ws._ws_request_is_allowed(ws))
    except Exception:  # noqa: BLE001
        return False


def _current_payloads() -> dict:
    """The two things the pane cares about, taken from the shared cache."""
    out: dict = {}
    try:
        out["overview"] = _routes_scan.overview()
    except Exception as exc:  # noqa: BLE001 - keep the socket alive for the other half
        log.warning("event stream: overview failed: %s", exc)
    try:
        out["scan"] = _routes_scan.scan_status()
    except Exception as exc:  # noqa: BLE001
        log.warning("event stream: scan status failed: %s", exc)
    return out


@router.websocket("/events")
async def stream_events(ws: WebSocket):
    if not _ws_authorized(ws):
        await ws.close(code=http_status.WS_1008_POLICY_VIOLATION)
        return
    await ws.accept()
    last: dict[str, str] = {}
    try:
        while True:
            # Race receive() against the tick so a disconnect is noticed even
            # when nothing is changing (an idle socket would otherwise linger).
            try:
                msg = await asyncio.wait_for(ws.receive(), timeout=_TICK_SECONDS)
                if msg.get("type") == "websocket.disconnect":
                    return
            except (TimeoutError, asyncio.TimeoutError):
                pass
            payloads = await asyncio.to_thread(_current_payloads)
            for kind, payload in payloads.items():
                blob = _fingerprint(kind, payload)
                if last.get(kind) != blob:
                    last[kind] = blob
                    await ws.send_json({"type": kind, "data": payload})
    except WebSocketDisconnect:
        return
    except asyncio.CancelledError:
        return  # normal shutdown
    except Exception as exc:  # noqa: BLE001 - never crash the dashboard worker
        log.warning("event stream error: %s", exc)
        try:
            await ws.close()
        except Exception:  # noqa: BLE001
            pass


__all__ = ["router", "stream_events", "_ws_authorized"]
