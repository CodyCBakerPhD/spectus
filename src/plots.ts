/**
 * Plotly figures: pure functions from summaries (see stats.ts) and a theme to the data and layout Plotly draws.
 *
 * Outcomes wear the fixed status colors in both themes, each with a legend entry or a labeled badge beside it so that
 * none is told by color alone.  Gridlines and axes are hairlines one step off the surface; the data is the only thing
 * allowed to be loud.
 */

import type { Data, Layout } from "plotly.js";
import { escape_plot_text, format_average, format_count, format_duration, format_percent } from "./format.js";
import {
    type Aggregation,
    type CellState,
    CELL_LABELS,
    CELL_STATES,
    type DurationGroup,
    OUTCOME_COLORS,
    OUTCOME_LABELS,
    OUTCOMES,
    type OutcomesOverTime,
    type StatusGrid,
    success_rate,
} from "./stats.js";
import {
    format_minute,
    type Lanes,
    type Span,
    SPANS,
    type Timing,
    type TimingLane,
    type TimingSlot,
} from "./timing.js";

/** The page's colors, mirroring the custom properties of styles.css. */
export interface Theme {
    name: "dark" | "light";
    bg: string;
    surface: string;
    border: string;
    text: string;
    text_secondary: string;
    /** The single hue of one-series charts, from the blue of the categorical palette. */
    series: string;
    /** What is shown only as context for that series: a neutral gray, apart from it in any kind of color vision. */
    context: string;
    /** Runs waiting to start, from the orange of the categorical palette. */
    waiting: string;
    /** A grid cell without runs, one step off the surface. */
    empty_cell: string;
}

export const DARK_THEME: Theme = {
    name: "dark",
    bg: "#1a1a2e",
    surface: "#16213e",
    border: "#2a2a4a",
    text: "#e0e0e0",
    text_secondary: "#a0a0b0",
    series: "#3987e5",
    context: "#75737c",
    waiting: "#eb6834",
    empty_cell: "#1f2c4c",
};

export const LIGHT_THEME: Theme = {
    name: "light",
    bg: "#f5f7fa",
    surface: "#ffffff",
    border: "#d1d9e0",
    text: "#1a1a2e",
    text_secondary: "#5a6580",
    series: "#2a78d6",
    context: "#8f8f99",
    waiting: "#eb6834",
    empty_cell: "#eef1f5",
};

/** The colors of the status grid's cell states: nothing, all passed, any failed. */
export function cell_colors(theme: Theme): Record<CellState, string> {
    return {
        none: theme.empty_cell,
        passing: OUTCOME_COLORS.succeeded,
        failed: OUTCOME_COLORS.failed,
    };
}

export interface Figure {
    data: Data[];
    layout: Partial<Layout>;
}

const FONT = "'Source Sans 3', -apple-system, sans-serif";
/** Below this width, in pixels, a legend no longer fits on one row beside a plot's title. */
const NARROW_PLOT_WIDTH = 640;
/** The thickest a bar may be drawn, in pixels; what is left of its slot is air. */
const MAXIMUM_BAR_WIDTH = 24;
/** Up to this many runs in the tallest bar, every whole number gets a tick; left to itself, Plotly adds fractions. */
const MAXIMUM_COUNT_WITH_UNIT_TICKS = 8;

function axis(theme: Theme, title: string) {
    return {
        title: { text: title, font: { color: theme.text_secondary, size: 13 } },
        gridcolor: theme.border,
        linecolor: theme.border,
        zerolinecolor: theme.border,
        tickfont: { color: theme.text_secondary },
        automargin: true,
    };
}

/**
 * What every figure shares.  A narrow plot has its title set just above the plotting area rather than in the top
 * row, which the mode bar spans on a touch device, where it is always on show.
 */
function base_layout(theme: Theme, title: string, plot_width: number): Partial<Layout> {
    const narrow = plot_width < NARROW_PLOT_WIDTH;
    const placement = narrow ? { yref: "paper" as const, y: 1, yanchor: "bottom" as const, pad: { b: 12 } } : {};
    return {
        title: { text: title, font: { size: 17, color: theme.text }, ...placement },
        paper_bgcolor: theme.surface,
        plot_bgcolor: theme.surface,
        font: { family: FONT, color: theme.text },
        hoverlabel: { bgcolor: theme.bg, bordercolor: theme.border, font: { color: theme.text, family: FONT } },
        margin: { l: 64, r: 24, t: narrow ? 84 : 72, b: 56 },
    };
}

