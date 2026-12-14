# Wave 58 — Live Vision tent camera source

## What was built

Live Vision (`/live-vision`) now has a **Tent camera** source next to the existing Webcam source:

- A Webcam / Tent camera selector sits above the camera panel. Webcam remains the default and the Wave 57 secure-context gating in `LiveCamera.tsx` is unchanged (one line in the “Active Camera” stat now prefers the backend-reported device type, so tent analyses label themselves correctly).
- In Tent camera mode (`NewUI/cannaai-pro/src/components/live-vision/TentCamera.tsx`):
  - The newest Spectron frame for the selected view is shown large, with a prominent “Captured <date time>” label and a “Still frame” badge, so it never reads as a live feed.
  - The frame auto-refreshes every 45 seconds and has a manual “Refresh frame” button.
  - A Main view / Under-canopy toggle appears when both views have a frame.
  - “Analyze this frame” fetches the current frame image, converts it to a data URL, and sends it through the page’s existing `handleImageCapture` → `POST /api/live-vision` pipeline (same pipeline a webcam capture uses). Provider/vision configuration was not touched. The device info sent identifies the source (`tent-camera-main` / `tent-camera-bottom`, “Tent camera — … view”, Spectron tent camera), and the live-vision route now reports device type “Tent camera (Spectron)” for those captures.
  - Honest empty state: when no frame exists for the selected view, the panel says so (“No tent frame yet …”) with no fake image and no endless spinner. A failed check shows an error with a retry via Refresh.

## Existing photo mechanism reused

Traced `/api/grow/today`’s `latestPhoto`: it comes from plant image records stored on the Plant row (`plant.images` JSON, `storageKey` stripped by `publicPlantImage`), with files on disk under `plantImageRoot()` (`src/lib/plant-images.ts`: `$CANNAAI_PLANT_IMAGE_DIR`, otherwise `../plants/photos/cannaai`), served as bytes by `/api/plants/[id]/images/[imageId]` via `readPlantImage`.

Spectron tent frames are files, not Plant records, so no new store was built: the tent-frame helpers were added to that same `plant-images.ts` module and reuse its extension→content-type map, path-traversal guard pattern, and root derivation. `tentCameraDir()` resolves to `$CANNAAI_TENT_CAMERA_DIR` when set, otherwise the sibling `pk2` directory of the plant image root (`../plants/photos/pk2` on Robin, beside `../plants/photos/cannaai`). Frames are classified by filename (`*-spectron.<ext>` = main/top view, `*-spectron-bottom.<ext>` = under-canopy view); the newest file per view wins, and capture time is the file mtime (the filename only carries date + am/pm, not the clock time). Only the bare filename is ever exposed, never a server path — the same rule as `publicPlantImage` for `storageKey`.

## Endpoint shape

`GET /api/live-vision/tent-frame` (metadata, always 200):

```json
{
  "success": true,
  "data": {
    "available": true,
    "view": "main",
    "capturedAt": "2026-12-14T08:22:00.000Z",
    "frame": {
      "view": "main", "filename": "2026-12-14-am-spectron.jpg",
      "capturedAt": "2026-12-14T08:22:00.000Z", "fileSize": 123456,
      "contentType": "image/jpeg", "width": 1920, "height": 1080,
      "url": "/api/live-vision/tent-frame?format=image&view=main&v=2026-12-14T08%3A22%3A00.000Z"
    },
    "frames": { "main": { "...": "..." }, "bottom": null },
    "viewsAvailable": ["main"]
  }
}
```

- `?view=main|bottom` selects a view (unknown view → 400). Without `view`, main is preferred, then bottom.
- `?format=image&view=…` serves the frame bytes with `Content-Type`, `Cache-Control: private, no-cache`, and `X-Tent-View` / `X-Tent-Captured-At` headers. A missing requested view is a 404 — the other view is never silently substituted.
- No frames (including a missing directory) → `available: false`, `frame: null`, `frames: {main: null, bottom: null}`.

## Tests added

`tests/unit/tent-frame-route.test.ts` (6 tests, existing tests/unit style, tmpdir fixtures via `CANNAAI_TENT_CAMERA_DIR`):

