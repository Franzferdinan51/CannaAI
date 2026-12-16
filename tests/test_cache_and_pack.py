"""Snapshot cache + analysis pack behaviour."""

from __future__ import annotations

from PIL import Image


# --------------------------------------------------------------- cache


def _reset_cache(api):
    with api.core._lock:
        api.core._cache.update({"data": None, "at": 0.0, "refreshing": False, "generation": 0, "syncing": False})


def test_invalidate_bumps_generation_and_clears_data(api):
    _reset_cache(api)
    api.core._cache["data"] = {"reachable": True}
    api.core._cache["at"] = 123.0
    before = api.core._cache["generation"]
    api.core._invalidate_cache()
    assert api.core._cache["data"] is None and api.core._cache["at"] == 0.0
    assert api.core._cache["generation"] == before + 1


def test_inflight_refresh_cannot_commit_a_pre_mutation_snapshot(api, monkeypatch):
    """A refresh that started before an invalidation must not publish its data."""
    _reset_cache(api)
    monkeypatch.setattr(api.snapshot, "_save_disk_cache", lambda data: None)
    monkeypatch.setattr(api, "_clear_disk_cache", lambda: None, raising=False)

    def fetch():
        # The mutation (e.g. a config change) lands while this fetch is in flight.
        api.core._invalidate_cache()
        return {"reachable": True, "today": {"ok": 1}, "plants": [{"id": "p"}], "alerts": [], "sensors": {}}

    monkeypatch.setattr(api.snapshot, "_fetch_snapshot", fetch)
    api.snapshot._refresh_worker()
    assert api.core._cache["data"] is None, "stale snapshot committed after invalidation"


def test_refresh_commits_when_generation_is_unchanged(api, monkeypatch):
    _reset_cache(api)
    monkeypatch.setattr(api.snapshot, "_save_disk_cache", lambda data: None)
    payload = {"reachable": True, "today": {"ok": 1}, "plants": [{"id": "p"}], "alerts": [], "sensors": {}}
    monkeypatch.setattr(api.snapshot, "_fetch_snapshot", lambda: payload)
    with api.core._lock:
        api.core._cache["refreshing"] = True  # so the cleared flag proves something
    api.snapshot._refresh_worker()
    assert api.core._cache["data"] == payload
    assert api.core._cache["at"] > 0
    assert api.core._cache["refreshing"] is False


def test_total_outage_falls_back_to_disk_cache(api, monkeypatch):
    _reset_cache(api)
    monkeypatch.setattr(api.snapshot, "_fetch_snapshot", lambda: {"reachable": False, "errors": ["boom"]})
    saved = {"reachable": True, "today": {"old": 1}, "plants": [{"id": "p"}]}
    monkeypatch.setattr(api.snapshot, "_load_disk_cache", lambda: saved, raising=False)
    api.snapshot._refresh_worker()
    data = api.core._cache["data"]
    assert data and data.get("stale") is True and data.get("reachable") is False, data


# --------------------------------------------------------------- analysis pack


def _write_photo(path, size=(3200, 2400)):
    img = Image.new("RGB", size)
    px = img.load()
    for x in range(0, size[0], 7):
        for y in range(0, size[1], 11):
            px[x, y] = ((x * 3) % 256, (y * 5) % 256, (x + y) % 256)
    img.save(path, "JPEG", quality=85)
    return path


def test_pack_stays_inside_the_embed_budget(pack, tmp_path):
    photo = _write_photo(tmp_path / "shot-main.jpg")
    manifest = pack.build_analysis_pack(photo, budget_bytes=64_000, long_edge=1568, grid=(4, 3))
    assert manifest["available"] is True, manifest
    assert manifest["overview"]["bytes"] <= 64_000
    assert max(manifest["overview"]["width"], manifest["overview"]["height"]) <= 1568
    assert len(manifest["tiles"]) == 12
    for tile in manifest["tiles"]:
        # _save_jpeg_under_budget gives up with quality 0 on incompressible input,
        # so the guarantee is "fits, or quality exhausted and says so".
        assert tile["bytes"] <= 64_000 or tile.get("quality") == 0, tile
        assert tile["width"] > 0 and tile["height"] > 0
        assert len(tile["box"]) == 4


