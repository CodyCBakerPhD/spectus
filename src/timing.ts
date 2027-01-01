/**
 * When runs are triggered, wait, and are in progress, laid over one hour, day, or week, to see where scheduled runs
 * pile up and which times are free to move them to.  Times are UTC, as in the `cron` of a workflow's schedule.
 *
 * What is added up is jobs, since those are what GitHub limits the number of.  A run counts for the most jobs it had in
 * progress at one moment, for as long as it waited and lasted, which makes the numbers an upper bound.
 */

import type { WorkflowRun } from "./data.js";
import { duration_of, median, workflow_key, workflow_labels } from "./stats.js";

const MINUTE_MS = 60000;
const DAY_MINUTES = 1440;
/** A wait this long or longer is shown; every run waits for some seconds, which are not what the plot is about. */
const SHORTEST_WAIT_MS = MINUTE_MS;
/** A Monday at midnight, from which hours, days, and weeks are all counted. */
const ORIGIN = Date.parse("1970-01-05T00:00:00Z");

export type Span = "hour" | "day" | "week";

/** How long each span is and how finely it is divided, in minutes. */
export const SPANS: Record<Span, { minutes: number; slot: number }> = {
    hour: { minutes: 60, slot: 1 },
    day: { minutes: DAY_MINUTES, slot: 10 },
    week: { minutes: 7 * DAY_MINUTES, slot: 60 },
};

export type Lanes = "none" | "organization" | "repository" | "workflow";

/** A workflow due at a minute of the span. */
export interface Due {
    /** In minutes from the start of the span. */
    minute: number;
    label: string;
    runs: number;
    /** How long after it was due a run is usually triggered, in seconds. */
    median_delay: number;
}

/** A workflow's runs within a slot. */
export interface SlotWorkflow {
    label: string;
    runs: number;
    /** How long they usually waited to start, in seconds. */
    median_wait: number;
}

export interface TimingSlot {
    /**
     * The jobs of the runs there were at the busiest moment within the slot, averaged over every hour, day, or week
     * shown: of those in progress on a schedule, those in progress otherwise, and those still waiting to start.  Where
     * several moments were equally busy, each counts for as long as it lasted.
     */
    scheduled: number;
    other: number;
    waiting: number;
    /** The most jobs there ever were at one moment. */
    most: number;
    /** The workflows with the most runs within the slot, the first few of them. */
    busiest: SlotWorkflow[];
    /** How many workflows there are within the slot in all. */
    workflows: number;
    /** The workflows whose schedules fall within the slot. */
    due: Due[];
}

const WORKFLOWS_LISTED = 5;

export interface TimingLane {
    label: string;
    runs: number;
    slots: TimingSlot[];
}

export interface Timing {
    span: Span;
    lanes: TimingLane[];
    /** How many lanes were left out to keep the plot readable. */
    hidden_lanes: number;
}

interface Interval {
    run: WorkflowRun;
    /** How many jobs it counts for: one, if that is not known. */
    jobs: number;
    /** When it was triggered; when its first job started, if that is not known or makes no sense. */
    triggered: number;
    start: number;
    end: number;
}

/** When each run that did anything waited and was in progress; one that took no time counts as having taken a second. */
function intervals_of(runs: WorkflowRun[]): Interval[] {
    return runs.flatMap((run) => {
        if (duration_of(run) === null || run.started_at === null || run.completed_at === null) return [];
        const start = Date.parse(run.started_at);
        const triggered = run.triggered_at === null ? start : Math.min(Date.parse(run.triggered_at), start);
        const jobs = Math.max(1, run.max_concurrent_jobs ?? 1);
        return [{ run, jobs, triggered, start, end: Math.max(Date.parse(run.completed_at), start + 1000) }];
    });
}

const STATES = ["scheduled", "other", "waiting"] as const;
type State = (typeof STATES)[number];

interface Change {
    at: number;
    jobs: number;
    from: State | null;
    to: State | null;
}

