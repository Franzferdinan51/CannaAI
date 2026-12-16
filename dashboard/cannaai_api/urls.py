"""Address rules: URL normalisation, effective-connection state, and the reachability probe."""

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

from fastapi import APIRouter, Body  # noqa: F401

from . import core as _core
from . import errors as _errors  # noqa: F401
from .core import *  # noqa: F401,F403 - move-only refactor keeps original call sites
from . import core as _core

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
    cfg = _core._config()
    saved = ""
    for key in _CANNAI_URL_KEYS:
        value = str(cfg.get(key) or "").strip()
        if value:
            saved = value.rstrip("/")
            break
    source = "env" if env_url else ("config" if saved else "default")
    return {
        "cannaiUrl": _core._cannai_url(),
        "savedUrl": saved,
        "envOverride": bool(env_url),
        "source": source,
        "defaultUrl": "http://127.0.0.1:3000",
        "configPath": str(_core._CONFIG_PATH),
        "configWritable": os.access(_core._CONFIG_PATH.parent, os.W_OK),
    }


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse redirects for the probe: a redirect would forward the configured
    API token headers to whatever host answered (urllib re-sends them)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


def _token_hint(url: str) -> str:
    """What to tell someone whose CannaAI answered 401/403.

    The API token is only ever sent over https or to loopback, so telling a
    straight-http LAN/Tailscale user to 'set CANNAAI_API_TOKEN' would be advice
    they cannot act on: name the transport rule when it applies.
    """
    if url.startswith("https://") or url.startswith("http://127.0.0.1") or url.startswith("http://localhost") \
            or url.startswith("http://[::1]"):
        return "set CANNAAI_API_TOKEN (or cannaai_api_token in local_config.json)."
    return ("the API token is only sent over https:// or to 127.0.0.1 — this address is plain http, so raise "
            "the token check on CannaAI, expose it over https and use that URL, or (if you trust this network) "
            "set CANNAAI_TRUST_PLAINTEXT_TOKEN=1 and optionally CANNAAI_TRUST_PLAINTEXT_HOSTS=host:port.")


def _probe_cannai(base_url: str, timeout: float = 4.0) -> dict:
    """Probe ``base_url`` for CannaAI — answers, never raises.

    Distinguishes three things the UI must not conflate: nothing answered
    (reachable False), something answered but not as CannaAI / not authorised
    (reachable True, verified False, with authRequired / note), and a verified
    CannaAI (2xx on /api/health, or a 404 health on an older build followed by
    a 2xx/401 on a known CannaAI route)."""
    probe_url = base_url.rstrip("/") + "/api/health"
    req = urllib.request.Request(probe_url, headers={"Accept": "application/json", **_core._auth_headers(probe_url)})
    opener = urllib.request.build_opener(_NoRedirect())
    try:
        with opener.open(req, timeout=timeout) as resp:
            payload = None
            try:
                payload = json.loads(resp.read().decode("utf-8", "replace"))
            except Exception:  # noqa: BLE001 - a non-JSON 200 still means reachable
                payload = None
            return {"reachable": True, "verified": True, "status": resp.status, "url": probe_url,
                    "authRequired": False, "code": None,
                    "service": (payload or {}).get("service") if isinstance(payload, dict) else None}
    except urllib.error.HTTPError as exc:
        code = exc.code
        if 300 <= code < 400:
            return {"reachable": True, "verified": False, "status": code, "url": probe_url, "authRequired": False,
                    "code": "CANNAAI_REDIRECT",
                    "error": "That address redirects (HTTP %d) — enter the final URL instead." % code}
        if code in (401, 403):
            return {"reachable": True, "verified": True, "status": code, "url": probe_url,
                    "authRequired": True, "code": "CANNAAI_AUTH",
                    "error": "CannaAI answered but rejected the credentials (HTTP %d) — %s" % (code, _token_hint(base_url))}
        if code == 404:
            # An older CannaAI has no /api/health; any known route answering proves it.
            fallback_url = base_url.rstrip("/") + "/api/plants"
            fb = urllib.request.Request(fallback_url, headers={"Accept": "application/json", **_core._auth_headers(fallback_url)})
            try:
                with opener.open(fb, timeout=timeout) as resp2:
                    return {"reachable": True, "verified": True, "status": resp2.status, "url": fallback_url,
                            "authRequired": False, "code": None,
                            "buildCode": "CANNAAI_OLD_BUILD",
                            "note": "CannaAI build without /api/health; /api/plants answered"}
            except urllib.error.HTTPError as exc2:
                if exc2.code in (401, 403):
                    return {"reachable": True, "verified": True, "status": exc2.code, "url": fallback_url,
                            "authRequired": True, "code": "CANNAAI_AUTH",
                            "error": "CannaAI answered but rejected the credentials (HTTP %d) — %s" % (exc2.code, _token_hint(base_url))}
                return {"reachable": True, "verified": False, "status": code, "url": probe_url, "authRequired": False,
                        "code": "CANNAAI_NOT_CANNAAI",
                        "error": "Something answered at this address, but it does not look like CannaAI (%s → HTTP %d / %d)." % (probe_url, code, exc2.code)}
            except Exception:  # noqa: BLE001
                return {"reachable": True, "verified": False, "status": code, "url": probe_url, "authRequired": False,
                        "code": "CANNAAI_NOT_CANNAAI",
                        "error": "Something answered at this address, but it does not look like CannaAI (HTTP 404 on %s)." % probe_url}
        return {"reachable": code < 500, "verified": False, "status": code, "url": probe_url,
                "authRequired": False, "code": _errors.code_for_status(code),
                "error": f"HTTP {code} from {probe_url}"}
    except Exception as exc:  # noqa: BLE001 - surfaced in the payload
        reason = getattr(exc, "reason", None) or str(exc)
        return {"reachable": False, "verified": False, "status": None, "url": probe_url, "authRequired": False,
                "code": _errors.classify_exception(exc),
                "error": str(reason)[:160]}

__all__ = [
    "_CANNAI_URL_KEYS",
    "_NoRedirect",
    "_connection_state",
    "_env_cannai_url",
    "_normalize_cannai_url",
    "_probe_cannai",
    "_token_hint",
]
