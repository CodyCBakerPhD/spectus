import datetime
import json
import pathlib
import shutil

import pytest

from spectus.github import HttpResponse
from spectus.records import from_line
from spectus.scan import Lookup, render_summary

from .conftest import NOW, config
from .fake_github import FakeGitHub


def stored(data_dir: pathlib.Path, repository: str = "con/spectus") -> list[dict]:
    entries = []
    for path in sorted((data_dir / "data" / repository).glob("*.jsonl")):
        entries += [from_line(line) for line in path.read_text().splitlines()]
    return entries


@pytest.fixture
def spectus(github: FakeGitHub):
    repository = github.add_repository("con/spectus")
    tests = github.add_workflow(repository, "Tests")
    github.add_run(tests, "2026-10-16T10:00:00Z", jobs=[("2026-10-16T10:00:30Z", "2026-10-16T10:02:30Z")])
    github.add_run(tests, "2026-10-17T09:00:00Z", conclusion="FAILURE")
    return repository


def test_first_scan_records_every_finished_run(github, spectus, make_scanner, data_dir):
    scanner, _ = make_scanner()
    result = scanner.scan(config(repositories=["con/spectus"]))

    assert result.repositories == ["con/spectus"]
    assert result.changed == ["con/spectus"]
    assert result.appended == {"con/spectus": 2}
    records = stored(data_dir)
    assert [(record["run_number"], record["conclusion"]) for record in records] == [(1, "success"), (2, "failure")]
    assert records[0]["duration_seconds"] == 120
    assert (data_dir / "data/con/spectus/202610.jsonl").exists()


def test_an_unchanged_repository_costs_one_free_request(github, spectus, make_scanner, data_dir):
    make_scanner()[0].scan(config(repositories=["con/spectus"]))
    github.clear_requests()

    scanner, client = make_scanner()
    result = scanner.scan(config(repositories=["con/spectus"]))

    assert result.changed == []
    assert result.appended == {}
    # Besides looking its name up again, which is never taken from a cache
    (lookup,) = github.graphql_queries()
    assert "repository(owner:" in lookup["query"]
    ((url, headers),) = github.rest_requests()
    assert url.endswith("/repos/con/spectus/actions/runs?per_page=1")
    assert "If-None-Match" in headers
    assert (client.usage.rest_requests, client.usage.rest_not_modified) == (1, 1)
    assert len(stored(data_dir)) == 2


def test_new_runs_are_appended_once(github, spectus, make_scanner, data_dir, clock):
    make_scanner()[0].scan(config(repositories=["con/spectus"]))
    github.add_run(spectus.workflows[0], "2026-10-17T11:00:00Z")
    clock.now += datetime.timedelta(hours=1)

    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.appended == {"con/spectus": 1}
    # The workflow list did not change, so it was answered from the cache
    assert any(not url.endswith("per_page=1") for url, _ in github.rest_requests())

    result = make_scanner(force=True)[0].scan(config(repositories=["con/spectus"]))
    assert result.appended == {}
    assert [record["run_number"] for record in stored(data_dir)] == [1, 2, 3]


def test_unfinished_runs_are_recorded_once_they_finish(github, spectus, make_scanner, data_dir, clock):
    tests = spectus.workflows[0]
    running = github.add_run(tests, "2026-10-17T11:30:00Z", status="IN_PROGRESS", conclusion=None)
    # Newer than the running one, so the repository's newest run never changes again
    github.add_run(tests, "2026-10-17T11:45:00Z")

    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.appended == {"con/spectus": 3}
    assert result.pending == 1

    running.status, running.conclusion, running.updated_at = "COMPLETED", "CANCELLED", "2026-10-17T12:30:00Z"
    github.clear_requests()
    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))

    # The probe saw nothing new, but the run left pending last time was looked up directly
    assert result.changed == []
    assert result.appended == {"con/spectus": 1}
    assert result.pending == 0
    (query,) = github.graphql_queries("... on")
    assert query["variables"] == {"ids": [running.node_id]}
    assert stored(data_dir)[-1]["conclusion"] == "cancelled"


def test_a_rerun_is_recorded_again(github, spectus, make_scanner, data_dir):
    make_scanner()[0].scan(config(repositories=["con/spectus"]))
    newest = spectus.workflows[0].runs[-1]
    newest.conclusion, newest.updated_at = "SUCCESS", "2026-10-17T11:59:00Z"

    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.appended == {"con/spectus": 1}
    assert [(record["id"], record["conclusion"]) for record in stored(data_dir)][1:] == [
        (newest.database_id, "failure"),
        (newest.database_id, "success"),
    ]


