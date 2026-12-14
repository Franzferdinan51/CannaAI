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
