#!/usr/bin/env python3
"""Compatibility shim: delegates to the unified `granite-mcp.py` server."""
from __future__ import annotations

import runpy
from pathlib import Path

if __name__ == "__main__":
    target = Path(__file__).resolve().parent / "granite-mcp.py"
    runpy.run_path(str(target), run_name="__main__")
