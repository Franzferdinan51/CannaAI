"""Analysis pack — vision-ready derivatives of a Spectron still.

Hermes' ``vision_analyze`` downsizes any image it embeds to a byte budget
(``vision.embed_target_bytes``, default 256 KiB) and a 1568 px long edge, so a
3840x2160 Spectron JPEG arrives at the model at ~960x540 and node-level detail
(pistils vs. pollen sacs) is lost. This module writes derivatives that already
fit inside the stock budget:

* an overview at ``long_edge`` (<= 1568 px) encoded down the quality ladder
  until it fits the budget;
* native-resolution grid tiles (4x3 by default) that stay under the budget, so
  a caller can zoom into an apex node at 1:1 pixels;
* an exposure summary (clipped-highlight fraction) so a blown-out under-canopy
  frame is called out instead of silently analyzed.

Pure Pillow, no network, no Hermes imports — safe to unit test standalone.
"""

from __future__ import annotations

import io
import os
from pathlib import Path

__all__ = ["build_analysis_pack", "DEFAULT_LONG_EDGE", "DEFAULT_GRID", "DEFAULT_BUDGET_BYTES"]

DEFAULT_LONG_EDGE = 1568
DEFAULT_GRID = (4, 3)  # cols, rows
DEFAULT_BUDGET_BYTES = 256 * 1024
_QUALITY_LADDER = (88, 85, 82, 80, 76, 72, 68, 64, 60, 55, 50, 45)
# A night tent frame has ~2-3% of pixels at/above 240 from the light strips; a
# blown-out under-canopy frame measured 12%, so 5% at/above 245 is the line.
_CLIP_LEVEL = 245
_CLIP_WARN_FRACTION = 0.05


def _lanczos(Image) -> int:
    """``Image.LANCZOS`` on older Pillow, ``Image.Resampling.LANCZOS`` on newer."""
    resampling = getattr(Image, "Resampling", None)
    return int(getattr(resampling or Image, "LANCZOS", 1))


def _save_jpeg_under_budget(img, budget: int) -> tuple[bytes, int, int, int]:
    """Encode ``img`` as JPEG, walking quality (then size) down until <= budget.

    Returns ``(jpeg_bytes, quality, width, height)`` — the ACTUAL encoded
    dimensions, which differ from ``img.size`` when the size ladder had to
    downscale. ``quality`` is ``0`` when even the downscaled ladder could not
    reach the budget (bytes still returned, never raises).
    """
    for quality in _QUALITY_LADDER:
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=quality, optimize=True)
        data = buf.getvalue()
        if len(data) <= budget:
            return data, quality, img.width, img.height
    scaled = img
    data = b""
    for _ in range(6):
        from PIL import Image
        scaled = scaled.resize((max(1, int(scaled.width * 0.85)), max(1, int(scaled.height * 0.85))), _lanczos(Image))
        for quality in (70, 60, 50):
            buf = io.BytesIO()
            scaled.save(buf, "JPEG", quality=quality, optimize=True)
            data = buf.getvalue()
            if len(data) <= budget:
                return data, quality, scaled.width, scaled.height
    return data, 0, scaled.width, scaled.height


def _exposure(img) -> dict:
    """Clipped-highlight share as a cheap exposure signal (no numpy reliance)."""
    small = img.convert("L")
    small.thumbnail((320, 320))
    hist = small.histogram()
    total = sum(hist) or 1
    clipped = sum(hist[_CLIP_LEVEL:])
    fraction = clipped / total
    warning = None
    if fraction >= _CLIP_WARN_FRACTION:
        warning = (
            f"{fraction * 100:.0f}% of pixels are clipped highlights — the frame is "
            "overexposed (light strips in shot); lower the exposure or dim the strips "
            "and retake for a reliable read."
        )
    return {"clippedHighlightFraction": round(fraction, 3), "warning": warning}


