# Wave 59 — Settings / AI Providers upgrade

Branch `wave59-providers`, based on `origin/master` (a547e359, Wave 58).
Not pushed, not deployed.

Verification at finish: `npm run typecheck:server`, `npm run typecheck:source`,
NewUI `npm run typecheck` all green; `npx jest` green at 105 suites / 877 tests
(baseline was 104 / 859; net +1 suite because the adapter test file for the
removed provider was deleted and two Wave 59 suites were added).

## 1. Custom OpenAI-compatible provider (`custom`)

- Settings defaults gain a `custom` section: `displayName` (default
  "Custom endpoint"), `baseUrl`, `apiKey`, `model`.
- `custom: 'custom'` added to the provider→settings-key map in both
  `src/app/api/settings/route.ts` and `src/lib/settings-provider-probes.ts`,
  so `update_provider`, `get_models`, and `test_connection` all work for it,
  and `switch_provider` accepts it as the active provider.
- Probes (`src/lib/settings-provider-probes.ts`):
  - Model listing: `GET {baseUrl}/models`, returning every returned model id
    mapped to `{id, name, provider: 'custom', capabilities, contextLength}`.
  - Connection test: same GET, success decided by the response;
    `details.availableModels` carries the count.
  - Both honor unsaved card overrides and the Wave 57 masked-key rule via the
    shared `resolveProviderConfig` (masked/empty override key falls back to
    the saved key and is never sent).
  - The API key is optional: local OpenAI-compatible servers often have none,
    so the probe only sends `Authorization` when a usable key exists. A
    missing base URL fails honestly without fetching.
- Frontend: `custom` added to `AIProviderType` and `Settings`
  (`CustomProviderConfig`); a card modeled on the existing ones (same
  expand-to-edit vs explicit "Set as active" split, API key field, base URL,
  model text input with a datalist fed by Refresh, Save/Test buttons), plus a
  Display name field. The card title shows the configured display name.
  Save validation requires only the base URL (key/model are optional, above).
- Scope note, stated plainly: `custom` is a settings-level provider like
  `openai`/`gemini`/`groq` already were. It was not added to the runtime
  detection/execution chain in `ai-provider-detection.ts`, and chat execution
  still routes through detection as before.

## 2. Test-all + per-card health (`providerHealth`)

- Settings object gains `providerHealth: Record<providerId, {status,
  latencyMs, modelCount?, testedAt, error?}>`, part of the existing persisted
  settings blob, so it survives reload and is returned by settings GET.
- `test_connection` now measures latency, records the entry, persists the
  settings blob, and returns `health` + `providerHealth` (plus `persistence`).
  `modelCount` is recorded only when the probe reports `availableModels`.
- New `test_all_providers` action: iterates the provider map in order,
  skips providers that are not configured (cloud providers need a real,
  unmasked key; `custom` needs a base URL; LM Studio and the managed-auth
  agents grok/openclaw/hermes are always probed), and probes **sequentially**
  (`for…of` + `await`, one at a time like the serialized saves), then
  persists once. Returns `results` per provider plus the full
  `providerHealth`.
- Frontend: a "Test all providers" button in the provider-selection area
  (uses saved configs, runs server-side sequentially); the store merges
  returned health into settings. Each provider card shows its last reading:
  connected/failed, latency in ms, model count when known, test time, and
  the error when failed. Single-card Test updates the same persisted entry.
- `get_models` deliberately does not write health (it is not a connection
  test); counts shown on cards come from test results.

## 3. Per-job model picks (`jobModels`)

New settings section `jobModels: {chatModel, visionModel, agentModel}` with
`update_job_models` action (normalized to trimmed strings, persisted through
the existing settings persistence; returns the saved picks plus the effective
vision resolution). The persisted-read cache is reset on update so this
process sees new picks immediately; other processes pick them up within the
existing 30 s cache TTL (same pattern as `lmstudio-settings`).

### Exact vision resolution (safety-critical)

Implemented once in `src/lib/job-models.ts`:

