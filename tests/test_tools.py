"""tools.py — address precedence, token rule, multipart body hygiene, arg guards."""

from __future__ import annotations

import io
import json
import urllib.request

import pytest


# ------------------------------------------------------------ url precedence


def test_tools_and_dashboard_agree_on_the_effective_url(tools_mod, api, monkeypatch):
    """Both halves resolve env > config > default to the same value, in the same order."""
    monkeypatch.delenv("CANNAAI_URL", raising=False)
    monkeypatch.delenv("CANNAI_URL", raising=False)
    cases = [
        ({}, {}, "http://127.0.0.1:3000"),
        ({"cannai_url": "http://10.0.0.5:3000/"}, {}, "http://10.0.0.5:3000"),
        ({"url": "http://10.0.0.8:3000"}, {}, "http://10.0.0.8:3000"),
        ({"cannai_url": "http://10.0.0.5:3000"}, {"CANNAI_URL": "http://10.0.0.9:3000"}, "http://10.0.0.9:3000"),
        ({"url": "http://10.0.0.8:3000"},
         {"CANNAAI_URL": "http://10.0.0.10:3000", "CANNAI_URL": "http://10.0.0.9:3000"}, "http://10.0.0.10:3000"),
    ]
    for cfg, env, expected in cases:
        monkeypatch.setattr(tools_mod, "_local_config", lambda cfg=cfg: dict(cfg))
        monkeypatch.setattr(api.core, "_config", lambda cfg=cfg: dict(cfg))
        for key in ("CANNAAI_URL", "CANNAI_URL"):
            monkeypatch.delenv(key, raising=False)
        for key, value in env.items():
            monkeypatch.setenv(key, value)
        assert tools_mod._cannai_url() == expected, (cfg, env)
        assert api.core._cannai_url() == expected, (cfg, env)


# ------------------------------------------------------------ token rule


def test_tools_token_only_over_https_or_loopback(tools_mod, api, monkeypatch):
    monkeypatch.setenv("CANNAAI_API_TOKEN", "tok-abc")
    assert tools_mod._auth_headers("http://198.51.100.10:3000/api/x") == {}
    for url in ("https://canna.example.com/api/x", "http://127.0.0.1:3000/api/x",
                "http://localhost:3000/api/x", "http://[::1]:3000/api/x"):
        headers = tools_mod._auth_headers(url)
        assert headers.get("Authorization") == "Bearer tok-abc", url
        assert headers.get("X-CannaAI-API-Token") == "tok-abc", url
        assert api.urls._auth_headers(url) == headers, url  # both halves agree
    assert api.urls._auth_headers("http://198.51.100.10:3000/api/x") == {}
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

    class FakeOpener:
        def open(self, req, timeout=0):
            captured["url"] = req.full_url
            captured["body"] = req.data
            captured["headers"] = dict(req.header_items())
            return _FakeResponse()

    # tools.py now goes through its own no-redirect opener, not urllib.request.urlopen.
    monkeypatch.setattr(tools_mod, "_opener", lambda: FakeOpener())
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


def test_aci_set_port_validates_level(tools_mod, monkeypatch):
    """Order is confirm -> controller/port -> level: pass controller+port to reach it."""
    calls = []

    def fake_run(cmd, argv, timeout=0):
        calls.append(argv)
        return 0, "ok", ""

    monkeypatch.setattr(tools_mod, "_run", fake_run)
    monkeypatch.setattr(tools_mod, "_aci_cmd", lambda: ["aci"])

    out = json.loads(tools_mod.aci_set_port({"controller": "tent", "port": 1, "level": "loud", "confirm": "SET"}))
    assert "whole number" in out["error"], out
    out = json.loads(tools_mod.aci_set_port({"controller": "tent", "port": 1, "level": 11, "confirm": "SET"}))
    assert "between 0 and 10" in out["error"], out
    assert calls == [], "a bad level must not spawn the ACI CLI"

    out = json.loads(tools_mod.aci_set_port({"controller": "tent", "port": 1, "level": 5, "confirm": "SET"}))
    assert "error" not in out, out
    assert calls == [["set", "tent", "1", "--level", "5"]], calls


def test_record_verdict_never_raises_on_junk(tools_mod, monkeypatch):
    monkeypatch.setattr(tools_mod, "_http", lambda *a, **k: (0, "offline"))
    for args in ({}, {"plant_id": "p"}, {"plant_id": "p", "health_score": "x"},
                 {"plant_id": "p", "confidence": "x", "health_score": 1},
                 {"plant_id": "p", "issues": "not-a-list", "diagnosis": "d"}):
        try:
            json.loads(tools_mod.cannaai_record_verdict(args))
        except Exception as exc:  # noqa: BLE001
            pytest.fail(f"record_verdict raised for {args!r}: {exc!r}")


