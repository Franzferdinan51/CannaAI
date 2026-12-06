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

## Tools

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
| `cannaai_analyze` | Vision analysis of a plant photo |

Reads are free. The one control write is gated because it changes real
grow equipment — see the bundled skill for the operating rules.

## Install

Prerequisites: the ACI tools installed (see the ACI-CannaAI-System
repo) and a running CannaAI backend.

```sh
hermes plugins install https://github.com/Franzferdinan51/CannaAI/tree/hermes-plugin --enable
```

or copy this directory to `~/.hermes/plugins/cannaai-system/` and run
`hermes plugins enable cannaai-system`. Restart Hermes (or start a new
session) so the tools register.

## Configuration

Nothing personal ships in this repo — no addresses, device IDs, or
tokens (the ACI tools read their own account token from their own token
file; this plugin never sees it). Point the plugin at your install with
environment variables or a `local_config.json` next to the plugin code
(copy `local_config.example.json`; it is git-ignored):

- `CANNAI_URL` / `cannai_url` — CannaAI backend base URL
  (default `http://localhost:3000`)
- `ACI_HOME` / `aci_home` — directory holding `aci.py`, `aci-photos.py`
  and `mcp/server.py` (default `~/ac-infinity-tools`)
- `ACI_MCP_SERVER` / `aci_mcp_server` — snapshot MCP server path
  (default `<ACI_HOME>/mcp/server.py`)