```
resolveVisionModel(input, env = process.env):
  settingsPick = jobModels.visionModel (input may be the section or a full
                 settings object carrying jobModels.jobModels)
  if settingsPick non-empty (after trim) -> {model: settingsPick, source: 'settings'}
  else if env.LM_STUDIO_VISION_MODEL non-empty -> {model: env…, source: 'env'}
  else if env.LM_STUDIO_MODEL non-empty -> {model: env…, source: 'env'}
  else -> {model: '', source: 'none'}
```

Applied at three places so every surface agrees:

1. **Analyze** (`src/app/api/analyze/route.ts`): one resolver feeds the
   primary LM Studio call, the JSON-only retry, and the result-cache key.
   Image chain: per-request `model` → settings vision pick → stored
   `lmStudio.model` → `LM_STUDIO_VISION_MODEL` → `LM_STUDIO_MODEL`. With no
   settings pick this is exactly the pre-Wave-59 chain.
2. **LM Studio adapter** (`src/lib/ai-provider-lmstudio.ts` `resolveModel`):
   because a configured env pin in the adapter overrides any caller-passed
   model, the adapter now consults the persisted settings pick first and
   treats it as the pin (same load/verify/refuse-to-substitute logic). With
   no settings pick the env-pin path below it is untouched. This keeps
   trichome and live-vision callers consistent with analyze, too.
3. **Health** (`src/app/api/health/route.ts`): `providers.visionModel` is
   now `resolveVisionModel(await getPersistedJobModels()).model`, with an
   added `visionModelSource` field, so the dashboard pill shows the truly
   effective pin. Settings GET likewise returns top-level
   `effectiveVisionModel: {model, source}`.

Text-only analyze chain: per-request model → `chatModel` pick → stored
`lmStudio.model` → `LM_STUDIO_TEXT_MODEL` → `LM_STUDIO_MODEL` (unchanged
when the pick is empty).

### Chat and agent wiring

- **Chat** (`src/app/api/chat/route.ts`): when the caller sends no model and
  there is no image, the persisted `chatModel` pick is passed as the default
  model; empty falls back to each provider's own configured model inside the
  adapters. Image chat is excluded — it stays on the vision resolution.
- **Agents** (analyze route OpenClaw/Hermes branches): model is now
  `agentModel` pick → existing env default (`OPENCLAW_MODEL` /
  `HERMES_MODEL`) → existing hardcoded fallbacks. Empty pick = old behavior.
- Left on provider defaults, deliberately: `agent-command-provider` direct
  calls (their defaults are env-based, not the settings provider `model`
  field), and `automation/run` model forwarding (that is an analysis request
  override, not an agent default). No sensible single job mapping exists for
  those without a wider refactor; noted here per the brief.

### Settings UI

A "Per-job models" section under the provider cards: free-text inputs for
chat/vision/agent with a datalist fed by the **active** provider's fetched
model list (the existing Refresh per card loads it; a section button
refreshes the active provider explicitly). Saving posts `update_job_models`.
Below the inputs it always shows the effective vision model and its source —
`from settings`, `from server env`, or `no pin — LM Studio auto-discovery` —
from the server-computed `effectiveVisionModel`, so nothing about the pin is
hidden. (The frontend was typechecked but not click-verified in a browser.)

## 4. Bailian cleanup

Removed every live reference:

- Deleted `src/lib/ai-provider-bailian.ts` and its unit test.
- `src/lib/ai-provider-detection.ts`: import, re-export, detection-order
  entry and probe, cloud-provider set entry, recommendation case,
  `getProviderConfig` case, and the fallback-chain entry.
- `src/app/api/analyze/route.ts`: import, detected-primary branch, and the
  whole execution branch (its OpenRouter fallback went with it; general
  fallback still runs through `executeAIWithFallback`).
- `src/app/api/ai/providers/route.ts`: the `bailian` model branch, API-key
  status entry, environment-variable entries, and the `BAILIAN_API_KEY`
  setup-guide entry.
- Comments in chat route, `localMoaAdvisors`, and detection updated.
- Settings UI: label removed from `ProviderStatusPanel`, detection-order
  text now reads "LM Studio → OpenClaw → Hermes → MiniMax → OpenRouter".
- Tests: mocks/fixtures referencing the deleted module removed or rewritten
  (`lmstudio-local-regressions`, `integration/analyze`, `vision-fallback`,
  `provider-status`, `analyze-provider-guidance`, `settings-route`).
