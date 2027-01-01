"""
One scan: find what changed in the configured repositories since the last scan, and record the runs that finished.

1. Repositories. The public repositories of each organization (forks only with `include_forks`) and each listed
   repository are looked up through GraphQL, which also follows renames. Records kept under a name a repository no
   longer has are moved to its new one.
2. Change detection. The newest workflow run of each repository is requested from the REST API. A repository whose
   newest run is as the previous scan saw it is not asked about further, apart from the runs that had not finished when
   last seen. The request is conditional on the ETag of the previous scan, and `304 Not Modified` costs no rate limit;
   but an ETag only matches for the token it was given to, and every GitHub Actions job gets a new one. What the newest
   run looked like is therefore remembered as well.
3. Listing. The workflows of each changed repository are listed (REST), and the newest runs of every workflow are paged
   through with GraphQL, many workflows per query, until reaching the newest run the previous scan saw (or, on a
   repository's first scan, the start of the backfill window).
4. Details. Finished runs that are not recorded yet, and runs that were unfinished last time, are fetched in batches
   through GraphQL, along with the workflow files of the scheduled ones, which tell when they were due. They are
   summarized as records, validated against the schema, and appended to the `data` branch.

A scan can stop at any point, out of time or out of rate limit, without losing ground. Records are appended batch by
batch as they are fetched. Repositories are scanned in chunks, least recently checked first, and a repository's progress
is only noted once its chunk is done, so the next scan starts with what this one did not get to and skips the records it
already has. What GitHub cannot answer is asked about in smaller and smaller parts, until what fails is a single
workflow or run; that is reported and tried again next time, and the rest goes on.
"""

import concurrent.futures
import dataclasses
import datetime
import hashlib
import http
import itertools
import json
import typing

from . import queries
from .cache import Cache
from .config import Config
from .github import GitHubClient, GitHubError, RateLimitError, Usage
from .records import Record, build_record, format_datetime, parse_datetime, validate_record
from .schedules import Schedule, parse_schedules
from .storage import DataStore

JSON = typing.Any

# How long an unfinished run, or one GitHub does not answer about, is looked up again: GitHub cancels any still going
# after 35 days
PENDING_EXPIRY = datetime.timedelta(days=35)
# How long a run is held back for the sake of a detail GitHub does not answer about, before it is recorded without
DETAIL_PATIENCE = datetime.timedelta(days=1)
# GitHub allows a run to be re-run for 30 days
RERUN_WINDOW = datetime.timedelta(days=30)
REPOSITORIES_PER_CHUNK = 25
REPOSITORIES_PER_LOOKUP = 50
REST_THREADS = 8
# Far more than it takes to narrow a batch down to an item GitHub cannot answer about: GitHub itself must be down
OUTAGES_IN_A_ROW = 25

T = typing.TypeVar("T")


class _OutOfTimeError(Exception):
    """The time budget of the scan ran out."""


def _batches(items: typing.Iterable[T], size: int, /) -> typing.Iterator[list[T]]:
    iterator = iter(items)
    while batch := list(itertools.islice(iterator, size)):
        yield batch


def _normalize(timestamp: str, /) -> str:
    return format_datetime(parse_datetime(timestamp))


def _digest(newest_runs: JSON, /) -> str:
    """Condense an answer about a repository's newest run to what changes when that run does, or a newer one starts."""
    fields = ("id", "run_attempt", "status", "conclusion", "updated_at")
    runs = [[run.get(field) for field in fields] for run in newest_runs["workflow_runs"]]
    return hashlib.sha256(json.dumps([newest_runs["total_count"], runs]).encode()).hexdigest()


def _workflow_file(node: JSON, /) -> tuple[str, str]:
    """Return the repository of a run's workflow file, and the file as it was at the run's commit."""
    check_suite = node["checkSuite"]
    path = (node.get("file") or {}).get("path")
    return check_suite["repository"]["nameWithOwner"], f"{check_suite['commit']['oid']}:{path}"


