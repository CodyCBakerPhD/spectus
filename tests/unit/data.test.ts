import { describe, expect, it, vi } from "vitest";
import {
    covers,
    data_files,
    FORMAT,
    FormatError,
    latest_records,
    type Manifest,
    months_between,
    parse_jsonl,
    RunLoader,
    select_repositories,
    type WorkflowRun,
} from "../../src/data.js";
import { DATA_FILES, KEEPALIVE_FILE, MANIFEST, RERUN_ID, sample_response } from "../../src/sample-data.js";

const manifest: Manifest = {
    format: FORMAT,
    parts: { "dandi/202610": 3 },
    keepalive_at: null,
    generated_at: "2026-10-17T12:00:00Z",
    repositories: {
        "dandi/dandi-cli": ["202609", "202610"],
        "con/spectus": ["202608", "202610"],
        "con/datalad": ["202610"],
    },
};

describe("parse_jsonl", () => {
    const [first, second] = DATA_FILES["sample-org/202610.jsonl"].split("\n");

    it("reads the record out of each line, skipping blank ones", () => {
        const { runs, unreadable } = parse_jsonl(`${first}\n\n${second}\n`);
        expect(runs.map((run) => ({ [run.created_at.slice(0, 16)]: run }))).toEqual(
            [first, second].map((line) => JSON.parse(line))
        );
        expect(unreadable).toBe(0);
    });

    it("passes over lines that hold no record, and counts them", () => {
        const broken = [
            "{",
            "null",
            "[]",
            '{"2026-10-01T00:00":null}',
            '{"a":{"id":1},"b":{"id":2}}',
            first.slice(0, 50),
        ];
        const { runs, unreadable } = parse_jsonl([first, ...broken, second].join("\n"));
        expect([runs.length, unreadable]).toEqual([2, broken.length]);
    });

    it("reads every fixture file", () => {
        const parsed = Object.values(DATA_FILES).map(parse_jsonl);
        expect(parsed.flatMap(({ runs }) => runs).length).toBeGreaterThan(1000);
        expect(parsed.every(({ unreadable }) => unreadable === 0)).toBe(true);
    });
});

describe("covers", () => {
    it("is for everything, for an owner, or for one repository", () => {
        const covered = (selection: string) =>
            ["con/spectus", "con/duct", "conda/con"].map((name) => covers(selection, name));
        expect(covered("all")).toEqual([true, true, true]);
        expect(covered("con")).toEqual([true, true, false]);
        expect(covered("con/duct")).toEqual([false, true, false]);
        expect(covered("")).toEqual([false, false, false]);
    });
});

describe("months_between", () => {
    it("lists every month from the start's to the end's", () => {
        expect(months_between(new Date("2026-08-31T23:00:00Z"), new Date("2026-10-01T00:00:00Z"))).toEqual([
            "202608",
            "202609",
            "202610",
        ]);
    });

    it("crosses a year", () => {
        expect(months_between(new Date("2025-11-15Z"), new Date("2026-01-15Z"))).toEqual([
            "202511",
            "202512",
            "202601",
        ]);
    });

    it("is a single month when both ends fall in it", () => {
        expect(months_between(new Date("2026-10-01Z"), new Date("2026-10-31Z"))).toEqual(["202610"]);
    });
});

describe("select_repositories", () => {
    it("covers everything, an owner's repositories, or one repository", () => {
        expect(select_repositories(manifest, "all")).toEqual(["con/datalad", "con/spectus", "dandi/dandi-cli"]);
        expect(select_repositories(manifest, "con")).toEqual(["con/datalad", "con/spectus"]);
        expect(select_repositories(manifest, "con/spectus")).toEqual(["con/spectus"]);
    });

    it("covers nothing for an unknown selection", () => {
        expect(select_repositories(manifest, "nobody")).toEqual([]);
        expect(select_repositories(manifest, "con/nothing")).toEqual([]);
    });
});

describe("data_files", () => {
    it("lists only the months each repository has, and an owner's file once", () => {
        const repositories = ["con/spectus", "con/datalad", "dandi/dandi-cli", "con/unknown"];
        expect(data_files(manifest, repositories, ["202609", "202610"])).toEqual([
            "con/202610.jsonl",
            "dandi/202609.jsonl",
            "dandi/202610.jsonl",
            "dandi/202610.2.jsonl",
            "dandi/202610.3.jsonl",
        ]);
    });
});

