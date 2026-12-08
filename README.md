# CannaAI

CannaAI is a local-first cannabis cultivation assistant. It combines plant-photo analysis, cultivation chat, room and sensor records, alerts, automation data, and agent integrations in one application.

The primary AI path is local: CannaAI discovers models from LM Studio and sends text or vision requests through its OpenAI-compatible API. Hermes is supported as a separate agent provider for tool-aware chat and image analysis.

## One UI (December 2026)

The Vite app in `NewUI/cannaai-pro` is the only CannaAI user interface. The last
legacy-only tools — the nutrient calculator, the inventory manager, and the
logistics tracker — were ported into it (under `/tools/...`), and the legacy
Next.js pages were retired. The Next.js app on port 3000 now serves the API
only; every UI route there returns 404 by design, and the legacy UI source
(components, page shells, themes, examples) has been removed from the tree.

A follow-up pass ported the remaining legacy features — batch photo analysis
(`/tools/batch-analysis`), live vision (`/live-vision`), and the export /
import / backup wizards (`/data`) — and finished the backend features that
never had a UI: breeding crosses and strain lineage (`/breeding`), canopy
measurements (`/canopy`), watering and feeding care schedules (`/schedules`),
and AI insights (`/insights`). The settings page's notification rules are now
backed by the server preference records instead of local-only state.

## Hermes plugin and greenhouse profile

