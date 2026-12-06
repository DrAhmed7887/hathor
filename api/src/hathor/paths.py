"""Locate the Hathor repository root without counting parent directories."""

from pathlib import Path

_SCHEDULE = Path("data") / "schedules" / "egypt.json"
_PROJECT = Path("api") / "pyproject.toml"


def repo_root() -> Path:
    """Return the directory that contains the schedule file and the API project."""
    for parent in Path(__file__).resolve().parents:
        if (parent / _SCHEDULE).is_file() and (parent / _PROJECT).is_file():
            return parent
    raise RuntimeError(
        "Hathor repo root not found. Walk parents until "
        "data/schedules/egypt.json and api/pyproject.toml both exist. "
        "Do not count parent directories by index."
    )