const BIN_NAMES: Record<Aggregation, string> = { daily: "day", weekly: "week", monthly: "month" };
const BIN_HOVER_FORMATS: Record<Aggregation, string> = {
    daily: "%a %b %-d, %Y",
    weekly: "Week of %b %-d, %Y",
    monthly: "%B %Y",
};
const BIN_AXIS_TITLES: Record<Aggregation, string> = { daily: "Date", weekly: "Week", monthly: "Month" };

/** The gap between bars that keeps each at most MAXIMUM_BAR_WIDTH across a plot of the given width. */
export function bar_gap(bars: number, plot_width: number): number {
    const slot = Math.max(plot_width - 120, 1) / Math.max(bars, 1);
    return Math.min(0.85, Math.max(0.15, 1 - MAXIMUM_BAR_WIDTH / slot));
}

/** Runs per bin as bars stacked by outcome, failures on the baseline. */
export function over_time_figure(
    series: OutcomesOverTime,
    aggregation: Aggregation,
    theme: Theme,
    plot_width: number
): Figure {
    const data: Data[] = OUTCOMES.map((outcome) => ({
        type: "bar",
        name: OUTCOME_LABELS[outcome],
        x: series.bins,
        y: series.counts[outcome],
        marker: { color: OUTCOME_COLORS[outcome], line: { color: theme.surface, width: 1 } },
        hovertemplate: `%{y:,}<extra>${OUTCOME_LABELS[outcome]}</extra>`,
    }));
    const narrow = plot_width < NARROW_PLOT_WIDTH;
    const tallest = Math.max(
        0,
        ...series.bins.map((_, bin) => OUTCOMES.reduce((sum, outcome) => sum + series.counts[outcome][bin], 0))
    );
    const ticks = tallest <= MAXIMUM_COUNT_WITH_UNIT_TICKS ? { dtick: 1, tickformat: "d" } : { tickformat: "~s" };
    // Rounded data-ends; the option is newer than the type definitions
    const layout: Partial<Layout> & { barcornerradius: number } = {
        ...base_layout(theme, `Runs per ${BIN_NAMES[aggregation]}`, plot_width),
        barmode: "stack",
        barcornerradius: 4,
        bargap: bar_gap(series.bins.length, plot_width),
        hovermode: "x unified",
        margin: { l: 64, r: 24, t: narrow ? 84 : 72, b: narrow ? 150 : 56 },
        // Above the plot, unless it is too narrow for the legend to fit on one row there
        legend: {
            orientation: "h",
            x: 0.5,
            xanchor: "center",
            y: narrow ? -0.3 : 1.02,
            yanchor: narrow ? "top" : "bottom",
            font: { color: theme.text_secondary },
            traceorder: "normal",
        },
        xaxis: {
            ...axis(theme, BIN_AXIS_TITLES[aggregation]),
            type: "date",
            hoverformat: BIN_HOVER_FORMATS[aggregation],
            showgrid: false,
        },
        yaxis: { ...axis(theme, "Runs"), rangemode: "tozero", ...ticks },
    };
    return { data, layout };
}

function cell_hover(row: string, bin: string, cell: StatusGrid["cells"][number][number], aggregation: Aggregation) {
    const period = aggregation === "weekly" ? `Week of ${bin}` : bin;
    if (cell.runs === 0) return `${row}<br>${period}<br>No runs`;
    const rate = success_rate(cell.succeeded, cell.failed);
    return (
        `${row}<br>${period}<br>${format_count(cell.runs)} run${cell.runs === 1 ? "" : "s"}: ` +
        `${format_count(cell.succeeded)} succeeded, ${format_count(cell.failed)} failed` +
        (rate === null ? "" : `<br>Success rate ${format_percent(rate)}`)
    );
}

/** How wide a character of a row label is at most, on average, and how much else there is beside the cells, in pixels. */
const LABEL_CHARACTER_WIDTH = 6.5;
const GRID_MARGIN = 40;

/** How wide the cells of a status grid come out, in pixels, as far as that can be told before it is drawn. */
export function cell_width(grid: StatusGrid, plot_width: number): number {
    const labels = Math.max(0, ...grid.rows.map((row) => row.length)) * LABEL_CHARACTER_WIDTH;
    return Math.max(0, plot_width - labels - GRID_MARGIN) / Math.max(grid.bins.length, 1);
}