describe("latest_records", () => {
    it("keeps each run once, in its most recently updated state", () => {
        const runs = Object.values(DATA_FILES).flatMap((text) => parse_jsonl(text).runs);
        const latest = latest_records(runs);
        expect(latest.length).toBe(runs.length - 1);
        const rerun = latest.filter((run) => run.id === RERUN_ID);
        expect(rerun.map((run) => run.conclusion)).toEqual(["success"]);
    });

    it("keeps the later record whichever order they come in", () => {
        const older = { id: 1, updated_at: "2026-10-01T00:00:00Z", conclusion: "failure" } as WorkflowRun;
        const newer = { id: 1, updated_at: "2026-10-02T00:00:00Z", conclusion: "success" } as WorkflowRun;
        expect(latest_records([newer, older])).toEqual([newer]);
        expect(latest_records([older, newer])).toEqual([newer]);
    });
});

describe("RunLoader", () => {
    const respond = (path: string): Promise<Response> => Promise.resolve(sample_response(path));

    it("loads the manifest", async () => {
        expect(await new RunLoader(respond).manifest()).toEqual(MANIFEST);
    });

    it("loads what was done to keep schedules alive, without the lines that make no sense", async () => {
        const { records, unreadable } = await new RunLoader(respond).keepalive();
        expect(records.map(({ repository }) => repository)).toContain("sample-org/archive");
        expect(unreadable).toBe(0);
        const broken = new RunLoader(async () => new Response(`${KEEPALIVE_FILE}{}\n{"a":{"repository":"x"}}\n`));
        expect(await broken.keepalive()).toEqual({ records, unreadable: 2 });
    });

    it("reports a manifest that failed to load", async () => {
        const loader = new RunLoader(async () => new Response("", { status: 500 }), 6, []);
        await expect(loader.manifest()).rejects.toThrow("(500)");
    });

    it("does not read a manifest in another format", async () => {
        const loader = new RunLoader(async () => new Response(JSON.stringify({ ...MANIFEST, format: FORMAT + 1 })));
        await expect(loader.manifest()).rejects.toThrow(FormatError);
        await expect(new RunLoader(async () => new Response("<html>")).manifest()).rejects.toThrow(FormatError);
    });

    it("tries the manifest again after a server error", async () => {
        const fetcher = vi.fn(respond).mockImplementationOnce(async () => new Response("", { status: 503 }));
        expect(await new RunLoader(fetcher, 6, [0]).manifest()).toEqual(MANIFEST);
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("loads each file once, however often it is asked for", async () => {
        const fetcher = vi.fn(respond);
        const loader = new RunLoader(fetcher, 2);
        const paths = ["sample-lab/202609.jsonl", "sample-lab/202610.jsonl", "sample-org/202610.jsonl"];
        expect(loader.has(paths)).toBe(false);
        const first = await loader.load(paths);
        expect(loader.has(paths)).toBe(true);
        const second = await loader.load(paths.slice(0, 1));
        expect(fetcher).toHaveBeenCalledTimes(3);
        expect(first.runs.length).toBeGreaterThan(second.runs.length);
        expect(await loader.load([])).toEqual({ runs: [], unreadable: 0, failed: [] });
    });

    it("keeps what loaded when a file fails, and fetches that file again next time", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        let fail = true;
        const fetcher = vi.fn(async (path: string) =>
            fail && path.includes("sample-lab") ? new Response("", { status: 404 }) : respond(path)
        );
        const loader = new RunLoader(fetcher);
        const paths = ["sample-lab/202610.jsonl", "sample-org/202610.jsonl"];
        const partial = await loader.load(paths);
        expect(partial.failed).toEqual(["sample-lab/202610.jsonl"]);
        expect(partial.runs.length).toBeGreaterThan(0);
        expect(String(errors.mock.calls[0][0])).toContain("sample-lab/202610.jsonl (404)");
        expect(loader.has(paths)).toBe(false);

        fail = false;
        const complete = await loader.load(paths);
        expect(complete.failed).toEqual([]);
        expect(complete.runs.length).toBeGreaterThan(partial.runs.length);
        // Each file once, and the one that failed a second time; a 404 is not worth another attempt
        expect(fetcher).toHaveBeenCalledTimes(3);
        errors.mockRestore();
    });

    it.each([
        ["server error", async () => new Response("", { status: 503 })],
        ["lost connection", () => Promise.reject(new TypeError("Failed to fetch"))],
    ])("tries again after a %s", async (_name, fail: () => Promise<Response>) => {
        const fetcher = vi.fn(respond).mockImplementationOnce(fail).mockImplementationOnce(fail);
        const loader = new RunLoader(fetcher, 6, [0, 0]);
        expect((await loader.load(["sample-lab/202610.jsonl"])).failed).toEqual([]);
        expect(fetcher).toHaveBeenCalledTimes(3);
    });

    it("gives up on a file after its last attempt", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        const fetcher = vi.fn(async () => new Response("", { status: 503 }));
        const loader = new RunLoader(fetcher, 6, [0, 0]);
        expect((await loader.load(["sample-lab/202610.jsonl"])).failed).toEqual(["sample-lab/202610.jsonl"]);
        expect(fetcher).toHaveBeenCalledTimes(3);
        errors.mockRestore();
    });
});
