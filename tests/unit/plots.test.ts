import { describe, expect, it } from "vitest";
import {
    bar_gap,
    cell_colors,
    cell_width,
    DARK_THEME,
    durations_figure,
    LIGHT_THEME,
    over_time_figure,
    round_up,
    status_grid_figure,
    status_grid_legend,
    timing_figure,
} from "../../src/plots.js";
import { OUTCOME_COLORS, type StatusGrid } from "../../src/stats.js";
import { SPANS, type Span, type Timing, type TimingSlot } from "../../src/timing.js";

const series = {
    bins: ["2026-10-15", "2026-10-16"],
    counts: { failed: [1, 0], succeeded: [4, 2], other: [0, 1], cancelled: [0, 0] },
};

describe("over_time_figure", () => {
    it("stacks one bar trace per outcome, failures first so they sit on the baseline", () => {
        const { data, layout } = over_time_figure(series, "daily", DARK_THEME, 1000);
        expect(data.map((trace: any) => trace.name)).toEqual([
            "Failed",
            "Succeeded",
            "Needs attention",
            "Cancelled or skipped",
        ]);
        expect((data[0] as any).y).toEqual([1, 0]);
        expect((data[0] as any).marker.color).toBe(OUTCOME_COLORS.failed);
        expect(layout.barmode).toBe("stack");
        expect((layout.title as any).text).toBe("Runs per day");
        expect((layout.xaxis as any).hoverformat).toBe("%a %b %-d, %Y");
        expect(layout.paper_bgcolor).toBe(DARK_THEME.surface);
    });

    it("names the bin it aggregates by", () => {
        expect((over_time_figure(series, "weekly", LIGHT_THEME, 1000).layout.title as any).text).toBe("Runs per week");
        const monthly = over_time_figure(series, "monthly", LIGHT_THEME, 1000).layout;
        expect((monthly.title as any).text).toBe("Runs per month");
        expect((monthly.xaxis as any).title.text).toBe("Month");
    });

    it("counts a few runs in whole numbers, and many in thousands", () => {
        const axis = (succeeded: number[]) =>
            over_time_figure({ ...series, counts: { ...series.counts, succeeded } }, "daily", DARK_THEME, 1000).layout
                .yaxis as any;
        expect(axis([4, 2])).toMatchObject({ dtick: 1, tickformat: "d" });
        expect(axis([4000, 2]).tickformat).toBe("~s");
        expect(axis([4000, 2]).dtick).toBeUndefined();
    });

    it("moves the legend below a narrow plot, and its title down out of the mode bar's row", () => {
        const wide = over_time_figure(series, "daily", DARK_THEME, 1000).layout;
        const narrow = over_time_figure(series, "daily", DARK_THEME, 390).layout;
        expect((wide.legend as any).yanchor).toBe("bottom");
        expect((narrow.legend as any).yanchor).toBe("top");
        expect((wide.title as any).yref).toBeUndefined();
        expect(narrow.title as any).toMatchObject({ yref: "paper", y: 1, yanchor: "bottom" });
    });
});

describe("bar_gap", () => {
    it("keeps bars at most 24 px across, within bounds", () => {
        expect(bar_gap(30, 1000)).toBeCloseTo(1 - 24 / (880 / 30));
        expect(bar_gap(3, 1000)).toBe(0.85);
        expect(bar_gap(365, 1000)).toBe(0.15);
        expect(bar_gap(0, 0)).toBe(0.15);
    });
});

