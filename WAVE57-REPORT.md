# Wave 57 — settings + live view bug-fix run

Branch: `wave57-bugfix` (base master `11e2ed59`). Not pushed, not deployed.

Baseline (before edits): backend `typecheck:server` + `typecheck:source`,
NewUI `typecheck`, and `npx jest` (102 suites / 830 tests) all green.
Note: the first server typecheck failed on a missing Prisma client because
install scripts are blocked in this environment; an explicit
`npx prisma generate` (no downloads) restored the green baseline. No
lockfiles were modified by `npm install`.

Final: all three typechecks green; `npx jest` — 103 suites / 844 tests
(+1 suite, +14 tests), all passing.

## Per finding

### 1. Provider probes honor unsaved config (HIGH)
`src/lib/settings-provider-probes.ts`: added `resolveProviderConfig()`,
which merges a caller's `configOverride` over the saved settings section
(provider id → settings key map included). Every cloud branch of
`getProviderModels` and `testAIConnection` (openrouter, openai, gemini,
groq, anthropic) now reads apiKey/baseUrl/model from the merged result,
non-empty override values winning — the same pattern the lm-studio branch
already used. The lm-studio branch now also merges over saved settings
instead of replacing the whole config with the override object.

### 2. Masked keys never sent as credentials (HIGH)
- Backend probes: `resolveProviderConfig` treats a masked or empty
  override apiKey as absent and falls back to the saved key (and, for
  lm-studio, then to `getLMStudioApiKey()`), using the existing
  `isMaskedValue` helper from `src/lib/settings-security.ts`.
- `src/app/api/lmstudio/models/route.ts`: new `usableApiKey()` helper
  applied to the header override, the stored key, the env key, and the
  OpenClaw-config provider key in `getRemoteLMStudioConfig`.
- Frontend `getLMStudioModels` in
  `NewUI/cannaai-pro/src/components/settings/api-client.ts`: the
  `X-LM-Studio-API-Key` header is no longer sent when the value is
  empty or masked (local mirror of the backend mask check).
- `maskSettings` and the save path are unchanged.

### 3. LiveCamera secure-context gating (HIGH)
`NewUI/cannaai-pro/src/components/live-vision/LiveCamera.tsx`:
- `isLiveCameraAvailable()` detects an unavailable `mediaDevices` /
  non-secure context up front; the result is captured in a mount-time
  state value.
- When unavailable: the mount effect does not enumerate devices, the
  device-change effect does not auto-start a stream, `getDevices` and
  `startStream` no-op, and the component renders a calm "Live camera
  unavailable" panel explaining that camera access needs HTTPS or
  localhost and pointing to image upload for analysis, instead of the
  error banner. When available, behavior is unchanged.
- Auto-analyze effect: the countdown is now tracked in a closure
  variable; `captureImage()` / `onImageCapture()` / `setTimeout` run in
  the interval callback, outside any state updater.
- Device labels are numbered over the filtered video-device list
  (`Camera 1`, `Camera 2`, …) instead of `indexOf` over all devices.

Deviation: the LiveVision page itself (`LiveVision.tsx`) has no
image-upload control on it (verified), so the panel points to image
upload for analysis generally rather than to a same-page control.

### 4. update_provider payload (MEDIUM)
`src/app/api/settings/route.ts`: added `PROVIDER_SETTINGS_KEYS`
(provider id → settings key, the same mapping used when writing).
`update_provider` now merges into and returns
`maskSettings(settings[settingsKey])`, so `lm-studio` returns the
`lmStudio` section (masked) instead of `undefined`.

### 5. Frontend defaults align with backend (MEDIUM)
`NewUI/cannaai-pro/src/components/settings/store.ts`
`createDefaultSettings`: openclaw baseUrl `openclaw://gateway/acp`
(transport `acp`), hermes baseUrl `http://127.0.0.1:8642/v1`
(transport `hermes-api-server`), temperature unit `fahrenheit`. The
`AgentProviderConfig` type had no `transport` field, so an optional
`transport?: string` was added (`types.ts`); the two fallback baseUrls
in `AIProviderCard.tsx` were aligned the same way. Reset no longer
overwrites working agent URLs with placeholders.

