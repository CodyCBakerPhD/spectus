import { describe, expect, it } from "vitest";
import type { WorkflowRun } from "../../src/data.js";
import { format_minute, run_timing, workflow_timings } from "../../src/timing.js";

let next_id = 1;

/** A run that is triggered, starts, and completes at the given times; on a schedule if it was due at some time. */
function run(triggered: string, started: string, completed: string, fields: Partial<WorkflowRun> = {}): WorkflowRun {
    const id = next_id++;
    return {
        id,
        repository: "con/spectus",
        workflow_name: "Tests",
        workflow_path: ".github/workflows/tests.yml",
        run_number: id,
        run_attempt: 1,
        event: fields.scheduled_for ? "schedule" : "push",
        status: "completed",
        conclusion: "success",
        created_at: triggered,
        updated_at: completed,
        schedules: fields.scheduled_for ? ["0 0 * * *"] : null,
        scheduled_for: null,
        triggered_at: triggered,
        started_at: started,
        completed_at: completed,
        duration_seconds: (Date.parse(completed) - Date.parse(started)) / 1000,
        job_count: 1,
        max_concurrent_jobs: 1,
        head_branch: "main",
        head_sha: "0".repeat(40),
        actor: "octocat",
        url: `https://github.com/con/spectus/actions/runs/${id}`,
        ...fields,
    };
}

const START = new Date("2026-10-12T00:00:00Z");
const END = new Date("2026-10-14T00:00:00Z");