/**
 * The changes of every run's state, in order; where one ends as another begins, the two do not overlap.  Only a run
 * started by its schedule is scheduled: when it is re-run is up to whoever does.
 */
function changes_of(intervals: Interval[]): Change[] {
    return intervals
        .flatMap(({ run, jobs, triggered, start, end }): Change[] => {
            const running = run.event === "schedule" && run.run_attempt === 1 ? "scheduled" : "other";
            const waited = start - triggered >= SHORTEST_WAIT_MS;
            const started: Change = { at: start, jobs, from: waited ? "waiting" : null, to: running };
            const ended: Change = { at: end, jobs, from: running, to: null };
            return waited ? [{ at: triggered, jobs, from: null, to: "waiting" }, started, ended] : [started, ended];
        })
        .sort((a, b) => a.at - b.at || Number(a.to !== null) - Number(b.to !== null));
}

/** The name of a run's lane. */
function lane_of(run: WorkflowRun, lanes: Lanes, labels: Map<string, string>): string {
    if (lanes === "none") return "All runs";
    if (lanes === "organization") return run.repository.split("/")[0];
    if (lanes === "repository") return run.repository;
    return `${run.repository} · ${labels.get(workflow_key(run))}`;
}

function build_lane(
    label: string,
    intervals: Interval[],
    span: Span,
    occurrences: number[],
    name_of: (run: WorkflowRun) => string
): TimingLane {
    const { minutes, slot: slot_minutes } = SPANS[span];
    const slot_ms = slot_minutes * MINUTE_MS;
    const count = occurrences.length;
    const slot_at = (time: number) => Math.floor((time - ORIGIN) / slot_ms);

    // The busiest moments within each slot of the calendar: how many jobs there were, and for how long in which state
    const peaks = new Map<number, { jobs: number; time: number; by_state: Record<State, number> }>();
    const now: Record<State, number> = { scheduled: 0, other: 0, waiting: 0 };
    const changes = changes_of(intervals);
    changes.forEach(({ at, jobs, from, to }, index) => {
        if (from) now[from] -= jobs;
        if (to) now[to] += jobs;
        const total = now.scheduled + now.other + now.waiting;
        const until = changes[index + 1]?.at ?? at;
        if (total === 0 || until === at) return;
        for (let slot = slot_at(at); slot <= slot_at(until - 1); slot++) {
            let peak = peaks.get(slot);
            if (peak && total < peak.jobs) continue;
            if (!peak || total > peak.jobs) {
                peak = { jobs: total, time: 0, by_state: { scheduled: 0, other: 0, waiting: 0 } };
                peaks.set(slot, peak);
            }
            const slot_start = ORIGIN + slot * slot_ms;
            const time = Math.min(until, slot_start + slot_ms) - Math.max(at, slot_start);
            peak.time += time;
            for (const state of STATES) peak.by_state[state] += now[state] * time;
        }
    });

    const slots = occurrences.map(() => ({ scheduled: 0, other: 0, waiting: 0, most: 0 }));
    for (const [slot, peak] of peaks) {
        const target = slots[slot % count];
        for (const state of STATES) target[state] += peak.by_state[state] / peak.time / occurrences[slot % count];
        target.most = Math.max(target.most, peak.jobs);
    }

    const waits_by_workflow = occurrences.map(() => new Map<string, number[]>());
    const delays = new Map<number, Map<string, number[]>>();
    for (const { run, triggered, start, end } of intervals) {
        const name = name_of(run);
        // A run longer than the span is there throughout it, and still one run
        const last = Math.min(slot_at(end - 1), slot_at(triggered) + count - 1);
        for (let slot = slot_at(triggered); slot <= last; slot++) {
            const waits = waits_by_workflow[slot % count];
            const wait = (start - triggered) / 1000;
            const own = waits.get(name);
            if (own) own.push(wait);
            else waits.set(name, [wait]);
        }
        if (run.scheduled_for === null) continue;
        const due_at = Date.parse(run.scheduled_for);
        const minute = ((due_at - ORIGIN) / MINUTE_MS) % minutes;
        const at_minute = delays.get(minute) ?? new Map<string, number[]>();
        delays.set(minute, at_minute);
        const delay = (Date.parse(run.created_at) - due_at) / 1000;
        const own = at_minute.get(name);
        if (own) own.push(delay);
        else at_minute.set(name, [delay]);
    }
    const due = Array.from(delays)
        .sort((a, b) => a[0] - b[0])
        .flatMap(([minute, by_name]) =>
            Array.from(by_name, ([name, seconds]) => ({
                minute,
                label: name,
                runs: seconds.length,
                median_delay: median(seconds)!,
            }))
        );
    return {
        label,
        runs: intervals.length,
        slots: slots.map((slot, index) => ({
            ...slot,
            busiest: Array.from(waits_by_workflow[index])
                .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
                .slice(0, WORKFLOWS_LISTED)
                .map(([name, waits]) => ({ label: name, runs: waits.length, median_wait: median(waits)! })),
            workflows: waits_by_workflow[index].size,
            due: due.filter(({ minute }) => Math.floor(minute / slot_minutes) === index),
        })),
    };
}

