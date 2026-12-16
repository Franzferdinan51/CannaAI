"""Address / config rules for the CannaAI System plugin.

These cover the value that becomes the base of every request the plugin makes,
so a bad address must be refused with a readable reason rather than half-saved.
"""

from __future__ import annotations

import json
import os
import stat

import pytest


OK_CASES = [
    ("198.51.100.10:3000", "http://198.51.100.10:3000"),
    ("http://grow.lan:3000/", "http://grow.lan:3000"),
    ("https://canna.example.com", "https://canna.example.com"),
    ("  http://192.168.1.50:3000  ", "http://192.168.1.50:3000"),
    ("[::1]:3000", "http://[::1]:3000"),
    ("http://127.0.0.1:3000", "http://127.0.0.1:3000"),
    ("", ""),
]

BAD_CASES = [
    ("ftp://grow.lan:3000", "http"),
    ("http://user:pw@grow.lan:3000", "password"),
    ("http://user@grow.lan:3000", "password"),
    ("grow.lan:99999", "malformed"),
    ("grow.lan:abc", "malformed"),
    ("http://[::1", "malformed"),
    ("http://", "host"),
    ("http://grow.lan:3000/api", None),  # allowed — path prefix is kept
    ("http://grow.lan:3000?x=1", "query"),
    ("http://grow.lan:3000#frag", "fragment"),
    ("grow.lan:3000\nrm -rf /", "control"),
    ("grow.lan :3000", "spaces"),
    ("http://" + "a" * 400 + ":3000", "long"),
]


@pytest.mark.parametrize("raw,expected", OK_CASES)
def test_accepts_and_normalises(api, raw, expected):
    url, err = api.urls._normalize_cannai_url(raw)
    assert err is None, (raw, err)
    assert url == expected


@pytest.mark.parametrize("raw,fragment", BAD_CASES)
def test_refuses_with_a_reason(api, raw, fragment):
    url, err = api.urls._normalize_cannai_url(raw)
    if fragment is None:
        # A path prefix is legitimate and kept verbatim.
        assert err is None and url == raw, (url, err)
        return
    assert url is None and err, (raw, url, err)
    assert fragment.lower() in err.lower(), (raw, err)


def test_never_raises_on_hostile_input(api):
    for raw in ["\x00", "http://[", "://", "http://%s" % ("[" * 50), "http://a:b:c/", "http://👀.lan:3000"]:
        try:
            api.urls._normalize_cannai_url(raw)
        except Exception as exc:  # noqa: BLE001
            pytest.fail(f"normalise raised on {raw!r}: {exc!r}")


def test_url_precedence_env_over_config_over_default(api, monkeypatch):
    """CANNAAI_URL / CANNAI_URL beats local_config.json, which beats the default."""
    monkeypatch.delenv("CANNAAI_URL", raising=False)
    monkeypatch.delenv("CANNAI_URL", raising=False)
    # Never depend on a real local_config.json sitting next to the plugin.
    monkeypatch.setattr(api.core, "_config", lambda: {})
    assert api.core._cannai_url() == "http://127.0.0.1:3000"

    monkeypatch.setattr(api.core, "_config", lambda: {"cannai_url": "http://10.0.0.5:3000/"})
    assert api.core._cannai_url() == "http://10.0.0.5:3000"

    monkeypatch.setenv("CANNAAI_URL", "http://10.0.0.6:3000")
    assert api.core._cannai_url() == "http://10.0.0.6:3000"
    monkeypatch.delenv("CANNAAI_URL")
    monkeypatch.setenv("CANNAI_URL", "http://10.0.0.7:3000")
    assert api.core._cannai_url() == "http://10.0.0.7:3000"


def test_connection_state_reports_source(api, monkeypatch):
    monkeypatch.delenv("CANNAAI_URL", raising=False)
    monkeypatch.delenv("CANNAI_URL", raising=False)
    monkeypatch.setattr(api.core, "_config", lambda: {})
    state = api.urls._connection_state()
    assert state["source"] == "default" and state["cannaiUrl"] == "http://127.0.0.1:3000"

    monkeypatch.setattr(api.core, "_config", lambda: {"cannai_url": "http://10.0.0.5:3000"})
    state = api.urls._connection_state()
    assert state["source"] == "config" and state["savedUrl"] == "http://10.0.0.5:3000"

    monkeypatch.setenv("CANNAAI_URL", "http://10.0.0.9:3000")
    state = api.urls._connection_state()
    assert state["source"] == "env" and state["envOverride"] is True


def test_private_json_write_is_atomic_and_0600(api, tmp_path):
    target = tmp_path / "nested" / "state.json"
    api.core._write_private_json(target, {"a": 1})
    assert json.loads(target.read_text()) == {"a": 1}
    mode = stat.S_IMODE(os.stat(target).st_mode)
    assert mode == 0o600, oct(mode)
    # No temp files left behind, and a rewrite replaces the content in place.
    assert [p.name for p in target.parent.iterdir()] == ["state.json"]
    api.core._write_private_json(target, {"a": 2})
    assert json.loads(target.read_text()) == {"a": 2}
    assert [p.name for p in target.parent.iterdir()] == ["state.json"]


def test_private_json_write_leaves_original_intact_on_failure(api, tmp_path):
    target = tmp_path / "state.json"
    api.core._write_private_json(target, {"ok": True})

    class Boom:
        # Construction succeeds; json.dumps(default=str) calls __str__ inside the
        # writer, i.e. after the temp file exists — the path whose cleanup matters.
        def __str__(self):
            raise TypeError("not serialisable")

    with pytest.raises(Exception):
        api.core._write_private_json(target, {"bad": Boom()})
    assert json.loads(target.read_text()) == {"ok": True}
    assert sorted(p.name for p in tmp_path.iterdir()) == ["state.json"]


def test_token_only_travels_over_https_or_loopback(api, monkeypatch):
    monkeypatch.setenv("CANNAAI_API_TOKEN", "secret-token")
    assert api.urls._auth_headers("http://198.51.100.10:3000/api/health") == {}, "clear-text LAN must not get the token"
    assert api.urls._auth_headers("http://grow.lan:3000/api/health") == {}
    for url in ("https://canna.example.com/api/health", "http://127.0.0.1:3000/api/health",
                "http://localhost:3000/api/health", "http://[::1]:3000/api/health"):
        headers = api.urls._auth_headers(url)
        assert headers.get("Authorization") == "Bearer secret-token", url
        assert headers.get("X-CannaAI-API-Token") == "secret-token", url
    monkeypatch.delenv("CANNAAI_API_TOKEN")
    assert api.urls._auth_headers("https://canna.example.com") == {}