describe("run_timing", () => {
    it("averages the busiest moment of each slot over the days", () => {
        // Two at once on the first day, one after the other on the second
        const runs = [
            run("2026-10-12T03:00:00Z", "2026-10-12T03:00:00Z", "2026-10-12T03:05:00Z"),
            run("2026-10-12T03:02:00Z", "2026-10-12T03:02:00Z", "2026-10-12T03:12:00Z"),
            run("2026-10-13T03:00:00Z", "2026-10-13T03:00:00Z", "2026-10-13T03:04:00Z"),
            run("2026-10-13T03:04:00Z", "2026-10-13T03:04:00Z", "2026-10-13T03:08:00Z"),
        ];
        const { lanes } = run_timing(runs, START, END, "day", "organization");
        expect(lanes.map((lane) => [lane.label, lane.runs, lane.slots.length])).toEqual([["con", 4, 144]]);
        expect(lanes[0].slots[18]).toMatchObject({ scheduled: 0, other: 1.5, waiting: 0, most: 2 });
        expect(lanes[0].slots[19]).toMatchObject({ other: 0.5, most: 1 });
        expect(lanes[0].slots[20]).toMatchObject({ other: 0, most: 0, busiest: [], workflows: 0 });
        expect(lanes[0].slots[18]).toMatchObject({
            busiest: [{ label: "con/spectus · Tests", runs: 4, median_wait: 0 }],
            workflows: 1,
        });
    });

    it("tells runs in progress on a schedule, in progress otherwise, and waiting apart", () => {
        const runs = [
            run("2026-10-12T00:00:00Z", "2026-10-12T00:01:00Z", "2026-10-12T00:09:00Z", {
                scheduled_for: "2026-10-12T00:00:00Z",
            }),
            run("2026-10-12T00:00:00Z", "2026-10-12T00:01:00Z", "2026-10-12T00:09:00Z"),
            run("2026-10-12T00:02:00Z", "2026-10-12T00:25:00Z", "2026-10-12T00:26:00Z"),
        ];
        const [lane] = run_timing(runs, START, new Date("2026-10-13T00:00:00Z"), "day", "none").lanes;
        expect(lane.label).toBe("All runs");
        // The third is triggered once the other two have started, and is there until they end
        expect(lane.slots[0]).toMatchObject({ scheduled: 1, other: 1, waiting: 1, most: 3 });
        expect(lane.slots[1]).toMatchObject({ scheduled: 0, other: 0, waiting: 1, most: 1 });
        // Waiting for five minutes, then in progress for one
        expect(lane.slots[2].waiting).toBeCloseTo(5 / 6);
        expect(lane.slots[2].other).toBeCloseTo(1 / 6);
    });

    it("shows a wait for as much of the busiest time as it took, and none of under a minute", () => {
        const end = new Date("2026-10-13T00:00:00Z");
        const state = (wait_seconds: number) => {
            const start = new Date(START.getTime() + wait_seconds * 1000).toISOString();
            const only = run(START.toISOString(), start, "2026-10-12T00:10:00Z");
            return run_timing([only], START, end, "day", "none").lanes[0].slots[0];
        };
        expect(state(450)).toMatchObject({ waiting: 0.75, other: 0.25, most: 1 });
        expect(state(59)).toMatchObject({ waiting: 0, other: 1, most: 1 });
        // Short as it is, a wait across two slots would be all there is in the first of them
        const late = run("2026-10-12T00:09:50Z", "2026-10-12T00:10:10Z", "2026-10-12T00:12:00Z");
        expect(run_timing([late], START, end, "day", "none").lanes[0].slots[0].waiting).toBe(0);
    });

    it("does not call a run that was re-run by hand scheduled", () => {
        const rerun = run("2026-10-12T09:00:00Z", "2026-10-12T09:00:00Z", "2026-10-12T09:05:00Z", {
            run_attempt: 2,
            created_at: "2026-10-12T00:02:00Z",
            scheduled_for: "2026-10-12T00:00:00Z",
        });
        const { slots } = run_timing([rerun], START, new Date("2026-10-13T00:00:00Z"), "day", "none").lanes[0];
        expect(slots[54]).toMatchObject({ scheduled: 0, other: 1 });
        // Its schedule was due all the same, and its first attempt triggered two minutes later
        expect(slots[0].due).toEqual([{ minute: 0, label: "con/spectus · Tests", runs: 1, median_delay: 120 }]);
    });

    it("lists the busiest workflows of a slot, and counts the rest", () => {
        const runs = Array.from({ length: 7 }, (_, index) =>
            run("2026-10-12T00:00:00Z", "2026-10-12T00:00:00Z", "2026-10-12T00:05:00Z", { repository: `con/${index}` })
        );
        const [slot] = run_timing(runs, START, END, "day", "none").lanes[0].slots;
        expect([slot.busiest.length, slot.workflows]).toEqual([5, 7]);
    });

    it("counts a run for the most jobs it had at once, and for one if that is not known", () => {
        const matrix = run("2026-10-12T00:00:00Z", "2026-10-12T00:10:00Z", "2026-10-12T00:20:00Z", {
            job_count: 12,
            max_concurrent_jobs: 8,
        });
        const unknown = run("2026-10-12T00:10:00Z", "2026-10-12T00:10:00Z", "2026-10-12T00:15:00Z", {
            job_count: null,
            max_concurrent_jobs: null,
        });
        const [lane] = run_timing([matrix, unknown], START, new Date("2026-10-13T00:00:00Z"), "day", "none").lanes;
        expect(lane.runs).toBe(2);
        expect(lane.slots[0]).toMatchObject({ other: 0, waiting: 8, most: 8 });
        expect(lane.slots[1]).toMatchObject({ other: 9, waiting: 0, most: 9 });
    });

    it("marks when workflows are due, and how late they usually are", () => {
        const nightly = (day: string, minutes: string) =>
            run(`${day}T03:${minutes}:00Z`, `${day}T03:${minutes}:30Z`, `${day}T03:59:00Z`, {
                scheduled_for: `${day}T03:05:00Z`,
            });
        const runs = [nightly("2026-10-12", "10"), nightly("2026-10-13", "25")];
        const due = { label: "con/spectus · Tests", runs: 2, median_delay: 750 };
        const slots = (span: "hour" | "day" | "week") =>
            run_timing(runs, START, END, span, "organization").lanes[0].slots.map((slot) => slot.due);
        expect(slots("day")[18]).toEqual([{ ...due, minute: 185 }]);
        expect(slots("day").flat()).toHaveLength(1);
        expect(slots("hour")[5]).toEqual([{ ...due, minute: 5 }]);
        // A Monday and a Tuesday
        expect(
            slots("week")
                .flat()
                .map(({ minute, runs }) => [minute, runs])
        ).toEqual([
            [185, 1],
            [1440 + 185, 1],
        ]);
    });

    it("averages over the time there are runs for, and over one whole span at least", () => {
        const late = [run("2026-10-13T12:00:00Z", "2026-10-13T12:00:00Z", "2026-10-13T12:05:00Z")];
        const year = new Date("2025-10-14T00:00:00Z");
        expect(run_timing(late, year, END, "day", "none").lanes[0].slots[72].other).toBe(1);
        expect(run_timing(late, year, END, "hour", "none").lanes[0].slots[0].other).toBeCloseTo(1 / 12);
    });

    it("counts a run that outlasts the span throughout it, and as one run", () => {
        const long = [run("2026-10-12T00:00:00Z", "2026-10-12T00:00:00Z", "2026-10-12T02:30:00Z")];
        const [lane] = run_timing(long, START, new Date("2026-10-12T03:00:00Z"), "hour", "none").lanes;
        expect(lane.slots[0].other).toBeCloseTo(1);
        expect(lane.slots[45].other).toBeCloseTo(2 / 3);
        expect(lane.slots[0].busiest).toEqual([{ label: "con/spectus · Tests", runs: 1, median_wait: 0 }]);
    });

    it("lanes by organization, repository, or workflow, keeping the busiest and listing them by name", () => {
        const at = (repository: string, workflow_name = "Tests") =>
            run("2026-10-12T00:00:00Z", "2026-10-12T00:00:00Z", "2026-10-12T00:05:00Z", {
                repository,
                workflow_name,
                workflow_path: `.github/workflows/${workflow_name}.yml`,
            });
        const runs = [at("b/one"), at("b/two"), at("b/two", "Lint"), at("a/one"), at("a/one"), at("c/one")];
        const labels = (lanes: "organization" | "repository" | "workflow", limit?: number) =>
            run_timing(runs, START, END, "day", lanes, limit).lanes.map((lane) => lane.label);
        expect(labels("organization")).toEqual(["a", "b", "c"]);
        expect(labels("repository")).toEqual(["a/one", "b/one", "b/two", "c/one"]);
        expect(labels("workflow")).toEqual([
            "a/one · Tests",
            "b/one · Tests",
            "b/two · Lint",
            "b/two · Tests",
            "c/one · Tests",
        ]);
        expect(labels("organization", 2)).toEqual(["a", "b"]);
        expect(run_timing(runs, START, END, "day", "organization", 2).hidden_lanes).toBe(1);
    });

    it("leaves out runs that were skipped or are not timed", () => {
        const times = ["2026-10-12T00:00:00Z", "2026-10-12T00:00:00Z", "2026-10-12T00:00:00Z"] as const;
        const runs = [
            run(...times, { conclusion: "skipped" }),
            run(...times, { started_at: null, duration_seconds: null }),
        ];
        expect(run_timing(runs, START, END, "day", "none").lanes).toEqual([]);
        // One that took no time is still there
        expect(run_timing([run(...times)], START, END, "day", "none").lanes[0].slots[0].most).toBe(1);
    });
});

