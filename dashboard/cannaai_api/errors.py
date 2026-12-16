"""Error taxonomy for the CannaAI System dashboard API.

The API used to answer every failure with a bare string, so the pane could not
tell "CannaAI is down" from "wrong address" from "the plugin host never mounted
this route" — and printed "restart Hermes Desktop" for all of them.

Every failure now carries:

    code        stable machine identifier (see CODES below)
    message     what happened, with the concrete detail (URL, status, body)
    hint        what a person can actually do about it
    retryable   whether trying again could help

`plugin_error` returns that dict, `code_for_status` maps an HTTP status from
CannaAI, and `hint_for` looks a hint up by code (the pane mirrors the same
strings for its own client-side failures).
"""

from __future__ import annotations

# code -> (retryable, hint)
CODES: dict[str, tuple[bool, str]] = {
    "CANNAAI_UNREACHABLE": (
        True,
        "CannaAI did not answer. Check that it is running and that the address in Options → Connection is right.",
    ),
    "CANNAAI_AUTH": (
        False,
        "CannaAI rejected the credentials. Set CANNAAI_API_TOKEN or cannaai_api_token; the token is only sent "
        "over https:// or to 127.0.0.1, so a plain-http LAN address needs the token check turned off on CannaAI.",
    ),
    "CANNAAI_OLD_BUILD": (
        False,
        "This CannaAI build answered on a fallback route only (no /api/health). It works, but a feature may be "
        "missing — update CannaAI for the newest routes.",
    ),
    "CANNAAI_NOT_CANNAAI": (
        False,
        "Something answered at that address but it does not look like CannaAI. Check the host and port.",
    ),
    "CANNAAI_REDIRECT": (
        False,
        "That address redirects. Enter the final URL (the plugin never forwards your token through a redirect).",
    ),
    "CANNAAI_HTTP_ERROR": (
        True,
        "CannaAI returned an error for this request. Its body is in the message; retry after it settles.",
    ),
    "CONFIG_FILE": (
        False,
        "local_config.json could not be read or parsed. Fix or remove it and try again — nothing was overwritten.",
    ),
    "BAD_URL": (
        False,
        "That is not a usable address — see the message for the exact rule that was broken.",
    ),
    "REMOTE_WRITE_BLOCKED": (
        False,
        "This plugin's write routes only accept loopback, private-network and Tailscale clients. Reach Hermes "
        "through its normal address (or start it with CANNAAI_ALLOW_REMOTE_WRITES=1 for an unusual deployment).",
    ),
    "SCAN_IN_PROGRESS": (
        True,
        "A scan is already running. Wait for it to finish before starting another.",
    ),
    "SCAN_NO_CAMERA": (
        False,
        "No camera is available for this scan mode. Check the camera setting and that the Spectron (or the "
        "CannaAI upload route) is reachable.",
    ),
    "SCAN_NOT_READY": (
        True,
        "The scan needs a plant or photo the plugin could not get yet. Retry once CannaAI answers.",
    ),
    "PLUGIN_ROUTE_MISSING": (
        False,
        "Hermes has not mounted this plugin's dashboard routes yet. Restart Hermes Desktop.",
    ),
    "TIMEOUT": (True, "The request timed out. CannaAI is probably slow or asleep; retry."),
    "UNKNOWN": (True, "Unexpected failure. The message has the detail."),
}


def retryable_for(code: str) -> bool:
    return CODES.get(code, CODES["UNKNOWN"])[0]


def hint_for(code: str) -> str:
    return CODES.get(code, CODES["UNKNOWN"])[1]


def plugin_error(code: str, message: str, hint: str | None = None, retryable: bool | None = None) -> dict:
    """The one error shape the pane understands."""
    code = code if code in CODES else "UNKNOWN"
    return {
        "success": False,
        "error": str(message)[:600],
        "code": code,
        "hint": hint if hint is not None else hint_for(code),
        "retryable": retryable_for(code) if retryable is None else bool(retryable),
    }


def code_for_status(status, *, auth: bool = False, redirect: bool = False, not_found_build: bool = False) -> str:
    """Classify an HTTP status seen while talking to CannaAI."""
    if status is None or status == 0:
        return "CANNAAI_UNREACHABLE"
    if redirect or 300 <= status < 400:
        return "CANNAAI_REDIRECT"
    if auth or status in (401, 403):
        return "CANNAAI_AUTH"
    if not_found_build:
        return "CANNAAI_OLD_BUILD"
    if status >= 500:
        return "CANNAAI_HTTP_ERROR"
    if status >= 400:
        return "CANNAAI_HTTP_ERROR"
    return "UNKNOWN"


def classify_text(text: str) -> str:
    """Best-effort code for an error string that carries no status (snapshot errors)."""
    low = (text or "").lower()
    if "timed out" in low or "timeout" in low:
        return "TIMEOUT"
    if "unreachable" in low or "refused" in low or "nodename" in low or "no route" in low:
        return "CANNAAI_UNREACHABLE"
    if "401" in low or "403" in low or "unauthor" in low:
        return "CANNAAI_AUTH"
    if "http 5" in low or "http 4" in low:
        return "CANNAAI_HTTP_ERROR"
    if "redirect" in low:
        return "CANNAAI_REDIRECT"
    return "UNKNOWN"


def classify_exception(exc: BaseException) -> str:
    """Map a Python exception from an outbound CannaAI call to a code."""
    name = type(exc).__name__
    text = str(exc).lower()
    if name in ("TimeoutError", "timeout") or "timed out" in text or "timeout" in text:
        return "TIMEOUT"
    return "CANNAAI_UNREACHABLE"


__all__ = [
    "CODES",
    "classify_exception",
    "classify_text",
    "code_for_status",
    "hint_for",
    "plugin_error",
    "retryable_for",
]