def test_backfill_pages_back_to_the_window_and_no_further(github, make_scanner, data_dir):
    repository = github.add_repository("con/busy")
    workflow = github.add_workflow(repository, "CI")
    start = NOW - datetime.timedelta(days=10)
    for hour in range(240):
        github.add_run(workflow, (start + datetime.timedelta(hours=hour)).strftime("%Y-%m-%dT%H:%M:%SZ"))

    result = make_scanner(backfill_days=2)[0].scan(config(repositories=["con/busy"]))

    # Two days of hourly runs are more than the first page of 25; the second page of 100 reaches back past the window
    assert len(github.graphql_queries("... on Workflow ")) == 2
    assert result.appended == {"con/busy": 125}
    assert min(record["created_at"] for record in stored(data_dir, "con/busy")) < "2026-10-15T12:00:00Z"


def test_later_scans_page_back_only_to_the_newest_run_seen(github, make_scanner, clock):
    repository = github.add_repository("con/busy")
    workflow = github.add_workflow(repository, "CI")
    github.add_run(workflow, "2026-10-17T00:00:00Z")
    make_scanner()[0].scan(config(repositories=["con/busy"]))

    for minute in range(30):
        github.add_run(workflow, f"2026-10-17T13:{minute:02d}:00Z")
    clock.now += datetime.timedelta(hours=2)
    github.clear_requests()
    result = make_scanner()[0].scan(config(repositories=["con/busy"]))

    assert len(github.graphql_queries("... on Workflow ")) == 2
    assert result.appended == {"con/busy": 30}


def test_organizations_cover_their_public_repositories_but_not_forks(github, make_scanner):
    github.add_repository("dandi/dandi-cli")
    github.add_repository("dandi/dandi-archive")
    github.add_repository("dandi/a-fork", fork=True)
    github.add_repository("dandi/secret", private=True)
    github.add_repository("con/other")

    scanner, _ = make_scanner()
    ids = {name: github.repositories[name].node_id for name in ("dandi/dandi-archive", "dandi/dandi-cli")}
    assert scanner.resolve_repositories(config(organizations=["dandi"])) == Lookup(
        repositories=["dandi/dandi-archive", "dandi/dandi-cli"],
        ids=ids,
        warnings=[],
        complete=True,
    )
    assert scanner.resolve_repositories(config(organizations=["dandi"], include_forks=True)).repositories == [
        "dandi/a-fork",
        "dandi/dandi-archive",
        "dandi/dandi-cli",
    ]
    (query,) = github.graphql_queries("repositoryOwner")[:1]
    assert query["variables"]["isFork"] is False


def test_organizations_are_paged_through(github, make_scanner):
    for index in range(130):
        github.add_repository(f"big/repo-{index:03d}")
    lookup = make_scanner()[0].resolve_repositories(config(organizations=["big"]))
    assert len(lookup.repositories) == 130
    assert len(github.graphql_queries("repositoryOwner")) == 2


def test_listed_repositories_are_resolved_and_merged_with_organizations(github, make_scanner):
    github.add_repository("dandi/dandi-cli")
    github.add_repository("con/datalad-usage-dashboard", fork=True)
    github.add_repository("con/renamed-now")
    github.renamed["con/old-name"] = "con/renamed-now"

    lookup = make_scanner()[0].resolve_repositories(
        config(
            organizations=["dandi", "nobody"],
            repositories=["DANDI/dandi-cli", "con/datalad-usage-dashboard", "con/old-name", "con/missing"],
        ),
    )
    assert lookup.repositories == ["con/datalad-usage-dashboard", "con/renamed-now", "dandi/dandi-cli"]
    assert lookup.warnings == [
        "nobody: no such organization or user",
        "con/missing: no such repository, or it is not accessible",
    ]


def test_inaccessible_repositories_are_skipped_with_a_warning(github, spectus, make_scanner):
    # Resolvable through GraphQL, but its workflow runs answer 404, as when Actions are not visible to the token
    github.add_repository("con/hidden")
    real_rest = github._rest
    github._rest = lambda url, headers: real_rest(url.replace("con/hidden", "con/nowhere"), headers)

    result = make_scanner()[0].scan(config(repositories=["con/spectus", "con/hidden"]))
    assert result.appended == {"con/spectus": 2}
    assert result.warnings == ["con/hidden: workflow runs are not accessible (404)"]


