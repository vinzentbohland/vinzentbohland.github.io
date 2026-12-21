"""Rebuild all of the Denmark map's data:  python -m pipeline [--no-download]

download (Danish Energy Agency register) -> build -> export (fleet, removed, types, production, sites)
-> events (reports checked against the register) -> history (installed capacity per year).
Any failed check stops the run, so nothing half-checked reaches denmark/data/.
"""
import sys

from pipeline import build, download, events, export, history

if "--no-download" not in sys.argv[1:]:
    download.main()
build.main()
export.main()
events.main()
history.main()