- Whole-repo grep: zero `bailian` matches in `src/`, `NewUI/`, `tests/`,
  scripts, and server entry points. Remaining mentions live only in
  historical docs (`docs/guides/VISION-FALLBACK-IMPLEMENTATION.md`,
  `docs/archive/…`, `WAVE57-REPORT.md`), left untouched per the brief.

## Tests added/updated

- `tests/unit/job-models.test.ts` (new): vision resolution settings-set /
  unset→env / `LM_STUDIO_MODEL` fallback / whitespace / none; chat+agent
  fallback direction; normalize; persisted read incl. DB-failure path.
- `tests/unit/settings-wave59.test.ts` (new): custom settings mapping +
  masked round-trip, switch to custom, `providerHealth` record+persist on
  `test_connection`, sequential `test_all_providers` (start/end event order
  asserted non-overlapping), `update_job_models` set/clear with effective
  vision source reported on both POST and GET.
- `tests/unit/settings-provider-probes.test.ts`: custom probe tests —
  saved-key listing, unsaved override baseUrl/key, masked-key fallback,
  keyless endpoint, missing-baseUrl honest failure.
- `tests/unit/health-route.test.ts`: providers payload gains
  `visionModelSource`; env pin reports source `env`; settings pick wins
  over env with source `settings`.
- `tests/integration/analyze.test.ts`: image analysis passes the settings
  vision pick as the LM Studio model even with an env pin present.
- `tests/unit/lmstudio-local-regressions.test.ts`: detection now reports
  exactly `[lmstudio, openclaw, hermes, openrouter, minimax]`.

## Found but not fixed

- Old stored settings blobs may still carry a dead removed-provider section
  inside the persisted JSON (the load-time strip was removed so zero live
  references remain). It is ignored by the UI normalize step and by every
  consumer; it only re-persists as inert JSON until the blob is rewritten
  without it. Worth a one-line scrub in a future wave if the blob hygiene
  matters.
- Historical docs under `docs/` still describe the removed provider as if
  current. Left per instructions (code only); the two Wave 57/58 reports
  are historical record.
- `custom` does not participate in runtime provider detection/execution
  (Part 1 scope note above). If it should serve chat, that is a follow-up:
  add a detection check + execution adapter reading the `custom` section.
- The pinned-vision idle unload in the LM Studio adapter still keys off the
  env pin only; a settings-pinned model loaded on demand is not idle-unloaded
  by that timer (same as the old no-env-pin candidate path).
- Frontend changes were verified by typecheck and the unit suite only, not
  exercised in a live browser against a running backend.

## Pass 2 — Codex DO-NOT-SHIP fixes

Codex reviewed wave 59 (2 High + 2 Medium). All four findings are fixed
below; the last pass-1 "Found but not fixed" bullet about `custom` not
participating in runtime detection/execution is now resolved.

### Fix 1 (High) — `custom` wired into the runtime

- New execution adapter `src/lib/ai-provider-custom.ts`, modeled on the
  minimax/openrouter adapters: reads the persisted `custom` settings
  section (bounded 750 ms lookup, 30 s cache, same pattern as
  job-models/lmstudio-settings; `CUSTOM_BASE_URL`/`CUSTOM_API_KEY`/
  `CUSTOM_MODEL` env fallback; masked keys never sent), then POSTs
  OpenAI-compatible chat completions to `{baseUrl}/chat/completions`
  with the configured model, key optional. Vision calls attach the
  image as an OpenAI-style `image_url` data-URL part on the last user
  message (raw base64 wrapped as a jpeg data URL); endpoint errors
  reject so the normal fallback chain handles them.
- Registered in `src/lib/ai-provider-detection.ts`: `checkCustom`
  availability is "configured" (`baseUrl` non-empty, no network probe);
  a `getProviderConfig('custom')` case returns the last-known persisted
  config; and `custom` sits in detection/execution after the
  local/agent providers (lmstudio → openclaw → hermes → **custom** →
  minimax → openrouter). `custom` is deliberately NOT in
  `CLOUD_AI_PROVIDERS`: the baseUrl is the operator's own configured
  endpoint, so selecting it is the explicit opt-in the local-only lock
  exists to require.