describe("status_grid_figure", () => {
    const grid: StatusGrid = {
        rows: ["a/a", "b/b"],
        bins: ["2026-10-12", "2026-10-19"],
        cells: [
            [
                { state: "passing", succeeded: 2, failed: 0, runs: 2 },
                { state: "none", succeeded: 0, failed: 0, runs: 0 },
            ],
            [
                { state: "failed", succeeded: 3, failed: 1, runs: 5 },
                { state: "failed", succeeded: 0, failed: 1, runs: 1 },
            ],
        ],
        hidden_rows: 0,
    };

    it("draws each cell's state on a discrete color scale", () => {
        const { data } = status_grid_figure(grid, "weekly", DARK_THEME, 1000);
        const heatmap = data[0] as any;
        expect(heatmap.z).toEqual([
            [1, 0],
            [2, 2],
        ]);
        expect(heatmap.colorscale[0]).toEqual([0, DARK_THEME.empty_cell]);
        expect(heatmap.colorscale[heatmap.colorscale.length - 1]).toEqual([1, OUTCOME_COLORS.failed]);
        expect(heatmap.text[1][0]).toBe(
            "b/b<br>Week of 2026-10-12<br>5 runs: 3 succeeded, 1 failed<br>Success rate 75%"
        );
        expect(heatmap.text[0][1]).toBe("a/a<br>Week of 2026-10-19<br>No runs");
        expect(heatmap.text[1][1]).toBe("b/b<br>Week of 2026-10-19<br>1 run: 0 succeeded, 1 failed<br>Success rate 0%");
    });

    it("draws a name holding markup as text", () => {
        const name = '<a href="https://evil.invalid">Sign in & "view"</a>';
        const text = '&lt;a href="https://evil.invalid"&gt;Sign in &amp; "view"&lt;/a&gt;';
        const heatmap = status_grid_figure({ ...grid, rows: [name, "b/b"] }, "daily", DARK_THEME, 1000).data[0] as any;
        expect(heatmap.y).toEqual([text, "b/b"]);
        expect(heatmap.text[0][0]).toContain(`${text}<br>2026-10-12`);
        const groups = [{ key: "a", label: name, durations: [60], median: 60 }];
        const box = durations_figure(groups, DARK_THEME, false, 1000).data[0] as any;
        expect([box.name, box.text]).toEqual([text, [`${text}<br>Median 1m`]]);
    });

    it("keeps names out of the templates that Plotly fills in", () => {
        const groups = [{ key: "a", label: "%{x:300000000}", durations: [60], median: 60 }];
        const box = durations_figure(groups, DARK_THEME, false, 1000).data[0] as any;
        expect(box.hovertemplate).toBe("%{text}<extra></extra>");
    });

    it("narrows the gaps between narrow cells, which would otherwise not be drawn", () => {
        const days = (count: number): StatusGrid => ({
            ...grid,
            bins: Array.from({ length: count }, () => "2026-10-12"),
        });
        const gap = (count: number, width: number) =>
            (status_grid_figure(days(count), "daily", DARK_THEME, width).data[0] as any).xgap;
        expect([gap(30, 1000), gap(90, 560), gap(90, 390), gap(365, 1280)]).toEqual([2, 1, 0, 0]);
        expect(cell_width(days(365), 390)).toBeLessThan(1);
        expect(cell_width(days(0), 10)).toBe(0);
    });

    it("says how many rows it left out", () => {
        const title = (status_grid_figure({ ...grid, hidden_rows: 3 }, "daily", LIGHT_THEME, 1000).layout.title as any)
            .text;
        expect(title).toBe("Status per day (busiest 2 of 5)");
    });

    it("does not rate a cell without succeeded or failed runs", () => {
        const cancelled: StatusGrid = {
            ...grid,
            rows: ["a/a"],
            bins: ["2026-10-12"],
            cells: [[{ state: "none", succeeded: 0, failed: 0, runs: 2 }]],
        };
        const heatmap = status_grid_figure(cancelled, "daily", DARK_THEME, 1000).data[0] as any;
        expect(heatmap.text[0][0]).toBe("a/a<br>2026-10-12<br>2 runs: 0 succeeded, 0 failed");
    });

    it("has a labeled legend entry per state, in the theme's colors", () => {
        expect(status_grid_legend(LIGHT_THEME).map((entry) => [entry.label, entry.color])).toEqual([
            ["No runs that succeeded or failed", LIGHT_THEME.empty_cell],
            ["All succeeded", OUTCOME_COLORS.succeeded],
            ["Any failed", OUTCOME_COLORS.failed],
        ]);
        expect(cell_colors(DARK_THEME).none).toBe(DARK_THEME.empty_cell);
    });
});