def build_analysis_pack(
    photo_path: str | Path,
    out_dir: str | Path | None = None,
    long_edge: int = DEFAULT_LONG_EDGE,
    grid: tuple[int, int] = DEFAULT_GRID,
    budget_bytes: int = DEFAULT_BUDGET_BYTES,
) -> dict:
    """Write overview + native grid tiles for ``photo_path``; return a manifest dict.

    The manifest is JSON-serialisable and always answers a dict: an unavailable
    Pillow (or an unreadable photo) comes back as ``{"available": False, ...}``
    rather than raising, so a scan job can record the reason and carry on.
    """
    source = Path(photo_path).expanduser()
    try:
        from PIL import Image, ImageOps
    except Exception as exc:  # noqa: BLE001 - Pillow missing on a minimal host
        return {"available": False, "reason": f"Pillow unavailable: {exc}", "source": str(source)}
    try:
        with Image.open(source) as raw:
            img = ImageOps.exif_transpose(raw).convert("RGB")
    except Exception as exc:  # noqa: BLE001 - unreadable file, report and continue
        return {"available": False, "reason": f"cannot read {source.name}: {exc}", "source": str(source)}

    width, height = img.size
    # A grid finer than the source would make zero-width crops: never ask for
    # more tiles than there are pixels along an axis.
    cols = max(1, min(int(grid[0]), width))
    rows = max(1, min(int(grid[1]), height))
    target_dir = Path(out_dir) if out_dir else source.parent / "analysis-pack"
    try:
        target_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(target_dir, 0o700)
    except Exception as exc:  # noqa: BLE001
        return {"available": False, "reason": f"cannot create {target_dir}: {exc}", "source": str(source)}

    stem = source.stem
    try:
        return _write_pack(img, source, target_dir, stem, cols, rows, width, height, long_edge, budget_bytes, Image)
    except Exception as exc:  # noqa: BLE001 - a derivative failure must not abort the scan
        return {"available": False, "reason": f"cannot write analysis pack: {type(exc).__name__}: {exc}", "source": str(source)}

PACK_VERSION = 1
HOW_TO_READ = (
    "analysisPack v1: call vision_analyze on `overview` for the whole-canopy verdict, then on the "
    "`tiles` entry whose `box` [x1,y1,x2,y2] (source pixels) covers the area you need — tiles are "
    "native resolution and each is under the vision embed budget. `native: false` means that image "
    "was downscaled to fit. `exposure.warning` means the frame is clipped there; say so instead of "
    "reading foliage in it. `underCanopy` (when present) is a separate bottom-up photo, not the same "
    "frame."
)


def _write_pack(img, source: Path, target_dir: Path, stem: str, cols: int, rows: int,
                width: int, height: int, long_edge: int, budget_bytes: int, Image) -> dict:
    """Encode and write overview + tiles. Raises on I/O or encoder failure; the
    caller turns that into an unavailable manifest."""
    overview_note = None
    scale = long_edge / max(width, height)
    if scale < 1:
        over = img.resize((max(1, round(width * scale)), max(1, round(height * scale))), _lanczos(Image))
    else:
        over = img
        overview_note = "source is already within the long-edge cap"
    data, quality, ow, oh = _save_jpeg_under_budget(over, budget_bytes)
    overview_path = target_dir / f"{stem}-overview.jpg"
    overview_path.write_bytes(data)
    overview = {
        "path": str(overview_path),
        # actual encoded dimensions — the size ladder may have downscaled
        "width": ow,
        "height": oh,
        "native": (ow, oh) == (width, height),
        "bytes": len(data),
        "quality": quality,
        "note": overview_note or ("downscaled to fit the budget" if (ow, oh) != over.size else None),
    }

    tiles = []
    tile_w = max(1, width // cols)
    tile_h = max(1, height // rows)
    for row in range(rows):
        for col in range(cols):
            x1, y1 = col * tile_w, row * tile_h
            x2 = width if col == cols - 1 else x1 + tile_w
            y2 = height if row == rows - 1 else y1 + tile_h
            if x2 <= x1 or y2 <= y1:
                continue
            tile = img.crop((x1, y1, x2, y2))
            tdata, tq, tw, th = _save_jpeg_under_budget(tile, budget_bytes)
            tpath = target_dir / f"{stem}-r{row}c{col}.jpg"
            tpath.write_bytes(tdata)
            tiles.append({
                "path": str(tpath), "row": row, "col": col,
                "box": [x1, y1, x2, y2], "width": tw, "height": th,
                "native": (tw, th) == (tile.width, tile.height),
                "bytes": len(tdata), "quality": tq,
            })
    try:
        os.chmod(overview_path, 0o600)
        for t in tiles:
            os.chmod(t["path"], 0o600)
    except OSError:
        pass

    return {
        "available": True,
        "packVersion": PACK_VERSION,
        "howToRead": HOW_TO_READ,
        "source": str(source),
        "sourceWidth": width,
        "sourceHeight": height,
        "budgetBytes": budget_bytes,
        "overview": overview,
        "grid": {"cols": cols, "rows": rows},
        "tiles": tiles,
        "exposure": _exposure(img),
    }