@dataclasses.dataclass
class Lookup:
    """The repositories a configuration covers, by their current `owner/name`, sorted case-insensitively."""

    repositories: list[str]
    # Each repository's node ID, which a rename or transfer does not change
    ids: dict[str, str]
    # Organizations and repositories that could not be found or looked up
    warnings: list[str]
    # Whether GitHub answered about every entry, if only that there is no such thing
    complete: bool


@dataclasses.dataclass
class ScanResult:
    """What a scan did, for its summary."""

    repositories: list[str] = dataclasses.field(default_factory=list)
    changed: list[str] = dataclasses.field(default_factory=list)
    appended: dict[str, int] = dataclasses.field(default_factory=dict)
    # Old name to new name
    renamed: dict[str, str] = dataclasses.field(default_factory=dict)
    pending: int = 0
    warnings: list[str] = dataclasses.field(default_factory=list)
    stopped_early: str | None = None
    # Why the scan gave up, where waiting for the next one may not help
    failed: str | None = None
    usage: Usage = dataclasses.field(default_factory=Usage)


@dataclasses.dataclass(frozen=True)
class _Probe:
    """What a repository's newest run looked like."""

    etag: str | None
    digest: str


@dataclasses.dataclass
class _Chunk:
    """The work of scanning one chunk of repositories, whose progress is noted once all of it is done."""

    # The repositories that changed
    probes: dict[str, _Probe] = dataclasses.field(default_factory=dict)
    # Repositories with a workflow GitHub would not list the runs of
    incomplete: set[str] = dataclasses.field(default_factory=set)
    # The node ids of every run listed
    listed: set[str] = dataclasses.field(default_factory=set)
    newest: dict[str, dict[str, str]] = dataclasses.field(default_factory=dict)
    # Run node id to repository: the runs to look at again next time, and those to fetch now
    pending: dict[str, str] = dataclasses.field(default_factory=dict)
    to_fetch: dict[str, str] = dataclasses.field(default_factory=dict)


