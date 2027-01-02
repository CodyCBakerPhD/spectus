import { describe, expect, it } from "vitest";
import { DATA_FILES, KEEPALIVE_FILE, MANIFEST } from "../../src/sample-data.js";
import { read_keepalive, read_manifest, read_run } from "../../src/validation.js";

const RUN = Object.values(JSON.parse(DATA_FILES["sample-org/202610.jsonl"].split("\n")[0]))[0] as Record<
    string,
    unknown
>;
const NOW = new Date("2026-10-17T12:30:00Z");

describe("read_run", () => {
    it("reads a record as it is, leaving out what it does not know", () => {
        expect(read_run(RUN)).toEqual(RUN);
        expect(read_run({ ...RUN, extra: "<script>" })).toEqual(RUN);
    });

    it("takes a field that is not there for unknown, where it can be", () => {
        const { job_count, ...older } = RUN;
        expect(job_count).toBeTypeOf("number");
        expect(read_run(older)).toEqual({ ...RUN, job_count: null });
        const { url, ...broken } = RUN;
        expect(url).toBeTypeOf("string");
        expect(read_run(broken)).toBeNull();
    });

    it.each(Object.keys(RUN))("does not read a record whose %s is of another kind", (field) => {
        expect(read_run({ ...RUN, [field]: { toString: "<img>" } })).toBeNull();
        if (typeof RUN[field] === "number")
            expect(read_run({ ...RUN, [field]: "<img src=x onerror=alert(1)>" })).toBeNull();
    });

    it.each([
        ["repository", "con/spectus/../../x"],
        ["repository", "<b>/x"],
        ["repository", "evil/.."],
        ["repository", "logout/."],
        ["created_at", "yesterday"],
        ["created_at", "2026-13-01T00:00:00Z"],
        ["created_at", "+200000-01-01T00:00:00Z"],
        ["started_at", "0001-01-01T00:00:00Z"],
        ["completed_at", "9999-12-31T23:59:59Z"],
        ["duration_seconds", -1],
        ["job_count", 1.5],
        ["schedules", ["0 0 * * *", 7]],
    ])("does not read a record whose %s is %j", (field, value) => {
        expect(read_run({ ...RUN, [field]: value })).toBeNull();
    });

    it("reads a run that was re-run weeks after it was created", () => {
        const rerun = { ...RUN, created_at: "2026-08-20T00:00:00Z", completed_at: "2026-10-20T00:00:00Z" };
        const times = {
            updated_at: rerun.completed_at,
            triggered_at: rerun.completed_at,
            started_at: rerun.completed_at,
        };
        expect(read_run({ ...rerun, ...times })).not.toBeNull();
        expect(read_run({ ...RUN, updated_at: "2029-01-01T00:00:00Z" })).not.toBeNull();
    });

    it.each([null, undefined, 7, "text", []])("does not read %j", (value) => {
        expect(read_run(value)).toBeNull();
    });
});

describe("read_keepalive", () => {
    const RECORD = Object.values(JSON.parse(KEEPALIVE_FILE.split("\n")[0]))[0] as { workflows: object[] };
    const [WORKFLOW] = RECORD.workflows;

    it("reads a record as it is, leaving out what it does not know", () => {
        expect(read_keepalive(RECORD)).toEqual(RECORD);
        const more = { ...RECORD, id: "R_1", workflows: [{ ...WORKFLOW, extra: 1 }] };
        expect(read_keepalive(more)).toEqual({ ...RECORD, workflows: [WORKFLOW] });
        expect(read_keepalive({ ...RECORD, workflows: [] })).toEqual({ ...RECORD, workflows: [] });
    });

    it.each([
        null,
        [],
        { ...RECORD, repository: "no-owner" },
        { ...RECORD, checked_at: "yesterday" },
        { ...RECORD, workflows: null },
        { ...RECORD, workflows: {} },
        { ...RECORD, workflows: [null] },
        { ...RECORD, workflows: [WORKFLOW, { ...WORKFLOW, name: null }] },
        { ...RECORD, workflows: [{ ...WORKFLOW, schedules: null }] },
        { ...RECORD, workflows: [{ ...WORKFLOW, schedules: [1] }] },
        { ...RECORD, workflows: [{ ...WORKFLOW, pinged_at: "2027-13-01T00:00:00Z" }] },
        { ...RECORD, workflows: [{ ...WORKFLOW, was_disabled: "no" }] },
        { ...RECORD, workflows: [{ ...WORKFLOW, error: {} }] },
    ])("does not read %j", (value) => {
        expect(read_keepalive(value)).toBeNull();
    });
});

describe("read_manifest", () => {
    it("reads a manifest, with or without files in parts", () => {
        expect(read_manifest(MANIFEST, NOW)).toEqual(MANIFEST);
        const { parts, ...whole } = MANIFEST;
        expect(read_manifest(whole, NOW)).toEqual({ ...MANIFEST, parts });
        expect(read_manifest({ ...MANIFEST, parts: null }, NOW)).toEqual({ ...MANIFEST, parts });
        const { keepalive_at, ...without } = MANIFEST;
        expect(keepalive_at).toBeTypeOf("string");
        expect(read_manifest(without, NOW)).toEqual({ ...MANIFEST, keepalive_at: null });
        // One of a source that is not scanned any more
        expect(read_manifest({ ...MANIFEST, generated_at: "2020-01-01T00:00:00Z" }, NOW)).not.toBeNull();
    });

    it.each([
        null,
        [],
        { ...MANIFEST, format: "1" },
        { ...MANIFEST, generated_at: "9999-12-31T23:59:59Z" },
        { ...MANIFEST, generated_at: "0000-01-01T00:00:00Z" },
        { ...MANIFEST, generated_at: undefined },
        { ...MANIFEST, repositories: undefined },
        { ...MANIFEST, repositories: { "no-owner": ["202610"] } },
        { ...MANIFEST, repositories: JSON.parse('{"__proto__": ["202610"]}') },
        { ...MANIFEST, repositories: { "con/spectus": ["../../x"] } },
        { ...MANIFEST, repositories: { "con/spectus": "202610" } },
        { ...MANIFEST, parts: { "con/202610": 1e9 } },
        { ...MANIFEST, parts: { "../x": 2 } },
        { ...MANIFEST, keepalive_at: true },
    ])("does not read %j", (value) => {
        expect(read_manifest(value, NOW)).toBeNull();
    });
});