/**
 * How many jobs there are at once over the course of an hour, a day, or a week, in one lane per organization,
 * repository, or workflow.  The lanes with the most runs are kept, up to `limit`, and are listed by name.
 *
 * Averages are over the time from the first of the runs to the end of the window, since a repository may have been
 * recorded for less than the whole of it, but over one whole span at least.
 */
export function run_timing(runs: WorkflowRun[], start: Date, end: Date, span: Span, lanes: Lanes, limit = 12): Timing {
    const labels = workflow_labels(runs);
    const intervals = intervals_of(runs);
    const { minutes, slot } = SPANS[span];
    const slot_ms = slot * MINUTE_MS;
    const first_run = intervals.reduce((earliest, { triggered }) => Math.min(earliest, triggered), end.getTime());
    const from = Math.min(Math.max(start.getTime(), first_run), end.getTime() - minutes * MINUTE_MS);

    // How many times the window holds each slot of the span
    const occurrences = Array.from({ length: minutes / slot }, () => 0);
    for (let index = Math.floor((from - ORIGIN) / slot_ms); index * slot_ms + ORIGIN < end.getTime(); index++) {
        occurrences[index % occurrences.length] += 1;
    }

    const by_lane = new Map<string, Interval[]>();
    for (const interval of intervals) {
        const label = lane_of(interval.run, lanes, labels);
        const list = by_lane.get(label);
        if (list) list.push(interval);
        else by_lane.set(label, [interval]);
    }
    const kept = Array.from(by_lane)
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
        .slice(0, limit)
        .sort((a, b) => a[0].localeCompare(b[0]));
    const name_of = (run: WorkflowRun) => lane_of(run, "workflow", labels);
    return {
        span,
        lanes: kept.map(([label, lane]) => build_lane(label, lane, span, occurrences, name_of)),
        hidden_lanes: by_lane.size - kept.length,
    };
}

// ── Per workflow ─────────────────────────────────────────────────────────────

