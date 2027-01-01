import datetime
import importlib.resources
import zoneinfo

import cronsim
import pytest

from spectus.schedules import Schedule, last_due, parse_schedules

CREATED_AT = datetime.datetime(2026, 10, 17, 12, 34, 56, tzinfo=datetime.UTC)


def due(*schedules: Schedule, created_at: datetime.datetime = CREATED_AT) -> str | None:
    moment = last_due(schedules, created_at)
    return moment.strftime("%a %Y-%m-%d %H:%M") if moment else None


def test_parse_schedules_reads_every_entry():
    text = """
name: Nightly
on:
  push:
  schedule:
    - cron: '15 3 * * *'  # every night
    - cron: 30 5 * * 1-5
      timezone: America/New_York
"""
    assert parse_schedules(text) == (
        Schedule(cron="15 3 * * *"),
        Schedule(cron="30 5 * * 1-5", timezone="America/New_York"),
    )


@pytest.mark.parametrize(
    "text",
    [
        "",
        "on: push",
        "on: [push, schedule]",
        "on: {push: }",
        "on: {schedule: }",
        "on: {schedule: '0 0 * * *'}",
        "on: {schedule: [{cron: }, {timezone: UTC}, text, {cron: [0]}]}",
        "on: [unclosed",
        "- a list",
        "? [a]\n: an unhashable key",
        "[" * 5000,
    ],
)
def test_parse_schedules_finds_none_where_there_is_none_to_read(text):
    assert [schedule for schedule in parse_schedules(text) if schedule.cron] == []


@pytest.mark.parametrize(
    ("cron", "expected"),
    [
        ("0 0 * * *", "Sat 2026-10-17 00:00"),
        ("*/5 * * * *", "Sat 2026-10-17 12:30"),
        ("20/15 * * * *", "Sat 2026-10-17 12:20"),
        ("0 9 * * MON", "Mon 2026-10-12 09:00"),
        ("0 9 * * 0", "Sun 2026-10-11 09:00"),
        ("35 12 * * *", "Fri 2026-10-16 12:35"),
        ("0 0 1 1 *", "Thu 2026-01-01 00:00"),
    ],
)
def test_last_due_is_the_latest_time_at_or_before_the_run(cron, expected):
    assert due(Schedule(cron=cron)) == expected


def test_a_run_created_on_time_was_due_then():
    on_time = datetime.datetime(2026, 10, 17, 12, 0, 0, tzinfo=datetime.UTC)
    assert due(Schedule(cron="0 12 * * *"), created_at=on_time) == "Sat 2026-10-17 12:00"


def test_last_due_is_the_latest_of_several_schedules():
    assert due(Schedule(cron="0 3 * * *"), Schedule(cron="0 11 * * *"), Schedule(cron="0 13 * * *")) == (
        "Sat 2026-10-17 11:00"
    )


def test_last_due_follows_a_timezone_through_its_clock_changes():
    new_york = Schedule(cron="30 5 * * *", timezone="America/New_York")
    assert due(new_york) == "Sat 2026-10-17 09:30"
    winter = datetime.datetime(2026, 12, 17, 12, 0, tzinfo=datetime.UTC)
    assert due(new_york, created_at=winter) == "Thu 2026-12-17 10:30"


@pytest.mark.parametrize(
    "schedule",
    [
        Schedule(cron="@daily"),
        Schedule(cron="61 * * * *"),
        Schedule(cron="0 0 30 2 *"),
        Schedule(cron="0 0 * * *", timezone="Nowhere/Nothing"),
        Schedule(cron="0 0 * * *", timezone="../etc/passwd"),
    ],
)
def test_schedules_that_make_no_sense_are_passed_over(schedule):
    assert due(schedule) is None
    assert due(schedule, Schedule(cron="0 12 * * *")) == "Sat 2026-10-17 12:00"


@pytest.mark.parametrize(
    ("cron", "timezone", "created_at", "expected"),
    [
        # 01:30 and 02:30 before the clocks went back, by runs created in the hour that came twice
        ("30 1 * * *", "America/New_York", "2026-11-01T06:05:00", "Sun 2026-11-01 05:30"),
        ("30 2 * * *", "Europe/Berlin", "2026-10-25T01:10:00", "Sun 2026-10-25 00:30"),
    ],
)
def test_last_due_sees_through_the_hour_that_comes_twice(cron, timezone, created_at, expected):
    moment = datetime.datetime.fromisoformat(f"{created_at}+00:00")
    assert due(Schedule(cron=cron, timezone=timezone), created_at=moment) == expected


@pytest.mark.parametrize("timezone", ["America/New_York", "Europe/Berlin", "Australia/Lord_Howe", "UTC"])
@pytest.mark.parametrize("cron", ["30 1 * * *", "0 2 * * *", "30 2 * * *", "15 * * * *", "*/20 * * * *", "0 3 * * 0"])
@pytest.mark.parametrize("night", ["2026-03-08", "2026-03-29", "2026-04-05", "2026-10-04", "2026-10-25", "2026-11-01"])
def test_last_due_agrees_with_going_through_every_time_it_was_due(timezone, cron, night):
    midnight = datetime.datetime.fromisoformat(f"{night}T00:00:00+00:00")
    begin = (midnight - datetime.timedelta(days=9)).astimezone(zoneinfo.ZoneInfo(timezone))
    times = []
    for moment in cronsim.CronSim(cron, begin):
        times.append(moment.astimezone(datetime.UTC))
        if times[-1] > midnight + datetime.timedelta(days=2):
            break
    for minutes in range(-720, 1440, 7):
        created_at = midnight + datetime.timedelta(minutes=minutes)
        expected = max(moment for moment in times if moment <= created_at)
        assert last_due((Schedule(cron=cron, timezone=timezone),), created_at) == expected, created_at


def test_timezones_go_by_their_old_names_too():
    # From the `tzdata` package, since an operating system may leave these out
    assert importlib.resources.files("tzdata").joinpath("zoneinfo", "US", "Eastern").is_file()
    assert due(Schedule(cron="30 5 * * *", timezone="US/Eastern")) == "Sat 2026-10-17 09:30"


def test_schedules_are_written_with_their_timezone_unless_that_is_utc():
    assert str(Schedule(cron="0 3 * * *")) == "0 3 * * *"
    assert str(Schedule(cron="0 3 * * *", timezone="Europe/Berlin")) == "0 3 * * * Europe/Berlin"