describe("format_minute", () => {
    it("writes minutes of the day as times", () => {
        expect([0, 65, 1439].map(format_minute)).toEqual(["00:00", "01:05", "23:59"]);
    });
});

describe("workflow_timings", () => {
    it("says when each workflow is due, and how long it waits and takes, the longest waiting first", () => {
        const nightly = (day: string, wait: number) =>
            run(
                `${day}T00:10:00Z`,
                new Date(Date.parse(`${day}T00:10:00Z`) + wait * 1000).toISOString(),
                `${day}T01:00:00Z`,
                { workflow_name: "Nightly", workflow_path: "nightly.yml", scheduled_for: `${day}T00:00:00Z` }
            );
        const runs = [
            nightly("2026-10-12", 60),
            nightly("2026-10-13", 600),
            run("2026-10-12T12:00:00Z", "2026-10-12T12:00:05Z", "2026-10-12T12:01:05Z"),
        ];
        const [first, second] = workflow_timings(runs);
        expect(first).toMatchObject({
            repository: "con/spectus",
            workflow: "Nightly",
            runs: 2,
            schedules: ["0 0 * * *"],
            first_due: 0,
            median_delay: 600,
            median_wait: 330,
            longest_wait: 600,
            alongside: 0,
        });
        expect(first.longest_waiting!.id).toBe(runs[1].id);
        expect(second).toMatchObject({
            workflow: "Tests",
            schedules: null,
            first_due: null,
            median_delay: null,
            median_wait: 5,
            median_duration: 60,
        });
    });

    it("goes by the schedules of the newest run, once they were changed", () => {
        const nightly = (day: string, hour: string) =>
            run(`${day}T${hour}:05:00Z`, `${day}T${hour}:05:10Z`, `${day}T${hour}:10:00Z`, {
                schedules: [`0 ${Number(hour)} * * *`],
                scheduled_for: `${day}T${hour}:00:00Z`,
            });
        const runs = [nightly("2026-10-10", "00"), nightly("2026-10-13", "03"), nightly("2026-10-11", "00")];
        expect(workflow_timings(runs)[0]).toMatchObject({ schedules: ["0 3 * * *"], first_due: 180, runs: 3 });
    });

    it("counts runs of the organization that are not among those selected", () => {
        const times = ["2026-10-12T00:00:00Z", "2026-10-12T00:00:00Z", "2026-10-12T00:05:00Z"] as const;
        const selected = run(...times, { repository: "con/a" });
        const context = [selected, run(...times, { repository: "con/b" }), run(...times, { repository: "dandi/c" })];
        expect(workflow_timings([selected])[0].alongside).toBe(0);
        const timings = workflow_timings([selected], context);
        expect(timings.map((row) => [row.repository, row.alongside])).toEqual([["con/a", 1]]);
    });

    it("waits from when a run was re-run, or not at all if that is not known", () => {
        const fields = { created_at: "2026-10-01T00:00:00Z", run_attempt: 2 };
        const times = ["2026-10-12T00:00:00Z", "2026-10-12T00:00:30Z", "2026-10-12T00:05:00Z"] as const;
        expect(workflow_timings([run(...times, fields)])[0].median_wait).toBe(30);
        expect(workflow_timings([run(...times, { ...fields, triggered_at: null })])[0]).toMatchObject({
            median_wait: null,
            longest_wait: null,
            longest_waiting: null,
        });
    });

    it("says how many jobs its runs have, where that is known", () => {
        const times = ["2026-10-12T00:00:00Z", "2026-10-12T00:00:00Z", "2026-10-12T00:05:00Z"] as const;
        const with_jobs = (job_count: number | null, max_concurrent_jobs: number | null) =>
            run(...times, { job_count, max_concurrent_jobs });
        expect(workflow_timings([with_jobs(12, 8), with_jobs(4, 2), with_jobs(null, null)])[0]).toMatchObject({
            median_jobs: 8,
            median_concurrent_jobs: 5,
        });
        expect(workflow_timings([with_jobs(null, null)])[0].median_jobs).toBeNull();
    });

    it("averages how many jobs of the same organization are in progress alongside", () => {
        const at = (repository: string, from: string, to: string) =>
            run(`2026-10-12T${from}:00Z`, `2026-10-12T${from}:00Z`, `2026-10-12T${to}:00Z`, {
                repository,
                max_concurrent_jobs: repository === "con/c" ? 4 : 1,
            });
        const timings = workflow_timings([
            at("con/a", "00:00", "00:10"),
            at("con/b", "00:05", "00:15"),
            at("con/c", "00:00", "00:20"),
            at("dandi/d", "00:00", "00:20"),
        ]);
        expect(Object.fromEntries(timings.map((row) => [row.repository, row.alongside]))).toEqual({
            "con/a": 4.5,
            "con/b": 4.5,
            "con/c": 1,
            "dandi/d": 0,
        });
    });
});
