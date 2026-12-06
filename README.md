# Greenhouse — Hermes profile template

A ready-to-adapt [Hermes](https://github.com/NousResearch/hermes-agent) profile for a grow-environment specialist agent: it watches a tent and clone chamber through AC Infinity controllers and a Spectron camera, routes photo analysis through the CannaAI app, and reports honestly — sensors first, no invented readings, no equipment changes without the grower's direct order.

This template is the sanitized export of a working profile. It contains no credentials, device IDs, network addresses, or site-specific values — those live in each install's own config files.

## What's in here

| File | What it is |
|---|---|
| `SOUL.md` | The profile's soul: mission, the plugin-only data rule, camera rule, grow rules, safety boundaries. Drop into the profile folder as-is, then adapt names/roles. |
| `config.template.yaml` | The profile-defining slice of `config.yaml` (model, plugins, toolsets). Merge into a new profile's config — never copy a live profile's whole config; it carries credentials. |
| `SKILLS.md` | The skill set the profile runs with and what each one is for. |
| `skills/garden/` | The garden-tracking skill the profile uses (structured plant/zone/harvest memory). |

## Requirements

- Hermes Agent installed, with a spare profile slot.
- The **cannaai-system plugin** (this repo's `hermes-plugin` branch — the branch root is the plugin) installed and enabled for this profile, with its `local_config.json` pointing at your CannaAI backend and your ACI tools install.
- The ACI tools from the companion [ACI-CannaAI-System](https://github.com/Franzferdinan51/ACI-CannaAI-System) repo, for controller + Spectron access.
- A running CannaAI backend (this repo, `main`).
- A vision-capable local model for the profile — the hemp-agri family works well (see the model recommendations in this repo's main README).

## Set up

1. Create the profile: `hermes profile create greenhouse` (or clone an existing one), then open its folder (`~/.hermes/profiles/greenhouse/`).
2. Copy `SOUL.md` into the profile folder.
3. Install the plugin **for this profile** — profiles keep separate plugin folders and enabled lists, so installing it for your default profile does not give it to this one:
   copy the contents of the `hermes-plugin` branch (its root is the plugin folder) into `~/.hermes/profiles/greenhouse/plugins/cannaai-system/`, add your `local_config.json` (see the plugin's `local_config.example.json`), then `hermes -p greenhouse plugins enable cannaai-system`.
4. Merge `config.template.yaml`'s keys into the profile's `config.yaml` and set your model.
5. Add the skills listed in `SKILLS.md` to the profile's `skills/` folder (the garden skill is bundled here).
6. Verify from the profile itself: `hermes -p greenhouse plugins list` shows cannaai-system enabled, then ask the profile in a fresh session which camera it uses and which tools a grow check uses — it should answer Spectron + the plugin tools, unprompted.

## Design notes (learned in production)

- **One data route.** Every reading comes through the plugin tools. Hand-parsing raw controller output produced nonsense values in real sessions; the plugin exists so the agent never has to.
- **Environment data rides along.** `cannaai_analyze` scores environment optimality; the soul instructs the agent to pass the temperature/humidity it just measured, or that category scores conservatively.
- **Photos are Spectron-only.** A phone-camera route existed and was retired; the soul forbids reviving it, and the retired skills are deliberately not part of this template.
- **A parser event is not a sick plant.** A health score of 0 with an "unstructured response" note means the analysis JSON failed to parse upstream — the soul tells the agent to say exactly that.
- **Stages drift.** Grow records went stale for weeks in production because stage sync wasn't a rule. In the soul, it is.
