"""
What one scan leaves for the next, so that it only asks GitHub about what changed.

The cache is a directory of JSON files, restored before and saved after each scan by `actions/cache`. Losing it costs
API calls, not data: the records on the `data` branch are what decides whether a run is new, so a scan without a cache
looks back over the backfill window again and appends nothing it already has.

- `rest.json` holds the ETag and body of each cached REST response, so that a repeated request can be made
  conditional; GitHub answers an unchanged resource with `304 Not Modified`, which costs no rate limit. An ETag only
  matches for the token it was given to.
- `state.json` holds the progress of the scan per repository: its node ID, which a rename does not change, the ETag and
  a digest of its newest workflow run, when it was last checked, the newest run seen of each workflow, and the runs to
  look up again, with when each was first left for later.

What a name leads to is not cached: names are reused, and a repository's runs must not be recorded as another's.
"""

import json
import pathlib
import typing

JSON = typing.Any

_FILES = ("rest", "state")


def _repository_of(url: str, /) -> str:
    """Return the `owner/name` of a REST API URL such as `https://api.github.com/repos/owner/name/actions/runs`."""
    _, _, path = url.partition("/repos/")
    return "/".join(path.split("/")[:2])


class Cache:
    """The scan cache, held in memory and written back to its directory by `save`."""

    def __init__(self, directory: pathlib.Path | None = None) -> None:
        self.directory = directory
        self.rest: dict[str, dict[str, JSON]] = {}
        self.state: dict[str, dict[str, JSON]] = {}
        if directory is None:
            return

        for name in _FILES:
            path = directory / f"{name}.json"
            if path.exists():
                setattr(self, name, json.loads(path.read_text()))

    def save(self) -> None:
        """Write the cache to its directory, if it has one."""
        if self.directory is None:
            return

        self.directory.mkdir(parents=True, exist_ok=True)
        for name in _FILES:
            path = self.directory / f"{name}.json"
            temporary_path = path.with_suffix(".json.tmp")
            temporary_path.write_text(json.dumps(getattr(self, name), separators=(",", ":")))
            temporary_path.replace(path)

    def repository_state(self, repository: str, /) -> dict[str, JSON]:
        """Return the mutable progress record of a repository, creating an empty one if there is none."""
        empty: dict[str, JSON] = {
            "id": None,
            "runs_etag": None,
            "runs_digest": None,
            "checked_at": None,
            "workflows": {},
            "pending": {},
        }
        return self.state.setdefault(repository, empty)

    def last_checked(self, repository: str, /) -> str:
        """Return when a repository was last checked, or an empty string, which sorts first, if it never was."""
        return (self.state.get(repository) or {}).get("checked_at") or ""

    def forget_progress(self, repository: str, /) -> None:
        """Have a repository scanned as if for the first time, but for the runs left for later and since when."""
        pending = self.state.pop(repository)["pending"]
        self.repository_state(repository)["pending"] = pending

    def rename(self, old: str, new: str, /) -> None:
        """Carry the progress of a repository over to its new name, unless that name already has some."""
        if old in self.state:
            self.state.setdefault(new, self.state.pop(old))

    def forget_all_but(self, repositories: list[str], /) -> None:
        """Drop the progress and cached responses of every repository not among `repositories`."""
        kept = set(repositories)
        self.state = {repository: state for repository, state in self.state.items() if repository in kept}
        self.rest = {url: entry for url, entry in self.rest.items() if _repository_of(url) in kept}
