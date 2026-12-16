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

import re

# code -> (retryable, hint)
CODES: dict[str, tuple[bool, str]] = {
    "CANNAAI_UNREACHABLE": (
        True,
        "CannaAI did not answer. Check that it is running and that the address in Options → Connection is right.",
    ),
    "CANNAAI_AUTH": (
        False,
        "CannaAI rejected the credentials. Set CANNAAI_API_TOKEN, or write the token to "
        "~/.hermes/secrets/cannaai_api_token; the token is only sent over https:// or to loopback, so a "
        "plain-http LAN address needs the token check turned off on CannaAI (or CANNAAI_TRUST_PLAINTEXT_TOKEN=1).",
    ),
    "CANNAAI_OLD_BUILD": (
        False,
        "This CannaAI build answered on a fallback route only (no /api/health). It works, but a feature may be "
        "missing — update CannaAI for the newest routes.",
    ),
    "CANNAAI_ROUTE_MISSING": (
        False,
        "This CannaAI build has no such route — it may be older than the plugin expects, or the id does not exist. "
        "Update CannaAI or check the id; retrying the same call will not help.",
    ),
    "BAD_REQUEST": (
        False,
        "The request itself was not valid — the message names the field that was refused.",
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
        "hint": (hint or hint_for(code)),
        "retryable": retryable_for(code) if retryable is None else bool(retryable),
    }


def hints_for(codes) -> list[str]:
    """Distinct hints for a list of codes, order preserved (for a payload that
    carries several failed calls). Unknown codes contribute the UNKNOWN hint once."""
    out: list[str] = []
    for code in codes or ():
        hint = hint_for(code)
        if hint not in out:
            out.append(hint)
    return out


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
    """Best-effort code for an error string that carries no structured status."""
    low = (text or "").lower()
    status = re.search(r"\bhttp(?:\s*error)?\s*:?\s*(\d{3})\b", low)
    if status:
        code = int(status.group(1))
        if code == 404:
            return "CANNAAI_ROUTE_MISSING"
        mapped = code_for_status(code)
        return mapped
    if re.search(r"\b40[13]\b", low) or "unauthor" in low or "forbidden" in low:
        return "CANNAAI_AUTH"
    if "timed out" in low or "timeout" in low:
        return "TIMEOUT"
    if "not found" in low or "no such route" in low:
        return "CANNAAI_ROUTE_MISSING"
    if "spectron" in low or "camera" in low or "photo path" in low:
        return "SCAN_NO_CAMERA"
    if "expecting value" in low or "jsondecode" in low or "not json" in low or "invalid json" in low:
        return "CANNAAI_NOT_CANNAAI"
    if "refused" in low or "unreachable" in low or "nodename" in low or "no route to host" in low:
        return "CANNAAI_UNREACHABLE"
    return "UNKNOWN"


def classify_exception(exc: BaseException) -> str:
    """Map a Python exception from an outbound CannaAI call to a code.

    Only transport failures are blamed on the network; a JSON/decode failure
    means something answered with the wrong shape (NOT_CANNAAI), and anything
    else is UNKNOWN rather than a misleading "check that it is running".
    """
    name = type(exc).__name__
    text = str(exc).lower()
    if name in ("TimeoutError", "timeout") or "timed out" in text or "timed out" in name.lower():
        return "TIMEOUT"
    if isinstance(exc, ValueError) or "json" in name.lower() or "expecting value" in text:
        return "CANNAAI_NOT_CANNAAI"
    if isinstance(exc, (OSError, ConnectionError)) or "refused" in text or "unreachable" in text:
        return "CANNAAI_UNREACHABLE"
    return "UNKNOWN"


__all__ = [
    "CODES",
    "classify_exception",
    "classify_text",
    "hints_for",
    "code_for_status",
    "hint_for",
    "plugin_error",
    "retryable_for",
]
