"""tools.py — address precedence, token rule, multipart body hygiene, arg guards."""

from __future__ import annotations

import io
import json
import urllib.request

import pytest


# ------------------------------------------------------------ url precedence


def test_tools_url_precedence_matches_dashboard(tools_mod, monkeypatch):
    monkeypatch.delenv("CANNAAI_URL", raising=False)
    monkeypatch.delenv("CANNAI_URL", raising=False)
    monkeypatch.setattr(tools_mod, "_local_config", lambda: {})
    assert tools_mod._cannai_url() == "http://127.0.0.1:3000"

    monkeypatch.setattr(tools_mod, "_local_config", lambda: {"cannai_url": "http://10.0.0.5:3000/"})
    assert tools_mod._cannai_url() == "http://10.0.0.5:3000"

    # The alternate spellings the dashboard half also accepts.
    monkeypatch.setattr(tools_mod, "_local_config", lambda: {"url": "http://10.0.0.8:3000"})
    assert tools_mod._cannai_url() == "http://10.0.0.8:3000"

    monkeypatch.setenv("CANNAI_URL", "http://10.0.0.9:3000")
    assert tools_mod._cannai_url() == "http://10.0.0.9:3000"
    monkeypatch.setenv("CANNAAI_URL", "http://10.0.0.10:3000")
    assert tools_mod._cannai_url() == "http://10.0.0.10:3000"


# ------------------------------------------------------------ token rule


def test_tools_token_only_over_https_or_loopback(tools_mod, monkeypatch):
    monkeypatch.setenv("CANNAAI_API_TOKEN", "tok-abc")
    assert tools_mod._auth_headers("http://100.88.161.36:3000/api/x") == {}
    for url in ("https://canna.example.com/api/x", "http://127.0.0.1:3000/api/x",
                "http://localhost:3000/api/x", "http://[::1]:3000/api/x"):
        headers = tools_mod._auth_headers(url)
        assert headers.get("Authorization") == "Bearer tok-abc", url
        assert headers.get("X-CannaAI-API-Token") == "tok-abc", url
    monkeypatch.delenv("CANNAAI_API_TOKEN")
    assert tools_mod._auth_headers("https://canna.example.com") == {}


# ------------------------------------------------------------ multipart upload


class _FakeResponse:
    status = 200

    def read(self):
        return b'{"success": true}'

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_upload_body_sanitises_header_values(tools_mod, tmp_path, monkeypatch):
    photo = tmp_path / 'weird"name.jpg'
    photo.write_bytes(b"\xff\xd8fakejpeg")
    captured = {}

    def fake_urlopen(req, timeout=0):
        captured["url"] = req.full_url
        captured["body"] = req.data
        captured["headers"] = dict(req.header_items())
        return _FakeResponse()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(tools_mod, "_cannai_url", lambda: "http://127.0.0.1:3000")
    monkeypatch.delenv("CANNAAI_API_TOKEN", raising=False)

    result = tools_mod._upload_plant_image("p/1", photo, 'verdict line one\r\nContent-Disposition: form-data; name="evil"\r\n\r\ninjected')
    assert result.get("success") is True, result
    assert captured["url"] == "http://127.0.0.1:3000/api/plants/p%2F1/images", captured["url"]

    body = captured["body"]
    # Exactly one Content-Disposition per part, and the description's CRLFs never
    # start a new header line.
    header_lines = [line for line in body.split(b"\r\n") if line.lower().startswith(b"content-disposition:")]
    # description + type + isPrimary + the image file: no extra part from the injected CRLFs.
    assert len(header_lines) == 4, header_lines
    # The description part must carry the flattened text on one line.
    assert b'name="description"' in body
    desc_part = body.split(b'name="description"')[1].split(b"\r\n\r\n", 1)[1].split(b"\r\n--", 1)[0]
    assert b"\r" not in desc_part and b"\n" not in desc_part, desc_part
    # A quote in the filename would end the header value early: it is replaced.
    assert b'filename="weird\'name.jpg"' in body, body[:400]
    assert body.endswith(b"--\r\n")


def test_upload_reports_unreadable_photo(tools_mod, tmp_path):
    result = tools_mod._upload_plant_image("p1", tmp_path / "missing.jpg", "x")
    assert result["success"] is False and "could not read" in result["error"]


# ------------------------------------------------------------ argument guards


def test_spectron_photos_validates_and_clamps_days(tools_mod, monkeypatch):
    """Never let the suite reach the real ACI CLI: stub the runner."""
    calls = []

    def fake_run(cmd, argv, timeout=0):
        calls.append(argv)
        return 0, "photo-list-line", ""

    monkeypatch.setattr(tools_mod, "_run", fake_run)
    monkeypatch.setattr(tools_mod, "_aci_photos_cmd", lambda: ["aci-photos"])

    out = json.loads(tools_mod.spectron_photos({"days": "abc"}))
    assert "error" in out, out
    assert calls == [], "bad input must not spawn the ACI CLI"

    out = json.loads(tools_mod.spectron_photos({"days": 999}))
    assert "error" not in out, out
    assert calls[-1] == ["--days", "31"], calls
    out = json.loads(tools_mod.spectron_photos({}))
    assert calls[-1] == ["--days", "1"], calls


def test_aci_set_port_validates_level(tools_mod):
    out = json.loads(tools_mod.aci_set_port({"port": 1, "level": "loud", "confirm": "SET"}))
    assert "error" in out, out
    out = json.loads(tools_mod.aci_set_port({"port": 1, "level": 11, "confirm": "SET"}))
    assert "error" in out, out


def test_record_verdict_never_raises_on_junk(tools_mod, monkeypatch):
    monkeypatch.setattr(tools_mod, "_http", lambda *a, **k: (0, "offline"))
    for args in ({}, {"plant_id": "p"}, {"plant_id": "p", "health_score": "x"},
                 {"plant_id": "p", "confidence": "x", "health_score": 1},
                 {"plant_id": "p", "issues": "not-a-list", "diagnosis": "d"}):
        try:
            json.loads(tools_mod.cannaai_record_verdict(args))
        except Exception as exc:  # noqa: BLE001
            pytest.fail(f"record_verdict raised for {args!r}: {exc!r}")
