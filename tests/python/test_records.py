import json

import pytest

from spectus.records import build_record, from_line, identity, minute_key, month_of, to_line, validate_record
from spectus.schedules import Schedule


def job(started: str | None, completed: str | None, conclusion: str = "SUCCESS", run_id: int = 123) -> dict:
    return {
        "conclusion": conclusion,
        "startedAt": started and f"2026-10-{started}Z",
        "completedAt": completed and f"2026-10-{completed}Z",
        "detailsUrl": f"https://github.com/con/spectus/actions/runs/{run_id}/job/1",
    }


def jobs(*nodes: dict, total: int | None = None) -> dict:
    return {"totalCount": len(nodes) if total is None else total, "nodes": list(nodes)}


def node(**check_suite_overrides):
    check_suite = {
        "status": "COMPLETED",
        "conclusion": "FAILURE",
        "branch": {"name": "main"},
        "commit": {"oid": "a" * 40},
        "creator": {"login": "octocat"},
        "repository": {"nameWithOwner": "con/spectus"},
        "checkRuns": jobs(
            job("01T10:00:30", "01T10:03:00"),
            job("01T10:00:10", "01T10:05:10"),
            job(None, None),
        ),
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
        "schedules": None,
        "scheduled_for": None,
        "triggered_at": "2026-10-01T09:59:59Z",
        "started_at": "2026-10-01T10:00:10Z",
        "completed_at": "2026-10-01T10:05:10Z",
        "duration_seconds": 300,
        "job_count": 3,
        "max_concurrent_jobs": 2,
        "head_branch": "main",
        "head_sha": "a" * 40,
        "actor": "octocat",
        "url": "https://github.com/con/spectus/actions/runs/123",
    }


def test_build_record_leaves_unknowns_null():
    record = build_record(node(branch=None, creator=None, checkRuns=jobs()) | {"file": None})
    assert record["head_branch"] is None
    assert record["actor"] is None
    assert record["workflow_path"] is None
    assert record["started_at"] is None
    assert record["completed_at"] is None
    assert record["duration_seconds"] is None
    assert (record["job_count"], record["max_concurrent_jobs"]) == (0, 0)
    validate_record(record)


CARRIED_OVER = job("01T10:00:20", "01T10:04:00")
RERUN = job("03T08:00:10", "03T08:04:55")


def test_a_partial_rerun_is_timed_by_its_latest_attempt_alone():
    rerun = node(checkRuns=jobs(CARRIED_OVER, RERUN)) | {"runAttempt": 2}
    record = build_record(rerun, attempt_started_at="2026-10-03T08:00:05Z")
    assert record["run_attempt"] == 2
    assert record["created_at"] == "2026-10-01T09:59:59Z"
    assert record["triggered_at"] == "2026-10-03T08:00:05Z"
    assert record["started_at"] == "2026-10-03T08:00:10Z"
    assert record["completed_at"] == "2026-10-03T08:04:55Z"
    assert record["duration_seconds"] == 285
    assert (record["job_count"], record["max_concurrent_jobs"]) == (1, 1)
    validate_record(record)


def test_a_rerun_whose_attempt_is_unknown_has_no_duration():
    record = build_record(node(checkRuns=jobs(CARRIED_OVER, RERUN)) | {"runAttempt": 2})
    assert record["triggered_at"] is None
    assert record["started_at"] is None
    assert record["completed_at"] == "2026-10-03T08:04:55Z"
    assert record["duration_seconds"] is None
    assert (record["job_count"], record["max_concurrent_jobs"]) == (None, None)
    validate_record(record)


@pytest.mark.parametrize(
    ("nodes", "expected"),
    [
        # All at the same time, one after the other, and in part
        ([job("01T10:00:00", "01T10:05:00")] * 20, (20, 20)),
        ([job("01T10:00:00", "01T10:05:00"), job("01T10:05:00", "01T10:06:00")], (2, 1)),
        (
            [job("01T10:00:00", "01T10:05:00"), job("01T10:04:00", "01T10:06:00"), job("01T10:05:30", "01T10:07:00")],
            (3, 2),
        ),
        # Over within the second
        ([job("01T10:00:00", "01T10:00:00")] * 2, (2, 2)),
    ],
)
def test_jobs_are_counted_and_so_are_those_in_progress_at_once(nodes, expected):
    record = build_record(node(checkRuns=jobs(*nodes)))
    assert (record["job_count"], record["max_concurrent_jobs"]) == expected


def test_jobs_beyond_those_listed_are_counted():
    listed = [job("01T10:00:00", "01T10:05:00")] * 100
    record = build_record(node(checkRuns=jobs(*listed, total=130)))
    assert (record["job_count"], record["max_concurrent_jobs"]) == (130, 100)


def test_skipped_jobs_neither_count_nor_start_the_run():
    skipped = job("01T10:00:00", "01T10:00:00", "SKIPPED")
    waited = job("01T10:30:00", "01T10:35:00")
    record = build_record(node(checkRuns=jobs(skipped, waited)))
    assert (record["job_count"], record["max_concurrent_jobs"]) == (1, 1)
    assert record["started_at"] == "2026-10-01T10:30:00Z"
    assert record["duration_seconds"] == 300

    all_skipped = build_record(node(conclusion="SKIPPED", checkRuns=jobs(skipped)))
    assert (all_skipped["job_count"], all_skipped["duration_seconds"]) == (0, 0)


def test_checks_that_are_not_jobs_of_the_run_are_left_out():
    report = job("01T12:00:00", "01T12:00:01") | {"detailsUrl": "https://github.com/con/spectus/runs/5"}
    of_another_run = job("01T13:00:00", "01T13:00:01", run_id=124)
    without_address = job("01T14:00:00", "01T14:00:01") | {"detailsUrl": None}
    own = job("01T10:00:00", "01T10:05:00")
    record = build_record(node(checkRuns=jobs(own, report, of_another_run, without_address)))
    assert (record["job_count"], record["completed_at"]) == (1, "2026-10-01T10:05:00Z")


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
    assert record["schedules"] == ["17 * * * *"]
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
