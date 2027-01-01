# Workflow run scan

The `Scan workflow runs` workflow runs every hour.
It finds the GitHub Actions runs that finished since the last scan in every configured repository, and appends a summary of each to the `data` branch.
When it appended anything, it redeploys the [dashboard](../dashboard/README.md).

## Configuration: the `config` branch

The `config` branch holds a single file, `config.json`, pretty-printed with an indent of four spaces:

```json
{
    "organizations": [
        "con",
        "dandi"
    ],
    "repositories": [
        "CodyCBakerPhD/spectus"
    ],
    "include_forks": false
}
```

- `organizations`: every public repository of each of these organizations (or users) is scanned.
- `repositories`: individual repositories, each written as `owner/name` so the owner is never ambiguous.
  A repository also covered by an organization is scanned once.
- `include_forks` (optional, default `false`): whether the repositories of the organizations that are forks are scanned too.
  A fork listed under `repositories` is always scanned.

The schema is [`schemas/config.yaml`](../../schemas/config.yaml), written in [LinkML](https://linkml.io), with its JSON Schema export [`schemas/config.schema.json`](../../schemas/config.schema.json) beside it.
Beyond the schema, no organization or repository may be listed twice (GitHub names are case-insensitive).

To change the configuration, open a pull request into `config`.
The `Validate config` workflow checks it against the schema on `main`, along with its formatting, and that `config.json` is the only file on the branch.
Since the `config` branch carries no workflows of its own, that check reaches pull requests into it through `pull_request_target`, which always runs the workflow as it is on `main`.
It reads the pull request's `config.json` as data and runs nothing from it.
The current configuration is also checked every day, and whenever the schema changes.
Should two pull requests that add the same entry both be merged, that check reports the repeated entry, and scans read it as listed once.

To check a configuration locally:

```bash
python -m pip install --upgrade "pip>=25.1"  # the first version with --group
python -m pip install --group scan
python -m spectus validate-config path/to/config.json
```

## Records: the `data` branch

The `data` branch holds `data/{owner}/{repository}/{YYYYMM}.jsonl`.
Each line is a JSON object whose only key is the minute the run was created (UTC, `YYYY-MM-DDTHH:MM`), and whose value is one record:

```json
{"2026-10-17T09:00":{"id":18000000001,"repository":"con/spectus","workflow_name":"Tests","workflow_path":".github/workflows/tests.yml","run_number":42,"run_attempt":1,"event":"push","status":"completed","conclusion":"success","created_at":"2026-10-17T09:00:12Z","updated_at":"2026-10-17T09:06:40Z","schedules":null,"scheduled_for":null,"triggered_at":"2026-10-17T09:00:12Z","started_at":"2026-10-17T09:00:20Z","completed_at":"2026-10-17T09:06:38Z","duration_seconds":378,"job_count":5,"max_concurrent_jobs":3,"head_branch":"main","head_sha":"…","actor":"octocat","url":"https://github.com/con/spectus/actions/runs/18000000001"}}
```

A file holds the runs created in its month.
The schema of a record is [`schemas/workflow_run.yaml`](../../schemas/workflow_run.yaml), with its JSON Schema export [`schemas/workflow_run.schema.json`](../../schemas/workflow_run.schema.json) beside it; every record is validated against it before it is written.

Only finished runs are recorded.
Lines are only ever appended, never rewritten, and a record is never appended twice: what a file already holds decides what is new.
A run is told apart by its ID and the time it was last updated, so a run that is re-run after it was recorded is recorded again, in its new state and with a higher `run_attempt`.

When a repository is renamed or transferred, its files move to its new name, even if another repository has taken the old one.
The records in them keep the name the repository had when they were written.

`started_at` and `completed_at` are when the first job of the latest attempt started and its last job finished, and `duration_seconds` is the time between them.
`job_count` is how many jobs it ran, and `max_concurrent_jobs` the most of them that were in progress at one moment, which is what counts against GitHub's limits.
Left out of all of these are jobs that were skipped, jobs that a partial re-run carried over from an earlier attempt, and checks that other tools report on the run.
Except for `job_count`, they are taken from the run's first 100 jobs.

`triggered_at` is when the latest attempt was triggered: when the run was created, or, for a re-run, when it was re-run.
From then until `started_at`, the run was waiting to start.

`schedules` lists every schedule of a scheduled run's workflow, each as its `cron` followed by its timezone unless that is UTC.
`scheduled_for` is when a run on a schedule was due, which can be long before GitHub created it.
GitHub does not report it, so the scan works it out from the `cron` (and `timezone`) in the workflow file at the run's commit, as the last time any of its schedules was due before the run was created.
A run so late that its schedule came due again in the meantime is therefore taken for the later one.

## How a scan stays cheap

1. **Repositories.** The public repositories of each organization, and each listed repository, are looked up through GraphQL, which also follows renames.
   This is asked every time, at about one point per 100 repositories: a name can come to lead to another repository.
2. **Change detection.** The newest run of each repository is requested from the REST API, and a repository whose newest run looks as it did in the previous scan is skipped.
   The request carries the ETag of the previous scan, to which GitHub answers `304 Not Modified`, at no cost to the rate limit, when nothing changed.
   That only works with a token that stays the same: an ETag depends on the token it was given to, and every GitHub Actions job has a token of its own.
   Without a `SPECTUS_TOKEN` (see [Setup](#setup)), this step costs one request per repository.
3. **Listing.** For a repository that changed, its workflows are listed (REST, also conditional), and the newest runs of all of its workflows are paged through with GraphQL, many workflows per query, back to the newest run the previous scan saw.
   On a repository's first scan, it pages back 90 days.
4. **Details.** The finished runs not yet recorded are fetched through GraphQL in batches of 50, along with the runs that had not finished when last seen, which are looked up directly by ID.
   The workflow files of scheduled runs are read the same way, once per commit.

What a scan leaves for the next (the ETags and cached responses, what the newest run of each repository looked like, the newest run seen of each workflow, and the unfinished runs) is kept with `actions/cache`.
The cache is saved only once the records it describes are pushed.
Losing it costs API calls, not data: the scan looks back again, and appends nothing the `data` branch already has.
Likewise, a repository without records is scanned from the start, so the `data` branch can be deleted to have it built again.

## When a scan cannot finish

A scan stops after 40 minutes, or when the rate limit runs out.
Records are appended as they are fetched, so what it got is kept.
Repositories are scanned in chunks of 25, least recently checked first, so the next scan starts with those this one did not get to.

What GitHub fails to answer, or refuses, is asked about in smaller and smaller batches, until what fails is a single workflow or run.
That one is reported as a warning and tried again by later scans for up to 35 days, and everything else goes on.
A run is also held back, for up to a day, if GitHub does not answer about its workflow file or when it was re-run, since a record is never corrected.
Only a rejected token, or GitHub being down altogether, fails the scan.

Each run writes a summary of what it found and what it spent: REST requests and how many were `304`, and GraphQL points.

## Running it by hand

From the Actions tab, `Scan workflow runs` can be run with:

- **force**: list the last 30 days of runs of every repository, even those whose newest run looks unchanged.
  This picks up re-runs of older runs, which the change detection does not see; GitHub allows a run to be re-run for 30 days.
  A scan does this by itself once a day.
- **backfill-days**: how far back to look on the first scan of a repository.

Locally, with a token that can read the repositories:

```bash
python -m pip install --upgrade "pip>=25.1"
python -m pip install --group scan
git fetch origin config data
git show origin/config:config.json > config.json
git worktree add data-branch data
GITHUB_TOKEN=... python -m spectus scan --config config.json --data-dir data-branch --cache-dir .spectus-cache
```

## Setup

1. Create the `config` branch with only `config.json` on it, if it does not exist yet.
2. Optionally, add a repository secret named `SPECTUS_TOKEN` holding a personal access token.
   The workflow's own token works for public repositories, but it is allowed only 1,000 REST requests and 1,000 GraphQL points an hour; a personal access token gets 5,000 of each, and only with one do unchanged repositories cost nothing.
   A fine-grained token with read-only access to public repositories is enough.
3. Run `Scan workflow runs` once by hand.
   The first scan creates the `data` branch.

## Development

```bash
python -m pip install --upgrade "pip>=25.1"
python -m pip install --group test
python -m pytest
```

The tests run the scan against an in-memory GitHub (`tests/python/fake_github.py`) that answers the REST and GraphQL requests a scan makes, ETags and failures included.

After changing a LinkML schema, regenerate its JSON Schema export:

```bash
python -m pip install --group schemas
python scripts/generate_json_schemas.py
```

CI fails if an export does not match its schema.
