/**
 * Made-up records for `?test&sample_data=true` (see test-injection.ts), standing in for what the page would fetch.
 *
 * The page loads this module only when asked to, and answers its own requests from it, so sample runs go through the
 * same parsing, statistics, and drawing as real ones.  Every test suite and story renders from the same records.
 *
 * They are recognizably fake, since the deployed site can show them: owners and people are named as samples, and runs
 * link to an address that never resolves (`.invalid`), which the page shows as plain text.  They are generated from a
 * fixed seed, so they are the same on every load.
 */

import { FORMAT, type KeepaliveRecord, type Manifest, type WorkflowRun } from "./data.js";

/** When the sample data claims to have been scanned, which is where the page's time window ends. */
export const GENERATED_AT = "2026-10-17T12:00:00Z";

const DAY_MS = 86400000;
const DAYS = 100;

// A small, seeded pseudo-random generator (mulberry32), so every load sees the same runs.
function random_generator(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

interface SampleWorkflow {
    repository: string;
    name: string;
    path: string;
    per_day: number;
    events: string[];
    failure: number;
    minutes: number;
    /** How many jobs each run has, and how many of them at once; one unless said otherwise. */
    jobs?: [count: number, at_once: number];
    failing_since?: number;
    /** When its scheduled runs start, in minutes of the day (UTC). */
    cron?: number[];
}

/**
 * The workflows of the sample repositories: how many runs each has a day, how they are triggered, how often they fail,
 * and how long they take.  `failing_since` makes a workflow fail on every run from that many days before the end.
 * Several schedules share midnight, for the timing plot to show what there is to spread out.
 */
const WORKFLOWS: SampleWorkflow[] = [
    {
        repository: "sample-lab/pipeline",
        name: "Tests",
        path: "tests.yml",
        per_day: 3,
        events: ["push", "pull_request"],
        failure: 0.08,
        minutes: 6,
        jobs: [7, 6],
    },
    {
        repository: "sample-lab/pipeline",
        name: "Collect",
        path: "collect.yml",
        per_day: 2,
        events: ["schedule"],
        cron: [0, 1080],
        failure: 0.02,
        minutes: 3,
    },
    {
        repository: "sample-lab/pipeline",
        name: "Weekly cleanup",
        path: "weekly-cleanup.yml",
        per_day: 1 / 7,
        events: ["schedule"],
        cron: [0],
        failure: 0,
        minutes: 1,
    },
    {
        repository: "sample-lab/dashboard",
        name: "Update",
        path: "update.yml",
        per_day: 1,
        events: ["schedule"],
        cron: [0],
        failure: 0.05,
        minutes: 25,
    },
    {
        repository: "sample-org/command-line",
        name: "Tests",
        path: "test.yml",
        per_day: 2,
        events: ["push", "pull_request", "schedule"],
        cron: [0],
        failure: 0.2,
        minutes: 18,
        jobs: [12, 9],
    },
    {
        repository: "sample-org/command-line",
        name: "Lint",
        path: "lint.yml",
        per_day: 1.5,
        events: ["push", "pull_request"],
        failure: 0.05,
        minutes: 1,
    },
    {
        repository: "sample-org/api-server",
        name: "CI",
        path: "ci.yml",
        per_day: 2,
        events: ["push", "pull_request"],
        failure: 0.1,
        minutes: 12,
        jobs: [4, 2],
    },
    {
        repository: "sample-org/api-server",
        name: "Nightly",
        path: "nightly.yml",
        per_day: 1,
        events: ["schedule"],
        cron: [0],
        failure: 0.1,
        minutes: 40,
        jobs: [5, 5],
        failing_since: 5,
    },
    {
        repository: "sample-org/schema",
        name: "Tests",
        path: "tests.yml",
        per_day: 0.5,
        events: ["push", "pull_request"],
        failure: 0.1,
        minutes: 4,
    },
];

const OTHER_CONCLUSIONS = ["cancelled", "cancelled", "skipped", "timed_out", "action_required", "startup_failure"];

function iso(milliseconds: number): string {
    return new Date(milliseconds).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The most GitHub is late in starting a scheduled run here. */
const LATEST_START_MS = 15 * 60000;

/** How long after the time of day of `moment` a minute of the day next comes around, in milliseconds. */
function scheduled_offset(moment: number, minute: number): number {
    return (minute * 60000 - (moment % DAY_MS) + DAY_MS) % DAY_MS;
}

function generate_runs(): WorkflowRun[] {
    const random = random_generator(20261017);
    const end = Date.parse(GENERATED_AT);
    const runs: WorkflowRun[] = [];
    let id = 18000000000;
    for (const workflow of WORKFLOWS) {
        let run_number = 1;
        for (let day = DAYS; day >= 1; day--) {
            const expected = workflow.per_day;
            const count = Math.floor(expected) + (random() < expected - Math.floor(expected) ? 1 : 0);
            for (let index = 0; index < count; index++) {
                const moment = random();
                const event = workflow.events[Math.floor(random() * workflow.events.length)];
                const cron = event === "schedule" ? workflow.cron?.[index % workflow.cron.length] : undefined;
                const created =
                    end -
                    day * DAY_MS +
                    (cron === undefined
                        ? Math.floor(moment * DAY_MS * 0.9)
                        : scheduled_offset(end, cron) + Math.floor(moment * LATEST_START_MS));
                const failing = workflow.failing_since !== undefined && day <= workflow.failing_since;
                const roll = random();
                let conclusion = "success";
                if (failing || roll < workflow.failure) conclusion = "failure";
                else if (roll > 0.96) conclusion = OTHER_CONCLUSIONS[Math.floor(random() * OTHER_CONCLUSIONS.length)];
                // Those that all ask for a runner at midnight wait for one the longest
                const queued = Math.floor(random() * 40) * (cron === 0 ? 30000 : 1000);
                const seconds = Math.max(5, Math.round(workflow.minutes * 60 * (0.6 + random() * 0.8)));
                const timed = conclusion !== "startup_failure" && conclusion !== "skipped";
                const started = created + queued;
                const completed = started + (timed ? seconds * 1000 : 0);
                id += 1 + Math.floor(random() * 1000);
                runs.push({
                    id,
                    repository: workflow.repository,
                    workflow_name: workflow.name,
                    workflow_path: `.github/workflows/${workflow.path}`,
                    run_number: run_number++,
                    run_attempt: 1,
                    event,
                    status: "completed",
                    conclusion,
                    created_at: iso(created),
                    updated_at: iso(completed + 2000),
                    schedules:
                        cron === undefined
                            ? null
                            : workflow.cron!.map((minute) => `${minute % 60} ${Math.floor(minute / 60)} * * *`),
                    scheduled_for: cron === undefined ? null : iso(end - day * DAY_MS + scheduled_offset(end, cron)),
                    triggered_at: iso(created),
                    started_at: timed ? iso(started) : null,
                    completed_at: timed ? iso(completed) : null,
                    duration_seconds: timed ? seconds : null,
                    job_count: timed ? (workflow.jobs?.[0] ?? 1) : 0,
                    max_concurrent_jobs: timed ? (workflow.jobs?.[1] ?? 1) : 0,
                    head_branch: event === "pull_request" ? `feature-${run_number % 7}` : "main",
                    head_sha: id.toString(16).padStart(40, "0").slice(-40),
                    actor: event === "schedule" ? null : `sample-user-${(run_number % 3) + 1}`,
                    url: `https://github.invalid/${workflow.repository}/actions/runs/${id}`,
                });
            }
        }
    }
    // Every workflow's latest run passed, except for the one failing on purpose, so that it alone heads the status table
    for (const workflow of WORKFLOWS.filter((workflow) => workflow.failing_since === undefined)) {
        const latest = runs
            .filter((run) => run.repository === workflow.repository && run.workflow_name === workflow.name)
            .reduce((newest, run) => (run.created_at > newest.created_at ? run : newest));
        latest.conclusion = "success";
    }
    return runs.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
}

const RUNS = generate_runs();

// A failed run that was re-run and passed: recorded twice, the later record superseding the earlier.
const RERUN = RUNS.find((run) => run.repository === "sample-lab/pipeline" && run.created_at >= "2026-10-10")!;
export const RERUN_ID = RERUN.id;
const RERUN_RECORDS: WorkflowRun[] = [
    { ...RERUN, conclusion: "failure" },
    { ...RERUN, conclusion: "success", run_attempt: 2, updated_at: iso(Date.parse(RERUN.updated_at) + 3600000) },
];

function minute_key(run: WorkflowRun): string {
    return run.created_at.slice(0, 16);
}

const RECORDS = [...RUNS.filter((run) => run.id !== RERUN_ID), ...RERUN_RECORDS];

function month_of(run: WorkflowRun): string {
    return run.created_at.slice(0, 4) + run.created_at.slice(5, 7);
}

function build_files(): Record<string, string> {
    const files: Record<string, string> = {};
    for (const run of RECORDS) {
        const path = `${run.repository.split("/")[0]}/${month_of(run)}.jsonl`;
        files[path] = (files[path] ?? "") + JSON.stringify({ [minute_key(run)]: run }) + "\n";
    }
    return files;
}

/** The text of each data file, by its path. */
export const DATA_FILES = build_files();

const PINGED_AT = iso(Date.parse(GENERATED_AT) - 3 * DAY_MS);

/** The schedules above, kept alive three days before; one was off by then, and another is out of reach. */
const KEEPALIVE: KeepaliveRecord[] = [
    ...[...new Set(WORKFLOWS.map(({ repository }) => repository))].map((repository) => ({
        repository,
        checked_at: PINGED_AT,
        workflows: WORKFLOWS.filter((workflow) => workflow.repository === repository && workflow.cron).map(
            ({ name, path, cron, per_day }) => ({
                name,
                path: `.github/workflows/${path}`,
                schedules: cron!.map((minute) => `${minute % 60} ${Math.floor(minute / 60)} * * *`),
                pinged_at: PINGED_AT,
                was_disabled: per_day < 1,
                error: null,
            })
        ),
    })),
    {
        repository: "sample-org/archive",
        checked_at: PINGED_AT,
        workflows: [
            {
                name: "Monthly check",
                path: ".github/workflows/check.yml",
                schedules: ["30 6 1 * *", "0 9 * * 1 America/New_York"],
                pinged_at: iso(Date.parse(PINGED_AT) - 28 * DAY_MS),
                was_disabled: false,
                error: "Resource not accessible by personal access token (403)",
            },
        ],
    },
].filter(({ workflows }) => workflows.length);

/** The text of the file about that. */
export const KEEPALIVE_FILE = KEEPALIVE.map(
    (record) => JSON.stringify({ [record.checked_at.slice(0, 16)]: record }) + "\n"
).join("");

/** The manifest a scan would publish for these files. */
export const MANIFEST: Manifest = {
    generated_at: GENERATED_AT,
    format: FORMAT,
    parts: {},
    keepalive_at: PINGED_AT,
    repositories: Object.fromEntries(
        [...new Set(RECORDS.map((run) => run.repository))]
            .sort()
            .map((repository) => [
                repository,
                [...new Set(RECORDS.filter((run) => run.repository === repository).map(month_of))].sort(),
            ])
    ),
};

/** Answers a request for a file of the `viewer` branch the way GitHub would, from the sample records. */
export function sample_response(path: string): Response {
    if (path === "manifest.json") return new Response(JSON.stringify(MANIFEST));
    if (path === "keepalive.jsonl") return new Response(KEEPALIVE_FILE);
    return path in DATA_FILES ? new Response(DATA_FILES[path]) : new Response("", { status: 404 });
}