def test_pack_tiles_cover_the_whole_frame(pack, tmp_path):
    photo = _write_photo(tmp_path / "shot-main.jpg", size=(2000, 1200))
    manifest = pack.build_analysis_pack(photo)
    assert manifest["grid"] == {"cols": 4, "rows": 3}
    covered = sum((t["box"][2] - t["box"][0]) * (t["box"][3] - t["box"][1]) for t in manifest["tiles"])
    assert covered == 2000 * 1200


def test_pack_small_source_is_clamped(pack, tmp_path):
    photo = tmp_path / "tiny.jpg"
    Image.new("RGB", (2, 2), (20, 120, 40)).save(photo)
    manifest = pack.build_analysis_pack(photo)
    assert manifest["available"] is True
    assert manifest["grid"]["cols"] <= 2 and manifest["grid"]["rows"] <= 2
    assert all(t["width"] > 0 and t["height"] > 0 for t in manifest["tiles"])


def test_pack_reports_unreadable_file_without_raising(pack, tmp_path):
    bad = tmp_path / "bad.jpg"
    bad.write_bytes(b"not an image")
    manifest = pack.build_analysis_pack(bad)
    assert manifest["available"] is False and manifest.get("reason")


def test_pack_reports_missing_file_without_raising(pack, tmp_path):
    manifest = pack.build_analysis_pack(tmp_path / "nope.jpg")
    assert manifest["available"] is False and manifest.get("reason")


def test_pack_artifacts_are_private(pack, tmp_path):
    import os
    import stat

    photo = _write_photo(tmp_path / "shot-main.jpg", size=(1600, 1200))
    manifest = pack.build_analysis_pack(photo)
    for path in [manifest["overview"]["path"]] + [t["path"] for t in manifest["tiles"]]:
        mode = stat.S_IMODE(os.stat(path).st_mode)
        assert mode == 0o600, (path, oct(mode))


def test_pack_exposure_warning_appears_for_blown_highlights(pack, tmp_path):
    photo = tmp_path / "blown.jpg"
    Image.new("RGB", (1200, 900), (255, 255, 255)).save(photo)
    manifest = pack.build_analysis_pack(photo)
    assert manifest["available"] is True
    assert manifest.get("exposure", {}).get("warning"), manifest.get("exposure")


def test_pack_manifest_describes_itself(pack, tmp_path):
    """Item 10: the pack tells the model how to read it."""
    photo = _write_photo(tmp_path / "shot-main.jpg", size=(1600, 1200))
    manifest = pack.build_analysis_pack(photo)
    assert manifest["packVersion"] == pack.PACK_VERSION == 1
    howto = manifest["howToRead"]
    assert "overview" in howto and "tiles" in howto and "box" in howto


def test_pack_reports_missing_pillow_clearly(pack, tmp_path, monkeypatch):
    """Item 8: a host without Pillow degrades with a readable reason."""
    import sys

    photo = tmp_path / "shot.jpg"
    Image.new("RGB", (64, 64)).save(photo)
    monkeypatch.setitem(sys.modules, "PIL", None)
    manifest = pack.build_analysis_pack(photo)
    assert manifest["available"] is False
    assert "Pillow unavailable" in manifest["reason"]


def test_plugin_declares_the_optional_pillow_dependency():
    """Item 8: declared in plugin.yaml (validated + surfaced by Hermes, never auto-installed)."""
    from pathlib import Path

    text = (Path(__file__).resolve().parent.parent / "plugin.yaml").read_text()
    assert "python_dependencies:" in text
    block = text.split("python_dependencies:", 1)[1].split("provides_tools:", 1)[0]
    assert "pillow" in block.lower(), block
