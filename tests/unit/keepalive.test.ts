import { beforeEach, describe, expect, it } from "vitest";
import type { KeepaliveRecord, ScheduledWorkflow } from "../../src/data.js";
import {
    type KeptWorkflow,
    kept_workflows,
    render_keepalive_table,
    render_remarks,
    summarize_keepalive,
} from "../../src/keepalive.js";

const NOW = new Date("2027-01-10T12:00:00Z");
const PINGED: ScheduledWorkflow = {
    name: "Tests",
    path: ".github/workflows/tests.yml",
    schedules: ["17 12 * * 1"],
    pinged_at: "2027-01-07T12:00:00Z",
    was_disabled: false,
    error: null,
};
const FAILED: ScheduledWorkflow = {
    ...PINGED,
    name: "Update",
    pinged_at: "2026-12-10T12:00:00Z",
    error: "<b>Forbidden</b> (403)",
};
const record = (repository: string, ...workflows: ScheduledWorkflow[]): KeepaliveRecord => ({
    repository,
    checked_at: "2027-01-07T12:00:00Z",
    workflows,
});
const RECORDS = [
    record("dandi/cli", PINGED, { ...PINGED, name: "Lint" }),
    record("con/spectus", { ...PINGED, name: "Scan", was_disabled: true }),
    record("con/duct", PINGED, FAILED),
];

describe("kept_workflows", () => {
    const names = (selection: string) =>
        kept_workflows(RECORDS, selection, NOW).map(({ repository, name }) => `${repository} ${name}`);

    it("has those that could not be pinged first, then goes by name", () => {
        expect(names("all")).toEqual([
            "con/duct Update",
            "con/duct Tests",
            "con/spectus Scan",
            "dandi/cli Lint",
            "dandi/cli Tests",
        ]);
    });

    it("has those of an owner or of one repository", () => {
        expect(names("con")).toEqual(["con/duct Update", "con/duct Tests", "con/spectus Scan"]);
        expect(names("dandi/cli")).toEqual(["dandi/cli Lint", "dandi/cli Tests"]);
        expect(names("dandi/other")).toEqual([]);
    });
});

describe("summarize_keepalive", () => {
    /** What it says as a line, with what is wrong in brackets. */
    const line = (workflows: KeptWorkflow[]) => {
        const container = document.createElement("div");
        render_remarks(container, summarize_keepalive(workflows, NOW));
        container.querySelectorAll(".is-problem").forEach((part) => part.replaceWith(`[${part.textContent}]`));
        return container.textContent;
    };
    const summarize = (...workflows: ScheduledWorkflow[]) =>
        line(kept_workflows([record("con/duct", ...workflows)], "all", NOW));

    it("counts them, and says when one was last pinged", () => {
        expect(summarize(PINGED)).toBe("1 workflow in 1 repository, last pinged 3 days ago");
        expect(line(kept_workflows(RECORDS, "all", NOW))).toBe(
            "5 workflows in 3 repositories, last pinged 3 days ago, [1 failed]"
        );
    });

    it("takes it for a problem if there was no ping for two weeks, or never one", () => {
        const on = (pinged_at: string | null) => summarize({ ...PINGED, pinged_at });
        expect(on("2026-12-28T12:00:00Z")).toBe("1 workflow in 1 repository, last pinged 13 days ago");
        expect(on("2026-12-26T12:00:00Z")).toBe("1 workflow in 1 repository, last pinged 15 days ago, [1 overdue]");
        expect(on(null)).toBe("1 workflow in 1 repository, [never pinged], [1 overdue]");
    });

    it("does not let one that was pinged speak for another that is not any more", () => {
        const lost = { ...PINGED, name: "Lost", pinged_at: "2026-11-20T12:00:00Z" };
        const failed = { ...FAILED, pinged_at: "2026-11-20T12:00:00Z" };
        const workflows = kept_workflows([record("con/duct", PINGED, lost, failed)], "all", NOW);
        expect(workflows.map(({ name }) => name)).toEqual(["Lost", "Update", "Tests"]);
        expect(line(workflows)).toBe("3 workflows in 1 repository, last pinged 3 days ago, [1 failed], [1 overdue]");
        const container = document.createElement("div");
        render_keepalive_table(container, workflows, { now: NOW, has_links: false });
        expect(container.querySelector("tbody tr .outcome-failed")!.textContent).toBe("Overdue");
    });

    it("copes with very many", () => {
        const many = Array.from({ length: 200000 }, () => PINGED);
        expect(line(kept_workflows([{ ...record("con/duct"), workflows: many }], "all", NOW))).toContain(
            "200,000 workflows"
        );
    });
});

describe("render_keepalive_table", () => {
    let container: HTMLElement;
    beforeEach(() => {
        container = document.createElement("div");
    });
    const rows = () =>
        Array.from(container.querySelectorAll("tbody tr"), (row) =>
            Array.from(row.querySelectorAll("td"), (cell) => cell.textContent)
        );

    it("says when each was last pinged, and how that went", () => {
        const never = {
            ...FAILED,
            pinged_at: null,
            was_disabled: true,
            schedules: ["0 0 * * *", "0 9 * * 1 Asia/Tokyo"],
        };
        const workflows = kept_workflows([...RECORDS, record("con/wtf", never)], "con", NOW);
        render_keepalive_table(container, workflows, { now: NOW, has_links: true });
        expect(rows()).toEqual([
            ["con/duct", "Update", "1 month ago", "Failed<b>Forbidden</b> (403)", "17 12 * * 1"],
            ["con/wtf", "Update", "Never", "Still off<b>Forbidden</b> (403)", "0 0 * * *0 9 * * 1 Asia/Tokyo"],
            ["con/duct", "Tests", "3 days ago", "Pinged", "17 12 * * 1"],
            ["con/spectus", "Scan", "3 days ago", "Turned back on", "17 12 * * 1"],
        ]);
        expect(container.querySelector('[title="2027-01-07 12:00 UTC"]')!.textContent).toBe("3 days ago");
        // What is recorded there is text, whatever it is
        expect(container.querySelector("td b")).toBeNull();
        expect(Array.from(container.querySelectorAll("a"), (link) => link.href)).toContain(
            "https://github.com/con/spectus/actions/workflows/tests.yml"
        );
    });

    it("leads nowhere if it is made up, or the path is not that of a workflow", () => {
        render_keepalive_table(container, kept_workflows(RECORDS, "all", NOW), { now: NOW, has_links: false });
        expect(container.querySelector("a")).toBeNull();
        const elsewhere = ["../../login", ".github/workflows/../../x.yml", ".github/workflows/a.yml?x", ""];
        const workflows = elsewhere.map((path) => ({ ...PINGED, path }));
        render_keepalive_table(container, kept_workflows([record("con/duct", ...workflows)], "all", NOW), {
            now: NOW,
            has_links: true,
        });
        expect(container.querySelector("a")).toBeNull();
    });

    it("sorts by the last ping, with those that never had one at the end", () => {
        const workflows = kept_workflows(
            [record("con/duct", PINGED, FAILED, { ...FAILED, pinged_at: null })],
            "all",
            NOW
        );
        render_keepalive_table(container, workflows, { now: NOW, has_links: false });
        container.querySelector<HTMLElement>('th[data-column="2"]')!.click();
        expect(rows().map((row) => row[2])).toEqual(["3 days ago", "1 month ago", "Never"]);
        container.querySelector<HTMLElement>('th[data-column="3"]')!.click();
        expect(rows().map((row) => row[3])[2]).toBe("Pinged");
    });
});