- Persisted-selection honoring: no provider had this before, so it was
  added for `custom` only. When the persisted `aiProvider` is `custom`
  and the endpoint is configured, detection puts it first (including
  the `fastLocal` shortcut) and `executeAIWithFallback` tries it first;
  an explicit `primaryProvider` still wins, and when `custom` is not
  selected nothing is reordered for any provider. The settings route
  primes the adapter cache on `update_provider`/`switch_provider` so a
  memory-only save still reaches the runtime.

### Fix 2 + 3 (High/Medium) — one vision-model resolution everywhere

Analyze, the LM Studio adapter, and health disagreed in edge cases
(cache keyed by request model while the adapter ran the settings pick;
stored model outranking the env pin in the cache while the adapter ran
the pin). There is now exactly one implementation in
`src/lib/job-models.ts` — `resolveAnalyzeVisionModel` /
`resolveAnalyzeChatModel` — and analyze resolves once and uses that
single value for the adapter call, the JSON-retry call, the
result-cache key, and the response/record model metadata.

Final precedence, as implemented:

- Vision: settings `jobModels.visionModel` → env `LM_STUDIO_VISION_MODEL`
  → env `LM_STUDIO_MODEL` → per-request model → stored `lmStudio.model`
- Chat (text-only analyze): settings `jobModels.chatModel` → env
  `LM_STUDIO_TEXT_MODEL` → env `LM_STUDIO_MODEL` → per-request model →
  stored `lmStudio.model`

Health keeps `resolveVisionModel` (settings → env), which is exactly
the first two slots of the vision chain — it has no request or stored
context — so health's value equals the analyze resolution whenever a
settings pick or an env pin exists (asserted by test). The stored
model never outranks a pin on any surface because the pin is a
deployment/operator decision made outside the settings blob, while the
stored `lmStudio.model` is just the last saved provider field and can
be stale; ranking it last also keeps the pre-wave-59 behavior that an
env pin always wins over caller input.

### Fix 4 (Medium) — failed save no longer discards job picks

`update_job_models` in `src/app/api/settings/route.ts` reset the
persisted-job-model cache unconditionally, so a memory-only save
(`persistSettings()` → false) reloaded the old database picks. Now a
successful persist still resets (next read reloads from the database),
and a failed persist seeds the cache with the in-memory picks via the
new `seedPersistedJobModelsCache` in `src/lib/job-models.ts`, so
`getPersistedJobModels()` consumers (analyze/chat/health) keep seeing
the just-saved picks until the normal 30 s TTL expires.

### Tests (pass 2)

- `tests/unit/ai-provider-custom.test.ts` (new, 13 tests): configured vs
  unconfigured availability; detection includes custom after the locals
  when configured (LM Studio stays primary when not selected), excludes
  availability when unconfigured, and makes persisted-active custom the
  primary; `getProviderConfig('custom')`; execution request shape with
  mocked fetch (URL/method/bearer header/optional key/caller model
  override), vision `image_url` data-URL format, raw-base64 wrapping,
  endpoint-error rejection, fail-fast when unconfigured; persisted-active
  custom tried first by `executeAIWithFallback`.
- `tests/unit/job-models.test.ts`: full analyze precedence matrix for
  vision (pick+request, pick only, env pin + stored differing,
  `LM_STUDIO_MODEL` slot, request only, stored only, none), the chat
  chain equivalently, health-equals-analyze whenever a pick or pin
  exists, and cache seeding without a database read.
- `tests/unit/settings-wave59.test.ts`: failed `update_job_models`
  save → `persistence: 'memory'` and subsequent
  `getPersistedJobModels()` still returns the new picks with no
  database reload.
- `tests/unit/lmstudio-local-regressions.test.ts`: expected provider
  list updated to the six live providers with `custom` after `hermes`.

### Verification (pass 2)

- Full suite: 106 suites / 903 tests pass (pass 1 was 105 / 877; +1 suite,
  +26 tests).