### 6. Persistence honesty (MEDIUM)
Backend unchanged. In the frontend api-client, every save response
(`switchProvider`, `updateProviderConfig`,
`updateNotificationSettings`, `updateUnitSettings`,
`updateSettingsSection`) is checked with `assertPersisted()`: when
`persistence` is present and not `'database'`, the call throws
"…saved in memory only — database persistence failed, so it will be
lost on restart." The store catches it into its `error` field, which
the Settings page already surfaces as an error toast; the misleading
success toast only fires after a fully persisted save. In a sequential
batch (finding 9) the first memory-only section stops the batch with
that error instead of claiming overall success.
`SettingsAPIResponse` gained the optional `persistence` field.

Deviation: implemented as a hard error (visible error toast, no success
toast) rather than a warning alongside success, so "Settings saved"
cannot be shown for memory-only saves in any path.

### 7. Card click no longer switches the active provider (MEDIUM)
`AIProviderCard.tsx`: card click and keyboard activation now only call
`setSelectedProvider` (select/expand for editing, which is also what
the top dropdown does now). The config form still renders for the
selected-for-editing provider, so any provider can be edited without
activating it. Switching the active provider happens only through the
new explicit "Set as active" button rendered on every non-active card
(wired to the existing `switchProvider` store action); the active
provider's card shows an "Active provider" badge.

### 8. Dead bailian config removed (MEDIUM)
`src/app/api/settings/route.ts`: the `bailian` section was removed from
`defaultSettings`. `loadSettings` deletes any `bailian` key still
present in a stored blob after merging, so old persisted settings load
cleanly without resurrecting the dead section. The `Bailian` display
label in `ProviderStatusPanel.tsx` was left alone, as instructed; the
runtime bailian provider detection/execution code elsewhere is
untouched (out of scope).

### 9. Serialize settings saves (LOW)
`batchUpdateSettings` in the frontend api-client now builds thunks and
awaits them one at a time instead of firing ~10 parallel POSTs with
`Promise.all`, so sections cannot race against the module-level mutable
settings object.

### 10. Unsaved typing preserved (LOW)
`AIProviderCard.tsx` re-seeds `localConfigs` per provider only when
that provider's saved config fingerprint changed (or on first mount),
via a ref-held fingerprint map. An unrelated settings update no longer
wipes unsaved edits in other cards.

### 11. loadProviderModels loading flag (LOW)
The settings store's `loadProviderModels` now flips a dedicated
`isLoadingProviderModels` flag (added to `SettingsUIState`) instead of
the page-gating `isLoading`.

### 12. ProviderStatusPanel health expression (LOW)
Rewrote the precedence-broken expression as
`p.healthy ?? (p.status ? p.status === 'available' : undefined) ?? p.liveDetection?.available ?? false`,
which is what the original evidently meant: explicit `healthy` wins,
then the status string when present, then live detection.

### 13. Gemini/Groq probes (LOW)
Both probes (models + connection test) now build the models URL with
`modelsUrl()`, which strips trailing slashes before appending
`/models`, so a baseUrl without a trailing slash works. On API failure,
gemini/groq `getProviderModels` now returns `success: false` with an
empty model list instead of `success: true` with hardcoded defaults.

Deviation: the fallback default model lists were dropped entirely
rather than returned alongside `success: false` — the honest-flag
option the brief allowed, kept simple.

### 14. Anthropic test spends nothing (LOW)
`testAIConnection`'s anthropic branch no longer POSTs a chat
completion. It GETs `{baseUrl}/models` with the same `x-api-key` /
`anthropic-version` headers, consistent with the other providers'
non-generative probes.

Deviation risk to note: the default anthropic baseUrl is a proxy
(`https://ai.gigamind.dev/claude-code`); if that proxy does not expose
a `/models` endpoint, the anthropic connection test will report
failure there even with a valid key. This is the approach the brief
suggested; the old paid POST was removed as instructed.

## Tests added

- `tests/unit/settings-provider-probes.test.ts` (new, 11 tests):
  override apiKey/baseUrl honored for openrouter (models + test),
  openai test, gemini URL normalization, anthropic GET /models probe
  with override credential and no request body; masked/empty override
  keys fall back to the saved key for openrouter and lm-studio (both
  probes); gemini/groq API failures return `success: false`.
