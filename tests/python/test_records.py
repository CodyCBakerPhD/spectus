import json

import pytest

from spectus.records import build_record, from_line, identity, minute_key, month_of, to_line, validate_record
from spectus.schedules import Schedule


def node(**check_suite_overrides):
    check_suite = {
        "status": "COMPLETED",
        "conclusion": "FAILURE",
        "branch": {"name": "main"},
        "commit": {"oid": "a" * 40},
        "creator": {"login": "octocat"},
        "repository": {"nameWithOwner": "con/spectus"},
        "checkRuns": {
            "nodes": [
                {"startedAt": "2026-10-01T10:00:30Z", "completedAt": "2026-10-01T10:03:00Z"},
                {"startedAt": "2026-10-01T10:00:10Z", "completedAt": "2026-10-01T10:05:10Z"},
                {"startedAt": None, "completedAt": None},
            ],
        },
        **check_suite_overrides,
    }
    return {
        "id": "WFR_1",
        "databaseId": 123,
        "runNumber": 7,
        "runAttempt": 1,
        "event": "schedule",
        "createdAt": "2026-10-01T09:59:59Z",
        "updatedAt": "2026-10-01T10:05:12Z",
        "url": "https://github.com/con/spectus/actions/runs/123",
        "file": {"path": ".github/workflows/tests.yml"},
        "workflow": {"name": "Tests"},
        "checkSuite": check_suite,
    }


def test_build_record_summarizes_a_finished_run():
    assert build_record(node()) == {
        "id": 123,
        "repository": "con/spectus",
        "workflow_name": "Tests",
        "workflow_path": ".github/workflows/tests.yml",
        "run_number": 7,
        "run_attempt": 1,
        "event": "schedule",
        "status": "completed",
        "conclusion": "failure",
        "created_at": "2026-10-01T09:59:59Z",
        "updated_at": "2026-10-01T10:05:12Z",
        "scheduled_for": None,
        "triggered_at": "2026-10-01T09:59:59Z",
        "started_at": "2026-10-01T10:00:10Z",
        "completed_at": "2026-10-01T10:05:10Z",
        "duration_seconds": 300,
        "head_branch": "main",
        "head_sha": "a" * 40,
        "actor": "octocat",
        "url": "https://github.com/con/spectus/actions/runs/123",
    }


def test_build_record_leaves_unknowns_null():
    record = build_record(node(branch=None, creator=None, checkRuns={"nodes": []}) | {"file": None})
    assert record["head_branch"] is None
    assert record["actor"] is None
    assert record["workflow_path"] is None
    assert record["started_at"] is None
    assert record["completed_at"] is None
    assert record["duration_seconds"] is None
    validate_record(record)


CARRIED_OVER = {"startedAt": "2026-10-01T10:00:20Z", "completedAt": "2026-10-01T10:04:00Z"}
RERUN = {"startedAt": "2026-10-03T08:00:10Z", "completedAt": "2026-10-03T08:04:55Z"}


def test_a_partial_rerun_is_timed_by_its_latest_attempt_alone():
    rerun = node(checkRuns={"nodes": [CARRIED_OVER, RERUN]}) | {"runAttempt": 2}
    record = build_record(rerun, attempt_started_at="2026-10-03T08:00:05Z")
    assert record["run_attempt"] == 2
    assert record["created_at"] == "2026-10-01T09:59:59Z"
    assert record["triggered_at"] == "2026-10-03T08:00:05Z"
    assert record["started_at"] == "2026-10-03T08:00:10Z"
    assert record["completed_at"] == "2026-10-03T08:04:55Z"
    assert record["duration_seconds"] == 285
    validate_record(record)


def test_a_rerun_whose_attempt_is_unknown_has_no_duration():
    record = build_record(node(checkRuns={"nodes": [CARRIED_OVER, RERUN]}) | {"runAttempt": 2})
    assert record["triggered_at"] is None
    assert record["started_at"] is None
    assert record["completed_at"] == "2026-10-03T08:04:55Z"
    assert record["duration_seconds"] is None
    validate_record(record)


def test_an_unfinished_run_has_no_conclusion_or_completion():
    record = build_record(node(status="IN_PROGRESS", conclusion=None))
    assert record["status"] == "in_progress"
    assert record["conclusion"] is None
    assert record["completed_at"] is None
    assert record["started_at"] == "2026-10-01T10:00:10Z"
    validate_record(record)


def test_only_a_scheduled_run_has_a_time_it_was_due():
    hourly = (Schedule(cron="17 * * * *"),)
    record = build_record(node(), schedules=hourly)
    assert record["scheduled_for"] == "2026-10-01T09:17:00Z"
    validate_record(record)
    assert build_record(node() | {"event": "push"}, schedules=hourly)["scheduled_for"] is None


def test_records_are_keyed_by_the_minute_and_month_their_run_was_created():
    record = build_record(node())
    assert minute_key(record) == "2026-10-01T09:59"
    assert month_of(record) == "202610"


def test_lines_round_trip():
    record = build_record(node())
    line = to_line(record)
    assert "\n" not in line
    assert json.loads(line) == {"2026-10-01T09:59": record}
    assert from_line(line) == record


@pytest.mark.parametrize("line", ["[]", "{}", '{"a": {}, "b": {}}'])
def test_lines_must_hold_exactly_one_record(line):
    with pytest.raises(ValueError, match="single key"):
        from_line(line)


def test_identity_is_the_run_and_its_last_update():
    record = build_record(node())
    assert identity(record) == (123, "2026-10-01T10:05:12Z")


@pytest.mark.parametrize(
    ("field", "value"),
    [("status", "done"), ("conclusion", "flaky"), ("head_sha", "abc"), ("id", 0), ("repository", "nope")],
)
def test_validate_record_rejects_what_the_schema_does(field, value):
    record = build_record(node()) | {field: value}
    with pytest.raises(ValueError, match=field):
        validate_record(record)


def test_validate_record_rejects_unknown_fields():
    with pytest.raises(ValueError, match="extra"):
        validate_record(build_record(node()) | {"extra": 1})