describe("durations_figure", () => {
    const groups = [
        { key: "a", label: "Slow", durations: [600, 1200], median: 900 },
        { key: "b", label: "Fast", durations: [30], median: 30 },
    ];

    it("draws a box per workflow in minutes, in the series hue", () => {
        const { data, layout } = durations_figure(groups, LIGHT_THEME, false, 1000);
        expect(data.map((trace: any) => trace.name)).toEqual(["Slow", "Fast"]);
        expect((data[0] as any).x).toEqual([10, 20]);
        expect((data[0] as any).marker.color).toBe(LIGHT_THEME.series);
        expect((data[0] as any).text).toEqual(["Slow<br>Median 15m", "Slow<br>Median 15m"]);
        expect((layout.xaxis as any).type).toBe("linear");
    });

    it("can use a log scale", () => {
        expect((durations_figure(groups, DARK_THEME, true, 400).layout.xaxis as any).type).toBe("log");
    });
});

describe("round_up", () => {
    it.each([
        [0, 0.1],
        [0.17, 0.2],
        [0.3, 0.3],
        [0.9, 1],
        [1, 1],
        [2.1, 3],
        [7, 10],
        [31, 50],
    ])("ends an axis that reaches %s on %s", (value, expected) => {
        expect(round_up(value)).toBe(expected);
    });
});

