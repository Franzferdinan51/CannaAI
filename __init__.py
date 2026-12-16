"""CannaAI System for Hermes: AC Infinity controllers + Spectron camera
(ACI half) and the CannaAI grow assistant (app half) as one toolset —
the two halves were built for each other and run together in production.
"""

from __future__ import annotations

from pathlib import Path

from . import tools

TOOLSET = "cannaai"

_TOOLS = [
    ("cannaai_aci_status", "ACI_STATUS", "aci_status",
     "AC Infinity controllers: readings + port states"),
    ("cannaai_aci_program", "ACI_PROGRAM", "aci_program",
     "A controller's AI program: state + targets"),
    ("cannaai_spectron_sensors", "SPECTRON_SENSORS", "spectron_sensors",
     "Spectron camera: leaf temp, leaf VPD, thermal range"),
    ("cannaai_spectron_photos", "SPECTRON_PHOTOS", "spectron_photos",
     "Spectron cloud photos (timed shots), list or download"),
    ("cannaai_spectron_snapshot", "SPECTRON_SNAPSHOT", "spectron_snapshot",
     "On-demand Spectron snapshot (both cameras, ~1-5 min)"),
    ("cannaai_aci_set_port", "ACI_SET_PORT", "aci_set_port",
     "Change a port level/mode (gated: confirm='SET')"),
    ("cannaai_health", "CANNAI_HEALTH", "cannaai_health",
     "CannaAI backend health"),
    ("cannaai_today", "CANNAI_TODAY", "cannaai_today",
     "Today's grow overview from CannaAI"),
    ("cannaai_plants", "CANNAI_PLANTS", "cannaai_plants",
     "Plant records: strain, room, stage, health"),
    ("cannaai_sensors_latest", "CANNAI_SENSORS_LATEST", "cannaai_sensors_latest",
     "Latest stored sensor readings"),
    ("cannaai_alerts", "CANNAI_ALERTS", "cannaai_alerts",
     "CannaAI alerts"),
    ("cannaai_scan", "CANNAI_SCAN", "cannaai_scan",
     "Fresh Spectron photo + CannaAI analysis, full report"),
    ("cannaai_analyze", "CANNAI_ANALYZE", "cannaai_analyze",
     "Vision-analyze a plant photo with CannaAI"),
    ("cannaai_clear_alerts", "CANNAI_CLEAR_ALERTS", "cannaai_clear_alerts",
     "Clear CannaAI alerts (gated: confirm='CLEAR')"),
    ("cannaai_ack_alert", "CANNAI_ACK_ALERT", "cannaai_ack_alert",
     "Acknowledge one CannaAI alert"),
    ("cannaai_add_task", "CANNAI_ADD_TASK", "cannaai_add_task",
     "Add a task to CannaAI's task list"),
    ("cannaai_complete_task", "CANNAI_COMPLETE_TASK", "cannaai_complete_task",
     "Complete a CannaAI task"),
    ("cannaai_log_journal", "CANNAI_LOG_JOURNAL", "cannaai_log_journal",
     "Add a growth journal entry"),
    ("cannaai_record_verdict", "CANNAI_RECORD_VERDICT", "cannaai_record_verdict",
     "Record an assessment on a plant's analysis timeline"),
]


def register(ctx) -> None:
    handlers = tools.make_handlers()
    by_fn = {fn.__name__: fn for fn in handlers}
    for name, schema_name, fn_name, desc in _TOOLS:
        ctx.register_tool(name=name, toolset=TOOLSET,
                          schema=getattr(tools, schema_name),
                          handler=by_fn[fn_name], description=desc,
                          emoji="🌱")
    skill = Path(__file__).parent / "skills" / "cannaai-system" / "SKILL.md"
    if skill.exists():
        ctx.register_skill("cannaai-system", skill)
