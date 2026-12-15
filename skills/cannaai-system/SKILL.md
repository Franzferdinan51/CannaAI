---
name: cannaai-system
description: Operate the CannaAI System (AC Infinity controllers + Spectron camera + the CannaAI grow app) through the cannaai_* tools — tent conditions, leaf readings, camera photos, plant records, alerts and vision analysis. Use when asked about grow-room conditions, plant health, or tent gear state.
---

# CannaAI System — operating playbook

The system has two halves that run together: the **ACI half** (AC
Infinity controllers + Spectron camera — the eyes and hands) and the
**CannaAI half** (the grow app — plants, journal, analysis; the brain).

## Reads are free — run them anytime

- Tent conditions right now: `cannaai_aci_status` (controller probe:
  temp / RH / VPD + every port's level). Cross-check with
  `cannaai_sensors_latest` (what the app last ingested).
- Leaf-level truth: `cannaai_spectron_sensors` — leaf temperature and
  leaf VPD from the camera's thermal sensor. Leaf temp noticeably above
  air temp is worth flagging, not silently accepting.
- The AI program is the real climate driver: check `cannaai_aci_program`
  before concluding anything from port modes — while the program runs,
  it overrides individual port settings.
- Photos: timed shots land in the cloud log — `cannaai_spectron_photos`
  (the log only answers one calendar day per query; the tool iterates).
  For a photo RIGHT NOW, `cannaai_spectron_snapshot` (1–5 min; those
  stills are session-only and never enter the cloud log).
- App state: `cannaai_today` for the day overview, `cannaai_plants` for
  plant records and growth stages, `cannaai_alerts` for raised alerts,
  `cannaai_health` when the app itself is in question.
- One-step scan: `cannaai_scan` takes a fresh Spectron still NOW, runs
  CannaAI's vision analysis on it (with current tent temp/RH), attaches
  the photo and result to the plant, and returns the full report (1–6
  min). Pass `plantName` (or `plantId`) to target a plant and `camera`
  (`main` top view default, `sub` under-canopy). If the user asks to
  "scan the plant/tent" or "take a photo and analyze it", use this.
  The Hermes Desktop CannaAI pane also exposes this as a **Scan** header
  button and a **Scan a plant** card in the Health tab (`POST /scan`,
  `GET /scan/status` on the plugin API); when the job finishes the pane
  submits a hidden chat prompt with the full report path so the agent
  reads the report and breaks it down.
- Diagnosis of an existing photo: `cannaai_analyze` on a photo. A score-0 result carrying an
  "Unstructured AI response" issue means the model's reply could not be
  parsed — that is a parser event, NOT a plant verdict. Say so plainly
  and fall back to reading the photo yourself.

## Writes change real grow equipment

- `cannaai_aci_set_port` is the only control write. It requires
  confirm='SET' and is only for a change the user explicitly ordered —
  never for "optimizing" the climate on your own initiative. A wrong
  light/fan/humidifier change costs plants, not tokens.
- After any write, trust the tool's read-back, not the write. If the
  read-back doesn't show the change, report it — don't retry blindly.
  Cloud sync lag is real: a mode write can read back stale for ~a minute.

## Judgement rules

- Growth stages have different healthy bands (seedling wants higher
  humidity and lower VPD than flower). Judge readings against the
  plant's actual stage, and against the strain's targets when the app
  provides them.
- A purple or mottled leaf is a differential (genetics, temperature,
  several deficiencies), never a flat call from color alone.
- Never invent a reading. If a sensor is offline or a chamber reports
  no probe data, say exactly that.