- frame found: newest per view wins, non-Spectron files ignored, mtime capture time, no filesystem path leak;
- no frame: empty directory and missing directory both give the honest empty metadata state, and the image form 404s;
- view selection: explicit `?view=bottom` metadata + image bytes/headers; requesting a missing bottom view when only main exists returns `available: false` and 404s the image instead of serving main;
- unknown view is rejected with 400.

## Verification

Baseline (on `origin/master` 53592a71, before changes) and final (on `wave58-tentcam`), all run locally:

| Check | Baseline | Final |
| --- | --- | --- |
| `npm run typecheck:server` | pass | pass |
| `npm run typecheck:source` | pass | pass |
| NewUI `npm run typecheck` | pass | pass |
| `npx jest` | 103 suites / 852 tests pass | 104 suites / 858 tests pass |

## Found but not fixed

- **This dev machine has no `~/plants/photos/pk2/`** (it exists only on Robin), so the Tent camera UI was verified by typecheck and the endpoint by tmpdir-fixture unit tests, not against a real frame in a browser. First Robin check should confirm a real Spectron frame appears with the right capture time.
- **Dashboard `latestPhoto` is not a Spectron frame.** It is the grower-picked primary uploaded plant photo from the DB/`photos/cannaai` store. That is why the tent endpoint reads the `pk2` sibling directory rather than reusing `latestPhoto` directly; if Spectron frames are ever imported as plant images, this endpoint can switch to that record with no frontend change (same URL shape).
- **Visual snapshot drift:** the new source selector changes the idle Live Vision layout, so `tests/visual/live-vision-ui.test.ts` (`live-vision-page.png`) will need its snapshot refreshed; Playwright visual tests were not run for this wave.
- **`CANNAAI_TENT_CAMERA_DIR` is new.** It is optional (default derives correctly on Robin), but deployment env documentation/examples do not mention it yet.

## Pass 2

Codex review (SHIP-AFTER-FIXES) fixes, all in the tent-frame route and the TentCamera component:

- **P2 — image bytes are the exact frame the metadata described.** The metadata URL now also carries `file=<bare filename>` alongside `v=<capturedAt>`. The image handler resolves a pinned request (`file`/`filename` and/or `v`) to that exact frame via new `findTentFrameByFilename` / `findTentFrameByCapturedAt` helpers in `src/lib/plant-images.ts` (built on a shared `scanTentFrames()` that `listTentFrames()` now uses too; filenames stay basename-validated under the camera directory through the existing `readTentFrame` guard). If the pinned frame is gone — deleted, or its filename was overwritten by a newer capture so the version no longer matches — the handler 404s instead of substituting the newest frame. Unpinned requests still serve the newest frame. Plain (`v`-only) pins are honoured as well.
- **P2 — bottom-only installs can see their frame.** `TentCamera` now defaults the selection to an available view (prefer main, fall back to bottom) when the previously selected view has no frame, and renders a view button for each available view (a single available view renders as a disabled active button), so a bottom-only install displays its frame instead of the empty state forever.
- **P2 — a failed refresh no longer leaves a stale frame analyzable.** A failed refresh keeps the frame and its captured-at label (plus a "may be stale — refresh failed" note and the error), but disables "Analyze this frame" until a refresh succeeds again. A first-load failure keeps the existing error/empty behaviour.
- **P3 — poll responses cannot resolve out of order.** `loadFrame` stamps each request (45s poll and manual refresh alike) with a monotonically increasing id; only the latest request may update state, clear the checking spinner, or set the loaded flag.

New route test in `tests/unit/tent-frame-route.test.ts`: metadata for frame A, newer frame B lands, A's image URL still returns A's bytes and capture headers; after A is deleted its URL 404s (no substitution of B), while an unpinned request serves B.

Verification (after pass 2, on `wave58-tentcam`): `npm run typecheck:server`, `npm run typecheck:source`, and the NewUI `npm run typecheck` all pass; `npx jest` is green at 104 suites / 859 tests (858 after pass 1, plus the new pinned-frame route test). Not pushed and not deployed.