- Typechecks pass: `typecheck:server`, `typecheck:source`,
  `typecheck:local-ai`. `typecheck:tests` has 5 pre-existing errors on
  the base commit in untouched files (`agent-command-provider`,
  `input-validation-routes`, `provider-status`, `providers-route`,
  `api-origin`); verified identical before this pass, and no new errors
  in touched files. ESLint clean on all touched source files.

## Pass 3 — Codex re-review fixes (findings 2 and 3 confirmed fixed)

Codex's re-review confirmed pass-2 findings 2 and 3 fixed and raised
one High and one Medium on the pass-2 work. Both are fixed below.
Adapter, config, priming, and the unified vision resolution are
unchanged; this pass is chain membership and cache lifetime only.

### Fix A (High) — unselected custom endpoint never receives traffic

Pass 2 put `custom` in the default detection/fallback chain
regardless of selection, and the local-only filter kept it (it is not
in `CLOUD_AI_PROVIDERS`), so a failing LM Studio/OpenClaw/Hermes call
could fall back to a configured-but-unselected custom base URL —
prompts/images sent to an endpoint the owner did not choose,
bypassing the local-only lock's intent. In
`src/lib/ai-provider-detection.ts` custom now participates only on
explicit selection:

- Detection (`detectAvailableProviders`): the persisted active
  provider is read up front; when it is not `custom`, custom is not
  probed and its entry is removed from the reported chain entirely —
  no primary, no fallback, no status entry. When `custom` is
  selected and configured it stays and is promoted to primary
  (pass-2 behavior, including the `fastLocal` shortcut); selected
  but unconfigured is reported unavailable and never primary.
- Execution (`executeAIWithFallback`): custom is pruned from the
  chain before any promotion unless this call explicitly selects it
  — persisted `aiProvider === 'custom'` with a configured endpoint
  (then it is tried first, as pass 2), or a per-request
  `primaryProvider: 'custom'` (promoted to first for that call
  only). The local-only lock and the pinned `lmStudioOnly` path
  still win over both, so neither can resurrect an unselected (or
  any) custom endpoint on a pinned vision request.

### Fix B (Medium) — memory-only job picks no longer expire to stale DB

Pass 2 seeded the job-models cache on a failed `update_job_models`
save, but with the ordinary 30 s TTL: after expiry,
`getPersistedJobModels()` reloaded the stale database value and the
picks silently reverted. In `src/lib/job-models.ts` the seed now
lands in a distinct non-expiring `memoryOnlyOverride` slot that
`getPersistedJobModels()` consults before the TTL cache and the
database read. It is replaced only by a newer seed (another explicit
job-model update) or cleared by `resetPersistedJobModelsCache()` —
which the settings route already calls exactly when an
`update_job_models` save succeeds — so a failed save's picks survive
indefinitely across cache expiries and the next successful save
resumes normal TTL/database behavior.

### Tests (pass 3)

- `tests/unit/ai-provider-custom.test.ts`: unselected configured
  custom appears in no detection chain (`all`/`fallback` absent, LM
  Studio primary) and selected-but-unconfigured custom is reported
  unavailable, never primary; persisted-active custom is first in
  detection order; in execution, unselected custom is never
  attempted (no fetch to its base URL, absent from
  `attemptedProviders`) even when every local provider fails under
  the local-only lock, while explicit `primaryProvider: 'custom'`
  still selects it first for that call. (OpenClaw is module-mocked
  here so the chain reaching it fails cleanly.)
- `tests/unit/job-models.test.ts`: memory-only picks survive a
  simulated jump past the 30 s TTL (advanced `Date.now`, no sleep)
  with no database read; the successful-persist reset clears the
  override and DB values resume; a newer seed replaces the override.
- `tests/unit/settings-wave59.test.ts`: the failed-save test now
  also advances past the TTL and then performs a later successful
  `update_job_models` save, asserting `persistence: 'database'` and
  DB-backed reads afterwards.
- `tests/unit/lmstudio-local-regressions.test.ts`: expected
  detection list is now the five live providers while custom is
  unselected.

### Verification (pass 3)

- Full suite: 106 suites / 909 tests pass.
- Typechecks pass: `typecheck:server`, `typecheck:source`, and
  frontend `npm run typecheck:frontend`. ESLint clean on all touched
  files.
