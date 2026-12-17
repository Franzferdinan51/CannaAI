# CannaAI System — Hermes plugin

One plugin for the whole grow system, because the two halves were built
for each other and run together in production:

- **ACI half** — [ACI-CannaAI-System](https://github.com/Franzferdinan51/ACI-CannaAI-System):
  AC Infinity controllers (readings, ports, AI program) and the Spectron
  camera (leaf temp / leaf VPD, cloud photos, on-demand snapshots),
  driven by the installed `aci` CLI tools as subprocesses, plus the ACI
  MCP server for snapshots.
- **CannaAI half** — [CannaAI](https://github.com/Franzferdinan51/CannaAI):
  the grow assistant app over its HTTP API — health, today's grow
  overview, plants, stored sensors, alerts, and vision photo analysis.
- **Hermes Desktop pane** (`desktop/plugin.js` + `dashboard/plugin_api.py`):
  the dark botanical CannaAI tab in Hermes Desktop — live tent climate,
  plant health, alerts, tasks, care journal, model switcher, and a
  one-click plant scan that hands the full report to the Hermes agent.

## Tools (18)

| Tool | What |
|---|---|
| `cannaai_aci_status` | Controller readings + port states |
| `cannaai_aci_program` | A controller's AI program: state + targets |
| `cannaai_spectron_sensors` | Leaf temp, thermal range, leaf VPD |
| `cannaai_spectron_photos` | Cloud photo log (list / download) |
| `cannaai_spectron_snapshot` | On-demand stills, both cameras (~1–5 min) |
| `cannaai_aci_set_port` | Port level/mode — **gated, confirm='SET'** |
| `cannaai_health` | CannaAI backend health |
| `cannaai_today` | Today's grow overview |
| `cannaai_plants` | Plant records |
| `cannaai_sensors_latest` | Latest stored sensor readings |
| `cannaai_alerts` | Raised alerts |
| `cannaai_scan` | **Fresh Spectron photo → CannaAI vision analysis → full report to the agent** (1–6 min) |
| `cannaai_analyze` | Vision analysis of an existing/uploaded plant photo |
| `cannaai_clear_alerts` | Clear open/all alerts — **gated, confirm='CLEAR'** |
| `cannaai_ack_alert` | Acknowledge an alert (stops it alerting in the pane) |
| `cannaai_add_task` | Add a grow task |
| `cannaai_complete_task` | Mark a grow task complete |
| `cannaai_log_journal` | Log a watering / feeding / observation entry |
| `cannaai_record_verdict` | Record your own assessment on a plant's analysis timeline (`POST /api/plants/<id>/analyses`) |

Reads are free. The one equipment control write is gated because it
changes real grow hardware — see the bundled skill for the operating
rules.

`cannaai_scan` is the one-step scan: it takes a fresh on-demand Spectron
still (canopy `main` or under-canopy `sub`), pulls the target plant and
live tent temp/RH, runs CannaAI vision analysis with the currently
selected model, attaches the photo to the plant, saves the analysis, and
returns the full structured report (plus a saved JSON report path).

## Hermes-agent scan: analysis pack

In Hermes-agent scan mode the pane captures the Spectron still(s) and hands
the turn to the active Hermes agent instead of CannaAI's LM Studio model.
The agent reads photos through `vision_analyze`, which downsizes whatever it
embeds to `vision.embed_target_bytes` (256 KiB default) and a 1568 px long
edge — a 3840x2160 Spectron frame arrives at ~960x540 and node-level detail
(pistils vs. pollen sacs) is gone.

So the scan writes an **analysis pack** next to the photo
(`<photo dir>/analysis-pack/`) — `dashboard/analysis_pack.py`:

- `<stem>-overview.jpg` — long edge 1568 px, JPEG quality walked down until it
  fits the 256 KiB budget (measured 247 KB at q68 on a real frame, so it is
  never downscaled by Hermes).
- `<stem>-r{row}c{col}.jpg` — a 4x3 grid of **native-resolution** tiles
  (960x720 each, 85-250 KB, under the same budget). One tile on an apex node
  keeps 1:1 pixels, which is what makes a sex check possible.
- `exposure` — clipped-highlight fraction; a blown-out under-canopy frame was
  measured at 8% clipped vs. 0.6% on a normal canopy frame, and is flagged in
  the pack (`warning`) instead of being analyzed silently.
- Under-canopy frames get their own pack under `analysisPack.underCanopy`.

The manifest (paths, tile boxes in original pixels, sizes, exposure) is in the
scan report JSON and in the prompt handed to the agent, which tells it to read
the overview for the canopy verdict and zoom the tiles for node-level calls.
Derivatives stay inside the stock Hermes budget, so no global `vision.*`
config change is needed and history stays cheap.

## Hermes Desktop pane

The pane (`desktop/plugin.js`) proxies through `dashboard/plugin_api.py`
and includes:

- Status-bar chip, sidebar badge, command palette entries, and native
  critical-alert notifications (acknowledged/muted alerts don't notify).
- **Overview** — climate sparklines, plant cards with photos, alert
  acknowledge/mute, tasks, grow journal, WebUI deep links.
- **Health** — plant health scores, environment targets vs last 24h,
  recent analyses, care journal, open alerts.
- **Model picker** — header dropdown and Options → AI model to switch
  the plant analysis model (vision) or chat model; backed by CannaAI
  `/api/settings` (`update_job_models` / `get_models`).
- **In-pane scan** — pick a plant and camera, trigger a scan, watch
  progress, and read the full health report without leaving Hermes.

## Install

Prerequisites: the ACI tools installed (see the ACI-CannaAI-System
repo) and a running CannaAI backend.

```sh
# Python half (tools + dashboard backend)
hermes plugins install https://github.com/Franzferdinan51/CannaAI/tree/hermes-plugin --enable
```

Or copy the Python files to `~/.hermes/plugins/cannaai-system/` and
`desktop/plugin.js` to `~/.hermes/desktop-plugins/cannaai-system/plugin.js`,
copy `local_config.example.json` to `local_config.json` and edit the URLs,
then run `hermes plugins enable cannaai-system`. Restart Hermes (or start a
new session) so the tools register; the desktop pane hot-reloads.

## Configuration

Nothing personal ships in this repo — no addresses, device IDs, or
tokens (the ACI tools read their own account token from their own token
file; this plugin never sees it). Point the plugin at your install with
environment variables or a `local_config.json` next to the plugin code
(copy `local_config.example.json`; it is git-ignored):

- `CANNAI_URL` / `cannai_url` — CannaAI backend base URL
  (default `http://localhost:3000`). Easiest: open the panel's **Options** and
  type the address under **CannaAI connection** — Save & test writes
  `cannai_url` into `local_config.json` (a bare `192.168.1.50:3000` is accepted
  and gets `http://`), probes `/api/health`, and shows whether the server
  answered. **Use default** clears the saved value, and **Reload** re-reads
  `local_config.json` (e.g. after editing it by hand). An environment
  `CANNAAI_URL` still wins over the saved value and the panel says so.
- `ACI_HOME` / `aci_home` — directory holding `aci.py`, `aci-photos.py`
  and `mcp/server.py` (default `~/ac-infinity-tools`)
- `ACI_MCP_SERVER` / `aci_mcp_server` — snapshot MCP server path
  (default `<ACI_HOME>/mcp/server.py`)

### Optional: Pillow (vision analysis pack)

The Hermes-agent scan writes an analysis pack (1568 px overview + native grid
tiles under Hermes' 256 KiB vision budget) when **Pillow** is importable by the
plugin host's Python (it is on the stock Hermes install). Without Pillow the
scan still runs and the prompt says the pack is unavailable and to analyze the
original photo directly.

## Security

- **Token**: `CANNAAI_API_TOKEN` (or `CANNAI_API_TOKEN`) from the environment — Hermes injects `.env` — or a
  0600 file at `~/.hermes/secrets/cannaai_api_token`. The token is never logged, never returned by an
  endpoint and never written into `local_config.json`.
- **Transport rule**: the token is sent over `https://` anywhere, or over plain `http://` only to loopback.
  For a plain-http LAN/Tailscale CannaAI the plugin refuses to send it and the probe says so; an owner who
  trusts that network can opt in with `CANNAAI_TRUST_PLAINTEXT_TOKEN=1` (optionally
  `CANNAAI_TRUST_PLAINTEXT_HOSTS=host:port,host2`).
- **Write routes**: `/config`, `/alerts/*`, `/tasks*`, `/journal`, `/ai/models` and `/scan` only accept
  loopback, RFC1918, link-local and Tailscale (`100.64.0.0/10`) clients; anything else gets HTTP 403 with a
  `REMOTE_WRITE_BLOCKED` code. Override for an unusual deployment with `CANNAAI_ALLOW_REMOTE_WRITES=1`.
- **Redirects are refused** on the probe *and* on the data/write paths (`_NoRedirect` in
  `dashboard/cannaai_api/core.py` and the same class in `tools.py`), because urllib re-sends the
  request headers to a redirect target — a 302 would otherwise hand the token to whatever host answered.
- **What the write guard is and is not**: it trusts the peer address, so it only helps when Hermes
  terminates the connection itself. Behind a reverse proxy, `tailscale serve` or a tunnel every remote
  client arrives as `127.0.0.1` and the guard passes it — that setup has to rely on the host's own
  dashboard auth. The allow-set is explicit (loopback, RFC1918, link-local, Tailscale `100.64/10`,
  `fc00::/7`, `fe80::/10`), not `ipaddress.is_private`, which on newer Pythons also covers TEST-NET.
- A few reads do small bookkeeping: `/scan/status` reloads the scan state from disk and
  `/overview` may start a refresh. Neither changes CannaAI, but they are the reason the guard is only
  on the mutating routes.

### Live updates

The pane opens a WebSocket at the plugin's `/events` route (the same channel the bundled kanban plugin uses) and
receives an `overview` snapshot and `scan` state changes as they happen, so a finished scan appears without
waiting for a poll tick. The upgrade goes through the host's canonical WebSocket gates (`_ws_auth_ok` and
`_ws_request_is_allowed`); an older host or a host that refuses the upgrade simply leaves the pane on its
existing timers — the REST poll stays as a safety net and skips ticks while the socket is delivering.