/** The gap between cells that leaves something of them: Plotly draws nothing of a cell no wider than its gap. */
function cell_gap(width: number): number {
    if (width >= 8) return 2;
    return width >= 4 ? 1 : 0;
}

/** Whether each row passed or failed in each bin, as a grid of status-colored cells. */
export function status_grid_figure(
    grid: StatusGrid,
    aggregation: Aggregation,
    theme: Theme,
    plot_width: number
): Figure {
    const labels = grid.rows.map(escape_plot_text);
    const colors = cell_colors(theme);
    const steps = CELL_STATES.length;
    // A discrete scale: each state owns an equal band of [0, 1], its own color across the whole band
    const colorscale = CELL_STATES.flatMap((state, index) => [
        [index / steps, colors[state]],
        [(index + 1) / steps, colors[state]],
    ]) as Array<[number, string]>;
    const data: Data[] = [
        {
            type: "heatmap",
            x: grid.bins,
            y: labels,
            z: grid.cells.map((row) => row.map((cell) => CELL_STATES.indexOf(cell.state))),
            zmin: -0.5,
            zmax: steps - 0.5,
            colorscale,
            showscale: false,
            xgap: cell_gap(cell_width(grid, plot_width)),
            ygap: 2,
            text: grid.cells.map((row, row_index) =>
                row.map((cell, column) => cell_hover(labels[row_index], grid.bins[column], cell, aggregation))
            ) as unknown as string[],
            hovertemplate: "%{text}<extra></extra>",
        },
    ];
    const title =
        grid.hidden_rows > 0
            ? `Status per ${BIN_NAMES[aggregation]} (busiest ${grid.rows.length} of ${grid.rows.length + grid.hidden_rows})`
            : `Status per ${BIN_NAMES[aggregation]}`;
    const layout: Partial<Layout> = {
        ...base_layout(theme, title, plot_width),
        height: Math.max(220, 130 + grid.rows.length * 26),
        xaxis: { ...axis(theme, ""), type: "date", showgrid: false, hoverformat: "%b %-d, %Y" },
        yaxis: { ...axis(theme, ""), autorange: "reversed", showgrid: false, type: "category" },
    };
    return { data, layout };
}

/** The legend of the status grid: one labeled swatch per cell state. */
export function status_grid_legend(theme: Theme): Array<{ state: CellState; label: string; color: string }> {
    const colors = cell_colors(theme);
    return CELL_STATES.map((state) => ({ state, label: CELL_LABELS[state], color: colors[state] }));
}

/** The spread of each workflow's run durations as horizontal box plots, slowest median on top. */
export function durations_figure(
    groups: DurationGroup[],
    theme: Theme,
    log_scale: boolean,
    plot_width: number
): Figure {
    const data: Data[] = groups.map((group) => ({
        type: "box",
        name: escape_plot_text(group.label),
        x: group.durations.map((seconds) => seconds / 60),
        orientation: "h",
        boxpoints: "outliers",
        marker: { color: theme.series, size: 5 },
        line: { color: theme.series, width: 1.5 },
        fillcolor: `${theme.series}33`,
        showlegend: false,
        // Not within the template, where Plotly would read a name such as "%{x}" as a part of that
        text: group.durations.map(() => `${escape_plot_text(group.label)}<br>Median ${format_duration(group.median)}`),
        hovertemplate: "%{text}<extra></extra>",
    }));
    const layout: Partial<Layout> = {
        ...base_layout(theme, "Run duration per workflow", plot_width),
        height: Math.max(260, 140 + groups.length * 34),
        xaxis: { ...axis(theme, "Minutes"), type: log_scale ? "log" : "linear", rangemode: "tozero" },
        yaxis: { ...axis(theme, ""), autorange: "reversed", showgrid: false, type: "category" },
    };
    return { data, layout };
}

// ── Run timing ───────────────────────────────────────────────────────────────

