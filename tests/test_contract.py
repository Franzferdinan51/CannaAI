"""The original plain-python contract script, run under pytest."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

from conftest import route_info

ROOT = Path(__file__).resolve().parent.parent


def test_contract_script_passes(tmp_path):
    # Throwaway HOME: the script exercises save/refresh paths that would
    # otherwise write the live plugin's cache and config files.
    env = {**os.environ, "HOME": str(tmp_path)}
    env.pop("CANNAAI_URL", None)
    env.pop("CANNAI_URL", None)
    proc = subprocess.run(
        [sys.executable, str(ROOT / "tests" / "test_plugin.py")],
        cwd=str(ROOT), capture_output=True, text=True, timeout=300, env=env,
    )
    assert proc.returncode == 0, proc.stdout[-2000:] + proc.stderr[-2000:]
    assert "ALL PASS" in proc.stdout, proc.stdout[-2000:]


def test_plugin_declares_every_registered_tool():
    """provides_tools in plugin.yaml must list every tool register() binds."""
    import re

    yaml_text = (ROOT / "plugin.yaml").read_text()
    init_text = (ROOT / "__init__.py").read_text()
    declared = set(re.findall(r"^\s+-\s+(cannaai_\w+)$", yaml_text.split("provides_tools:", 1)[1].split("provides_hooks:", 1)[0], re.M))
    registered = set(re.findall(r'\("(cannaai_\w+)",', init_text))
    assert declared == registered, f"declared-only={declared - registered} registered-only={registered - declared}"


def test_python_sources_compile():
    import py_compile
    import tempfile

    for rel in ("__init__.py", "tools.py", "dashboard/plugin_api.py", "dashboard/analysis_pack.py"):
        with tempfile.TemporaryDirectory() as td:
            py_compile.compile(str(ROOT / rel), cfile=str(Path(td) / "out.pyc"), doraise=True)


def test_dashboard_api_splits_into_loadable_parts_under_host_prefix():
    """plugin_api.py loads dashboard/cannaai_api/* under its own module name so
    Hermes' plugin remount (api_module_names) swaps every part together."""
    import importlib.util
    import sys

    name = "hermes_dashboard_plugin_cannaai_system"
    spec = importlib.util.spec_from_file_location(name, ROOT / "dashboard" / "plugin_api.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    parts = sorted(n for n in sys.modules if n.startswith(name + "__parts"))
    assert parts, "no part modules were loaded"
    leaf = {n.rsplit(".", 1)[-1] for n in parts}
    leaf.discard("hermes_dashboard_plugin_cannaai_system__parts")  # the synthetic package itself
    on_disk = {f.stem for f in (ROOT / "dashboard" / "cannaai_api").glob("*.py") if f.name != "__init__.py"}
    assert leaf == on_disk, (leaf, on_disk)
    paths = sorted(route["path"] for route in route_info(module.router))
    for expected in ("/ping", "/diagnostics", "/config", "/overview", "/scan", "/scan/status",
                     "/alerts/clear", "/tasks", "/journal", "/ai/models"):
        assert expected in paths, (expected, paths)