class Scanner:
    """Scans the repositories of a configuration and appends their finished workflow runs to a data store."""

    def __init__(  # noqa: PLR0913 (all keyword-only)
        self,
        *,
        client: GitHubClient,
        cache: Cache,
        store: DataStore,
        backfill: datetime.timedelta,
        force: bool = False,
        now: typing.Callable[[], datetime.datetime] = lambda: datetime.datetime.now(tz=datetime.UTC),
    ) -> None:
        self._client = client
        self._cache = cache
        self._store = store
        self._backfill = backfill
        self._force = force
        self._now = now
        self._deadline: datetime.datetime | None = None
        self._outages_in_a_row = 0
        # By repository, and commit and path of the workflow file
        self._schedules: dict[tuple[str, str], tuple[Schedule, ...]] = {}

    def scan(self, config: Config, /, *, deadline: datetime.datetime | None = None) -> ScanResult:
        """Scan every repository of a configuration, least recently checked first, until done or past the deadline."""
        self._deadline = deadline
        result = ScanResult(usage=self._client.usage)
        try:
            lookup = self.resolve_repositories(config)
            result.repositories, result.warnings = lookup.repositories, lookup.warnings
            if not lookup.repositories and not lookup.complete:
                result.failed = "none of the configured repositories could be looked up"
            result.renamed, unclear = self._follow_renames(lookup)
            lookup.warnings += [
                f"{name}: GitHub did not say where the repository it was before went" for name in unclear
            ]
            # A repository missing only because GitHub did not answer is still one of the configuration's
            if lookup.complete:
                self._cache.forget_all_but(lookup.repositories)
            self._forget_lost_records(lookup.repositories)
            scannable = [name for name in lookup.repositories if name not in unclear]
            for name in scannable:
                self._cache.repository_state(name)["id"] = lookup.ids[name]
            in_turn = sorted(scannable, key=self._cache.last_checked)
            for chunk in _batches(in_turn, REPOSITORIES_PER_CHUNK):
                self._check_deadline()
                self._scan_chunk(chunk, result=result)
                self._cache.save()
        except _OutOfTimeError:
            result.stopped_early = "the time budget ran out"
        except RateLimitError as exception:
            result.stopped_early = str(exception)
        except GitHubError as exception:
            result.failed = str(exception)

        self._cache.save()
        result.pending = sum(len(state["pending"]) for state in self._cache.state.values())
        return result

    def _tolerate(self, error: GitHubError, /) -> None:
        """Return if a failure can be set aside, and raise it if everything else would fail the same way."""
        self._outages_in_a_row = self._outages_in_a_row + 1 if error.is_outage else 0
        if (
            isinstance(error, RateLimitError)
            or error.status == http.HTTPStatus.UNAUTHORIZED
            or self._outages_in_a_row >= OUTAGES_IN_A_ROW
        ):
            raise error

    def _check_deadline(self) -> None:
        if self._deadline is not None and self._now() >= self._deadline:
            raise _OutOfTimeError

    def _in_halves(
        self,
        items: list[str],
        ask: typing.Callable[[list[str], int], list[JSON]],
        /,
    ) -> tuple[list[tuple[str, JSON]], list[str]]:
        """
        Ask GitHub about a batch of items, in smaller and smaller halves where it cannot answer.

        One item GitHub has no access to, or whose answer takes it too long, fails the whole query it is in.

        Parameters
        ----------
        items : list of str
            What to ask about.
        ask : callable
            Given some of the items and how often to retry, returns the answer for each of them.

        Returns
        -------
        answered : list of (str, JSON)
            Each item GitHub answered about, with its answer.
        unanswered : list of str
            The items it did not answer about even on their own.

        """
        self._check_deadline()
        try:
            answers = ask(items, 1 if len(items) > 1 else 2)
        except GitHubError as error:
            self._tolerate(error)
            if len(items) == 1:
                return [], items
            middle = len(items) // 2
            first_answered, first_unanswered = self._in_halves(items[:middle], ask)
            second_answered, second_unanswered = self._in_halves(items[middle:], ask)
            return first_answered + second_answered, first_unanswered + second_unanswered

        self._outages_in_a_row = 0
        return list(zip(items, answers, strict=True)), []

    # Repositories

    def _organization_repositories(self, organization: str, /, *, include_forks: bool) -> list[JSON] | None:
        """List the public repositories of an organization or user, or return None if there is no such thing."""
        nodes: list[JSON] = []
        after: str | None = None
        while True:
            data = self._client.graphql(
                queries.OWNER_REPOSITORIES,
                {"login": organization, "after": after, "isFork": None if include_forks else False},
            )
            if data.get("repositoryOwner") is None:
                return None
            connection = data["repositoryOwner"]["repositories"]
            nodes += connection["nodes"]
            if not connection["pageInfo"]["hasNextPage"]:
                return nodes
            after = connection["pageInfo"]["endCursor"]

    def _look_up(self, names: list[str], retries: int, /) -> list[JSON]:
        query, variables = queries.repositories_query(names)
        data = self._client.graphql(query, variables, retries=retries)
        return [data.get(f"r{index}") for index in range(len(names))]

    def resolve_repositories(self, config: Config, /) -> Lookup:
        """List the repositories a configuration covers, by the name each has now."""
        found: dict[str, JSON] = {}
        warnings: list[str] = []
        complete = True
        for organization in config.organizations:
            try:
                owned = self._organization_repositories(organization, include_forks=config.include_forks)
            except GitHubError as error:
                self._tolerate(error)
                warnings.append(f"{organization}: could not be looked up ({error})")
                complete = False
                continue
            if owned is None:
                warnings.append(f"{organization}: no such organization or user")
            for node in owned or []:
                found.setdefault(node["nameWithOwner"].casefold(), node)

        for batch in _batches(config.repositories, REPOSITORIES_PER_LOOKUP):
            answered, unanswered = self._in_halves(batch, self._look_up)
            for name, node in answered:
                if node is None:
                    warnings.append(f"{name}: no such repository, or it is not accessible")
                    continue
                found.setdefault(node["nameWithOwner"].casefold(), node)
            warnings += [f"{name}: could not be looked up" for name in unanswered]
            complete = complete and not unanswered

        ids = {found[key]["nameWithOwner"]: found[key]["id"] for key in sorted(found)}
        return Lookup(
            repositories=list(ids),
            ids=ids,
            warnings=warnings,
            complete=complete,
        )

    def _ask_names(self, node_ids: list[str], retries: int, /) -> list[JSON]:
        nodes: list[JSON] = self._client.graphql(queries.REPOSITORY_NAMES, {"ids": node_ids}, retries=retries)["nodes"]
        return nodes

    def _follow_renames(self, lookup: Lookup, /) -> tuple[dict[str, str], set[str]]:
        """
        Move the records and progress of each repository that was renamed or transferred since they were stored.

        A repository is recognized by its node ID. Where the cache that holds those was lost, its old name still leads
        to it, unless another repository has taken that name since.

        Returns
        -------
        renamed : dict of str to str
            The old and the new name of each repository moved.
        unclear : set of str
            Names that another repository has now, where GitHub did not answer about what became of the one before. The
            records there are still the former's, so they cannot be added to yet.

        """
        renamed: dict[str, str] = {}
        known = {state["id"]: name for name, state in self._cache.state.items() if state["id"] is not None}
        for new, node_id in lookup.ids.items():
            old = known.get(node_id)
            if old is not None and old != new:
                renamed[old] = new

        displaced = {
            node_id: name
            for node_id, name in known.items()
            if name in lookup.ids and lookup.ids[name] != node_id and name not in renamed
        }
        unclear: set[str] = set()
        for batch in _batches(displaced, REPOSITORIES_PER_LOOKUP):
            answered, unanswered = self._in_halves(batch, self._ask_names)
            # Null for a repository that is gone or private now
            renamed.update({displaced[node_id]: node["nameWithOwner"] for node_id, node in answered if node})
            unclear.update(displaced[node_id] for node_id in unanswered)

        # Where part of the configuration could not be looked up, the strays include all that it covers
        recorded = self._store.repositories() if lookup.complete else []
        strays = [name for name in recorded if name not in lookup.ids and name not in renamed]
        for batch in _batches(strays, REPOSITORIES_PER_LOOKUP):
            answered, _ = self._in_halves(batch, self._look_up)
            for old, node in answered:
                # Null for a repository that is gone or private now, and itself for one that is no longer configured
                if node is not None and node["nameWithOwner"] != old:
                    renamed[old] = node["nameWithOwner"]

        for old, new in renamed.items():
            self._store.rename(old, new)
            self._cache.rename(old, new)
        return renamed, unclear

    def _forget_lost_records(self, repositories: list[str], /) -> None:
        """Scan a repository from the start if runs of it were seen but none is recorded: `data` was started over."""
        recorded = set(self._store.repositories())
        for repository in repositories:
            if self._cache.repository_state(repository)["workflows"] and repository not in recorded:
                self._cache.forget_progress(repository)

    # Runs

    def _scan_chunk(self, repositories: list[str], /, *, result: ScanResult) -> None:
        chunk = _Chunk()
        workflows = self._find_changes(repositories, chunk=chunk, result=result)
        self._list_runs(workflows, chunk=chunk, result=result)
        for repository in repositories:
            for node_id in self._cache.repository_state(repository)["pending"]:
                if node_id not in chunk.listed:
                    chunk.to_fetch[node_id] = repository
        self._fetch_details(chunk, result=result, fewest=1)
        result.changed += list(chunk.probes)
        self._commit(repositories, chunk=chunk)

    def _probe(self, repository: str, /) -> _Probe | GitHubError | None:
        """Look at a repository's newest run; return None if it did not change."""
        state = self._cache.repository_state(repository)
        try:
            answer = self._client.rest(
                f"/repos/{repository}/actions/runs?per_page=1",
                etag=None if self._force else state["runs_etag"],
            )
        except GitHubError as error:
            return error
        if not answer.modified:
            return None
        probe = _Probe(etag=answer.etag, digest=_digest(answer.data))
        return probe if self._force or probe.digest != state["runs_digest"] else None

    def _list_workflows(self, repository: str, /) -> list[str] | GitHubError:
        try:
            workflows = self._client.rest_all_pages(
                f"/repos/{repository}/actions/workflows?per_page=100",
                key="workflows",
            )
        except GitHubError as error:
            return error
        return [workflow["node_id"] for workflow in workflows]

    def _find_changes(self, repositories: list[str], /, *, chunk: _Chunk, result: ScanResult) -> list[tuple[str, str]]:
        """Probe each repository for changes, and list the workflows of those that changed as (repository, id)."""
        for repository in repositories:
            self._cache.repository_state(repository)

        workflows: list[tuple[str, str]] = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=REST_THREADS) as executor:
            for repository, probe in zip(repositories, executor.map(self._probe, repositories), strict=True):
                if isinstance(probe, GitHubError):
                    self._tolerate(probe)
                    result.warnings.append(f"{repository}: workflow runs are not accessible ({probe.status or probe})")
                    continue
                self._outages_in_a_row = 0
                if probe is not None:
                    chunk.probes[repository] = probe

            changed = list(chunk.probes)
            for repository, listed in zip(changed, executor.map(self._list_workflows, changed), strict=True):
                if isinstance(listed, GitHubError):
                    self._tolerate(listed)
                    result.warnings.append(f"{repository}: workflows are not accessible ({listed.status or listed})")
                    del chunk.probes[repository]
                    continue
                workflows += [(repository, workflow_id) for workflow_id in listed]
        return workflows

    def _cutoff(self, repository: str, workflow_id: str, /) -> str:
        """Return the creation time at which paging back through a workflow's runs can stop."""
        newest_seen: str | None = self._cache.repository_state(repository)["workflows"].get(workflow_id)
        if newest_seen is None:
            return format_datetime(self._now() - self._backfill)
        if self._force:
            return min(newest_seen, format_datetime(self._now() - RERUN_WINDOW))
        return newest_seen

    def _list_runs(self, workflows: list[tuple[str, str]], /, *, chunk: _Chunk, result: ScanResult) -> None:
        """Page through the newest runs of each workflow, recording the finished ones along the way."""
        repository_of = {workflow_id: repository for repository, workflow_id in workflows}
        cursors: dict[str, str | None] = dict.fromkeys(repository_of)

        def ask(workflow_ids: list[str], retries: int) -> list[JSON]:
            pages = [(workflow_id, cursors[workflow_id]) for workflow_id in workflow_ids]
            query, variables = queries.workflow_runs_query(pages)
            data = self._client.graphql(query, variables, retries=retries)
            return [data.get(f"w{index}") for index in range(len(workflow_ids))]

        queue = list(repository_of)
        while queue:
            batch, queue = queue[: queries.WORKFLOWS_PER_QUERY], queue[queries.WORKFLOWS_PER_QUERY :]
            answered, unanswered = self._in_halves(batch, ask)
            for workflow_id in unanswered:
                chunk.incomplete.add(repository_of[workflow_id])
                result.warnings.append(f"{repository_of[workflow_id]}: GitHub did not list the runs of {workflow_id}")
            for workflow_id, node in answered:
                # Null for a workflow deleted since it was listed
                runs = (node or {}).get("runs")
                if runs is None:
                    continue
                nodes = [run for run in runs["nodes"] if run]
                for run in nodes:
                    self._classify(run, repository=repository_of[workflow_id], workflow_id=workflow_id, chunk=chunk)
                if (
                    runs["pageInfo"]["hasNextPage"]
                    and nodes
                    and _normalize(nodes[-1]["createdAt"]) > self._cutoff(repository_of[workflow_id], workflow_id)
                ):
                    cursors[workflow_id] = runs["pageInfo"]["endCursor"]
                    queue.append(workflow_id)
            self._fetch_details(chunk, result=result, fewest=queries.RUN_DETAILS_PER_QUERY)

    def _classify(self, node: dict[str, JSON], /, *, repository: str, workflow_id: str, chunk: _Chunk) -> None:
        chunk.listed.add(node["id"])
        created_at = _normalize(node["createdAt"])
        newest = chunk.newest.setdefault(repository, {})
        newest[workflow_id] = max(newest.get(workflow_id, created_at), created_at)
        if node["checkSuite"]["status"] != "COMPLETED":
            chunk.pending[node["id"]] = repository
        elif not self._store.contains(
            repository=repository,
            run_id=node["databaseId"],
            created_at=created_at,
            updated_at=_normalize(node["updatedAt"]),
        ):
            chunk.to_fetch[node["id"]] = repository

    def _ask_details(self, node_ids: list[str], retries: int, /) -> list[JSON]:
        nodes: list[JSON] = self._client.graphql(queries.RUN_DETAILS, {"ids": node_ids}, retries=retries)["nodes"]
        return nodes

    def _fetch_details(self, chunk: _Chunk, /, *, result: ScanResult, fewest: int) -> None:
        """Record the runs waiting to be fetched, in batches, for as long as at least `fewest` of them are waiting."""
        while len(chunk.to_fetch) >= fewest:
            batch = dict(itertools.islice(chunk.to_fetch.items(), queries.RUN_DETAILS_PER_QUERY))
            answered, unanswered = self._in_halves(list(batch), self._ask_details)
            unread = self._look_up_schedules([node for _, node in answered if node])
            new_records: list[Record] = []
            for node_id, node in answered:
                # Null for a run deleted since it was listed
                if not node:
                    continue
                record = self._build_record(node_id, node, repository=batch[node_id], unread=unread, result=result)
                if record is None or record["status"] != "completed":
                    chunk.pending[node_id] = batch[node_id]
                else:
                    new_records.append(record)
            for node_id in unanswered:
                result.warnings.append(f"{batch[node_id]}: GitHub did not answer about the run {node_id}")
                chunk.pending[node_id] = batch[node_id]

            for repository, count in self._store.append(new_records).items():
                result.appended[repository] = result.appended.get(repository, 0) + count
            for node_id in batch:
                del chunk.to_fetch[node_id]

    def _build_record(
        self,
        node_id: str,
        node: JSON,
        /,
        *,
        repository: str,
        unread: set[tuple[str, str]],
        result: ScanResult,
    ) -> Record | None:
        """Summarize a run, or return None, with a warning, if it is to be looked at again instead."""
        attempt_started_at, attempt_was_answered = self._attempt_start(node)
        if not attempt_was_answered or _workflow_file(node) in unread:
            result.warnings.append(f"{repository}: GitHub did not say when the run {node_id} was due or re-run")
            if self._is_worth_waiting_for(node_id, repository=repository):
                return None
        try:
            schedules = self._schedules.get(_workflow_file(node), ())
            record = build_record(node, attempt_started_at=attempt_started_at, schedules=schedules)
            validate_record(record)
        except ValueError as exception:
            result.warnings.append(f"{repository}: {exception}")
            return None
        return record

    def _is_worth_waiting_for(self, node_id: str, /, *, repository: str) -> bool:
        """Whether to look at a run again rather than record it without a detail: a record is never corrected."""
        since = self._cache.repository_state(repository)["pending"].get(node_id)
        return since is None or parse_datetime(since) > self._now() - DETAIL_PATIENCE

    def _look_up_schedules(self, nodes: list[JSON], /) -> set[tuple[str, str]]:
        """
        Read the schedules of the workflows that started the scheduled runs among these, as of each run's commit.

        Returns
        -------
        set of (str, str)
            The workflow files GitHub did not answer about.

        """
        scheduled = [node for node in nodes if node["event"] == "schedule" and node.get("file")]
        files = dict.fromkeys(_workflow_file(node) for node in scheduled)
        unknown = {
            f"{repository}@{file}": (repository, file)
            for repository, file in files
            if (repository, file) not in self._schedules
        }
        if not unknown:
            return set()

        def ask(keys: list[str], retries: int) -> list[JSON]:
            query, variables = queries.files_query([unknown[key] for key in keys])
            data = self._client.graphql(query, variables, retries=retries)
            return [data.get(f"f{index}") for index in range(len(keys))]

        answered, unanswered = self._in_halves(list(unknown), ask)
        for key, repository in answered:
            # Null if the repository or the commit is gone, and without text if it is not a text file
            text = ((repository or {}).get("object") or {}).get("text")
            self._schedules[unknown[key]] = parse_schedules(text) if text else ()
        return {unknown[key] for key in unanswered}

    def _attempt_start(self, node: JSON, /) -> tuple[str | None, bool]:
        """
        Look up when the latest attempt of a run that was re-run started, which only the REST API says.

        Returns
        -------
        started_at : str or None
            When it started; None for a run that was not re-run, or if it is not known.
        was_answered : bool
            Whether GitHub answered, if only that there is no such attempt.

        """
        if node["runAttempt"] == 1:
            return None, True
        repository = node["checkSuite"]["repository"]["nameWithOwner"]
        path = f"/repos/{repository}/actions/runs/{node['databaseId']}/attempts/{node['runAttempt']}"
        try:
            started_at: str | None = self._client.rest(path).data.get("run_started_at")
        except GitHubError as error:
            self._tolerate(error)
            return None, error.status == http.HTTPStatus.NOT_FOUND
        return started_at, True

    def _commit(self, repositories: list[str], /, *, chunk: _Chunk) -> None:
        """Note the progress of a finished chunk in the cache."""
        now = format_datetime(self._now())
        expired = format_datetime(self._now() - PENDING_EXPIRY)
        for repository in repositories:
            state = self._cache.repository_state(repository)
            state["checked_at"] = now
            # By when each was first left for later, not by its age: a backfill meets runs that are older than this
            since = state["pending"]
            state["pending"] = {
                node_id: since.get(node_id, now)
                for node_id, pending_repository in chunk.pending.items()
                if pending_repository == repository and since.get(node_id, now) > expired
            }
            if repository in chunk.probes and repository not in chunk.incomplete:
                state["runs_etag"] = chunk.probes[repository].etag
                state["runs_digest"] = chunk.probes[repository].digest
                for workflow_id, created_at in chunk.newest.get(repository, {}).items():
                    state["workflows"][workflow_id] = max(state["workflows"].get(workflow_id, created_at), created_at)