- `tests/unit/settings-route.test.ts` (+3 tests): `update_provider`
  returns the mapped `lmStudio` and `openRouter` sections (masked,
  `persistence: 'database'`); GET settings payload has no `bailian`
  section.

## Files touched

- `src/lib/settings-provider-probes.ts`
- `src/app/api/lmstudio/models/route.ts`
- `src/app/api/settings/route.ts`
- `NewUI/cannaai-pro/src/components/live-vision/LiveCamera.tsx`
- `NewUI/cannaai-pro/src/components/settings/api-client.ts`
- `NewUI/cannaai-pro/src/components/settings/store.ts`
- `NewUI/cannaai-pro/src/components/settings/types.ts`
- `NewUI/cannaai-pro/src/components/settings/components/AIProviderCard.tsx`
- `NewUI/cannaai-pro/src/components/settings/components/ProviderStatusPanel.tsx`
- `tests/unit/settings-provider-probes.test.ts` (new)
- `tests/unit/settings-route.test.ts`
- `WAVE57-REPORT.md` (this file)

## Verification

- `npm run typecheck:server` — green
- `npm run typecheck:source` — green
- NewUI `npm run typecheck` — green
- `npx jest` — 103 suites / 844 tests, all passing

Frontend behavior (LiveCamera panel, provider cards, toasts) was
verified by typecheck and code inspection only; no browser run was
performed in this environment.

## Pass 2

The Settings model list in `LMStudioSection.tsx` used a raw Radix
`ScrollArea.Root` with no `ScrollArea.Scrollbar` composed, so the
viewport clipped at 600px and models below the fold were unreachable.
Added a vertical `ScrollArea.Scrollbar` with a `ScrollArea.Thumb`
(thin, subtle white thumb with an emerald hover tint, matching the
scrollbar composition in `components/ui/scroll-area.tsx`) and made the
Root `relative` so the scrollbar anchors inside it. No `Corner` is
needed for a vertical-only scrollbar. The 600px height is kept: with
scrolling restored it is a sensible viewport for the model cards.

Audit of the rest of NewUI for the same defect: the only other
`ScrollArea.Root` is the shared wrapper in
`components/ui/scroll-area.tsx`, which already composes a
`ScrollBar` (with Thumb) and a `Corner`, so its consumers
(`ChatInterface`, `ChatSidebar`) are unaffected. `Plants.tsx` defines
a local `ScrollArea` as a plain `overflow-auto` div, not Radix, so it
is not affected. No other instances needed fixing.

No new test was added: this is a JSX composition fix with no program
logic change, verified by the existing gates below.

Files touched:

- `NewUI/cannaai-pro/src/components/settings/components/LMStudioSection.tsx`
- `WAVE57-REPORT.md` (this file)

Verification:

- `npm run typecheck:server` — green
- `npm run typecheck:source` — green
- NewUI `npm run typecheck` — green
- `npx jest` — 103 suites / 844 tests, all passing (unchanged)

## Pass 3

Codex review fixes (SHIP-AFTER-FIXES, two P2 findings) on top of the
pass 1 and pass 2 commits.

### Fix 1 (P2) — LM Studio models route: saved-key fallback on the URL-override path
`src/app/api/lmstudio/models/route.ts`: extracted the settings-record
read from `getRemoteLMStudioConfig` into `loadStoredLMStudioSettings()`
and hoisted it above the URL-override early return. The URL-override
branch's fallback chain is now usable request key → stored settings key
→ env key → helper key (`getLMStudioApiKey()`), matching the no-URL
branch. Previously a request carrying the configured URL with a
masked/omitted key probed with only env/helper keys and 401ed despite a
valid saved key. The lookup stays time-bounded
(`SETTINGS_LOOKUP_TIMEOUT_MS`), and pass 1's masked-value filtering
(`usableApiKey`) is applied at every step.

