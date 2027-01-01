"""
The JSON Lines files of the `data` branch, appended to without ever rewriting a line already there.

What a file already holds decides what is new: a record whose identity (see `records.identity`) is already in its file
is not appended again, whatever the scan cache says.
"""

import collections
import os
import pathlib

from . import records


def _ends_without_newline(path: pathlib.Path, /) -> bool:
    if not path.exists() or path.stat().st_size == 0:
        return False
    with path.open("rb") as file:
        file.seek(-1, os.SEEK_END)
        return file.read(1) != b"\n"


class DataStore:
    """The `data/` directory of a checkout of the `data` branch."""

    def __init__(self, root: pathlib.Path, /) -> None:
        self.directory = root / "data"
        self._identities: dict[pathlib.Path, set[tuple[int, str]]] = {}

    def path_for(self, *, repository: str, month: str) -> pathlib.Path:
        """Return the file holding the records of a repository's runs created in a month (`YYYYMM`)."""
        return self.directory / repository / f"{month}.jsonl"

    def _identities_in(self, path: pathlib.Path, /) -> set[tuple[int, str]]:
        if path not in self._identities:
            identities: set[tuple[int, str]] = set()
            if path.exists():
                with path.open() as file:
                    identities = {records.identity(records.from_line(line)) for line in file if line.strip()}
            self._identities[path] = identities
        return self._identities[path]

    def _add(self, path: pathlib.Path, record: records.Record, /) -> bool:
        """Note that a file holds a record; return whether it did not already."""
        identities = self._identities_in(path)
        if records.identity(record) in identities:
            return False
        identities.add(records.identity(record))
        return True

    @staticmethod
    def _append_to(path: pathlib.Path, new_records: list[records.Record], /) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        needs_newline = _ends_without_newline(path)
        ordered = sorted(new_records, key=lambda record: (record["created_at"], record["id"], record["updated_at"]))
        with path.open("a") as file:
            if needs_newline:
                file.write("\n")
            file.writelines(records.to_line(record) + "\n" for record in ordered)

    def repositories(self) -> list[str]:
        """List the repositories with records, as `owner/name`."""
        return sorted({"/".join(path.parts[-3:-1]) for path in self.directory.glob("*/*/*.jsonl")})

    def rename(self, old: str, new: str, /) -> None:
        """
        Move the records of a repository that was renamed or transferred to its new name.

        The lines are left as they were written, old name included; where the new name already has records for a
        month, the ones it does not have are appended to them.
        """
        for path in sorted((self.directory / old).glob("*.jsonl")):
            target = self.path_for(repository=new, month=path.stem)
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                with path.open() as file:
                    moved = [records.from_line(line) for line in file if line.strip()]
                self._append_to(target, [record for record in moved if self._add(target, record)])
                path.unlink()
            else:
                path.rename(target)
            self._identities.pop(path, None)
        for directory in (self.directory / old, (self.directory / old).parent):
            if directory.is_dir() and not any(directory.iterdir()):
                directory.rmdir()

    def contains(self, *, repository: str, run_id: int, created_at: str, updated_at: str) -> bool:
        """Whether a run, as last updated at `updated_at`, is already recorded."""
        month = records.month_of({"created_at": created_at})
        path = self.path_for(repository=repository, month=month)
        return (run_id, updated_at) in self._identities_in(path)

    def append(self, new_records: list[records.Record], /) -> dict[str, int]:
        """
        Append the records not already stored, oldest first among those given.

        Returns
        -------
        dict of str to int
            The number of records appended per repository.

        """
        by_path: dict[pathlib.Path, list[records.Record]] = collections.defaultdict(list)
        for record in new_records:
            path = self.path_for(repository=record["repository"], month=records.month_of(record))
            if self._add(path, record):
                by_path[path].append(record)

        appended: dict[str, int] = collections.Counter()
        for path, path_records in by_path.items():
            self._append_to(path, path_records)
            for record in path_records:
                appended[record["repository"]] += 1

        return dict(appended)