describe("timing_figure", () => {
    const quiet: TimingSlot = {
        scheduled: 0,
        other: 0,
        waiting: 0,
        most: 0,
        busiest: [],
        workflows: 0,
        due: [],
    };
    function timing(span: Span, lanes: Record<string, Record<number, Partial<TimingSlot>>>, hidden_lanes = 0): Timing {
        const count = SPANS[span].minutes / SPANS[span].slot;
        return {
            span,
            hidden_lanes,
            lanes: Object.entries(lanes).map(([label, slots]) => ({
                label,
                runs: 1,
                slots: Array.from({ length: count }, (_, index) => ({ ...quiet, ...slots[index] })),
            })),
        };
    }
    const busy: Partial<TimingSlot> = {
        scheduled: 2,
        other: 0.5,
        waiting: 0.25,
        most: 4,
        busiest: [
            { label: "con/<b>x</b> · Tests", runs: 12, median_wait: 5 },
            { label: "con/y · Lint", runs: 1, median_wait: 720 },
        ],
        workflows: 2,
        due: [{ minute: 15, label: "con/y · Lint", runs: 30, median_delay: 420 }],
    };

    it("draws a lane per entry, all to the same scale, with scheduled runs on the baseline", () => {
        const figure = timing_figure(timing("day", { con: { 1: busy }, dandi: {} }), "organization", DARK_THEME, 1000);
        const data = figure.data as any[];
        const layout = figure.layout as any;
        expect(data.map((trace) => [trace.name, trace.yaxis, trace.showlegend]).slice(0, 5)).toEqual([
            ["Scheduled", "y", true],
            ["Triggered otherwise", "y", true],
            ["Waiting to start", "y", true],
            ["Due by cron", "y", true],
            ["Scheduled", "y2", false],
        ]);
        expect(data[0].marker.color).toBe(DARK_THEME.series);
        expect([data[0].x[1], data[0].y[1], data[1].y[1], data[2].y[1]]).toEqual([15, 2, 0.5, 0.25]);
        expect(layout.yaxis.range).toEqual(layout.yaxis2.range);
        expect(layout.yaxis.ticktext).toEqual(["0", "3"]);
        expect(layout.xaxis.anchor).toBe("y2");
        expect(layout.annotations.map((annotation: any) => annotation.text)).toEqual(["con", "dandi"]);
        expect(layout.title.text).toBe("Jobs at once by time of day (UTC)");
    });

    it("marks when workflows are due, each time once", () => {
        const twice = { ...busy, due: [busy.due![0], { ...busy.due![0], label: "con/z · Nightly" }] };
        const data = timing_figure(timing("day", { con: { 1: twice } }), "organization", DARK_THEME, 1000)
            .data as any[];
        expect(data[3].x).toEqual([15]);
        expect(data[2].hovertext[1]).toContain("▼ 00:15, 30×, 7m late: con/y · Lint<br>▼ 00:15, 30×, 7m late: con/z");
    });

    it("describes each slot, names drawn as text", () => {
        const hover = (span: Span, slot: number, entry: Partial<TimingSlot> = busy) =>
            (
                timing_figure(timing(span, { con: { [slot]: entry } }), "none", DARK_THEME, 1000).data[2] as any
            ).hovertext[slot].split("<br>");
        expect(hover("day", 1)).toEqual([
            "<b>con</b>",
            "00:10–00:20 UTC",
            "2.8 jobs at once on average, 4 at the busiest",
            "2 scheduled, 0.5 otherwise, 0.3 waiting",
            "12 runs, waited 5s: con/&lt;b&gt;x&lt;/b&gt; · Tests",
            "1 run, waited 12m: con/y · Lint",
            "▼ 00:15, 30×, 7m late: con/y · Lint",
        ]);
        expect(hover("hour", 7, {})).toEqual(["<b>con</b>", ":07", "No runs"]);
        expect(hover("week", 47, {})[1]).toBe("Tue 23:00–00:00 UTC");
        const many = { ...busy, due: Array.from({ length: 8 }, () => busy.due![0]) };
        expect(hover("day", 1, many).slice(-2)).toEqual(["▼ 00:15, 30×, 7m late: con/y · Lint", "▼ and 3 more"]);
    });

    it("says how many more workflows there are in a slot than it lists", () => {
        const entry = { ...busy, workflows: 9, due: [] };
        const data = timing_figure(timing("day", { con: { 1: entry } }), "none", DARK_THEME, 1000).data as any[];
        expect(data[2].hovertext[1].split("<br>").pop()).toBe("and 7 more workflows");
    });

    it("shortens names that would run off a narrow screen, after what matters about them", () => {
        const label = "organization/a-repository-with-a-long-name · Integration tests";
        const entry = { ...busy, busiest: [{ label, runs: 3, median_wait: 60 }] };
        const hover = (width: number) =>
            (timing_figure(timing("day", { con: { 1: entry } }), "none", DARK_THEME, width).data[2] as any)
                .hovertext[1];
        expect(hover(1000)).toContain(`3 runs, waited 1m: ${label}`);
        expect(hover(390)).toMatch(/3 runs, waited 1m: organization\/a-repository-with-\S*…<br>/);
    });

    it("has a legend entry for the marks wherever the first of them is", () => {
        const legend = (lanes: Record<string, Record<number, Partial<TimingSlot>>>) =>
            (timing_figure(timing("day", lanes), "organization", DARK_THEME, 1000).data as any[])
                .filter((trace) => trace.name === "Due by cron")
                .map((trace) => trace.showlegend);
        expect(legend({ con: {}, dandi: { 1: busy }, other: { 1: busy } })).toEqual([false, true, false]);
        expect(legend({ con: {} })).toEqual([false]);
    });

    it("labels the axis of each span, sparsely on a narrow plot", () => {
        const ticks = (span: Span, width: number) =>
            (timing_figure(timing(span, { con: {} }), "none", DARK_THEME, width).layout.xaxis as any).ticktext;
        expect(ticks("hour", 1000).slice(0, 3)).toEqual([":00", ":05", ":10"]);
        expect(ticks("hour", 390)).toEqual([":00", ":15", ":30", ":45"]);
        expect(ticks("day", 390)).toEqual(["00:00", "06:00", "12:00", "18:00"]);
        expect(ticks("week", 1000)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    });

    it("says how many lanes it left out, and grows with those it has", () => {
        const many = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`org-${index}`, {}]));
        const tall = timing_figure(timing("day", many, 3), "organization", LIGHT_THEME, 1000).layout as any;
        expect(tall.title.text).toBe("Jobs at once by time of day (UTC), busiest 12 of 15 organizations");
        const narrow = timing_figure(timing("day", many, 3), "organization", LIGHT_THEME, 390).layout as any;
        expect(narrow.title.text).toBe("Jobs at once by time of day (UTC)<br>busiest 12 of 15 organizations");
        const short = timing_figure(timing("day", { con: {} }), "organization", LIGHT_THEME, 1000).layout;
        expect(tall.height).toBeGreaterThan(short.height!);
    });
});