### Fix 2 (P2) — Anthropic test: fall back when /models is unimplemented
`src/lib/settings-provider-probes.ts` (`testAIConnection`, anthropic
branch): GET `{baseUrl}/models` remains the primary, free probe. A 404
or 405 there now means "route not implemented" (the default configured
baseUrl is a Claude Code proxy that may expose `/messages` without
`/models`), so the test falls back to the previous minimal POST
`{baseUrl}/messages` probe (`max_tokens: 1`, tiny prompt) and is judged
by the fallback result. 401/403 (and any other non-404/405 failure)
from `/models` is a real failure with no fallback POST.

### Fix 3 (small) — LiveCamera unavailable panel copy
`NewUI/cannaai-pro/src/components/live-vision/LiveCamera.tsx`: the
"Live camera unavailable" panel now names the concrete working
image-analysis entry point — the Plant Analysis page (the Scanner,
`/scanner`) — instead of image upload in general terms. Verified:
the `/scanner` route renders `EnhancedScanner`, which accepts image
upload (`accept="image/*"`, `handleFileUpload`) and analyzes the
uploaded image. Copy only; no structural changes.

## Tests added (pass 3)

- `tests/unit/lmstudio-models-route.test.ts` (+2 tests, plus a local
  Prisma mock defaulting to no stored record): URL override with a
  masked request key and URL override with no request key both carry
  the saved settings key in the catalog request's `Authorization`
  header.
- `tests/unit/settings-provider-probes.test.ts` (+5 tests): anthropic
  `/models` 200 succeeds with a single GET and no POST; `/models` 404
  and 405 fall back to POST `/messages` (asserting URL, headers,
  `max_tokens: 1`, and tiny prompt) and succeed; a failing fallback
  POST reports failure; `/models` 401 fails with no fallback POST.
  (The pre-existing anthropic 200 test now also asserts exactly one
  fetch call.)

## Files touched (pass 3)

- `src/app/api/lmstudio/models/route.ts`
- `src/lib/settings-provider-probes.ts`
- `NewUI/cannaai-pro/src/components/live-vision/LiveCamera.tsx`
- `tests/unit/lmstudio-models-route.test.ts`
- `tests/unit/settings-provider-probes.test.ts`
- `WAVE57-REPORT.md` (this file)

## Verification (pass 3)

Baseline before edits: all three typechecks green; `npx jest` —
103 suites / 844 tests, all passing.

- `npm run typecheck:server` — green
- `npm run typecheck:source` — green
- NewUI `npm run typecheck` — green
- `npx jest` — 103 suites / 851 tests (+7 new), all passing

## Pass 4 — Dashboard "Vision pinned" label reads the live backend value

`GrowCommandDashboard.tsx` rendered a hardcoded
`Vision pinned: ornith-1.5-9b` pill, which was stale (the backend vision pin
is `LM_STUDIO_VISION_MODEL`). Fix:

- `src/app/api/health/route.ts`: the success-branch `health.providers`
  object now also carries
  `visionModel: process.env.LM_STUDIO_VISION_MODEL || process.env.LM_STUDIO_MODEL || ''`
  — the same resolution the analyze route uses for the vision pin. The
  timedOut/error fallbacks are unchanged.
- `NewUI/cannaai-pro/src/components/dashboard/GrowCommandDashboard.tsx`:
  `HealthInfo.providers` gained `visionModel?: string`, and the pill now
  renders `Vision pinned: {health.providers.visionModel}` only when the
  value is non-empty; when empty/missing no pill renders. No model name is
  hardcoded in the frontend.

### Tests added (pass 4)

- `tests/unit/health-route.test.ts`: the provider-object assertion now
  includes `visionModel: ''`, plus a new test asserting the value comes
  from `LM_STUDIO_VISION_MODEL` when set (env restored afterwards).

### Files touched (pass 4)

- `src/app/api/health/route.ts`
- `NewUI/cannaai-pro/src/components/dashboard/GrowCommandDashboard.tsx`
- `tests/unit/health-route.test.ts`
- `WAVE57-REPORT.md` (this file)

### Verification (pass 4)

Baseline before edits: all three typechecks green; `npx jest` —
103 suites / 851 tests, all passing.

- `npm run typecheck:server` — green
- `npm run typecheck:source` — green
- NewUI `npm run typecheck` — green
- `npx jest` — 103 suites / 852 tests (+1 new), all passing
