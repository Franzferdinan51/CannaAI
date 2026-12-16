"""Shared fixtures for the CannaAI System plugin test suite.

The plugin is not an installed package in CI — modules are loaded by path so the
suite runs from a plain checkout (`pytest -q`) with only pytest + fastapi +
Pillow (and urllib from the stdlib).
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader, f"cannot load {path}"
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="session")
def api():
    """dashboard/plugin_api.py (imports fastapi)."""
    return load_module("cannaai_plugin_api_under_test", ROOT / "dashboard" / "plugin_api.py")


@pytest.fixture(scope="session")
def pack():
    """dashboard/analysis_pack.py (imports Pillow lazily)."""
    return load_module("cannaai_analysis_pack_under_test", ROOT / "dashboard" / "analysis_pack.py")


@pytest.fixture(scope="session")
def tools_mod():
    """tools.py — the Hermes tool implementations."""
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    return load_module("cannaai_tools_under_test", ROOT / "tools.py")
