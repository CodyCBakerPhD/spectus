/**
 * Checking what the page reads.  `?source=` can name anyone's repository, so nothing in it is taken to be what it is
 * meant to be: a record is rebuilt from the fields there should be, each of the kind it should be, or not read at all.
 */

import type { KeepaliveRecord, Manifest, ScheduledWorkflow, WorkflowRun } from "./data.js";

const DAY_MS = 86400000;
/** Before GitHub Actions: no scan is older, and the page draws every day of a period up to the last one. */
const EARLIEST_SCAN = Date.parse("2018-01-01T00:00:00Z");
/** Longer than a run can take, from being created through a re-run up to 30 days later that lasts 35 days at most. */
const LONGEST_RUN_MS = 100 * DAY_MS;

const REPOSITORY = /^[A-Za-z0-9_][A-Za-z0-9_-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const MONTH = /^\d{6}$/;
/** Far more than an owner's file for a month will ever be in; each is a request. */
const MOST_PARTS = 100;
const FILE = /^[A-Za-z0-9_][A-Za-z0-9_-]*\/\d{6}$/;

type Check = (value: unknown) => boolean;

const is_text: Check = (value) => typeof value === "string";
const is_boolean: Check = (value) => typeof value === "boolean";
const is_count: Check = (value) => Number.isSafeInteger(value) && (value as number) >= 0;
const is_repository: Check = (value) => typeof value === "string" && REPOSITORY.test(value);
const is_time: Check = (value) =>
    typeof value === "string" && TIMESTAMP.test(value) && !Number.isNaN(Date.parse(value));
const is_list_of =
    (check: Check): Check =>
    (value) =>
        Array.isArray(value) && value.every(check);
const or_null =
    (check: Check): Check =>
    (value) =>
        value === null || check(value);

const RUN_FIELDS: Record<keyof WorkflowRun, Check> = {
    id: is_count,
    repository: is_repository,
    workflow_name: is_text,
    workflow_path: or_null(is_text),
    run_number: is_count,
    run_attempt: is_count,
    event: is_text,
    status: is_text,
    conclusion: or_null(is_text),
    created_at: is_time,
    updated_at: is_time,
    schedules: or_null(is_list_of(is_text)),
    scheduled_for: or_null(is_time),
    triggered_at: or_null(is_time),
    started_at: or_null(is_time),
    completed_at: or_null(is_time),
    duration_seconds: or_null(is_count),
    job_count: or_null(is_count),
    max_concurrent_jobs: or_null(is_count),
    head_branch: or_null(is_text),
    head_sha: is_text,
    actor: or_null(is_text),
    url: is_text,
};

const SCHEDULED_WORKFLOW_FIELDS: Record<keyof ScheduledWorkflow, Check> = {
    name: is_text,
    path: is_text,
    schedules: is_list_of(is_text),
    pinged_at: or_null(is_time),
    was_disabled: is_boolean,
    error: or_null(is_text),
};

const KEEPALIVE_FIELDS: Record<keyof KeepaliveRecord, Check> = {
    repository: is_repository,
    checked_at: is_time,
    workflows: Array.isArray,
};

function is_object(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An object with only the fields there should be, or null if one of them is not what it should be. */
function read_fields<Kind>(value: unknown, fields: Record<keyof Kind & string, Check>): Kind | null {
    if (!is_object(value)) return null;
    const read: Record<string, unknown> = {};
    for (const [field, check] of Object.entries<Check>(fields)) {
        // One that is not there is as good as unknown: a field may be newer than the record
        const content = Object.hasOwn(value, field) ? value[field] : null;
        if (!check(content)) return null;
        read[field] = content;
    }
    return read as Kind;
}

/** A record of a run with only the fields there should be, or null if one of them is not what it should be. */
export function read_run(value: unknown): WorkflowRun | null {
    const checked = read_fields<WorkflowRun>(value, RUN_FIELDS);
    if (!checked) return null;
    const created = Date.parse(checked.created_at);
    // Not when it was last updated: that can be long after, and nothing is drawn from it
    const times = [checked.triggered_at, checked.started_at, checked.completed_at];
    const is_plausible = times.every((time) => time === null || Math.abs(Date.parse(time) - created) <= LONGEST_RUN_MS);
    return is_plausible ? checked : null;
}

/** A record of schedules that were kept alive, read in the same way. */
export function read_keepalive(value: unknown): KeepaliveRecord | null {
    const record = read_fields<KeepaliveRecord>(value, KEEPALIVE_FIELDS);
    if (!record) return null;
    const workflows = record.workflows.map((each) => read_fields<ScheduledWorkflow>(each, SCHEDULED_WORKFLOW_FIELDS));
    return workflows.every((workflow) => workflow !== null) ? { ...record, workflows } : null;
}

/** A manifest with only what there should be in it, or null if that is not what it should be. */
export function read_manifest(value: unknown, now: Date): Manifest | null {
    if (!is_object(value)) return null;
    const { format, generated_at, repositories } = value;
    const parts = value.parts ?? {};
    const keepalive_at = value.keepalive_at ?? null;
    if (!or_null(is_time)(keepalive_at)) return null;
    if (!is_count(format) || !is_time(generated_at) || !is_object(repositories) || !is_object(parts)) return null;
    const scanned = Date.parse(generated_at as string);
    if (scanned < EARLIEST_SCAN || scanned > now.getTime() + DAY_MS) return null;
    const is_month: Check = (month) => typeof month === "string" && MONTH.test(month);
    const has_months = ([name, months]: [string, unknown]) => is_repository(name) && is_list_of(is_month)(months);
    const has_parts = ([file, count]: [string, unknown]) =>
        FILE.test(file) && is_count(count) && (count as number) <= MOST_PARTS;
    if (!Object.entries(repositories).every(has_months) || !Object.entries(parts).every(has_parts)) return null;
    return { format, generated_at, repositories, parts, keepalive_at } as Manifest;
}
