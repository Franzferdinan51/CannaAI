# Greenhouse profile — skill set

The skills this profile runs with, and why. Skills live in the profile's own `skills/` folder (`~/.hermes/profiles/greenhouse/skills/`); a skill installed for another profile does not carry over.

## Bundled in this template

- **garden** (`skills/garden/`, v1.1.6, from clawic.com/skills/garden) — structured garden memory: plants, zones, tasks, harvests, climate-aware planning. The profile's long-term grow journal.

## Comes with the plugin

- **cannaai-system** — bundled inside the cannaai-system plugin (branch `hermes-plugin`); registers automatically when the plugin is enabled. Carries the operating rules for the plugin's tools: the AI program overrides port modes, snapshot stills are session-only, and a score-0 "unstructured" analysis is a parser event, not a plant verdict.

## Add from your Hermes skill library

- **cannaai-operations** — day-to-day operating notes for the CannaAI + ACI system: how a grow check is run, what the tools return, and the known pitfalls (kept current as fixes land).
- **ac-infinity** — controller reference plus the standing grow-data playbook: environment and photos come from the tools, in a fixed order, never hand-parsed.
- **cannabis-knowledge-base** — the diagnostic reference the profile consults before calling a deficiency or pest. Purple is a differential, never a flat call.
- **cannaai-analyze** — the photo-analysis workflow: fresh photo, environment readings first, then analysis with the readings passed along.

## Deliberately excluded

- Phone-camera monitoring skills (a retired route built on a plant phone). The profile's soul forbids the route; the skills are not part of the template so a fresh install can't drift back to it.