/** From top to bottom of a lane, in pixels: its name, the marks of when its workflows are due, and its bars. */
function lane_heights(lanes: number): { name: number; due: number; bars: number } {
    const name = 24;
    const due = 14;
    // Few lanes share the height a plot has anyway; many make it taller
    return { name, due, bars: Math.min(120, Math.max(54, Math.floor(320 / lanes) - name - due)) };
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SPAN_TITLES: Record<Span, string> = {
    hour: "by minute of the hour",
    day: "by time of day (UTC)",
    week: "by time of the week (UTC)",
};
const LANE_NAMES: Record<Lanes, string> = {
    none: "",
    organization: "organizations",
    repository: "repositories",
    workflow: "workflows",
};

/** Where the axis of a span is labeled, in minutes from its start. */
function span_ticks(span: Span, narrow: boolean): { tickvals: number[]; ticktext: string[] } {
    const step = { hour: narrow ? 15 : 5, day: narrow ? 360 : 120, week: 1440 }[span];
    const tickvals = Array.from({ length: SPANS[span].minutes / step }, (_, index) => index * step);
    const text = (minute: number) => {
        if (span === "hour") return `:${String(minute).padStart(2, "0")}`;
        return span === "week" ? WEEKDAYS[minute / 1440] : format_minute(minute);
    };
    return { tickvals, ticktext: tickvals.map(text) };
}

/** A minute of a span, as it is written in hover labels. */
function moment_name(span: Span, minute: number): string {
    if (span === "hour") return `:${String(minute).padStart(2, "0")}`;
    const day = span === "week" ? `${WEEKDAYS[Math.floor(minute / 1440)]} ` : "";
    return day + format_minute(minute % 1440);
}

/** A name as it is drawn in a hover label, which is not wrapped and would run off a narrow screen. */
function hover_name(name: string, narrow: boolean): string {
    const longest = narrow ? 34 : 90;
    return escape_plot_text(name.length > longest ? `${name.slice(0, longest - 1)}…` : name);
}

function slot_hover(lane: TimingLane, index: number, span: Span, narrow: boolean): string {
    const slot = lane.slots[index];
    const start = index * SPANS[span].slot;
    const until = span === "hour" ? "" : `–${format_minute((start + SPANS[span].slot) % 1440)} UTC`;
    const lines = [`<b>${hover_name(lane.label, narrow)}</b>`, `${moment_name(span, start)}${until}`];
    if (slot.most === 0) lines.push("No runs");
    else {
        const average = slot.scheduled + slot.other + slot.waiting;
        lines.push(
            `${format_average(average)} jobs at once on average, ${format_count(slot.most)} at the busiest`,
            `${format_average(slot.scheduled)} scheduled, ${format_average(slot.other)} otherwise, ` +
                `${format_average(slot.waiting)} waiting`,
            // What matters comes before the name, which may be long
            ...slot.busiest.map(
                ({ label, runs, median_wait }) =>
                    `${format_count(runs)} run${runs === 1 ? "" : "s"}, waited ${format_duration(median_wait)}: ` +
                    hover_name(label, narrow)
            )
        );
        if (slot.workflows > slot.busiest.length) {
            lines.push(`and ${format_count(slot.workflows - slot.busiest.length)} more workflows`);
        }
    }
    const listed = slot.due.slice(0, 5);
    lines.push(
        ...listed.map(
            (due) =>
                `▼ ${moment_name(span, due.minute)}, ${format_count(due.runs)}×, ` +
                `${format_duration(due.median_delay)} late: ${hover_name(due.label, narrow)}`
        )
    );
    if (slot.due.length > listed.length) lines.push(`▼ and ${slot.due.length - listed.length} more`);
    return lines.join("<br>");
}

/** The smallest of 0.1, 0.2, 0.3, 0.5, 1, 2, 3, 5, 10, … that is no less than a value, to end an axis on. */
export function round_up(value: number): number {
    if (value <= 0.1) return 0.1;
    const power = Math.floor(Math.log10(value));
    // Divided rather than multiplied by a tenth, which has no exact representation
    const scaled = (factor: number) => (power < 0 ? factor / 10 ** -power : factor * 10 ** power);
    return [1, 2, 3, 5, 10].map(scaled).find((candidate) => candidate >= value)!;
}

/**
 * How many jobs there are at once over the course of an hour, a day, or a week: a lane per organization, repository, or
 * workflow, all to the same scale, with a mark wherever a workflow's schedule is due.  Scheduled runs, which are the
 * ones that can be moved, stand out from those they share the time with, and so do runs still waiting to start.
 */
export function timing_figure(timing: Timing, lanes: Lanes, theme: Theme, plot_width: number): Figure {
    const narrow = plot_width < NARROW_PLOT_WIDTH;
    const { minutes, slot } = SPANS[timing.span];
    const count = timing.lanes.length;
    const lane = lane_heights(count);
    const lane_height = lane.name + lane.due + lane.bars;
    const plot_height = count * lane_height;
    const top = round_up(
        Math.max(
            ...timing.lanes.flatMap((lane) => lane.slots.map((entry) => entry.scheduled + entry.other + entry.waiting))
        )
    );
    const x = timing.lanes[0].slots.map((_, index) => (index + 0.5) * slot);
    const series = [
        { name: "Scheduled", color: theme.series, value: (entry: TimingSlot) => entry.scheduled },
        { name: "Triggered otherwise", color: theme.context, value: (entry: TimingSlot) => entry.other },
        { name: "Waiting to start", color: theme.waiting, value: (entry: TimingSlot) => entry.waiting },
    ];

    // A lane without marks has no legend entry for them
    const first_marked = timing.lanes.findIndex((row_lane) => row_lane.slots.some((entry) => entry.due.length > 0));
    const data = timing.lanes.flatMap((row_lane, row) => {
        const shared = { yaxis: row === 0 ? "y" : `y${row + 1}`, showlegend: row === 0 };
        const bars = series.map(({ name, color, value }, index) => ({
            ...shared,
            type: "bar",
            name,
            legendgroup: name,
            x,
            y: row_lane.slots.map(value),
            width: slot * 0.85,
            marker: { color },
            // The whole slot is described once, by the last of its bars
            ...(index < series.length - 1
                ? { hoverinfo: "skip" }
                : {
                      hovertext: row_lane.slots.map((_, position) =>
                          slot_hover(row_lane, position, timing.span, narrow)
                      ),
                      hoverinfo: "text",
                  }),
        }));
        const due = Array.from(new Set(row_lane.slots.flatMap((entry) => entry.due.map(({ minute }) => minute))));
        const marks = {
            ...shared,
            showlegend: row === first_marked,
            type: "scatter",
            mode: "markers",
            name: "Due by cron",
            legendgroup: "due",
            x: due,
            y: due.map(() => top * (1 + lane.due / lane.bars / 2)),
            marker: { symbol: "triangle-down", size: 9, color: theme.text },
            hoverinfo: "skip",
            cliponaxis: false,
        };
        return [...bars, marks];
    }) as unknown as Data[];

    const row_axes = Object.fromEntries(
        timing.lanes.map((_, row) => [
            row === 0 ? "yaxis" : `yaxis${row + 1}`,
            {
                ...axis(theme, ""),
                domain: [1 - (row + 1) / count, 1 - (row * lane_height + lane.name) / plot_height],
                range: [0, top * (1 + lane.due / lane.bars)],
                tickvals: [0, top],
                ticktext: ["0", format_average(top)],
                // Under the marks, the first of which is often due at the very start
                layer: "below traces",
            },
        ])
    );
    const shown = timing.hidden_lanes
        ? `${narrow ? "<br>" : ", "}busiest ${count} of ${format_count(count + timing.hidden_lanes)} ${LANE_NAMES[lanes]}`
        : "";
    const layout: Partial<Layout> = {
        ...base_layout(theme, `Jobs at once ${SPAN_TITLES[timing.span]}${shown}`, plot_width),
        height: plot_height + (narrow ? 84 + 130 : 84 + 48),
        margin: { l: 64, r: 24, t: 84, b: narrow ? 130 : 48 },
        barmode: "stack",
        hovermode: "x",
        // Above the lanes, or below them where the title already stands just above
        legend: {
            orientation: "h",
            x: 0.5,
            xanchor: "center",
            y: narrow ? -40 / plot_height : 1 + 4 / plot_height,
            yanchor: narrow ? "top" : "bottom",
            font: { color: theme.text_secondary },
            traceorder: "normal",
            itemclick: false,
            itemdoubleclick: false,
        },
        xaxis: {
            ...axis(theme, ""),
            range: [0, minutes],
            ...span_ticks(timing.span, narrow),
            anchor: (count === 1 ? "y" : `y${count}`) as "y",
        },
        annotations: timing.lanes.map((row_lane, row) => ({
            text: escape_plot_text(row_lane.label),
            showarrow: false,
            xref: "paper",
            x: 0,
            xanchor: "left",
            yref: "paper",
            y: 1 - (row * lane_height + lane.name) / plot_height,
            yanchor: "bottom",
            font: { color: theme.text, size: 13 },
        })),
        ...row_axes,
    };
    return { data, layout };
}
