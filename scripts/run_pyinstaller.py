"""Build wrapper that works around the Python 3.10.0 dis.py EXTENDED_ARG IndexError in PyInstaller."""

from __future__ import annotations

import dis
import sys

from PyInstaller import __main__ as pyi_main
from PyInstaller.lib.modulegraph import util as mg_util


def _safe_iterate_instructions(code_object):
    try:
        for instr in dis.get_instructions(code_object):
            if instr.opname != "EXTENDED_ARG":
                yield instr
    except IndexError:
        # Python 3.10.0 dis._get_instructions_bytes bug on certain EXTENDED_ARG constants
        return


mg_util.iterate_instructions = _safe_iterate_instructions

if __name__ == "__main__":
    pyi_main.run(sys.argv[1:])