# ------------------------------------------------------------ record_verdict validation


def _capture_http(tools_mod, monkeypatch, status=201, response=None):
    seen = {}

    def fake(method, path, body=None, timeout=0):
        seen.update({"method": method, "path": path, "body": body})
        return status, ({"success": True} if response is None else response)

    monkeypatch.setattr(tools_mod, "_http", fake)
    return seen


def _verdict(tools_mod, **args):
    return json.loads(tools_mod.cannaai_record_verdict(args))


def test_record_verdict_ranges_and_types(tools_mod, monkeypatch):
    seen = _capture_http(tools_mod, monkeypatch)
    for conf in (-5, 150, float("inf"), float("nan"), True):
        out = _verdict(tools_mod, plant_id="p1", diagnosis="ok", confidence=conf)
        assert "error" in out, (conf, out)
    for score in (-1, 101, float("inf"), float("nan"), True):
        out = _verdict(tools_mod, plant_id="p1", health_score=score)
        assert "error" in out, (score, out)
    assert seen == {}, "rejected input must never reach HTTP"


def test_record_verdict_confirms_valid_numbers(tools_mod, monkeypatch):
    seen = _capture_http(tools_mod, monkeypatch)
    out = _verdict(tools_mod, plant_id="p1", diagnosis="ok", health_score="100", confidence=70)
    assert "error" not in out, out
    assert seen["body"]["healthScore"] == 100.0
    assert seen["body"]["confidence"] == 0.7


def test_record_verdict_urgency_is_an_enum(tools_mod, monkeypatch):
    seen = _capture_http(tools_mod, monkeypatch)
    out = _verdict(tools_mod, plant_id="p1", diagnosis="ok", urgency="banana")
    assert "urgency must be one of" in out["error"], out
    assert seen == {}
    out = _verdict(tools_mod, plant_id="p1", diagnosis="ok", urgency="HIGH")
    assert "error" not in out, out
    assert seen["body"]["urgency"] == "high"


def test_record_verdict_bounds_every_list_entry(tools_mod, monkeypatch):
    seen = _capture_http(tools_mod, monkeypatch)
    huge = "x" * 5000
    out = _verdict(tools_mod, plant_id="p1", diagnosis="ok",
                   issues=[huge, {"note": huge}], recommendations=huge)
    assert "error" not in out, out
    issues = seen["body"]["issues"]
    assert len(issues) == 2 and all(isinstance(i, str) and len(i) <= 500 for i in issues), issues
    assert seen["body"]["recommendations"] == [huge[:2000]]


def test_record_verdict_accepts_a_bare_string_issues(tools_mod, monkeypatch):
    seen = _capture_http(tools_mod, monkeypatch)
    out = _verdict(tools_mod, plant_id="p1", diagnosis="ok", issues="thrips on lower fan leaves")
    assert "error" not in out, out
    assert seen["body"]["issues"] == ["thrips on lower fan leaves"]


def test_record_verdict_refuses_dot_plant_ids(tools_mod, monkeypatch):
    seen = _capture_http(tools_mod, monkeypatch)
    for bad in (".", ".."):
        out = _verdict(tools_mod, plant_id=bad, diagnosis="ok")
        assert "error" in out, (bad, out)
    assert seen == {}
    _verdict(tools_mod, plant_id="p/1", diagnosis="ok")
    assert seen["path"] == "/api/plants/p%2F1/analyses", seen


def test_record_verdict_explains_a_404_as_not_recorded(tools_mod, monkeypatch):
    _capture_http(tools_mod, monkeypatch, status=404, response={"error": "not found"})
    error = _verdict(tools_mod, plant_id="p1", diagnosis="ok")["error"]
    assert "NOT recorded" in error and "no /api/plants/<id>/analyses route" in error, error
    assert "HTTP 404" in error


def test_record_verdict_reports_unreachable_as_not_recorded(tools_mod, monkeypatch):
    monkeypatch.setattr(tools_mod, "_http", lambda *a, **k: (0, "timed out"))
    error = _verdict(tools_mod, plant_id="p1", diagnosis="ok")["error"]
    assert "NOT recorded" in error and "unreachable" in error.lower(), error


def test_http_refuses_an_unencodable_body_without_raising(tools_mod):
    class Weird:
        def __str__(self):
            raise TypeError("nope")

    status, message = tools_mod._http("POST", "/api/x", body={"bad": Weird()})
    assert status == 0 and "could not encode request body" in message, (status, message)