def render_summary(result: ScanResult, /) -> str:
    """Describe a scan in Markdown, for the job summary."""
    usage = result.usage
    lines = [
        "## Workflow run scan",
        "",
        f"- Repositories: {len(result.repositories)}, of which {len(result.changed)} had new or changed runs",
        f"- Records appended: {sum(result.appended.values())}",
        f"- Runs still in progress: {result.pending}",
        f"- REST requests: {usage.rest_requests}, of which {usage.rest_not_modified} were answered `304 Not Modified`",
        f"- GraphQL queries: {usage.graphql_requests} costing {usage.graphql_points} points"
        + (f" ({usage.graphql_points_remaining} remaining)" if usage.graphql_points_remaining is not None else ""),
    ]
    lines += [f"- `{old}` is now `{new}`; its records were moved" for old, new in result.renamed.items()]
    if result.failed:
        lines += ["", f"**Failed:** {result.failed}"]
    if result.stopped_early:
        lines += ["", f"**Stopped early:** {result.stopped_early}. The next scan carries on from here."]
    if result.appended:
        lines += ["", "| Repository | Records appended |", "|---|---|"]
        lines += [f"| `{repository}` | {count} |" for repository, count in sorted(result.appended.items())]
    if result.warnings:
        lines += ["", "### Warnings", ""] + [f"- {warning}" for warning in result.warnings]
    return "\n".join(lines) + "\n"
