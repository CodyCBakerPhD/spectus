# Dashboard

The dashboard is a static page, built with [Vite](https://vite.dev) and drawn with [Plotly](https://plotly.com/javascript/), deployed to GitHub Pages from the `gh-pages` branch.
Its layout and test setup follow [dandi/usage-page](https://github.com/dandi/usage-page).

The page is divided into tabs, in the style of [dandi-compute-page](https://github.com/dandi-compute/dandi-compute-page), opened with `?tab=`.
A tab is a link in the header and the element with the same `data-tab` below it, both in `src/index.html`.
Only `actions` and `con/figure` are built so far; the others are shown disabled.

## The `actions` tab

It shows, for every configured repository or for one owner or repository at a time, over the last 7, 30, or 90 days or the last year:

- totals: runs, success rate, failures, workflows, repositories, and median duration;
- runs over time, stacked by outcome, per day, week, or month (or as a table);
- each workflow's latest run, with its success rate and median duration, failing workflows first;
- a grid of whether each repository (or, for one repository, each workflow) passed each day or week, in red as soon as any run failed;
- the spread of each workflow's run durations (or as a table);
- how many jobs there are at once over the course of an hour, a day, or a week, in a lane per organization, repository, or workflow, to find better times for scheduled ones (or, as a table, when each workflow is due, how late it is triggered, and how long it waits to start);
- when each scheduled workflow was last pinged to keep GitHub from turning it off, and whether that worked.

Every setting is kept in the URL, so a view can be linked to.

### Run timing

Every run of the period is laid over one hour, day, or week (UTC).
A bar is the most jobs there were at one moment within its slot, averaged over those hours, days, or weeks: of runs in progress on a schedule, in progress otherwise, or still waiting to start.
Jobs are what GitHub limits the number of.
A run counts for the most jobs it had in progress at one moment, for as long as it waited and lasted, so the numbers are an upper bound.
A wait of under a minute is not shown, and a slot whose busiest moments differ in what they consist of is split by how long each lasted.
A mark above the bars is when a workflow's `cron` is due, and hovering over a slot lists its busiest workflows and the schedules due in it.

The table lists each workflow's schedules as of its newest run.
A run is triggered late by the time from when it was due to when GitHub created it, and waits from then until its first job starts.
"Org jobs alongside" is how many jobs of other runs of the same organization are in progress during one of the workflow's own, on average, whichever repositories and events are selected.

### Keepalive

GitHub turns a scheduled workflow off once its public repository has had no activity for 60 days.
A data repository that is [set up for it](https://github.com/CodyCBakerPhD/spectus-scan/blob/main/docs/keepalive.md) pings them all once a week, which starts that time over.
The section shows the last ping of each workflow, whatever the period, for the repositories that the token of the data repository can push to, scanned or not.
A workflow is red if its last ping failed, or was more than two weeks ago, which is the case for one that the token does not reach any more.

## The `con/figure` tab

It holds the settings, in the style of those of [Neurosift](https://github.com/flatironinstitute/neurosift) v3.
The browser keeps each as it is entered, and forgets it once the field is emptied.

- **Data repository** is where the records come from, as described [below](#data).
  The field suggests what is found to hold records: what is typed, and, with a token, its owner's public repositories with "spectus" in their name.
- **GitHub** takes a personal access token, which the page sends to GitHub alone.
  So far, it is only used to show whose it is and to find their data repository, which needs no permission.
  It is meant for what the page is to do on behalf of its user, first of all to change what their data repository scans.
- **Other hosts** lists those that are yet to be supported, such as GitLab, each with a link to ask for it in an issue of [con/spectus](https://github.com/con/spectus/issues).
  One that is to be supported gets a card like that of GitHub.

The tab says how to make a token that can do that and nothing else, and links to where GitHub has most of it filled in:

- a fine-grained token that expires after 90 days;
- for the data repository only, which has to be chosen by hand;
- with **Contents: Read and write**, since the configuration is a file in it.

If an organization owns the repository, its owners may have to approve the token before it works there.

Every page on the same origin can read the token, such as all other GitHub Pages of the same owner.
That is why pull requests from forks and from Dependabot get no preview, which would be one of them.

## Data

The page reads its records from the `viewer` branch of a GitHub repository, straight from GitHub, so it shows new ones without being rebuilt (GitHub may serve a file for some five minutes after it has changed).
Which repository is up to whoever looks at the page, who says so on the [`con/figure` tab](#the-configure-tab): its `owner/name`, its address, or only its owner if it is called `conspectus-data`.
The browser remembers it from then on.
Before that, the page asks for nothing and shows nothing.
The address of the actions tab always names the repository, so that whoever it is sent to sees the same.
That tab also leads to where GitHub makes one from the template.
A link with `?source=` shows another repository without changing what is remembered.

[spectus-template](https://github.com/CodyCBakerPhD/spectus-template) is what such a repository is made from, and describes how it is set up.
[spectus-scan](https://github.com/CodyCBakerPhD/spectus-scan) writes its files and holds their schemas.
It has to be public, since the page reads it without a token.

The source can be anyone's, so the page reads only records in which every field is what it should be (`src/validation.ts`), and a content security policy keeps it from running any script but its own.

The page's time window ends at the last scan, and the line under the totals says when that was.
Each run is counted once, in its latest recorded state.

## Setup

In the repository's Settings > Pages, set the source to **Deploy from a branch**, with the branch `gh-pages` and the folder `/ (root)`.
The first deploy creates the branch.
The site is redeployed on every push to `main`.

Optional repository secrets, as for dandi/usage-page:

- `CODECOV_TOKEN`, to report coverage to [Codecov](https://codecov.io);
- `CHROMATIC_STORYBOOK_PROJECT_TOKEN` and `CHROMATIC_PLAYWRIGHT_PROJECT_TOKEN`, to publish to [Chromatic](https://www.chromatic.com); without them, the upload is skipped;
- `MAIL_USERNAME`, `MAIL_PASSWORD`, and `MAIL_TO`, for the emails about failing daily and weekly tests and npm audits: the Gmail account they are sent from, its app password, and who receives them.

## Live testing

Like the brain-bbqs HEARTH apps, the page takes `?test&...` parameters that put it into a known state, on the deployed site, in a pull request's preview, or locally:

| URL | Expected appearance |
| --- | --- |
| `?test&sample_data=true` | The whole dashboard drawn from made-up records of five repositories under `sample-lab` and `sample-org`, with one workflow failing and a line under the totals saying that none of it is real. |

Only the request for the data is replaced, so everything after it is the real page.
The parameters stay in the URL as settings change, and combine with them: `?test&sample_data=true&period=90&status=failing`.
`?test` alone changes nothing.

## Development

```bash
npm install
npm run dev
```

Open it with `?test&sample_data=true` to look at made-up records, or as it is for the real ones.

### Tests

```bash
npm test                   # unit tests (Vitest, in jsdom)
npm run test:coverage      # the same, with a coverage report
npm run test:e2e           # integration tests (Playwright, in Chromium)
npm run test:visual        # screenshot comparison of the plots against committed baselines
npm run test:chromatic     # snapshots for Chromatic, at five viewports in both themes
npm run storybook          # the Storybook stories
```

Every suite renders the page from the same made-up records, `src/sample-data.ts`, and the Playwright suites do so through the [live testing](#live-testing) link.
The unit tests cover the page's entry module (`src/main.ts`) as well as its helpers: `tests/unit/page-harness.ts` loads the page's markup into jsdom, stands in for Plotly and for the network, and drives the page through its controls.

Playwright is pinned to an exact version, since each version brings its own Chromium and the screenshot baselines depend on how that draws.
It must also support the Ubuntu version GitHub's `ubuntu-latest` runners use.
If the screenshots change after bumping it, regenerate the baselines with `npm run test:visual -- --update-snapshots`.
