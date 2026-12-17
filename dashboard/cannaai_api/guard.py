"""Guard for the plugin's write routes.

The dashboard API can write: save the CannaAI address, clear alerts, create
tasks, log journal entries, start a scan, change the AI model. Hermes serves
that router on the gateway, which normally listens on loopback or the owner's
tailnet — so a request arriving from a public address means something else is
exposing it, and a stranger should not be able to clear alerts or repoint the
plugin at their own host.

`check_write` allows loopback, RFC1918, link-local and Tailscale (100.64/10)
clients, and refuses anything else with a 403 carrying the usual
plugin_error shape. Override for an unusual deployment with
CANNAAI_ALLOW_REMOTE_WRITES=1.
"""

from __future__ import annotations

import ipaddress
import os

from fastapi import HTTPException, Request

from . import errors as _errors

_ALLOW_REMOTE_ENV = "CANNAAI_ALLOW_REMOTE_WRITES"
# Explicit networks, NOT ipaddress.is_private: on newer Pythons is_private also
# covers TEST-NET (203.0.113.0/24), 198.18/15, 240/4 and 0.0.0.0/8, i.e. addresses
# that are not this owner's network at all.
_ALLOWED_NETS = (
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("100.64.0.0/10"),   # Tailscale / CGNAT
    ipaddress.ip_network("fc00::/7"),        # unique local
    ipaddress.ip_network("fe80::/10"),       # link-local v6
)


def _remote_writes_allowed() -> bool:
    return (os.environ.get(_ALLOW_REMOTE_ENV) or "").strip().lower() in ("1", "true", "yes", "on")


def _host_is_local_or_private(host: str) -> bool:
    """True for loopback / RFC1918 / link-local / Tailscale peers.

    Fails closed: an empty or unparsable peer is refused, like the host's own
    boundary gate, because an empty peer can come from a proxy header. The
    ASGI TestClient literal is the one exception — it never reaches a real
    socket. An IPv4-mapped IPv6 peer (what every IPv4 client looks like to a
    server started with `--host ::`) is unmapped first, so a tailnet write does
    not silently 403 there.
    """
    if not host:
        return False
    if host == "testclient":
        return True
    if host == "localhost":
        return True
    try:
        addr = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return False
    addr = getattr(addr, "ipv4_mapped", None) or addr
    if addr.is_loopback:
        return True
    return any(addr.version == net.version and addr in net for net in _ALLOWED_NETS)


def check_write(request: Request) -> None:
    """FastAPI dependency for write routes. Raises 403 with a plugin_error body."""
    if _remote_writes_allowed():
        return
    host = ""
    try:
        client = getattr(request, "client", None)
        host = (getattr(client, "host", "") or "") if client else ""
    except Exception:  # noqa: BLE001 - a request without a client is in-process
        host = ""
    if _host_is_local_or_private(host):
        return
    payload = _errors.plugin_error(
        "REMOTE_WRITE_BLOCKED",
        f"refused a write request from {host or 'an unknown address'} — this plugin's write routes only "
        "accept loopback, private-network and Tailscale clients.",
        hint="Reach Hermes through its normal local/tailnet address. If this deployment really needs remote "
             f"writes, start Hermes with {_ALLOW_REMOTE_ENV}=1.",
    )
    raise HTTPException(status_code=403, detail=payload)


__all__ = ["_ALLOW_REMOTE_ENV", "_host_is_local_or_private", "_remote_writes_allowed", "check_write"]