CannaAI is built to be operated by an agent, not just clicked through.
The **cannaai-system plugin** gives [Hermes](https://github.com/nousresearch/hermes-agent)
native tools for the whole grow system — twelve tools across both halves:

- **Hardware** (via [ACI-CannaAI-System](https://github.com/Franzferdinan51/ACI-CannaAI-System)):
  AC Infinity controller status and program, Spectron leaf sensors, photo
  albums, on-demand snapshots, and a confirmation-gated port control.
- **CannaAI app**: health, today's grow status, plants, latest sensor
  readings, alerts, and photo analysis.

The plugin lives on the standalone
[`hermes-plugin`](https://github.com/Franzferdinan51/CannaAI/tree/hermes-plugin)
branch — its root is the plugin folder itself, ready to install into a
Hermes profile.

On top of it sits the **greenhouse profile**: a ready-made Hermes profile
for the grow room, with a SOUL aligned to the plugin tools and
Spectron-only photos, a config template, and a skill manifest. It lives
on the standalone
[`hermes-greenhouse-profile`](https://github.com/Franzferdinan51/CannaAI/tree/hermes-greenhouse-profile)
branch.

## Quick start

Requirements:

- Node.js 22 or newer
- npm 10 or newer
- LM Studio with a loaded chat/vision model for local AI (optional for UI-only development)
- A local SQLite database; no PostgreSQL server is required by the default schema

From the repository root:

```bash
npm run setup
cp .env.example .env.local
npm run db:push
npm run dev
```

`npm run setup` installs both the backend and `NewUI/cannaai-pro` dependencies. `prisma db push` creates or updates the local SQLite schema; run it again after schema changes. The backend is served on `http://localhost:3000`. The Vite development application is served on `http://localhost:5174` and proxies API requests to the backend; the frontend also resolves that backend origin automatically when running from the standard Vite preview port. Set `VITE_API_URL` when the backend is remote or uses a non-default port. `npm run dev` starts both processes.

After startup, verify the application and provider state:

```bash
npm run health
curl http://localhost:3000/api/health-check
curl http://localhost:3000/api/ai/providers
```

The health endpoints distinguish a stopped or unconfigured optional provider from a CannaAI startup failure.

For a production build:

```bash
npm run build
npm run start
```

Keep secrets in `.env.local`; never commit them.

## Local AI with LM Studio

LM Studio is the default local provider for text and vision. Start its OpenAI-compatible local server, load the model and its vision projector when applicable, and configure the base URL:

```dotenv
LM_STUDIO_BASE_URL="http://127.0.0.1:1234/v1"
# Optional when LM Studio server authentication is enabled:
# LM_STUDIO_API_KEY="your-local-lm-studio-token"
# Optional explicit model overrides; omit them for automatic discovery:
# LM_STUDIO_VISION_MODEL="ornith-1.5-9b-mlx-vision"
# LM_STUDIO_TEXT_MODEL="ornith-1.5-35b-a3b"
```

`LM_STUDIO_URL` is also accepted for compatibility. If a model name is not configured, CannaAI can discover available models from `/v1/models`; an explicitly configured model ID is forwarded to LM Studio even when it is not yet in the compatibility catalog, allowing downloaded models to be JIT-loaded. The Settings UI accepts exact custom model IDs in addition to the discovered list. For vision, the selected model and projector must support image input; when LM Studio reports native vision metadata, CannaAI rejects a known text-only selection instead of silently substituting another model. CannaAI accepts data URLs and raw base64 image payloads at `/api/analyze`, including photos submitted by a remote agent.

When LM Studio authentication is enabled, CannaAI also reads `LM_STUDIO_API_KEY`, `LM_API_TOKEN`, or LM Studio's local token file. Do not paste the token into committed files or shell history. With the LM Studio CLI, an authenticated catalog check looks like this:

```bash
lms server start
lms ls
curl -H "Authorization: Bearer $LM_API_TOKEN" http://127.0.0.1:1234/v1/models
```

The `lms` commands are optional; CannaAI communicates with LM Studio over its local OpenAI-compatible HTTP API.

Useful checks:

```bash
curl -H "Authorization: Bearer $LM_API_TOKEN" http://127.0.0.1:1234/v1/models
curl http://localhost:3000/api/health-check
curl http://localhost:3000/api/ai/providers
```

If authentication is disabled, the bearer header can be omitted. The model catalog and health routes report authentication failures as unavailable rather than claiming that LM Studio is healthy.

If LM Studio is stopped or no model is loaded, CannaAI reports the provider as unavailable and keeps the rest of the application usable.

## Recommended models — the hemp-agri family (Hugging Face)

CannaAI works with any model LM Studio can serve, but it is developed
and benched against our own fine-tunes: the **hemp-agri** family,
trained for cannabis/hemp cultivation knowledge and published on
Hugging Face. Each repo holds the newest version of its line — start
with these.

Vision (photo analysis):

- **[MiniCPM-V 4.7 1B hemp-agri](https://huggingface.co/Duckets/minicpm-v-4.7-hemp-agri)** — the recommended vision model. Small, fast, and the model family CannaAI's analysis pipeline is tuned around; point `LM_STUDIO_VISION_MODEL` at its LM Studio ID.
- **[Ornith 1.5 9B hemp-agri](https://huggingface.co/Duckets/ornith-1.5-9b-hemp-agri)** — larger vision+language model, the current bench champion of the family when you have the RAM for it.
- **[LFM3-VL 2B hemp-agri](https://huggingface.co/Duckets/lfm3-vl-2b-hemp-agri)** — earlier vision line, kept for comparison.

Text (chat and cultivation advice):

- **[MiniCPM5 2B hemp-agri](https://huggingface.co/Duckets/minicpm5-hemp-agri)** — text-only hemp/cannabis knowledge model.

Training data: **[Duckets/hemp-agri-dataset](https://huggingface.co/datasets/Duckets/hemp-agri-dataset)**.

## OpenClaw integration (removed)

OpenClaw support was pulled and is no longer maintained or configured: the supported agent runtime is Hermes, and the primary AI path is local LM Studio. The provider code, the `/api/openclaw/status` route, `openclaw-skill/`, and the legacy `openclaw-bridge/` remain in the tree as historical reference only — they are not part of the supported system, and `docs/guides/README-OPENCLAW.md` is kept for the same reason.

## Hermes integration

Hermes is also a separate agent runtime. CannaAI prefers the authenticated Hermes API server, including native vision-capable chat, and falls back to the legacy Hermes proxy when only that interface is available.

Native API server configuration:

```dotenv
HERMES_API_URL="http://127.0.0.1:8642/v1"
HERMES_API_KEY="change-me-local-dev"
HERMES_MODEL="hermes-agent"
```

`HERMES_API_SERVER_KEY` is accepted as an alternative key name. For the legacy proxy fallback, configure `HERMES_AGENT_COMMAND` or the Hermes executable on `PATH`; `HERMES_PROXY_PORT` and `HERMES_PROXY_PROVIDER` remain available for compatibility. The native API path is preferred when its URL and key are available. To route plant-photo analysis explicitly through Hermes:

```dotenv
CANNAAI_IMAGE_PROVIDER="hermes"
```

Provider discovery and `/api/health-check` use the same detection logic, so a configured authenticated proxy or API server is represented consistently. Agent Evolver and the old model-conversion tooling are no longer part of the application.

For Hermes as an *operator* of the whole grow system (not just a chat provider), the **cannaai-system plugin** on this repo's `hermes-plugin` branch gives Hermes native tools for both halves of the system — the [ACI-CannaAI-System](https://github.com/Franzferdinan51/ACI-CannaAI-System) tools (AC Infinity controllers + Spectron camera) and the CannaAI app. The `hermes-plugin` branch is standalone: its root is the plugin folder itself. A ready-made Hermes profile for the grow room lives on the standalone `hermes-greenhouse-profile` branch — a template (SOUL, config template, skill manifest) built on the same plugin.

## Phone and remote camera workflow

A Hermes agent can capture a phone photo and submit it to CannaAI through `/api/analyze`. Include `leafSymptoms` and send the photo as `plantImage` or `image`, as a data URL or raw base64. Plant ID, strain, and environmental context are optional.

For a phone outside the development machine, expose CannaAI through a trusted HTTPS/Tailscale address and set explicit origins in production:

```dotenv
SOCKET_IO_ORIGINS="https://your-cannaai-host.example"
CANNAAI_API_TOKEN="use-a-long-random-value"
SOCKET_IO_TOKEN="use-a-long-random-value"
```

The app uses Socket.IO for live dashboard updates and a WebSocket chat endpoint. Do not expose the development server directly to the public internet.

The agent should submit the photo to the reachable CannaAI backend, not to the Vite development port. Use `/api/analyze` on the backend address and include the image as `image` or `plantImage`. A successful analysis response identifies the selected provider/model and whether vision processing was used. The Android bridge also accepts `LM_STUDIO_TIMEOUT` (seconds; default 300) for slow local vision models and normalizes structured LM Studio response content.

The assistant camera control uses the browser's real image capture flow (`capture="environment"` on supported phones) and never submits a generated placeholder image. If no provider is connected, chat and vision return an unavailable/error state; CannaAI does not substitute canned cultivation advice.

## Core API routes

- `GET /api/health-check` — database and provider health, with honest unavailable states
- `GET /api/ai/providers` — provider availability, models, and configuration status
- `POST /api/analyze` — plant-photo analysis and the agent analysis contract (`mode: full | triage | auto`; `auto` runs a fast triage pass that guides the deep analysis)
- `POST /api/analyze/triage` — fast health classification only (healthy / stressed / critical / unknown) for phone quick-checks
- `POST /api/chat` — cultivation chat with provider fallback
- `POST /api/sensors/ac-infinity` — ingest AC Infinity controller readings (temp/RH/VPD from the grow app); computes VPD from temp+RH when the sender omits it, raises temp/VPD alerts
- `GET /api/sensors/ac-infinity` — latest reading per controller
- `POST /api/breeding/crosses` — record a pollination/breeding event (parents, generation, seeds, notes)
- `GET /api/breeding/crosses` — list recorded crosses
- `GET /api/breeding/lineage?strainId=` — family tree for a strain plus a readable pedigree string
- `GET /api/openclaw/status` — legacy OpenClaw-backed cultivation data/status (unsupported; see the removal note above)
- `GET /api/lmstudio/models` — discovered LM Studio models
- `GET /api/canopy` — canopy measurements (persisted; also POST/DELETE)
- `GET /api/water/schedule` and `GET /api/nutrients/schedule` — watering and feeding care schedules
- `GET /api/ai-insights` — AI insights generated from the last 24h of sensor readings

Canopy measurements, watering and nutrient schedules, inventory, harvest tracking, and AI insights are live with persisted (SQLite) models and have pages in the Vite UI. Any endpoint that still lacks a persisted model or an actuator integration returns `503` with `available: false` — the API never returns sample records, process-memory writes, or fake execution results as if they were production data.

The agent-facing analysis response is documented in [`docs/developer/api/agent-analysis-contract.md`](docs/developer/api/agent-analysis-contract.md).

## Agent tool discovery

The CannaAI HTTP MCP endpoint is `POST /api/mcp`. Send `tools/list` to
discover its raw tool IDs and argument schemas. This JSON-RPC request
gets the first page of plants:

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_plants","arguments":{}}}
```

For a client that uses deferred tools, find the action with `tool_search`
and pass the exact result name, including its namespace, to `tool_call`.
The namespace comes from the client registration. Native Hermes tools
are registered by the `cannaai-system` plugin on the `hermes-plugin`
branch. These surfaces do not register `cannaai_block_guide`.

## Project layout

```text
src/                     Next.js backend: API routes, AI providers, and domain logic (API only — no pages)
server.ts                Custom Node server (Next.js + Socket.IO + WebSocket)
NewUI/cannaai-pro/       Vite/React dashboard — the active UI; proxies API calls to the backend
prisma/                  SQLite schema, migrations, and generated client config
openclaw-skill/          OpenClaw skill definition and scripts
openclaw-bridge/         Legacy reference, not required at runtime
integrations/            Python bridges (grow-monitor, OpenClaw)
Dockerfile               Container image build for the API backend
scripts/                 Health, build, deployment, and quality checks
tests/                   Unit, integration, browser, security, and performance tests
docs/                    Current guides and API documentation
docs/archive/            Historical material; not imported by the active app
```

## Verification commands

```bash
npm run lint
npm run typecheck:frontend
npm run typecheck:local-ai
npm run typecheck:server
npm run typecheck:source
npm run typecheck:tests
npm run build
npm test -- --runInBand
```

Additional suites are available through `npm run test:integration`, `npm run test:e2e`, `npm run test:visual`, `npm run test:security`, and `npm run test:performance`. Live provider checks require the corresponding local service; tests should report those services as unavailable rather than treating that state as a successful connection. `npm run test:all` runs the unit, integration, browser, visual, performance, and security lanes together. The Playwright suites run against the Vite UI on port 5174 with the API mocked (service workers are blocked in the test configs so the mocks hold), and the visual suite compares against committed snapshots.

## Documentation

- [OpenClaw integration](docs/guides/README-OPENCLAW.md)
- [AI integration guide](docs/guides/AI_INTEGRATION_GUIDE.md)
- [Remote access](docs/guides/REMOTE_ACCESS.md)
- [Deployment checklist](docs/guides/DEPLOYMENT_CHECKLIST.md)
- [API specification](docs/developer/api/openapi-specification.md)
- [Agent analysis contract](docs/developer/api/agent-analysis-contract.md)
- [All documentation](docs/)

## License

MIT — see [LICENSE](LICENSE).

## Links

- [GitHub repository](https://github.com/Franzferdinan51/CannaAI)
- [ACI-CannaAI-System](https://github.com/Franzferdinan51/ACI-CannaAI-System) — the hardware half of the system: AC Infinity controller + Spectron camera tools
- [Hermes Agent](https://github.com/nousresearch/hermes-agent)
- [LM Studio CLI](https://github.com/lmstudio-ai/lms)
