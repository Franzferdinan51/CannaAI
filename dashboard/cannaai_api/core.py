"""Shared state for the CannaAI System dashboard API: config + address, logging, cache, HTTP helpers.

Moved verbatim out of dashboard/plugin_api.py (pure-move refactor); the facade that
assembles the routes is dashboard/plugin_api.py."""

from __future__ import annotations

import json
import logging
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

# dashboard/cannaai_api/core.py -> the plugin root (two levels up)
_PLUGIN_ROOT = Path(__file__).resolve().parent.parent.parent
_CONFIG_PATH = _PLUGIN_ROOT / "local_config.json"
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


class _DeferredFileHandler(logging.Handler):
    """Rotating file handler that opens its file on first emit.

    The path has to be read when the first line is written, not at import: the
    module is imported once per process, so a handler bound at import time keeps
    writing to whatever _LOG_PATH was then (this leaked test stubs into the live
    ~/.hermes/cache/cannaai-system-plugin.log before). It also keeps a read-only
    home from breaking the plugin — the failure is swallowed per emit.
    """

    def __init__(self):
        super().__init__()
        self.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        self._inner = None
        self._failed = False

    def _open(self):
        from logging.handlers import RotatingFileHandler

        try:
            _LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
            inner = RotatingFileHandler(str(_LOG_PATH), maxBytes=_LOG_MAX_BYTES, backupCount=_LOG_BACKUPS)
            inner.setFormatter(self.formatter)
            self._inner = inner
        except Exception:  # noqa: BLE001 - a read-only home must not break the plugin
            self._failed = True

    def emit(self, record):
        try:
            if self._inner is None and not self._failed:
                self._open()
            if self._inner is not None:
                self._inner.emit(record)
        except Exception:  # noqa: BLE001 - logging never breaks a request
            self._failed = True

    def close(self):
        try:
            if self._inner is not None:
                self._inner.close()
        finally:
            super().close()


def _setup_logging():
    logger = logging.getLogger("hermes.cannaai_system")
    if getattr(logger, "_cannaai_configured", False):
        return logger
    logger.setLevel(logging.INFO)
    logger.propagate = False
    logger.addHandler(_DeferredFileHandler())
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
    for name in names:
        if ":" in name:  # "host:port" — that exact origin only
            if name == netloc:
                return True
        elif name == host:  # bare hostname — any port on that host
            return True
    return False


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


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse redirects: urllib re-sends the request headers to the new host, so a
    redirect from CannaAI would hand the API token to whatever answered."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


def _opener():
    return urllib.request.build_opener(_NoRedirect())


def _get_json(path: str, timeout: float = _HTTP_TIMEOUT_S):
    url = _cannai_url() + path
    req = urllib.request.Request(url, headers={"Accept": "application/json", **_auth_headers(url)})
    with _opener().open(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def _send_json(method: str, path: str, body: dict | None = None, timeout: float = _HTTP_TIMEOUT_S):
    url = _cannai_url() + path
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Accept": "application/json", **_auth_headers(url)}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with _opener().open(req, timeout=timeout) as resp:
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

__all__ = [
    "_DeferredFileHandler",
    "_opener",
    "_NoRedirect",
    "_plaintext_token_allowed",
    "_api_token",
    "_TRUST_PLAINTEXT_ENV",
    "_CACHE_TTL_S",
    "_CONFIG_PATH",
    "_DISK_CACHE_PATH",
    "_HTTP_TIMEOUT_S",
    "_LOG_BACKUPS",
    "_LOG_MAX_BYTES",
    "_LOG_PATH",
    "_REVENUE_CATEGORIES",
    "_auth_headers",
    "_cache",
    "_cannai_url",
    "_cannai_web_url",
    "_config",
    "_config_write_lock",
    "_get_json",
    "_invalidate_cache",
    "_load_disk_cache",
    "_lock",
    "_log",
    "_safe",
    "_save_disk_cache",
    "_send_json",
    "_setup_logging",
    "_write_private_json",
]