def test_repositories_whose_workflows_cannot_be_listed_are_skipped_with_a_warning(github, spectus, make_scanner):
    real_rest = github._rest

    def no_workflows(url, headers):
        if url.endswith("/actions/workflows?per_page=100"):
            return real_rest("/repos/con/nowhere/actions/workflows", headers)
        return real_rest(url, headers)

    github._rest = no_workflows
    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.changed == []
    assert result.warnings == ["con/spectus: workflows are not accessible (404)"]


def test_deleted_workflows_and_runs_are_skipped(github, spectus, make_scanner):
    scanner, _ = make_scanner()
    real_details = github._run_details
    github._run_details = lambda node_id: None if node_id.endswith("1001") else real_details(node_id)
    result = scanner.scan(config(repositories=["con/spectus"]))
    assert result.appended == {"con/spectus": 1}


def test_the_time_budget_stops_between_chunks_and_the_next_scan_carries_on(github, make_scanner, clock):
    for index in range(30):
        repository = github.add_repository(f"con/repo-{index:02d}")
        github.add_run(github.add_workflow(repository, "CI"), "2026-10-17T00:00:00Z")
    names = [f"con/repo-{index:02d}" for index in range(30)]

    scanner, _ = make_scanner()
    real_scan_chunk = scanner._scan_chunk

    def slow_scan_chunk(chunk, *, result):
        real_scan_chunk(chunk, result=result)
        clock.now += datetime.timedelta(minutes=10)

    scanner._scan_chunk = slow_scan_chunk
    result = scanner.scan(config(repositories=names), deadline=NOW + datetime.timedelta(minutes=5))
    assert result.stopped_early == "the time budget ran out"
    assert sum(result.appended.values()) == 25

    result = make_scanner()[0].scan(config(repositories=names))
    assert sum(result.appended.values()) == 5


def test_running_out_of_rate_limit_keeps_what_was_finished(github, spectus, make_scanner, data_dir):
    scanner, _ = make_scanner()
    github.graphql_errors = [{"type": "RATE_LIMITED", "message": "API rate limit exceeded"}]
    result = scanner.scan(config(repositories=["con/spectus"]))
    assert result.stopped_early == "GraphQL rate limit exhausted"
    assert stored(data_dir) == []


def test_the_cache_forgets_repositories_no_longer_configured(github, spectus, make_scanner, cache_dir):
    github.add_run(github.add_workflow(github.add_repository("con/other"), "CI"), "2026-10-17T00:00:00Z")
    make_scanner()[0].scan(config(repositories=["con/spectus", "con/other"]))
    make_scanner()[0].scan(config(repositories=["con/spectus"]))

    state = json.loads((cache_dir / "state.json").read_text())
    rest = json.loads((cache_dir / "rest.json").read_text())
    assert list(state) == ["con/spectus"]
    assert all("/repos/con/spectus/" in url for url in rest)


def test_every_record_matches_the_schema(github, make_scanner, data_dir):
    repository = github.add_repository("con/spectus")
    workflow = github.add_workflow(repository, "Weird Workflow")
    github.add_run(workflow, "2026-10-17T00:00:00Z", conclusion="STARTUP_FAILURE", branch=None, actor=None)
    github.add_run(workflow, "2026-10-17T00:01:00Z", conclusion="ACTION_REQUIRED", event="pull_request_target")
    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.appended == {"con/spectus": 2}


def test_render_summary(github, spectus, make_scanner):
    result = make_scanner()[0].scan(config(organizations=["nobody"], repositories=["con/spectus"]))
    summary = render_summary(result)
    assert "Repositories: 1, of which 1 had new or changed runs" in summary
    assert "| `con/spectus` | 2 |" in summary
    assert "- nobody: no such organization or user" in summary

    result.stopped_early = "the time budget ran out"
    assert "**Stopped early:** the time budget ran out." in render_summary(result)


def test_runs_still_unfinished_stay_pending(github, spectus, make_scanner):
    tests = spectus.workflows[0]
    github.add_run(tests, "2026-10-17T11:30:00Z", status="QUEUED", conclusion=None)
    github.add_run(tests, "2026-10-17T11:45:00Z")
    make_scanner()[0].scan(config(repositories=["con/spectus"]))

    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.changed == []
    assert result.pending == 1
    assert len(github.graphql_queries("... on WorkflowRun")) == 2


def test_runs_pending_for_longer_than_github_allows_are_forgotten(github, spectus, make_scanner, clock):
    github.add_run(spectus.workflows[0], "2026-10-17T11:30:00Z", status="WAITING", conclusion=None)
    github.add_run(spectus.workflows[0], "2026-10-17T11:45:00Z")
    make_scanner()[0].scan(config(repositories=["con/spectus"]))

    clock.now += datetime.timedelta(days=36)
    assert make_scanner()[0].scan(config(repositories=["con/spectus"])).pending == 0


