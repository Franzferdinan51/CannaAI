"""The original plain-python contract script, run under pytest."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_contract_script_passes():
    proc = subprocess.run(
        [sys.executable, str(ROOT / "tests" / "test_plugin.py")],
        cwd=str(ROOT), capture_output=True, text=True, timeout=300,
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