/** A minute of the day as HH:MM. */
export function format_minute(minute: number): string {
    return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

export interface WorkflowTiming {
    repository: string;
    workflow: string;
    runs: number;
    /** The schedules it has now, as the `cron` of each and its timezone unless that is UTC; null if it has none. */
    schedules: string[] | null;
    /** The first time of day (UTC) they are due, in minutes, to sort by. */
    first_due: number | null;
    /** How long after it was due a scheduled run was usually triggered, in seconds. */
    median_delay: number | null;
    /** How long a run waited, from when it was triggered until its first job started, in seconds. */
    median_wait: number | null;
    longest_wait: number | null;
    /** The run that waited the longest. */
    longest_waiting: WorkflowRun | null;
    median_duration: number | null;
    /** How many jobs its runs usually have, and how many of them at once. */
    median_jobs: number | null;
    median_concurrent_jobs: number | null;
    /** How many jobs of other runs of its organization are in progress alongside one of its own, on average. */
    alongside: number;
}

/** The number of jobs in progress, added up over time up to a start or an end of one of them. */
function running_total(intervals: Interval[]): Map<number, number> {
    const totals = new Map<number, number>();
    let in_progress = 0;
    let total = 0;
    let previous = 0;
    for (const { at, jobs, from, to } of changes_of(intervals)) {
        total += in_progress * (at - previous);
        previous = at;
        if (from !== null && from !== "waiting") in_progress -= jobs;
        if (to !== null && to !== "waiting") in_progress += jobs;
        totals.set(at, total);
    }
    return totals;
}

function group_by<Item>(items: Item[], key_of: (item: Item) => string): Map<string, Item[]> {
    const groups = new Map<string, Item[]>();
    for (const item of items) {
        const key = key_of(item);
        const group = groups.get(key);
        if (group) group.push(item);
        else groups.set(key, [item]);
    }
    return groups;
}

/**
 * When each workflow is due, and how long its runs wait and take, those that usually wait the longest first.
 *
 * `context` is every run of their organizations in the same period, which the workflows share the time with whether or
 * not they are among the runs selected.
 */
export function workflow_timings(runs: WorkflowRun[], context: WorkflowRun[] = runs): WorkflowTiming[] {
    const labels = workflow_labels(runs);
    const timings: WorkflowTiming[] = [];
    const organization_of = ({ run }: Interval) => run.repository.split("/")[0];
    const contexts = group_by(intervals_of(context), organization_of);
    for (const [organization, shared] of group_by(intervals_of(runs), organization_of)) {
        const total_at = running_total(contexts.get(organization)!);
        for (const [key, intervals] of group_by(shared, ({ run }) => workflow_key(run))) {
            const scheduled = intervals.map(({ run }) => run).filter((run) => run.scheduled_for !== null);
            const due = scheduled.map((run) => new Date(run.scheduled_for!));
            // As they are in the newest run: a schedule that was changed is not due at its old times any more
            const schedules = scheduled.length
                ? scheduled.reduce((a, b) => (b.created_at > a.created_at ? b : a)).schedules
                : null;
            const current = due.filter((_, index) => String(scheduled[index].schedules) === String(schedules));
            const waits = intervals
                .filter(({ run }) => run.triggered_at !== null)
                .map(({ run, triggered, start }) => ({ run, seconds: (start - triggered) / 1000 }));
            const longest = waits.length ? waits.reduce((a, b) => (b.seconds > a.seconds ? b : a)) : null;
            // Less the run itself, which is in progress all along
            const alongside = intervals.map(
                ({ jobs, start, end }) => (total_at.get(end)! - total_at.get(start)!) / (end - start) - jobs
            );
            const known = <Value>(values: Array<Value | null>) => values.filter((value) => value !== null);
            timings.push({
                repository: intervals[0].run.repository,
                workflow: labels.get(key)!,
                runs: intervals.length,
                schedules,
                first_due: current.length
                    ? Math.min(...current.map((moment) => moment.getUTCHours() * 60 + moment.getUTCMinutes()))
                    : null,
                median_delay: median(
                    scheduled.map((run, index) => (Date.parse(run.created_at) - due[index].getTime()) / 1000)
                ),
                median_wait: median(waits.map(({ seconds }) => seconds)),
                longest_wait: longest?.seconds ?? null,
                longest_waiting: longest?.run ?? null,
                median_duration: median(intervals.map(({ run }) => run.duration_seconds!)),
                median_jobs: median(known(intervals.map(({ run }) => run.job_count))),
                median_concurrent_jobs: median(known(intervals.map(({ run }) => run.max_concurrent_jobs))),
                alongside: alongside.reduce((sum, value) => sum + value, 0) / alongside.length,
            });
        }
    }
    return timings.sort(
        (a, b) =>
            (b.median_wait ?? -1) - (a.median_wait ?? -1) ||
            a.repository.localeCompare(b.repository) ||
            a.workflow.localeCompare(b.workflow)
    );
}