def test_a_workflow_deleted_since_it_was_listed_is_skipped(github, spectus, make_scanner):
    github.add_run(github.add_workflow(spectus, "Deleted"), "2026-10-17T00:00:00Z")
    real_workflows_by_id = github._workflows_by_id
    github._workflows_by_id = lambda: {
        node_id: workflow for node_id, workflow in real_workflows_by_id().items() if workflow.name != "Deleted"
    }
    assert make_scanner()[0].scan(config(repositories=["con/spectus"])).appended == {"con/spectus": 2}


BAD_GATEWAY = HttpResponse(status=502, headers={}, body=b"{}")


def graphql_error(**error: str) -> HttpResponse:
    return HttpResponse(status=200, headers={}, body=json.dumps({"data": None, "errors": [error]}).encode())


def add_repositories(github: FakeGitHub, count: int) -> list[str]:
    """Add repositories with one finished run each."""
    names = [f"con/repo-{index:03d}" for index in range(count)]
    for name in names:
        github.add_run(github.add_workflow(github.add_repository(name), "CI"), "2026-10-17T00:00:00Z")
    return names


def add_hourly_runs(github: FakeGitHub, repository: str, count: int) -> list:
    """Add a repository with one workflow that ran every hour until an hour ago."""
    workflow = github.add_workflow(github.add_repository(repository), "CI")
    return [
        github.add_run(workflow, (NOW - datetime.timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ"))
        for hours in range(count, 0, -1)
    ]


def test_a_rejected_token_fails_the_scan(github, spectus, make_scanner):
    github._rest = lambda url, headers: HttpResponse(status=401, headers={}, body=b"{}")
    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert "401" in result.failed
    assert f"**Failed:** {result.failed}" in render_summary(result)


def test_an_unchanged_repository_is_recognized_with_another_token(github, spectus, make_scanner):
    # Every GitHub Actions job gets a token of its own, and GitHub's ETags depend on the token
    make_scanner(token="first job")[0].scan(config(repositories=["con/spectus"]))
    github.clear_requests()

    scanner, client = make_scanner(token="second job")
    result = scanner.scan(config(repositories=["con/spectus"]))
    assert result.changed == []
    assert github.graphql_queries("... on") == []
    assert (client.usage.rest_requests, client.usage.rest_not_modified) == (1, 0)


def test_scans_take_turns_when_the_rest_quota_does_not_reach_every_repository(github, make_scanner, data_dir, clock):
    names = add_repositories(github, 100)
    github.rest_quota = 100
    result = make_scanner()[0].scan(config(repositories=names))
    assert result.stopped_early.startswith("Rate limit exhausted")
    # Running out is not reported as a fault of the repositories that were not reached
    assert result.warnings == []
    assert sum(result.appended.values()) == 50

    for index in range(50):
        github.add_run(github.repositories[names[index]].workflows[0], "2026-10-17T12:30:00Z")
    clock.now += datetime.timedelta(hours=1)
    github.rest_quota = 100
    result = make_scanner()[0].scan(config(repositories=names))
    assert sorted(result.appended) == names[50:]


def test_a_repository_with_more_runs_than_one_scan_can_fetch_is_finished_over_several(github, make_scanner, data_dir):
    add_hourly_runs(github, "con/a-busy-one", 2000)
    names = ["con/a-busy-one", *add_repositories(github, 30)]
    appended = []
    for _ in range(6):
        github.points = 27
        result = make_scanner()[0].scan(config(repositories=names))
        appended.append(sum(result.appended.values()))
        if result.stopped_early is None:
            break
    assert result.stopped_early is None
    assert all(count > 0 for count in appended[:-1])
    assert len(stored(data_dir, "con/a-busy-one")) == 2000
    assert sum(len(stored(data_dir, name)) for name in names) == 2030


def test_the_time_budget_also_stops_within_a_chunk(github, make_scanner, clock):
    add_hourly_runs(github, "con/busy", 1000)
    scanner, _ = make_scanner()
    real_graphql = github._graphql

    def slow_graphql(payload):
        clock.now += datetime.timedelta(minutes=1)
        return real_graphql(payload)

    github._graphql = slow_graphql
    result = scanner.scan(config(repositories=["con/busy"]), deadline=NOW + datetime.timedelta(minutes=10))
    assert result.stopped_early == "the time budget ran out"
    assert 0 < result.appended["con/busy"] < 1000


@pytest.mark.parametrize(
    "failure",
    [BAD_GATEWAY, graphql_error(type="RESOURCE_LIMITS_EXCEEDED"), graphql_error(message="Something went wrong")],
)
def test_a_run_github_cannot_answer_about_holds_nothing_else_up(github, make_scanner, data_dir, failure):
    names = add_repositories(github, 60)
    poisoned = github.repositories[names[3]].workflows[0].runs[0]
    github.unanswerable[poisoned.node_id] = failure

    result = make_scanner()[0].scan(config(repositories=names))
    assert result.failed is None
    assert sum(result.appended.values()) == 59
    assert result.warnings == [f"{names[3]}: GitHub did not answer about the run {poisoned.node_id}"]

    # It is asked about again until GitHub does answer
    github.unanswerable.clear()
    result = make_scanner()[0].scan(config(repositories=names))
    assert result.appended == {names[3]: 1}


def test_a_workflow_github_cannot_list_the_runs_of_is_tried_again(github, make_scanner):
    names = add_repositories(github, 5)
    workflow = github.repositories[names[2]].workflows[0]
    github.unanswerable[workflow.node_id] = BAD_GATEWAY
    result = make_scanner()[0].scan(config(repositories=names))
    assert sorted(result.appended) == [name for name in names if name != names[2]]
    assert result.warnings == [f"{names[2]}: GitHub did not list the runs of {workflow.node_id}"]

    github.unanswerable.clear()
    result = make_scanner()[0].scan(config(repositories=names))
    assert result.changed == [names[2]]
    assert result.appended == {names[2]: 1}


def test_an_organization_that_refuses_the_token_holds_nothing_else_up(github, spectus, make_scanner, cache_dir):
    github.add_run(github.add_workflow(github.add_repository("locked/tool"), "CI"), "2026-10-17T00:00:00Z")
    wanted = config(organizations=["locked"], repositories=["con/spectus"])
    make_scanner()[0].scan(wanted)

    github.unanswerable["locked"] = graphql_error(type="FORBIDDEN", message="SAML enforcement")
    scanner, _ = make_scanner()
    result = scanner.scan(wanted)
    assert result.failed is None
    assert result.repositories == ["con/spectus"]
    assert "locked: could not be looked up" in result.warnings[0]
    # Its repositories are still wanted, so their progress is kept
    assert "locked/tool" in json.loads((cache_dir / "state.json").read_text())


def test_an_organization_that_refuses_the_token_is_not_asked_about_repository_by_repository(github, make_scanner):
    add_repositories(github, 30)
    wanted = config(organizations=["con"])
    make_scanner()[0].scan(wanted)
    github.unanswerable["con"] = graphql_error(type="FORBIDDEN", message="SAML enforcement")
    github.clear_requests()
    make_scanner()[0].scan(wanted)
    assert len(github.graphql_queries()) == 1


def test_a_listed_repository_that_cannot_be_looked_up_is_skipped_with_a_warning(github, spectus, make_scanner):
    github.unanswerable["locked"] = graphql_error(type="FORBIDDEN")
    result = make_scanner()[0].scan(config(repositories=["con/spectus", "locked/tool"]))
    assert result.appended == {"con/spectus": 2}
    assert result.warnings == ["locked/tool: could not be looked up"]

    result = make_scanner()[0].scan(config(repositories=["locked/tool"]))
    assert result.failed == "none of the configured repositories could be looked up"


def test_many_refused_repositories_are_not_mistaken_for_an_outage(github, spectus, make_scanner):
    names = add_repositories(github, 40)
    for name in names:
        github.unanswerable[name.partition("/")[2]] = graphql_error(type="FORBIDDEN")
    result = make_scanner()[0].scan(config(repositories=[*names, "con/spectus"]))
    assert result.failed is None
    assert result.appended == {"con/spectus": 2}


def test_an_outage_ends_the_scan(github, make_scanner):
    names = add_repositories(github, 60)
    github._rest = lambda url, headers: BAD_GATEWAY
    result = make_scanner()[0].scan(config(repositories=names))
    assert "502" in result.failed
    assert len({url for url, _ in github.rest_requests()}) <= 50


def test_a_partial_rerun_is_timed_by_its_latest_attempt(github, spectus, make_scanner, data_dir):
    make_scanner()[0].scan(config(repositories=["con/spectus"]))
    newest = spectus.workflows[0].runs[-1]
    newest.conclusion, newest.updated_at = "SUCCESS", "2026-10-17T11:59:00Z"
    newest.attempt, newest.attempt_started_at = 2, "2026-10-17T11:50:00Z"
    newest.jobs = [
        ("2026-10-15T09:00:20Z", "2026-10-15T09:04:00Z"),
        ("2026-10-17T11:50:10Z", "2026-10-17T11:54:55Z"),
    ]
    make_scanner()[0].scan(config(repositories=["con/spectus"]))
    record = stored(data_dir)[-1]
    assert (record["run_attempt"], record["started_at"]) == (2, "2026-10-17T11:50:10Z")
    assert record["duration_seconds"] == 285


def test_a_rerun_whose_attempt_cannot_be_looked_up_is_recorded_without_a_duration(github, make_scanner, data_dir):
    workflow = github.add_workflow(github.add_repository("con/spectus"), "CI")
    jobs = [("2026-10-17T09:00:20Z", "2026-10-17T09:04:00Z")]
    github.add_run(workflow, "2026-10-15T09:00:00Z", attempt=3, jobs=jobs)
    make_scanner()[0].scan(config(repositories=["con/spectus"]))
    (record,) = stored(data_dir)
    assert (record["run_attempt"], record["duration_seconds"]) == (3, None)


def test_a_forced_scan_finds_reruns_of_any_run_that_can_still_be_rerun(github, make_scanner, data_dir):
    runs = add_hourly_runs(github, "con/busy", 42)
    make_scanner()[0].scan(config(repositories=["con/busy"]))
    for run in (runs[0], runs[-5]):
        run.updated_at = "2026-10-17T11:59:00Z"

    assert make_scanner()[0].scan(config(repositories=["con/busy"])).appended == {}
    assert make_scanner(force=True)[0].scan(config(repositories=["con/busy"])).appended == {"con/busy": 2}


def test_a_renamed_repository_keeps_its_records_and_progress(github, spectus, make_scanner, data_dir, clock):
    make_scanner()[0].scan(config(repositories=["con/spectus"]))

    github.rename("con/spectus", "dandi/spectus")
    clock.now += datetime.timedelta(hours=1)
    github.clear_requests()

    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.repositories == ["dandi/spectus"]
    assert result.renamed == {"con/spectus": "dandi/spectus"}
    assert result.appended == {}
    assert github.graphql_queries("... on Workflow ") == []
    assert stored(data_dir) == []
    assert [record["run_number"] for record in stored(data_dir, "dandi/spectus")] == [1, 2]
    assert "`con/spectus` is now `dandi/spectus`" in render_summary(result)


@pytest.mark.parametrize("organizations", [["dandi"], ["con", "dandi"]])
def test_a_repository_is_recognized_after_another_took_its_name(  # noqa: PLR0913 (fixtures)
    github,
    spectus,
    make_scanner,
    data_dir,
    clock,
    organizations,
):
    wanted = config(organizations=organizations, repositories=["con/spectus"])
    make_scanner()[0].scan(wanted)
    github.rename("con/spectus", "dandi/spectus")
    fork = github.add_repository("con/spectus", fork=True)
    github.add_run(github.add_workflow(fork, "Tests"), "2026-10-17T11:00:00Z")
    clock.now += datetime.timedelta(hours=1)

    result = make_scanner()[0].scan(wanted)
    assert result.renamed == {"con/spectus": "dandi/spectus"}
    assert result.appended == {"con/spectus": 1}
    assert len(stored(data_dir, "dandi/spectus")) == 2
    assert make_scanner()[0].scan(wanted).renamed == {}


def test_a_rename_is_followed_even_if_an_organization_cannot_be_looked_up(github, spectus, make_scanner, data_dir):
    wanted = config(organizations=["locked"], repositories=["con/spectus"])
    make_scanner()[0].scan(wanted)
    github.rename("con/spectus", "dandi/spectus")
    github.unanswerable["locked"] = graphql_error(type="FORBIDDEN")
    result = make_scanner()[0].scan(wanted)
    assert (result.renamed, result.appended) == ({"con/spectus": "dandi/spectus"}, {})
    assert len(stored(data_dir, "dandi/spectus")) == 2


def test_a_name_whose_former_repository_is_unaccounted_for_sits_out_a_scan(github, spectus, make_scanner, data_dir):
    wanted = config(repositories=["con/spectus"])
    make_scanner()[0].scan(wanted)
    former = spectus.node_id
    github.rename("con/spectus", "elsewhere/spectus")
    fork = github.add_repository("con/spectus", fork=True)
    github.add_run(github.add_workflow(fork, "Tests"), "2026-10-17T11:00:00Z")

    # It is not in the configuration under its new name, so only its ID leads to it
    github.unanswerable[former] = BAD_GATEWAY
    result = make_scanner()[0].scan(wanted)
    assert (result.renamed, result.appended) == ({}, {})
    assert result.warnings == ["con/spectus: GitHub did not say where the repository it was before went"]

    github.unanswerable.clear()
    result = make_scanner()[0].scan(wanted)
    assert result.renamed == {"con/spectus": "elsewhere/spectus"}
    assert result.appended == {"con/spectus": 1}
    assert len(stored(data_dir, "elsewhere/spectus")) == 2


def test_a_name_whose_former_repository_is_gone_is_scanned(github, spectus, make_scanner):
    make_scanner()[0].scan(config(repositories=["con/spectus"]))
    del github.repositories["con/spectus"]
    github.add_run(github.add_workflow(github.add_repository("con/spectus"), "Tests"), "2026-10-17T11:00:00Z")
    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert (result.renamed, result.appended, result.warnings) == ({}, {"con/spectus": 1}, [])


def test_a_renamed_repository_is_recognized_without_the_cache(github, spectus, make_scanner, data_dir, cache_dir):
    make_scanner()[0].scan(config(repositories=["con/spectus"]))
    github.rename("con/spectus", "dandi/spectus")
    shutil.rmtree(cache_dir)
    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.renamed == {"con/spectus": "dandi/spectus"}
    assert result.appended == {}


def test_records_of_repositories_no_longer_configured_stay_where_they_are(github, spectus, make_scanner, data_dir):
    add_repositories(github, 1)
    make_scanner()[0].scan(config(repositories=["con/spectus", "con/repo-000"]))
    result = make_scanner()[0].scan(config(repositories=["con/repo-000"]))
    assert result.renamed == {}
    assert len(stored(data_dir)) == 2


def test_a_data_branch_that_was_started_over_is_filled_again(github, make_scanner, data_dir):
    add_hourly_runs(github, "con/busy", 200)
    make_scanner()[0].scan(config(repositories=["con/busy"]))
    shutil.rmtree(data_dir)
    assert make_scanner()[0].scan(config(repositories=["con/busy"])).appended == {"con/busy": 200}


def test_a_run_github_describes_unexpectedly_is_reported_and_tried_again(github, spectus, make_scanner):
    strange = github.add_run(spectus.workflows[0], "2026-10-17T10:00:00Z", conclusion="BEWILDERED")
    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.appended == {"con/spectus": 2}
    assert "bewildered" in result.warnings[0]
    assert result.pending == 1

    strange.conclusion = "NEUTRAL"
    assert make_scanner()[0].scan(config(repositories=["con/spectus"])).appended == {"con/spectus": 1}


NIGHTLY = "on:\n  schedule:\n    - cron: '0 3 * * *'\n"


def test_scheduled_runs_are_recorded_with_the_time_they_were_due(github, make_scanner, data_dir):
    repository = github.add_repository("con/spectus")
    nightly = github.add_workflow(repository, "Nightly")
    nightly.text = NIGHTLY
    github.add_run(nightly, "2026-10-16T03:41:00Z", event="schedule")
    github.add_run(nightly, "2026-10-17T03:12:30Z", event="schedule")
    github.add_run(nightly, "2026-10-17T09:00:00Z", event="workflow_dispatch")
    make_scanner()[0].scan(config(repositories=["con/spectus"]))

    assert [record["scheduled_for"] for record in stored(data_dir)] == [
        "2026-10-16T03:00:00Z",
        "2026-10-17T03:00:00Z",
        None,
    ]
    assert [record["schedules"] for record in stored(data_dir)] == [["0 3 * * *"], ["0 3 * * *"], None]
    # Both runs are of the same commit, whose file is asked for once
    (query,) = github.graphql_queries("object(expression:")
    assert query["variables"]["file0"] == f"{'0' * 40}:{nightly.path}"
    assert "file1" not in query["variables"]


def test_a_scan_without_scheduled_runs_asks_for_no_files(github, spectus, make_scanner):
    make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert github.graphql_queries("object(expression:") == []


def test_a_scheduled_run_whose_file_is_gone_is_recorded_without_its_schedule(github, make_scanner, data_dir):
    repository = github.add_repository("con/spectus")
    github.add_run(github.add_workflow(repository, "Gone"), "2026-10-17T03:12:30Z", event="schedule")
    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.warnings == []
    (record,) = stored(data_dir)
    assert (record["schedules"], record["scheduled_for"]) == (None, None)


def test_a_scheduled_run_waits_for_its_file_to_be_answered_about(github, make_scanner, data_dir, clock):
    repository = github.add_repository("con/spectus")
    nightly = github.add_workflow(repository, "Nightly")
    nightly.text = NIGHTLY
    run = github.add_run(nightly, "2026-10-17T03:12:30Z", event="schedule")
    file = f"{'0' * 40}:{nightly.path}"
    github.unanswerable[file] = BAD_GATEWAY
    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert result.appended == {}
    assert result.pending == 1
    assert result.warnings == [f"con/spectus: GitHub did not say when the run {run.node_id} was due or re-run"]

    del github.unanswerable[file]
    clock.now += datetime.timedelta(hours=1)
    assert make_scanner()[0].scan(config(repositories=["con/spectus"])).appended == {"con/spectus": 1}
    assert stored(data_dir)[0]["scheduled_for"] == "2026-10-17T03:00:00Z"


def test_a_run_is_recorded_without_a_detail_github_keeps_refusing(github, make_scanner, data_dir, clock):
    repository = github.add_repository("con/spectus")
    nightly = github.add_workflow(repository, "Nightly")
    github.add_run(nightly, "2026-10-17T03:12:30Z", event="schedule")
    github.unanswerable[f"{'0' * 40}:{nightly.path}"] = graphql_error(type="FORBIDDEN")
    assert make_scanner()[0].scan(config(repositories=["con/spectus"])).appended == {}
    clock.now += datetime.timedelta(hours=25)
    assert make_scanner()[0].scan(config(repositories=["con/spectus"])).appended == {"con/spectus": 1}
    assert stored(data_dir)[0]["scheduled_for"] is None


def test_a_rerun_waits_for_its_attempt_to_be_answered_about(github, make_scanner, data_dir):
    workflow = github.add_workflow(github.add_repository("con/spectus"), "CI")
    jobs = [("2026-10-17T09:00:20Z", "2026-10-17T09:04:00Z")]
    github.add_run(
        workflow,
        "2026-10-15T09:00:00Z",
        attempt=2,
        attempt_started_at="2026-10-17T09:00:00Z",
        jobs=jobs,
    )
    real_attempt = github._attempt
    github._attempt = lambda run_id, number: BAD_GATEWAY
    result = make_scanner()[0].scan(config(repositories=["con/spectus"]))
    assert (result.appended, result.pending) == ({}, 1)
    github._attempt = real_attempt
    assert make_scanner()[0].scan(config(repositories=["con/spectus"])).appended == {"con/spectus": 1}
    assert stored(data_dir)[0]["duration_seconds"] == 220


@pytest.mark.parametrize("age", [10, 40, 85])
def test_a_run_of_any_age_github_did_not_answer_about_is_recorded_later(github, make_scanner, clock, age):
    workflow = github.add_workflow(github.add_repository("con/spectus"), "CI")
    runs = [
        github.add_run(workflow, (NOW - datetime.timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ"))
        for days in range(89, 0, -1)
    ]
    missed = runs[89 - age]
    github.unanswerable[missed.node_id] = BAD_GATEWAY
    assert make_scanner()[0].scan(config(repositories=["con/spectus"])).appended == {"con/spectus": 88}
    github.unanswerable.clear()
    clock.now += datetime.timedelta(hours=1)
    assert make_scanner()[0].scan(config(repositories=["con/spectus"])).appended == {"con/spectus": 1}


def test_a_secondary_rate_limit_that_persists_stops_the_scan_without_giving_up_on_runs(github, make_scanner):
    runs = add_hourly_runs(github, "con/busy", 300)
    message = "You have exceeded a secondary rate limit. Please wait a few minutes before you try again."
    github.unanswerable[runs[0].node_id] = graphql_error(message=message)
    result = make_scanner()[0].scan(config(repositories=["con/busy"]))
    assert "secondary rate limit" in result.stopped_early
    assert result.warnings == []
    github.unanswerable.clear()
    result = make_scanner()[0].scan(config(repositories=["con/busy"]))
    assert result.stopped_early is None
    assert result.appended["con/busy"] > 0


def test_unexplained_errors_throughout_are_an_outage(github, make_scanner):
    names = add_repositories(github, 60)
    for name in names:
        workflow = github.repositories[name].workflows[0]
        github.unanswerable[workflow.node_id] = graphql_error(message="Something went wrong while executing your query")
    result = make_scanner()[0].scan(config(repositories=names))
    assert "Something went wrong" in result.failed
