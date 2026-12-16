"""Item 7: write-route guard, token sourcing, and the plain-http opt-in."""

from __future__ import annotations

import os
import stat

import pytest


# ------------------------------------------------------------ token sourcing


def test_token_comes_from_env_then_secret_file(api, tmp_path, monkeypatch):
    monkeypatch.delenv("CANNAAI_API_TOKEN", raising=False)
    monkeypatch.delenv("CANNAI_API_TOKEN", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert api.core._api_token() == ""

    secret = tmp_path / ".hermes" / "secrets" / "cannaai_api_token"
    secret.parent.mkdir(parents=True)
    secret.write_text("file-token\n")
    os.chmod(secret, 0o600)
    assert api.core._api_token() == "file-token"

    monkeypatch.setenv("CANNAAI_API_TOKEN", "env-token")
    assert api.core._api_token() == "env-token", "env must win over the file"
    monkeypatch.delenv("CANNAAI_API_TOKEN")
    monkeypatch.setenv("CANNAI_API_TOKEN", "alt-token")
    assert api.core._api_token() == "alt-token"


# ------------------------------------------------------------ plain-http rule


def test_plaintext_token_requires_an_explicit_opt_in(api, tools_mod, monkeypatch):
    monkeypatch.setenv("CANNAAI_API_TOKEN", "tok-1")
    for key in ("CANNAAI_TRUST_PLAINTEXT_TOKEN", "CANNAAI_TRUST_PLAINTEXT", "CANNAAI_TRUST_PLAINTEXT_HOSTS"):
        monkeypatch.delenv(key, raising=False)

    lan = "http://198.51.100.10:3000/api/x"
    assert api.core._auth_headers(lan) == {}
    assert tools_mod._auth_headers(lan) == {}
    assert api.core._auth_headers("https://canna.example/x")["Authorization"] == "Bearer tok-1"
    assert api.core._auth_headers("http://127.0.0.1:3000/api/x")["Authorization"] == "Bearer tok-1"

    monkeypatch.setenv("CANNAAI_TRUST_PLAINTEXT_TOKEN", "1")
    assert api.core._auth_headers(lan)["Authorization"] == "Bearer tok-1"
    assert tools_mod._auth_headers(lan)["Authorization"] == "Bearer tok-1"

    monkeypatch.setenv("CANNAAI_TRUST_PLAINTEXT_HOSTS", "198.51.100.10:3000")
    assert api.core._auth_headers(lan)["Authorization"] == "Bearer tok-1"
    assert api.core._auth_headers("http://198.51.100.11:3000/api/x") == {}, "only the named host is trusted"
    assert tools_mod._auth_headers("http://198.51.100.11:3000/api/x") == {}


# ------------------------------------------------------------ write guard


@pytest.mark.parametrize("host,allowed", [
    ("127.0.0.1", True), ("::1", True), ("localhost", True), ("", True), ("testclient", True),
    ("10.0.0.5", True), ("192.168.1.20", True), ("172.16.5.4", True), ("169.254.1.1", True),
    ("100.88.161.36", True),   # tailnet (100.64.0.0/10)
    ("8.8.8.8", False), ("1.1.1.1", False), ("2001:4860:4860::8888", False), ("not-an-ip", False),
])
def test_guard_classifies_client_hosts(api, host, allowed):
    assert api.guard._host_is_local_or_private(host) is allowed


def test_write_guard_refuses_a_public_client_with_the_error_shape(api, monkeypatch):
    from fastapi import HTTPException

    class Client:
        host = "8.8.8.8"

    class Req:
        client = Client()

    monkeypatch.delenv("CANNAAI_ALLOW_REMOTE_WRITES", raising=False)
    with pytest.raises(HTTPException) as exc:
        api.guard.check_write(Req())
    assert exc.value.status_code == 403
    detail = exc.value.detail
    assert detail["code"] == "REMOTE_WRITE_BLOCKED" and detail["retryable"] is False
    assert "CANNAAI_ALLOW_REMOTE_WRITES" in detail["hint"]

    # Loopback and tailnet pass.
    class Local:
        host = "127.0.0.1"

    class LocalReq:
        client = Local()

    assert api.guard.check_write(LocalReq()) is None

    # An in-process caller with no client info passes.
    class Bare:
        client = None

    assert api.guard.check_write(Bare()) is None

    # The opt-out env allows a remote write.
    monkeypatch.setenv("CANNAAI_ALLOW_REMOTE_WRITES", "1")
    assert api.guard.check_write(Req()) is None


def test_every_write_route_carries_the_guard(api):
    guarded, writes = [], []
    for route in api.router.routes:
        methods = set(getattr(route, "methods", set()) or set())
        if methods & {"POST", "PUT", "PATCH", "DELETE"}:
            writes.append(route.path)
            deps = getattr(getattr(route, "dependant", None), "dependencies", []) or []
            if any(getattr(d.call, "__name__", "") == "check_write" for d in deps):
                guarded.append(route.path)
    assert writes, "no write routes found"
    assert sorted(guarded) == sorted(writes), (sorted(writes), sorted(guarded))
