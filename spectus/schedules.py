"""
When a scheduled run was meant to start.

GitHub reports when a run was created, which for one on a schedule can be long after it was due, but not when that was.
It is worked out from the workflow file as it was at the run's commit: the last time any of its schedules was due before
the run was created. A run so late that its schedule came due again in the meantime is taken for the later one.
"""

import dataclasses
import datetime
import zoneinfo

import cronsim
import yaml


@dataclasses.dataclass(frozen=True)
class Schedule:
    """One entry of a workflow's `on.schedule`."""

    cron: str
    timezone: str = "UTC"

    def __str__(self) -> str:
        """Write the schedule as its `cron`, followed by its timezone unless that is UTC."""
        return self.cron if self.timezone == "UTC" else f"{self.cron} {self.timezone}"


def parse_schedules(text: str, /) -> tuple[Schedule, ...]:
    """Read the schedules out of the text of a workflow file; a file that cannot be read as one has none."""
    try:
        # Reads every scalar as the string it is written as; the default would take the key `on` for a boolean
        workflow = yaml.load(text, Loader=yaml.BaseLoader)  # noqa: S506 (builds only strings, lists, and mappings)
    except (yaml.YAMLError, RecursionError):
        return ()
    triggers = workflow.get("on") if isinstance(workflow, dict) else None
    entries = triggers.get("schedule") if isinstance(triggers, dict) else None
    return tuple(
        Schedule(cron=entry["cron"], timezone=str(entry.get("timezone") or "UTC"))
        for entry in (entries if isinstance(entries, list) else [])
        if isinstance(entry, dict) and isinstance(entry.get("cron"), str)
    )


def last_due(schedules: tuple[Schedule, ...], created_at: datetime.datetime, /) -> datetime.datetime | None:
    """Return the last time any of the schedules was due at a moment, or None if that cannot be told."""
    moments: list[datetime.datetime] = []
    for schedule in schedules:
        try:
            # A moment later, since the search is for times strictly before the one given
            after = (created_at + datetime.timedelta(seconds=1)).astimezone(zoneinfo.ZoneInfo(schedule.timezone))
            earlier = next(cronsim.CronSim(schedule.cron, after, reverse=True), None)
            if earlier is None:
                continue
            # Searching backward goes by the clock on the wall, and misses what came earlier on it during the hour that
            # is repeated when the clock is set back
            moments.append(earlier.astimezone(datetime.UTC))
            for later in cronsim.CronSim(schedule.cron, earlier):
                if later.astimezone(datetime.UTC) > created_at:
                    break
                moments.append(later.astimezone(datetime.UTC))
        # An unknown timezone raises a KeyError, and a malformed one a ValueError
        except (cronsim.CronSimError, KeyError, ValueError):
            continue
    return max(moments, default=None)
