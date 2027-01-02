import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    after_each,
    before_each,
    by_id,
    change,
    check,
    choose,
    data_path,
    fetched_urls,
    HEAD_SCRIPT,
    hold,
    install_environment,
    last_plot,
    load_page,
    media_query,
    not_found,
    plot_calls,
    plotly,
    query,
    scrolled_to,
    serve,
    settle,
    SOURCE,
    SOURCE_KEY,
    table_headers,
    table_rows,
    totals,
    url_params,
} from "./page-harness.js";
import { latest_records, parse_jsonl } from "../../src/data.js";
import { format_count, format_percent } from "../../src/format.js";
import { filter_runs, totals as compute_totals } from "../../src/stats.js";
import { DATA_FILES, GENERATED_AT, KEEPALIVE_FILE, MANIFEST } from "../../src/sample-data.js";

// The stub is taken from the global the harness keeps it in (see PLOTLY_STUB_GLOBAL)
vi.mock("plotly.js-dist-min", () => ({ default: (globalThis as any).__page_harness_plotly__ }));

install_environment();
beforeEach(before_each);
afterEach(after_each);

const END = new Date(GENERATED_AT);
const ALL_RUNS = latest_records(Object.values(DATA_FILES).flatMap((text) => parse_jsonl(text).runs));

/** What the totals should read for the runs of the last `days` days that match `keep`. */
function expected_totals(days: number, keep: (run: (typeof ALL_RUNS)[number]) => boolean = () => true) {
    const runs = filter_runs(ALL_RUNS, { start: new Date(END.getTime() - days * 86400000), end: END, event: "all" });
    return compute_totals(runs.filter(keep));
}

const selector_options = () =>
    Array.from(by_id<HTMLSelectElement>("repository_selector").options).map((option) => [option.value, option.text]);

// ── Page load ────────────────────────────────────────────────────────────────

describe("page load", () => {
    it("lists every repository, grouped by owner, after an option for all of them", async () => {
        await load_page();
        expect(selector_options()).toEqual([
            ["all", "All repositories (5)"],
            ["sample-lab", "sample-lab (all 2)"],
            ["sample-lab/dashboard", "sample-lab/dashboard"],
            ["sample-lab/pipeline", "sample-lab/pipeline"],
            ["sample-org", "sample-org (all 3)"],
            ["sample-org/api-server", "sample-org/api-server"],
            ["sample-org/command-line", "sample-org/command-line"],
            ["sample-org/schema", "sample-org/schema"],
        ]);
        expect(document.querySelectorAll("#repository_selector optgroup").length).toBe(2);
    });

    it("totals the last 30 days of every repository", async () => {
        await load_page();
        const expected = expected_totals(30);
        expect(totals()).toEqual([
            ["Runs", format_count(expected.runs)],
            ["Success rate", format_percent(expected.success_rate)],
            ["Failed", format_count(expected.failed)],
            ["Workflows", "9"],
            ["Repositories", "5"],
            ["Median duration", expect.stringMatching(/^\d+m \d+s$/)],
        ]);
    });

    it("loads only the months the period reaches", async () => {
        await load_page();
        const files = fetched_urls().filter((url) => /\/\d+\.jsonl$/.test(url));
        expect(files).toHaveLength(4);
        expect(files.every((url) => /\/(202609|202610)\.jsonl$/.test(url))).toBe(true);
    });

    it("draws every section", async () => {
        await load_page();
        expect(last_plot("over_time_plot").data.map((trace) => trace.type)).toEqual(["bar", "bar", "bar", "bar"]);
        expect(last_plot("grid_plot").data[0].type).toBe("heatmap");
        expect(last_plot("grid_plot").data[0].y).toEqual([
            "sample-lab/dashboard",
            "sample-lab/pipeline",
            "sample-org/api-server",
            "sample-org/command-line",
            "sample-org/schema",
        ]);
        expect(last_plot("durations_plot").data).toHaveLength(9);
        expect(last_plot("over_time_plot").config).toMatchObject({ displaylogo: false, responsive: true });
        expect(document.querySelectorAll("#grid_legend .grid-legend-item")).toHaveLength(3);
    });

    it("lists each workflow's latest run, failing first", async () => {
        await load_page();
        expect(table_headers("status_table")).toEqual([
            "Repository",
            "Workflow",
            "Latest run",
            "When",
            "Runs",
            "Success rate",
            "Median duration",
        ]);
        const rows = table_rows("status_table");
        expect(rows).toHaveLength(9);
        expect(rows[0].slice(0, 3)).toEqual(["sample-org/api-server", "Nightly", "Failed"]);
        expect(rows.slice(1).every((row) => row[2] !== "Failed")).toBe(true);
    });

    it("links each repository and its latest run to GitHub", async () => {
        serve(
            /\d\.jsonl$/,
            (url) => new Response(DATA_FILES[data_path(url)].replaceAll("github.invalid", "github.com"))
        );
        await load_page();
        const repository = query<HTMLAnchorElement>("#status_table tbody tr td:nth-child(1) a");
        expect(repository.href).toBe("https://github.com/sample-org/api-server");
        const latest = query<HTMLAnchorElement>("#status_table tbody tr td:nth-child(4) a");
        expect(latest.href).toMatch(/^https:\/\/github\.com\/sample-org\/api-server\/actions\/runs\/\d+$/);
        expect(latest.title).toMatch(/^#\d+ on main, 2026-10-1\d \d\d:\d\d UTC$/);
    });

    it("stamps the version and commit in the footer, and links the repository it was built from", async () => {
        await load_page();
        expect(by_id("site_version").textContent).toBe("v1.2.3+abcdef12");
        expect(by_id<HTMLAnchorElement>("source_link").href).toBe("https://github.com/con/spectus");
        expect(by_id<HTMLAnchorElement>("data_link").href).toBe("https://github.com/con/conspectus-data");
    });

    it("opens on the actions tab", async () => {
        await load_page({ url: "/?tab=actions&period=7" });
        expect(query('.site-tab[aria-current="page"]').textContent).toBe("actions");
        expect(query(".page-content").hidden).toBe(false);
        expect(query(".site-brand").textContent!.trim()).toBe("con/spectus");
    });

    it("shows the tabs to come, disabled", async () => {
        await load_page();
        const unbuilt = Array.from(document.querySelectorAll('.site-tab[aria-disabled="true"]'));
        expect(unbuilt.map((tab) => tab.textContent)).toEqual([
            "security",
            "dependencies",
            "coverage",
            "notifications",
            "con/sistent",
        ]);
    });

    it("says where the records come from, and when they were last scanned", async () => {
        vi.useFakeTimers({ now: new Date("2026-10-17T12:20:00Z"), toFake: ["Date"] });
        await load_page();
        expect(by_id("data_status").textContent).toBe("Records of con/conspectus-data, last scanned 20 minutes ago");
    });

    it("counts how long ago a run was from now, however long ago the site was built", async () => {
        vi.useFakeTimers({ now: new Date("2026-10-27T12:00:00Z"), toFake: ["Date"] });
        await load_page();
        const ages = table_rows("status_table").map((row) => row[3]);
        expect(ages.every((age) => /^\d+ days ago$/.test(age) && parseInt(age) >= 10)).toBe(true);
    });

    it("goes to the section its address names once everything is drawn", async () => {
        const go_there = vi.fn<(id: string, plots: number) => void>();
        scrolled_to.mockImplementation(function (this: Element) {
            go_there(this.id, plot_calls("durations_plot").length);
        });
        await load_page({ url: "/#durations" });
        expect(go_there.mock.calls).toEqual([["durations", 1]]);
    });

    it("stays where the viewer went while it was loading", async () => {
        await load_page({ url: "/#durations", before_load: () => window.dispatchEvent(new Event("wheel")) });
        expect(scrolled_to).not.toHaveBeenCalled();
    });

    it("re-enables transitions once the first paint has been committed", async () => {
        await load_page();
        expect(document.documentElement.classList.contains("preload")).toBe(false);
    });

    it("names only the source in the URL while every setting is at its default", async () => {
        await load_page();
        expect(window.location.search).toBe("?source=con%2Fconspectus-data");
    });
});

// ── Controls ─────────────────────────────────────────────────────────────────

describe("controls", () => {
    it("narrows everything to one repository, with a grid row per workflow", async () => {
        await load_page();
        change("repository_selector", "sample-org/api-server");
        await settle();
        expect(url_params().get("repo")).toBe("sample-org/api-server");
        expect(totals()[4]).toEqual(["Repositories", "1"]);
        expect(table_rows("status_table").map((row) => row[1])).toEqual(["Nightly", "CI"]);
        expect(last_plot("grid_plot").data[0].y).toEqual(["CI", "Nightly"]);
        expect(last_plot("durations_plot").data.map((trace) => trace.name)).toEqual(["Nightly", "CI"]);
    });

    it("narrows everything to one owner", async () => {
        await load_page();
        change("repository_selector", "sample-lab");
        await settle();
        const expected = expected_totals(30, (run) => run.repository.startsWith("sample-lab/"));
        expect(totals()[0]).toEqual(["Runs", format_count(expected.runs)]);
    });

    it("reaches further back over a longer period, loading the months it needs", async () => {
        await load_page();
        choose("period", "90");
        await settle();
        expect(url_params().get("period")).toBe("90");
        expect(totals()[0]).toEqual(["Runs", format_count(expected_totals(90).runs)]);
        expect(fetched_urls().some((url) => url.endsWith("/202607.jsonl"))).toBe(true);
    });

    it("counts the runs of one event, offering the events the selection has", async () => {
        await load_page();
        const events = Array.from(by_id<HTMLSelectElement>("event_filter").options).map((option) => option.value);
        expect(events[0]).toBe("all");
        expect(events.slice(1).sort()).toEqual(["pull_request", "push", "schedule"]);

        change("event_filter", "schedule");
        await settle();
        expect(url_params().get("event")).toBe("schedule");
        const expected = expected_totals(30, (run) => run.event === "schedule");
        expect(totals()[0]).toEqual(["Runs", format_count(expected.runs)]);
    });

    it("aggregates the runs over time by week or month", async () => {
        await load_page();
        choose("aggregation", "weekly");
        await settle();
        expect(url_params().get("aggregation")).toBe("weekly");
        expect(last_plot("over_time_plot").layout.title.text).toBe("Runs per week");
        choose("aggregation", "monthly");
        await settle();
        expect(last_plot("over_time_plot").data[0].x).toEqual(["2026-09-01", "2026-10-01"]);
    });

    it("shows the runs over time as a table", async () => {
        await load_page();
        choose("over_time_view", "table");
        await settle();
        expect(by_id("over_time_plot").style.display).toBe("none");
        expect(by_id("over_time_table").style.display).toBe("");
        expect(table_headers("over_time_table")).toEqual([
            "Date",
            "Failed",
            "Succeeded",
            "Needs attention",
            "Cancelled or skipped",
            "Success rate",
        ]);
        const rows = table_rows("over_time_table");
        expect(rows).toHaveLength(31);
        expect(rows[0][0]).toBe("2026-10-17");

        choose("aggregation", "monthly");
        await settle();
        expect(table_rows("over_time_table").map((row) => row[0])).toEqual(["2026-10", "2026-09"]);
        expect(table_headers("over_time_table")[0]).toBe("Month");
    });

    it("shows only the workflows whose latest run failed", async () => {
        await load_page();
        choose("status_show", "failing");
        await settle();
        expect(url_params().get("status")).toBe("failing");
        expect(table_rows("status_table").map((row) => row.slice(0, 2))).toEqual([
            ["sample-org/api-server", "Nightly"],
        ]);

        change("repository_selector", "sample-lab/pipeline");
        await settle();
        expect(table_rows("status_table")).toEqual([["No workflow's latest run failed."]]);
    });

    it("minds a control used before everything has loaded", async () => {
        await load_page({ before_load: () => choose("period", "7") });
        expect(window.location.search).toBe("?source=con%2Fconspectus-data&period=7");
        expect(totals()[0]).toEqual(["Runs", format_count(expected_totals(7).runs)]);
    });

    it("counts the whole organization alongside a repository's runs", async () => {
        const alongside = () =>
            Object.fromEntries(table_rows("timing_table").map((row) => [`${row[0]} ${row[1]}`, row[8]]));
        await load_page({ url: "/?timing=table" });
        const all = alongside();
        change("repository_selector", "sample-org/api-server");
        await settle();
        expect(alongside()).toEqual({
            "sample-org/api-server CI": all["sample-org/api-server CI"],
            "sample-org/api-server Nightly": all["sample-org/api-server Nightly"],
        });
    });

    it("draws weeks in the status grid where days would be too narrow to see", async () => {
        await load_page({ url: "/?period=365", before_load: () => (by_id("grid_plot").dataset.mockWidth = "390") });
        expect(last_plot("grid_plot").layout.title.text).toBe("Status per week");
        expect(query<HTMLInputElement>('input[name="grid_bin"]:checked').value).toBe("daily");
    });

    it("bins the status grid by week", async () => {
        await load_page();
        choose("grid_bin", "weekly");
        await settle();
        expect(url_params().get("grid")).toBe("weekly");
        expect(last_plot("grid_plot").layout.title.text).toBe("Status per week");
    });

    it("shows the durations as a table, and on a log scale", async () => {
        await load_page();
        check("log_scale", true);
        await settle();
        expect(url_params().get("log")).toBe("true");
        expect(last_plot("durations_plot").layout.xaxis.type).toBe("log");

        choose("durations_view", "table");
        await settle();
        expect(by_id("durations_plot").style.display).toBe("none");
        expect(table_headers("durations_table")).toEqual(["Workflow", "Timed runs", "Median", "Longest"]);
        expect(table_rows("durations_table")).toHaveLength(9);
    });

    it("lays the runs over a day, in a lane per organization", async () => {
        await load_page();
        const lanes = () => last_plot("timing_plot").layout.annotations.map((annotation: any) => annotation.text);
        expect(lanes()).toEqual(["sample-lab", "sample-org"]);
        expect(last_plot("timing_plot").layout.title.text).toBe("Jobs at once by time of day (UTC)");

        choose("lanes", "repository");
        choose("span", "week");
        await settle();
        expect(window.location.search).toBe("?source=con%2Fconspectus-data&lanes=repository&span=week");
        expect(lanes()).toHaveLength(5);
        expect(last_plot("timing_plot").layout.title.text).toBe("Jobs at once by time of the week (UTC)");
        choose("lanes", "none");
        await settle();
        expect(lanes()).toEqual(["All runs"]);
    });

    it("lists when each workflow is due and how long it waits", async () => {
        await load_page({ url: "/?timing=table" });
        expect(table_headers("timing_table")).toEqual([
            "Repository",
            "Workflow",
            "Cron (UTC)",
            "Triggered late by",
            "Waited to start",
            "Longest wait",
            "Took",
            "Jobs (at once)",
            "Org jobs alongside",
            "Runs",
        ]);
        const rows = table_rows("timing_table");
        expect(rows).toHaveLength(9);
        expect(rows.find((row) => row[1] === "Collect")![2]).toBe("0 0 * * *0 18 * * *");
        expect(rows.find((row) => row[1] === "CI")!.slice(2, 4)).toEqual(["—", "—"]);
        expect(rows.find((row) => row[1] === "CI")![7]).toBe("4 (2)");
        // The lanes and the span are the plot's
        expect(by_id("timing_lanes").style.display).toBe("none");
        choose("timing_view", "plot");
        await settle();
        expect(by_id("timing_lanes").style.display).toBe("");
        expect(last_plot("timing_plot").data.length).toBeGreaterThan(0);
    });

    it("keeps a table's sort through a change of period", async () => {
        await load_page();
        query<HTMLElement>("#status_table th:nth-child(5)").click();
        const sorted = table_rows("status_table").map((row) => Number(row[4]));
        expect(sorted).toEqual([...sorted].sort((a, b) => b - a));

        choose("period", "7");
        await settle();
        const resorted = table_rows("status_table").map((row) => Number(row[4]));
        expect(resorted).toEqual([...resorted].sort((a, b) => b - a));
    });

    it("opens and closes the settings panel", async () => {
        await load_page();
        const panel = by_id("settings_panel");
        by_id("settings_btn").click();
        expect(panel.classList.contains("open")).toBe(true);
        expect(by_id("settings_btn").getAttribute("aria-expanded")).toBe("true");
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        expect(panel.classList.contains("open")).toBe(false);

        by_id("settings_btn").click();
        panel.click();
        expect(panel.classList.contains("open")).toBe(true);
        document.body.click();
        expect(panel.classList.contains("open")).toBe(false);
    });

    it("links to a section without leaving the page", async () => {
        await load_page({ url: "/?period=7" });
        query<HTMLAnchorElement>('a.section-anchor[href="#grid"]').click();
        expect(window.location.hash).toBe("#grid");
        expect(window.location.search).toBe("?period=7&source=con%2Fconspectus-data");
        expect(scrolled_to).toHaveBeenCalled();
    });

    it("redraws the plots once a resize has settled", async () => {
        await load_page();
        const before = plot_calls("over_time_plot").length;
        window.dispatchEvent(new Event("resize"));
        window.dispatchEvent(new Event("resize"));
        await new Promise((resolve) => setTimeout(resolve, 250));
        expect(plot_calls("over_time_plot").length).toBe(before + 1);
    });
});

// ── URL ──────────────────────────────────────────────────────────────────────

describe("URL", () => {
    it("opens on the settings it names", async () => {
        await load_page({
            url: "/?repo=sample-org&period=7&over_time=table&aggregation=weekly&status=failing&grid=weekly&durations=table&log=true&event=push",
        });
        expect(by_id<HTMLSelectElement>("repository_selector").value).toBe("sample-org");
        expect(query<HTMLInputElement>('input[name="period"]:checked').value).toBe("7");
        expect(query<HTMLInputElement>('input[name="aggregation"]:checked').value).toBe("weekly");
        expect(query<HTMLInputElement>('input[name="status_show"]:checked').value).toBe("failing");
        expect(query<HTMLInputElement>('input[name="grid_bin"]:checked').value).toBe("weekly");
        expect(by_id<HTMLInputElement>("log_scale").checked).toBe(true);
        expect(by_id<HTMLSelectElement>("event_filter").value).toBe("push");
        expect(by_id("over_time_plot").style.display).toBe("none");
        expect(by_id("durations_table").style.display).toBe("");
        expect(totals()[4]).toEqual(["Repositories", "3"]);
    });

    it("falls back to the defaults for values it does not know", async () => {
        await load_page({ url: "/?period=12&aggregation=hourly&over_time=chart" });
        expect(query<HTMLInputElement>('input[name="period"]:checked').value).toBe("30");
        expect(query<HTMLInputElement>('input[name="aggregation"]:checked').value).toBe("daily");
        expect(by_id("over_time_plot").style.display).toBe("");
    });

    it("keeps a selection the data does not have, covering nothing", async () => {
        await load_page({ url: "/?repo=nobody/nothing" });
        expect(by_id<HTMLSelectElement>("repository_selector").value).toBe("nobody/nothing");
        expect(totals()[0]).toEqual(["Runs", "0"]);
        expect(by_id("over_time_plot").textContent).toBe("No finished runs in this period.");
    });

    it("restores the settings of the history entry it goes back to", async () => {
        await load_page();
        choose("period", "90");
        await settle();
        choose("aggregation", "weekly");
        await settle();

        window.history.replaceState({}, "", "/?period=90");
        window.dispatchEvent(new PopStateEvent("popstate"));
        await settle();
        expect(query<HTMLInputElement>('input[name="aggregation"]:checked').value).toBe("daily");
        expect(last_plot("over_time_plot").layout.title.text).toBe("Runs per day");

        window.history.replaceState({}, "", "/");
        window.dispatchEvent(new PopStateEvent("popstate"));
        await settle();
        expect(query<HTMLInputElement>('input[name="period"]:checked').value).toBe("30");
        expect(totals()[0]).toEqual(["Runs", format_count(expected_totals(30).runs)]);
    });
});

// ── Source ───────────────────────────────────────────────────────────────────

describe("source", () => {
    const OTHER = { ...MANIFEST, keepalive_at: null, repositories: { "other/tool": ["202610"] } };
    const run = { ...ALL_RUNS[ALL_RUNS.length - 1], id: 1, repository: "other/tool" };
    const serve_other = (source: string) => {
        serve(`${source}/refs/heads/viewer/manifest.json`, JSON.stringify(OTHER));
        serve(`${source}/refs/heads/viewer/other/202610.jsonl`, JSON.stringify({ [run.created_at]: run }));
    };
    const actions = () => query('.page-content[data-tab="actions"]');

    it("is asked for where none was saved, and until then nothing is loaded or drawn", async () => {
        await load_page({ source: null });
        expect(actions().classList.contains("is-empty")).toBe(true);
        expect(query<HTMLAnchorElement>(".no-source a").getAttribute("href")).toBe("?tab=figure");
        expect(by_id("data_link").hidden).toBe(true);
        window.dispatchEvent(new PopStateEvent("popstate"));
        await settle();
        expect(fetched_urls()).toEqual([]);
        expect(plotly.newPlot).not.toHaveBeenCalled();
    });

    it("is the one that was saved", async () => {
        serve_other("other/records");
        await load_page({ source: "other/records" });
        expect(actions().classList.contains("is-empty")).toBe(false);
        expect(window.location.search).toBe("?source=other%2Frecords");
        expect(by_id("data_status").textContent).toMatch(/^Records of other\/records, last scanned/);
        choose("period", "90");
        await settle();
        expect(window.location.search).toBe("?source=other%2Frecords&period=90");
    });

    it("is none where what was saved is no repository", async () => {
        await load_page({ source: "../../evil" });
        expect(actions().classList.contains("is-empty")).toBe(true);
    });

    it("is the repository the address names before the one that was saved, or the usual one of an owner", async () => {
        serve_other("other/conspectus-data");
        await load_page({ url: "/?source=other" });
        expect(fetched_urls()).toEqual([
            "https://raw.githubusercontent.com/other/conspectus-data/refs/heads/viewer/manifest.json",
            "https://raw.githubusercontent.com/other/conspectus-data/refs/heads/viewer/other/202610.jsonl",
        ]);
        expect(totals()[0]).toEqual(["Runs", "1"]);
        expect(by_id("data_status").textContent).toMatch(/^Records of other\/conspectus-data, last scanned/);
        expect(by_id<HTMLAnchorElement>("data_link").href).toBe("https://github.com/other/conspectus-data");
        choose("period", "90");
        await settle();
        expect(window.location.search).toBe("?source=other%2Fconspectus-data&period=90");
        expect(localStorage.getItem(SOURCE_KEY)).toBe(SOURCE);
        expect(query('.site-tab[data-tab="figure"]').getAttribute("href")).toBe(
            "?source=other%2Fconspectus-data&tab=figure"
        );
    });

    it("is the one that was saved where the address leaves it blank", async () => {
        await load_page({ url: "/?source=" });
        expect(totals()[4]).toEqual(["Repositories", "5"]);
    });

    it("says how many of its records cannot be read, and shows the others", async () => {
        const path = "sample-org/202610.jsonl";
        serve(path, `${DATA_FILES[path]}{"2026-10-17T00:00":null}\n{"2026-10-17T00:00":{"id":"<img>"}}\n`);
        await load_page();
        expect(by_id("data_status").textContent).toBe("2 records could not be read, so runs are missing here.");
        expect(totals()[0]).toEqual(["Runs", format_count(expected_totals(30).runs)]);
    });

    it("says so when it is no repository, has no records, or has them in another format", async () => {
        await load_page({ url: "/?source=../../evil" });
        expect(by_id("data_status").textContent).toBe('"../../evil" is not the name of a GitHub repository.');
        expect(by_id("data_link").hidden).toBe(true);
        expect(fetched_urls()).toEqual([]);

        await load_page({ url: "/?source=nobody/nothing&over_time=table&durations=table&timing=table" });
        const message = "nobody/nothing has no records for this page.";
        expect(by_id("grid_plot").textContent).toBe(message);
        for (const table of ["over_time_table", "status_table", "durations_table", "timing_table"]) {
            expect(table_rows(table), table).toEqual([[message]]);
        }

        serve("new/er/refs/heads/viewer/manifest.json", JSON.stringify({ ...MANIFEST, format: 99 }));
        await load_page({ url: "/?source=new/er" });
        expect(by_id("data_status").textContent).toBe("The records of new/er are in a format this page does not read.");
    });
});

// ── Theme ────────────────────────────────────────────────────────────────────

describe("theme", () => {
    it("defaults to dark, and draws the plots on the dark surface", async () => {
        await load_page();
        expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
        expect(last_plot("over_time_plot").layout.paper_bgcolor).toBe("#16213e");
        expect(by_id("theme_toggle_btn").getAttribute("aria-label")).toBe("Switch to light mode");
    });

    it("toggles, remembers the choice, and redraws the plots", async () => {
        await load_page();
        by_id("theme_toggle_btn").click();
        await settle();
        expect(document.documentElement.getAttribute("data-theme")).toBe("light");
        expect(localStorage.getItem("theme")).toBe("light");
        expect(last_plot("over_time_plot").layout.paper_bgcolor).toBe("#ffffff");
        expect(by_id("theme_toggle_btn").getAttribute("aria-label")).toBe("Switch to dark mode");
    });

    it("works where the browser blocks site storage", async () => {
        for (const method of ["getItem", "setItem"] as const) {
            vi.spyOn(Storage.prototype, method).mockImplementation(() => {
                throw new DOMException("The operation is insecure.", "SecurityError");
            });
        }
        await load_page({ url: "/?source=con&period=90", source: null, prefers_dark: true });
        expect(document.documentElement.classList.contains("preload")).toBe(false);
        expect(query<HTMLInputElement>('input[name="period"]:checked').value).toBe("90");

        by_id("theme_toggle_btn").click();
        expect(document.documentElement.getAttribute("data-theme")).toBe("light");
        // A theme chosen on this visit stands, though it could not be saved
        media_query!.fire(true);
        expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    });

    it.each([
        [null, true, "dark"],
        [null, false, "light"],
        ["dark", false, "dark"],
        ["light", true, "light"],
    ])("is set before the first paint: saved %s, prefers dark %s", async (saved, prefers_dark, expected) => {
        await load_page({ theme: saved as "dark" | "light" | undefined, prefers_dark });
        const settled = document.documentElement.getAttribute("data-theme");
        document.documentElement.removeAttribute("data-theme");
        new Function(HEAD_SCRIPT)();
        expect([document.documentElement.getAttribute("data-theme"), settled]).toEqual([expected, expected]);
    });

    it("opens on a saved theme", async () => {
        await load_page({ theme: "light" });
        expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    });

    it("follows the browser's preference until a theme is chosen", async () => {
        await load_page({ prefers_dark: false });
        expect(document.documentElement.getAttribute("data-theme")).toBe("light");
        media_query!.fire(true);
        expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

        by_id("theme_toggle_btn").click();
        media_query!.fire(true);
        expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    });
});

// ── Failures and empty data ──────────────────────────────────────────────────

describe("failures", () => {
    it("says so when the manifest fails to load", async () => {
        serve("manifest.json", not_found);
        await load_page();
        expect(by_id("data_status").textContent).toBe("con/conspectus-data has no records for this page.");
        expect(by_id("over_time_plot").textContent).toBe("con/conspectus-data has no records for this page.");
        expect(table_rows("status_table")).toEqual([["con/conspectus-data has no records for this page."]]);
        expect(totals()[0]).toEqual(["Runs", "—"]);
    });

    it("draws what loaded when a data file fails, and says what is missing", async () => {
        serve(/sample-org\/202610\.jsonl$/, not_found);
        await load_page();
        expect(by_id("data_status").textContent).toBe("1 of 4 data files failed to load, so runs are missing here.");
        expect(Number(totals()[0][1])).toBeGreaterThan(0);
        expect(Number(totals()[0][1])).toBeLessThan(expected_totals(30).runs);

        change("repository_selector", "sample-lab");
        await settle();
        expect(by_id("data_status").textContent).toMatch(/^Records of con\/conspectus-data, last scanned/);
    });

    it("shows nothing of the last selection while the next one loads", async () => {
        await load_page();
        const release = hold(/\/202607\.jsonl$/);
        choose("period", "90");
        await settle();
        expect(totals().map(([, value]) => value)).toEqual(["—", "—", "—", "—", "—", "—"]);
        expect(table_rows("status_table")).toEqual([["Loading…"]]);
        const drawn = plot_calls("over_time_plot").length;
        choose("aggregation", "weekly");
        await settle();
        expect(plot_calls("over_time_plot")).toHaveLength(drawn);
        expect(by_id("over_time_plot").textContent).toBe("Loading…");

        release();
        await settle();
        expect(totals()[0]).toEqual(["Runs", format_count(expected_totals(90).runs)]);
    });

    it("goes straight to a selection it has already loaded", async () => {
        await load_page();
        const purged = plotly.purge.mock.calls.length;
        choose("period", "7");
        await settle();
        expect(plotly.purge.mock.calls.length).toBe(purged);
    });

    it("loads the manifest again on the next change of what to show", async () => {
        serve("manifest.json", not_found);
        await load_page();
        serve("manifest.json", JSON.stringify(MANIFEST));
        choose("period", "7");
        await settle();
        expect(by_id("data_status").textContent).toMatch(/^Records of con\/conspectus-data, last scanned/);
        expect(selector_options()).toHaveLength(8);
        expect(totals()[0]).toEqual(["Runs", format_count(expected_totals(7).runs)]);
    });

    it("says so when the runs fail to load, and loads them again on the next change", async () => {
        serve(/\.jsonl$/, not_found);
        await load_page();
        expect(by_id("data_status").textContent).toBe("Failed to load the workflow runs.");
        expect(by_id("grid_plot").textContent).toBe("Failed to load the workflow runs.");

        serve(/\d\.jsonl$/, (url) => new Response(DATA_FILES[data_path(url)]));
        choose("period", "7");
        await settle();
        expect(by_id("data_status").textContent).toMatch(/^Records of con\/conspectus-data, last scanned/);
        expect(last_plot("grid_plot").data[0].type).toBe("heatmap");
    });

    it("says that nothing has been recorded yet", async () => {
        serve("manifest.json", JSON.stringify({ ...MANIFEST, repositories: {} }));
        await load_page();
        expect(selector_options()).toEqual([["all", "All repositories (0)"]]);
        expect(by_id("over_time_plot").textContent).toBe("No workflow runs have been recorded yet.");
        expect(plotly.purge).toHaveBeenCalled();
    });

    it("reports a plot that fails to draw in its place", async () => {
        plotly.newPlot.mockImplementation(async () => {
            throw new Error("WebGL is not available");
        });
        await load_page();
        expect(by_id("over_time_plot").textContent).toBe("Failed to draw this plot.");
    });

    it("draws only the latest of overlapping loads", async () => {
        await load_page();
        change("repository_selector", "sample-lab/pipeline");
        change("repository_selector", "sample-org/command-line");
        await settle();
        expect(table_rows("status_table").every((row) => row[0] === "sample-org/command-line")).toBe(true);
    });

    it("says there is nothing to time when no run has a duration", async () => {
        const untimed = Object.fromEntries(
            Object.entries(DATA_FILES).map(([path, text]) => [
                path,
                text.replace(/"duration_seconds":\d+/g, '"duration_seconds":null'),
            ])
        );
        serve(/\.jsonl$/, (url) => new Response(untimed[data_path(url)]));
        await load_page();
        expect(by_id("durations_plot").textContent).toBe("No timed runs in this period.");
        expect(by_id("timing_plot").textContent).toBe("No timed runs in this period.");
        expect(totals()[5]).toEqual(["Median duration", "—"]);
    });
});

// ── Live smoke-test links ────────────────────────────────────────────────────

describe("?test&sample_data=true", () => {
    /** The sample records are loaded on demand, which `settle` does not see as a request. */
    const sampled = () => vi.waitFor(() => expect(last_plot("grid_plot").data[0].type).toBe("heatmap"));

    it("draws the page from the sample records without a request, and says that they are not real", async () => {
        await load_page({ url: "/?test&sample_data=true" });
        await sampled();
        expect(fetched_urls()).toEqual([]);
        expect(totals()[0]).toEqual(["Runs", format_count(expected_totals(30).runs)]);
        expect(by_id("data_status").textContent).toBe(
            "Sample data as of 2026-10-17 12:00 UTC. None of these runs are real."
        );
        expect(document.querySelectorAll("#status_table a")).toHaveLength(0);
    });

    it("keeps the link's parameters as the settings change", async () => {
        await load_page({ url: "/?test&sample_data=true" });
        await sampled();
        choose("period", "90");
        await settle();
        expect(window.location.search).toBe("?test&sample_data=true&period=90");
        choose("period", "30");
        await settle();
        expect(window.location.search).toBe("?test&sample_data=true");
    });

    it("changes nothing with ?test alone", async () => {
        await load_page({ url: "/?test" });
        expect(data_path(fetched_urls()[0])).toBe("manifest.json");
        expect(by_id("data_status").textContent).toMatch(/^Records of con\/conspectus-data, last scanned/);
    });
});

describe("keepalive", () => {
    const status = () => by_id("keepalive_status");
    const table = () => by_id("keepalive_table");
    const rows = () => Array.from(table().querySelectorAll("tbody tr"), (row) => row.textContent);
    const is_problem = () => status().querySelector(".is-problem") !== null;

    // The sample records are of 2026, and so long overdue, except where they are asked for as such
    it("shows the last ping of every scheduled workflow, whatever the period", async () => {
        await load_page({ url: "/?period=7" });
        expect(status().textContent).toMatch(
            /^6 workflows in 5 repositories, last pinged .+ ago, 1 failed, 5 overdue$/
        );
        expect(is_problem()).toBe(true);
        expect(rows()).toHaveLength(6);
        expect(rows().join("\n")).toMatch(/^sample-org\/archiveMonthly check.+FailedResource not accessible/m);
        expect(Array.from(table().querySelectorAll("a"), (link) => link.href)).toContain(
            "https://github.com/sample-org/archive/actions/workflows/check.yml"
        );
        choose("period", "90");
        await settle();
        expect(rows()).toHaveLength(6);
        expect(fetched_urls().filter((url) => url.endsWith("/keepalive.jsonl"))).toHaveLength(1);
    });

    it("follows the selected repository", async () => {
        await load_page();
        change("repository_selector", "sample-lab");
        await settle();
        expect(status().textContent).toMatch(/^3 workflows in 2 repositories, last pinged/);
        change("repository_selector", "sample-org/schema");
        await settle();
        expect([status().textContent, table().hidden, is_problem()]).toEqual([
            "No schedules are kept alive",
            true,
            false,
        ]);
    });

    it("links nowhere, and counts from when they were made up, for the sample records", async () => {
        await load_page({ url: "/?test&sample_data=true" });
        expect(status().textContent).toBe("6 workflows in 5 repositories, last pinged 3 days ago, 1 failed");
        expect(table().querySelector("a")).toBeNull();
    });

    it("says where to set it up if it is not", async () => {
        serve("manifest.json", JSON.stringify({ ...MANIFEST, keepalive_at: undefined }));
        await load_page();
        expect([status().textContent, table().hidden, is_problem()]).toEqual([
            "No schedules are kept alive. Set up",
            true,
            false,
        ]);
        expect(status().querySelector("a")!.href).toMatch(/spectus-scan\/blob\/main\/docs\/keepalive\.md$/);
        expect(fetched_urls().some((url) => url.endsWith("/keepalive.jsonl"))).toBe(false);
    });

    it("does without it if it cannot be loaded or read, and leaves the rest as it is", async () => {
        serve("keepalive.jsonl", not_found);
        await load_page();
        expect([status().textContent, table().hidden, is_problem()]).toEqual(["failed to load", true, true]);
        expect(totals()[0][1]).not.toBe("—");
        serve("keepalive.jsonl", "{}\n");
        await load_page();
        expect([status().textContent, is_problem()]).toEqual(["1 could not be read", true]);
        serve("keepalive.jsonl", `${KEEPALIVE_FILE}{}\n`);
        await load_page();
        expect(status().textContent).toMatch(/ overdue, 1 could not be read$/);
    });

    it("is asked for again with the next selection if it could not be loaded", async () => {
        serve("keepalive.jsonl", not_found);
        await load_page();
        serve("keepalive.jsonl", KEEPALIVE_FILE);
        change("repository_selector", "sample-lab");
        await settle();
        expect(rows()).toHaveLength(3);
        change("repository_selector", "all");
        await settle();
        expect(fetched_urls().filter((url) => url.endsWith("/keepalive.jsonl"))).toHaveLength(2);
    });

    it("waits for nothing else, and nothing else for it but a link to a section", async () => {
        const release = hold(/keepalive\.jsonl$/);
        await load_page({ url: "/#keepalive" });
        expect(scrolled_to).toHaveBeenCalledTimes(1);
        expect([status().textContent, table().hidden]).toEqual(["Loading…", true]);
        expect(totals()[0][1]).not.toBe("—");
        release();
        await settle();
        expect(rows()).toHaveLength(6);
        // The page has grown since
        expect(scrolled_to).toHaveBeenCalledTimes(2);
    });

    it("is not known where there are no records", async () => {
        serve("manifest.json", not_found);
        await load_page();
        expect([status().textContent, table().hidden]).toEqual(["—", true]);
    });
});
