/**
 * The page's entry module: wires the controls to the URL, loads the records the selection needs, and draws every
 * section from them.
 */

import Plotly from "plotly.js-dist-min";
import { init_configure } from "./configure.js";
import {
    data_files,
    latest_records,
    type Manifest,
    months_between,
    type ParsedKeepalive,
    RunLoader,
    select_repositories,
} from "./data.js";
import { kept_workflows, render_keepalive_table, render_remarks, summarize_keepalive } from "./keepalive.js";
import {
    escape_html,
    format_average,
    format_count,
    format_duration,
    format_percent,
    format_relative,
    format_timestamp,
} from "./format.js";
import {
    cell_width,
    DARK_THEME,
    durations_figure,
    type Figure,
    LIGHT_THEME,
    over_time_figure,
    status_grid_figure,
    status_grid_legend,
    type Theme,
    timing_figure,
} from "./plots.js";
import {
    type Aggregation,
    build_status_grid,
    durations_by_workflow,
    events_of,
    filter_runs,
    OUTCOME_LABELS,
    OUTCOMES,
    outcome_of,
    outcomes_over_time,
    success_rate,
    totals,
    workflow_statuses,
    type WorkflowStatus,
} from "./stats.js";
import {
    outcome_badge,
    render_sortable_table,
    repository_link,
    render_totals,
    run_link,
    type TableColumn,
} from "./tables.js";
import type { WorkflowRun } from "./data.js";
import { type Lanes, run_timing, type Span, workflow_timings, type WorkflowTiming } from "./timing.js";
import { describe_failure, is_same_source, not_a_source, parse_source, saved_source, source_url } from "./source.js";
import { read_item, write_item } from "./storage.js";
import { link_tabs, open_tab } from "./tabs.js";
import { read_test_injection } from "./test-injection.js";

declare const __APP_VERSION__: string;
declare const __GIT_HASH__: string;
declare const __REPOSITORY__: string;

const DAY_MS = 86400000;
const KEEPALIVE_GUIDE = "https://github.com/CodyCBakerPhD/spectus-scan/blob/main/docs/keepalive.md";
const PERIODS = ["7", "30", "90", "365"];
const AGGREGATIONS: Aggregation[] = ["daily", "weekly", "monthly"];
const LANES: Lanes[] = ["none", "organization", "repository", "workflow"];
/** Days narrower than this, in pixels, are drawn over one another, and failures among them lost; weeks are not. */
const NARROWEST_CELL = 1.5;
const SPAN_CHOICES: Span[] = ["hour", "day", "week"];

// ── State ────────────────────────────────────────────────────────────────────

interface State {
    /** The repository the records come from, as `owner/name`, or whatever else the address says; empty if none is set. */
    source: string;
    repository: string;
    period: string;
    event: string;
    log_scale: boolean;
    over_time_view: "plot" | "table";
    aggregation: Aggregation;
    status_show: "all" | "failing";
    grid_bin: "daily" | "weekly";
    durations_view: "plot" | "table";
    timing_view: "plot" | "table";
    lanes: Lanes;
    span: Span;
}

const DEFAULTS: State = {
    // The one saved on the con/figure tab
    source: saved_source(),
    repository: "all",
    period: "30",
    event: "all",
    log_scale: false,
    over_time_view: "plot",
    aggregation: "daily",
    status_show: "all",
    grid_bin: "daily",
    durations_view: "plot",
    timing_view: "plot",
    lanes: "organization",
    span: "day",
};

/** Each setting's URL parameter; a setting left at its default is kept out of the URL. */
const URL_PARAMS: Record<keyof State, string> = {
    source: "source",
    repository: "repo",
    period: "period",
    event: "event",
    log_scale: "log",
    over_time_view: "over_time",
    aggregation: "aggregation",
    status_show: "status",
    grid_bin: "grid",
    durations_view: "durations",
    timing_view: "timing",
    lanes: "lanes",
    span: "span",
};

const state: State = { ...DEFAULTS };
/** Null unless the page was opened through a `?test&...` link. */
const injection = read_test_injection(window.location.search);
/** The tab that is open.  Each is opened by going to its address, so it stays the same. */
let tab = "";
/** What loads the records of the source, which stays the same, too. */
let loader: RunLoader | null = null;
let manifest: Manifest | null = null;
/** Why there is nothing to show, if something failed to load. */
let load_error: string | null = null;
/** What was done to keep schedules alive; null while that is not known, or if it cannot be loaded. */
let keepalive: ParsedKeepalive | null = null;
let keepalive_failed = false;
let keepalive_loaded: Promise<void> = Promise.resolve();
/** Which part of the current selection failed to load, if only a part did. */
let missing_data: string | null = null;
/** The runs of the current selection and period, before the event filter; null until loaded. */
let selection_runs: WorkflowRun[] | null = null;
/** Every run in the period of the organizations in the selection, whichever of their repositories are selected. */
let organization_runs: WorkflowRun[] = [];
let load_generation = 0;

/** A loader of what a source holds, or of the sample records. */
function open_source(source: string): RunLoader {
    if (injection?.sample_data) {
        return new RunLoader(async (path) => (await import("./sample-data.js")).sample_response(path));
    }
    return new RunLoader((path) => fetch(`${source_url(source)}/${path}`));
}

/** Whether there is anything to show: nothing is asked for before a repository has been named. */
function has_source(): boolean {
    return state.source !== "" || injection?.sample_data === true;
}

// ── Theme ────────────────────────────────────────────────────────────────────

const PREFERS_DARK = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
let is_dark = true;
/** Whether the viewer chose a theme on this visit, which may not have been saved. */
let theme_was_chosen = false;

function theme(): Theme {
    return is_dark ? DARK_THEME : LIGHT_THEME;
}

/**
 * Applies the saved theme, or the browser's preference when none was saved, and follows changes to that preference
 * for as long as the viewer has not chosen a theme themselves.
 *
 * NOTE: the choice of theme must stay in sync with the inline anti-FOUC script in index.html.
 */
function init_theme() {
    const saved = read_item("theme");
    is_dark = saved === "dark" || saved === "light" ? saved === "dark" : PREFERS_DARK ? PREFERS_DARK.matches : true;
    apply_theme();
    PREFERS_DARK?.addEventListener("change", (event) => {
        if (theme_was_chosen || read_item("theme")) return;
        is_dark = event.matches;
        apply_theme();
        render_plots();
    });
}

function apply_theme() {
    document.documentElement.setAttribute("data-theme", is_dark ? "dark" : "light");
    const button = document.getElementById("theme_toggle_btn");
    if (!button) return;
    const label = is_dark ? "Switch to light mode" : "Switch to dark mode";
    // Dark → the sun, to switch to light; light → the moon
    button.innerHTML = is_dark
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zm0-13a1 1 0 0 0 1-1V2a1 1 0 1 0-2 0v1a1 1 0 0 0 1 1zm0 14a1 1 0 0 0-1 1v1a1 1 0 1 0 2 0v-1a1 1 0 0 0-1-1zm10-5a1 1 0 0 0 0-2h-1a1 1 0 1 0 0 2h1zM3 12a1 1 0 0 0-1-1H1a1 1 0 1 0 0 2h1a1 1 0 0 0 1-1zm15.36-6.36a1 1 0 0 0 0-1.41l-.71-.71a1 1 0 0 0-1.41 1.41l.71.71a1 1 0 0 0 1.41 0zM6.05 17.95a1 1 0 0 0-1.41 0l-.71.71a1 1 0 1 0 1.41 1.41l.71-.71a1 1 0 0 0 0-1.41zm12.02 2.12-.71-.71a1 1 0 0 0-1.41 1.41l.71.71a1 1 0 0 0 1.41-1.41zM5.34 5.64a1 1 0 0 0-1.41-1.41l-.71.71a1 1 0 1 0 1.41 1.41l.71-.71z"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/></svg>';
    button.setAttribute("aria-label", label);
    button.setAttribute("title", label);
}

function toggle_theme() {
    is_dark = !is_dark;
    theme_was_chosen = true;
    write_item("theme", is_dark ? "dark" : "light");
    apply_theme();
    render_plots();
}

// ── URL and controls ─────────────────────────────────────────────────────────

function parse_param<K extends keyof State>(key: K, value: string | null): State[K] | null {
    if (value === null) return null;
    const allowed: Partial<Record<keyof State, readonly string[]>> = {
        period: PERIODS,
        over_time_view: ["plot", "table"],
        aggregation: AGGREGATIONS,
        status_show: ["all", "failing"],
        grid_bin: ["daily", "weekly"],
        durations_view: ["plot", "table"],
        timing_view: ["plot", "table"],
        lanes: LANES,
        span: SPAN_CHOICES,
    };
    if (key === "log_scale") return (value === "true") as State[K];
    // One that names no repository is kept as it is, to say so rather than show the records of another
    if (key === "source") return (value.trim() ? (parse_source(value) ?? value) : DEFAULTS.source) as State[K];
    if (allowed[key] && !allowed[key]!.includes(value)) return null;
    return value as State[K];
}

/** Reads the settings from the URL into the state and the controls. */
function sync_from_url() {
    const params = new URLSearchParams(window.location.search);
    for (const key of Object.keys(DEFAULTS) as Array<keyof State>) {
        const value = parse_param(key, params.get(URL_PARAMS[key]));
        (state as unknown as Record<string, unknown>)[key] = value ?? DEFAULTS[key];
    }
    sync_controls();
}

function check_radio(name: string, value: string) {
    const radio = document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`);
    if (radio) radio.checked = true;
}

function sync_controls() {
    check_radio("period", state.period);
    check_radio("over_time_view", state.over_time_view);
    check_radio("aggregation", state.aggregation);
    check_radio("status_show", state.status_show);
    check_radio("grid_bin", state.grid_bin);
    check_radio("durations_view", state.durations_view);
    check_radio("timing_view", state.timing_view);
    check_radio("lanes", state.lanes);
    check_radio("span", state.span);
    const log_scale = document.getElementById("log_scale") as HTMLInputElement | null;
    if (log_scale) log_scale.checked = state.log_scale;
    ensure_option("repository_selector", state.repository, state.repository);
    ensure_option("event_filter", state.event, state.event);
    const data_link = document.getElementById("data_link") as HTMLAnchorElement | null;
    const repository = parse_source(state.source);
    if (data_link) {
        data_link.hidden = repository === null;
        data_link.href = repository ? `https://github.com/${repository}` : "";
    }
    document.querySelector('.page-content[data-tab="actions"]')?.classList.toggle("is-empty", !has_source());
    apply_view_visibility();
}

/** Selects an option of a <select>, adding it first if it is not there yet (a deep link ahead of the data). */
function ensure_option(select_id: string, value: string, label: string) {
    const select = document.getElementById(select_id) as HTMLSelectElement | null;
    if (!select) return;
    if (!Array.from(select.options).some((option) => option.value === value)) {
        select.append(new Option(label, value));
    }
    select.value = value;
}

/** An address of the page with other parameters. */
function address_with(params: URLSearchParams, hash = window.location.hash): string {
    // A bare `?test` stays bare, rather than becoming `?test=`
    const query = params.toString().replace(/=(?=&|$)/g, "");
    return window.location.pathname + (query ? `?${query}` : "") + hash;
}

/**
 * The address for the settings, leaving alone what else it carries, such as `?test`.  It always names the source, so that
 * whoever it is sent to sees the same.
 */
function current_address(): string {
    const params = new URLSearchParams(window.location.search);
    for (const key of Object.keys(DEFAULTS) as Array<keyof State>) {
        const is_usual = key === "source" ? !state.source || injection?.sample_data : state[key] === DEFAULTS[key];
        if (is_usual) params.delete(URL_PARAMS[key]);
        else params.set(URL_PARAMS[key], String(state[key]));
    }
    return address_with(params);
}

function push_url() {
    window.history.pushState({}, "", current_address());
    refresh_tab_links();
}

/** Has the tabs carry along the source of the address, unless it is the one that is saved, as they go by that anyway. */
function refresh_tab_links() {
    const params = new URLSearchParams(window.location.search);
    const named = parse_source(params.get(URL_PARAMS.source) ?? "");
    if (named && is_same_source(named, saved_source())) params.delete(URL_PARAMS.source);
    link_tabs(params.toString().replace(/=(?=&|$)/g, ""));
}

function apply_view_visibility() {
    const show = (id: string, visible: boolean) => {
        const element = document.getElementById(id);
        if (element) element.style.display = visible ? "" : "none";
    };
    show("over_time_plot", state.over_time_view === "plot");
    show("over_time_table", state.over_time_view === "table");
    show("durations_plot", state.durations_view === "plot");
    show("durations_table", state.durations_view === "table");
    show("timing_plot", state.timing_view === "plot");
    show("timing_table", state.timing_view === "table");
    show("timing_lanes", state.timing_view === "plot");
    show("timing_span", state.timing_view === "plot");
}

/** Opens and closes a settings panel: its button toggles it, and a click elsewhere or Escape closes it. */
function setup_settings_panel(button_id: string, panel_id: string) {
    const button = document.getElementById(button_id);
    const panel = document.getElementById(panel_id);
    if (!button || !panel) return;
    const set_open = (open: boolean) => {
        panel.classList.toggle("open", open);
        button.setAttribute("aria-expanded", String(open));
        panel.setAttribute("aria-hidden", String(!open));
    };
    button.addEventListener("click", (event) => {
        event.stopPropagation();
        set_open(!panel.classList.contains("open"));
    });
    document.addEventListener("click", (event) => {
        if (!panel.contains(event.target as Node | null) && !button.contains(event.target as Node | null)) {
            set_open(false);
        }
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") set_open(false);
    });
}

/** What a change of each control means: which setting it sets, and whether new data must be loaded for it. */
function on_change<K extends keyof State>(key: K, value: State[K], reload: boolean) {
    state[key] = value;
    push_url();
    apply_view_visibility();
    if (reload) void load_and_render();
    else render_all();
}

function bind_radios(name: string, key: keyof State, reload = false) {
    document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`).forEach((radio) => {
        radio.addEventListener("change", () => {
            if (radio.checked) on_change(key, radio.value as never, reload);
        });
    });
}

function bind_controls() {
    setup_settings_panel("settings_btn", "settings_panel");

    const repository = document.getElementById("repository_selector") as HTMLSelectElement | null;
    repository?.addEventListener("change", () => on_change("repository", repository.value, true));
    const event_filter = document.getElementById("event_filter") as HTMLSelectElement | null;
    event_filter?.addEventListener("change", () => on_change("event", event_filter.value, false));
    const log_scale = document.getElementById("log_scale") as HTMLInputElement | null;
    log_scale?.addEventListener("change", () => on_change("log_scale", log_scale.checked, false));

    bind_radios("period", "period", true);
    bind_radios("over_time_view", "over_time_view");
    bind_radios("aggregation", "aggregation");
    bind_radios("status_show", "status_show");
    bind_radios("grid_bin", "grid_bin");
    bind_radios("durations_view", "durations_view");
    bind_radios("timing_view", "timing_view");
    bind_radios("lanes", "lanes");
    bind_radios("span", "span");

    // Back and forward restore the settings of the entry they land on
    window.addEventListener("popstate", () => {
        const { repository, period } = state;
        sync_from_url();
        refresh_tab_links();
        if (state.repository !== repository || state.period !== period) void load_and_render();
        else render_all();
    });

    let resize_timer: ReturnType<typeof setTimeout> | undefined;
    window.addEventListener("resize", () => {
        clearTimeout(resize_timer);
        resize_timer = setTimeout(render_plots, 200);
    });
}

// ── Data ─────────────────────────────────────────────────────────────────────

function window_of(current: Manifest): { start: Date; end: Date } {
    const end = new Date(current.generated_at);
    return { start: new Date(end.getTime() - Number(state.period) * DAY_MS), end };
}

/** Fills the repository selector with what the source has. */
function populate_repositories(current: Manifest) {
    const select = document.getElementById("repository_selector") as HTMLSelectElement | null;
    if (!select) return;
    const repositories = select_repositories(current, "all");
    const owners = new Map<string, string[]>();
    for (const repository of repositories) {
        const owner = repository.split("/")[0];
        const names = owners.get(owner);
        if (names) names.push(repository);
        else owners.set(owner, [repository]);
    }
    select.innerHTML = "";
    select.append(new Option(`All repositories (${format_count(repositories.length)})`, "all"));
    for (const [owner, owned] of owners) {
        const group = document.createElement("optgroup");
        group.label = owner;
        group.append(new Option(`${owner} (all ${format_count(owned.length)})`, owner));
        for (const repository of owned) group.append(new Option(repository, repository));
        select.append(group);
    }
    ensure_option("repository_selector", state.repository, state.repository);
}

function window_bounds(current: Manifest): [Date, Date] {
    const { start, end } = window_of(current);
    return [start, end];
}

function populate_events(runs: WorkflowRun[]) {
    const select = document.getElementById("event_filter") as HTMLSelectElement | null;
    if (!select) return;
    select.innerHTML = "";
    select.append(new Option("All events", "all"));
    for (const event of events_of(runs)) select.append(new Option(event, event));
    ensure_option("event_filter", state.event, state.event);
}

function set_status(text: string) {
    const element = document.getElementById("data_status");
    if (element) element.textContent = text;
}

/** Loads the runs of the selected repositories and period, then draws everything; a newer load supersedes it. */
async function load_and_render(): Promise<void> {
    if (tab !== "actions") return;
    const generation = ++load_generation;
    const is_superseded = () => generation !== load_generation;
    try {
        await load(is_superseded);
    } catch (error) {
        if (is_superseded()) return;
        console.error(error);
        manifest = null;
        selection_runs = null;
        missing_data = null;
        load_error = describe_failure(state.source, error);
        render_all();
    }
}

async function load(is_superseded: () => boolean): Promise<void> {
    if (!has_source()) return;
    loader ??= open_source(state.source);
    if (!manifest) {
        selection_runs = null;
        missing_data = null;
        keepalive = null;
        keepalive_failed = false;
        const is_named = injection?.sample_data || parse_source(state.source);
        load_error = is_named ? null : not_a_source(state.source);
        render_all();
        if (load_error) return;
        const loaded = await loader.manifest();
        if (is_superseded()) return;
        manifest = loaded;
        populate_repositories(manifest);
        keepalive_loaded = load_keepalive(manifest, loader);
    } else if (keepalive_failed) keepalive_loaded = load_keepalive(manifest, loader);
    const { start, end } = window_of(manifest);
    const repositories = select_repositories(manifest, state.repository);
    const paths = data_files(manifest, repositories, months_between(start, end));
    if (!loader.has(paths)) {
        // What is on the page belongs to another selection
        selection_runs = null;
        load_error = null;
        missing_data = null;
        render_all();
    }
    const { runs, failed, unreadable } = await loader.load(paths);
    if (is_superseded()) return;
    const nothing_loaded = failed.length > 0 && failed.length === paths.length;
    load_error = nothing_loaded ? "Failed to load the workflow runs." : null;
    missing_data = nothing_loaded ? null : describe_missing(failed.length, paths.length, unreadable);
    // A file holds the runs of every repository of its owner
    const selected = new Set(repositories);
    organization_runs = filter_runs(latest_records(runs), { start, end, event: "all" });
    selection_runs = nothing_loaded ? null : organization_runs.filter((run) => selected.has(run.repository));
    populate_events(selection_runs ?? []);
    render_all();
}

/** Loads what was done to keep schedules alive, which nothing else on the page waits for. */
async function load_keepalive(current: Manifest, from: RunLoader): Promise<void> {
    if (!current.keepalive_at) return;
    let loaded: ParsedKeepalive | null = null;
    try {
        loaded = await from.keepalive();
    } catch (error) {
        console.error(error);
    }
    if (manifest !== current) return;
    keepalive = loaded;
    keepalive_failed = loaded === null;
    render_keepalive();
}

/** What to say when a part of the records could not be loaded or read, if one could not. */
function describe_missing(failed: number, files: number, unreadable: number): string | null {
    const problems = [
        ...(failed ? [`${failed} of ${files} data files failed to load`] : []),
        ...(unreadable ? [`${format_count(unreadable)} record${unreadable === 1 ? "" : "s"} could not be read`] : []),
    ];
    return problems.length ? `${problems.join(" and ")}, so runs are missing here.` : null;
}

// ── Rendering ────────────────────────────────────────────────────────────────

const PLOTLY_CONFIG: Partial<Plotly.Config> = {
    displaylogo: false,
    responsive: true,
    // Down to zooming, panning, resetting, and downloading, which leaves room beside a title on a narrow plot
    modeBarButtonsToRemove: [
        "select2d",
        "lasso2d",
        "autoScale2d",
        "zoomIn2d",
        "zoomOut2d",
    ] as Plotly.ModeBarDefaultButtons[],
    toImageButtonOptions: { format: "png", filename: "spectus" },
};

/** Draws a figure into its container, or a message in its place when there is nothing to draw. */
function draw(id: string, figure: Figure | null, message: string) {
    const element = document.getElementById(id);
    if (!element || element.style.display === "none") return;
    if (!figure) {
        Plotly.purge(element);
        element.innerHTML = `<div class="plot-empty">${escape_html(message)}</div>`;
        return;
    }
    element.innerHTML = "";
    Plotly.newPlot(element, figure.data, figure.layout, PLOTLY_CONFIG).catch((error: unknown) => {
        console.error(error);
        element.innerHTML = `<div class="plot-empty">Failed to draw this plot.</div>`;
    });
}

function visible_runs(): WorkflowRun[] {
    return filter_runs(selection_runs ?? [], { start: new Date(0), end: new Date(8.64e15), event: state.event });
}

function empty_message(): string {
    if (load_error) return load_error;
    if (!manifest || selection_runs === null) return "Loading…";
    if (Object.keys(manifest.repositories).length === 0) return "No workflow runs have been recorded yet.";
    return "No finished runs in this period.";
}

function render_plots() {
    if (tab !== "actions" || !has_source()) return;
    const runs = visible_runs();
    const current = manifest;
    const message = empty_message();
    if (!current || runs.length === 0) {
        draw("over_time_plot", null, message);
        draw("grid_plot", null, message);
        draw("durations_plot", null, message);
        draw("timing_plot", null, message);
        render_grid_legend(false);
        return;
    }
    const { start, end } = window_of(current);
    // How wide each plot is drawn decides how thick its bars may be and where its title and legend go
    const width = (id: string) => document.getElementById(id)?.offsetWidth || 800;
    const series = outcomes_over_time(runs, start, end, state.aggregation);
    draw("over_time_plot", over_time_figure(series, state.aggregation, theme(), width("over_time_plot")), message);
    let grid_bin = state.grid_bin;
    let grid = build_status_grid(runs, start, end, grid_bin);
    if (grid_bin === "daily" && cell_width(grid, width("grid_plot")) < NARROWEST_CELL) {
        grid_bin = "weekly";
        grid = build_status_grid(runs, start, end, grid_bin);
    }
    draw("grid_plot", status_grid_figure(grid, grid_bin, theme(), width("grid_plot")), message);
    const groups = durations_by_workflow(runs);
    const durations = groups.length
        ? durations_figure(groups, theme(), state.log_scale, width("durations_plot"))
        : null;
    draw("durations_plot", durations, "No timed runs in this period.");
    if (state.timing_view === "plot") {
        const timing = run_timing(runs, start, end, state.span, state.lanes);
        const figure = timing.lanes.length ? timing_figure(timing, state.lanes, theme(), width("timing_plot")) : null;
        draw("timing_plot", figure, "No timed runs in this period.");
    }
    render_grid_legend(true);
}

function render_grid_legend(visible: boolean) {
    const legend = document.getElementById("grid_legend");
    if (!legend) return;
    legend.innerHTML = visible
        ? status_grid_legend(theme())
              .map(
                  ({ state: cell, label, color }) =>
                      `<span class="grid-legend-item" data-state="${cell}">` +
                      `<span class="grid-legend-swatch" style="background:${color}"></span>${escape_html(label)}</span>`
              )
              .join("")
        : "";
}

function render_tables() {
    const runs = visible_runs();
    const current = manifest;
    const over_time_table = document.getElementById("over_time_table");
    if (over_time_table) {
        const series = current ? outcomes_over_time(runs, ...window_bounds(current), state.aggregation) : null;
        const rows = (selection_runs && series ? series.bins : []).map((bin, index) => ({
            bin,
            counts: Object.fromEntries(OUTCOMES.map((outcome) => [outcome, series!.counts[outcome][index]])),
        }));
        const label = { daily: "Date", weekly: "Week of", monthly: "Month" }[state.aggregation];
        render_sortable_table(
            over_time_table,
            "Runs over time",
            [
                {
                    label,
                    sort_value: (row) => row.bin,
                    render: (row) => escape_html(state.aggregation === "monthly" ? row.bin.slice(0, 7) : row.bin),
                },
                ...OUTCOMES.map((outcome) => ({
                    label: OUTCOME_LABELS[outcome],
                    sort_value: (row: (typeof rows)[number]) => row.counts[outcome],
                    render: (row: (typeof rows)[number]) => format_count(row.counts[outcome]),
                })),
                {
                    label: "Success rate",
                    sort_value: (row) => success_rate(row.counts.succeeded, row.counts.failed),
                    render: (row) => format_percent(success_rate(row.counts.succeeded, row.counts.failed)),
                },
            ],
            [...rows].reverse(),
            empty_message()
        );
    }

    const status_table = document.getElementById("status_table");
    if (status_table) {
        const now = moment_of(current);
        const statuses = workflow_statuses(runs).filter(
            (status) => state.status_show === "all" || outcome_of(status.latest) === "failed"
        );
        const columns: Array<TableColumn<WorkflowStatus>> = [
            {
                label: "Repository",
                sort_value: (row) => row.repository,
                render: (row) => repository_link(row.latest),
                align_left: true,
            },
            {
                label: "Workflow",
                sort_value: (row) => row.workflow,
                render: (row) => escape_html(row.workflow),
                align_left: true,
            },
            {
                label: "Latest run",
                sort_value: (row) => OUTCOMES.indexOf(outcome_of(row.latest)),
                render: (row) => outcome_badge(outcome_of(row.latest)),
                align_left: true,
            },
            {
                label: "When",
                sort_value: (row) => Date.parse(row.latest.created_at),
                render: (row) =>
                    run_link(
                        row.latest,
                        format_relative(new Date(row.latest.created_at), now),
                        `#${row.latest.run_number} on ${row.latest.head_branch ?? "a deleted branch"}, ` +
                            `${format_timestamp(new Date(row.latest.created_at))}`
                    ),
            },
            { label: "Runs", sort_value: (row) => row.runs, render: (row) => format_count(row.runs) },
            {
                label: "Success rate",
                sort_value: (row) => row.success_rate,
                render: (row) => format_percent(row.success_rate),
            },
            {
                label: "Median duration",
                sort_value: (row) => row.median_duration,
                render: (row) => format_duration(row.median_duration),
            },
        ];
        const message = runs.length === 0 ? empty_message() : "No workflow's latest run failed.";
        render_sortable_table(status_table, "Latest status per workflow", columns, statuses, message);
    }

    const durations_table = document.getElementById("durations_table");
    if (durations_table) {
        const groups = durations_by_workflow(runs, Infinity);
        render_sortable_table(
            durations_table,
            "Run duration per workflow",
            [
                {
                    label: "Workflow",
                    sort_value: (row) => row.label,
                    render: (row) => escape_html(row.label),
                    align_left: true,
                },
                {
                    label: "Timed runs",
                    sort_value: (row) => row.durations.length,
                    render: (row) => format_count(row.durations.length),
                },
                { label: "Median", sort_value: (row) => row.median, render: (row) => format_duration(row.median) },
                {
                    label: "Longest",
                    sort_value: (row) => Math.max(...row.durations),
                    render: (row) => format_duration(Math.max(...row.durations)),
                },
            ],
            groups,
            runs.length === 0 ? empty_message() : "No timed runs in this period."
        );
    }

    const timing_table = document.getElementById("timing_table");
    if (timing_table && state.timing_view === "table") {
        const columns: Array<TableColumn<WorkflowTiming>> = [
            {
                label: "Repository",
                sort_value: (row) => row.repository,
                render: (row) => escape_html(row.repository),
                align_left: true,
            },
            {
                label: "Workflow",
                sort_value: (row) => row.workflow,
                render: (row) => escape_html(row.workflow),
                align_left: true,
            },
            {
                label: "Cron (UTC)",
                sort_value: (row) => row.first_due,
                render: (row) => row.schedules?.map((cron) => `<code>${escape_html(cron)}</code>`).join("<br>") ?? "—",
            },
            {
                label: "Triggered late by",
                sort_value: (row) => row.median_delay,
                render: (row) => format_duration(row.median_delay),
            },
            {
                label: "Waited to start",
                sort_value: (row) => row.median_wait,
                render: (row) => format_duration(row.median_wait),
            },
            {
                label: "Longest wait",
                sort_value: (row) => row.longest_wait,
                render: (row) =>
                    row.longest_waiting
                        ? run_link(
                              row.longest_waiting,
                              format_duration(row.longest_wait),
                              `#${row.longest_waiting.run_number}, triggered ` +
                                  format_timestamp(new Date(row.longest_waiting.triggered_at!))
                          )
                        : "—",
            },
            {
                label: "Took",
                sort_value: (row) => row.median_duration,
                render: (row) => format_duration(row.median_duration),
            },
            {
                label: "Jobs (at once)",
                sort_value: (row) => row.median_jobs,
                render: (row) =>
                    row.median_jobs === null || row.median_concurrent_jobs === null
                        ? "—"
                        : `${format_average(row.median_jobs)} (${format_average(row.median_concurrent_jobs)})`,
            },
            {
                label: "Org jobs alongside",
                sort_value: (row) => row.alongside,
                render: (row) => format_average(row.alongside),
            },
            { label: "Runs", sort_value: (row) => row.runs, render: (row) => format_count(row.runs) },
        ];
        render_sortable_table(
            timing_table,
            "Run timing per workflow (medians)",
            columns,
            workflow_timings(runs, organization_runs),
            runs.length === 0 ? empty_message() : "No timed runs in this period."
        );
    }
}

/** The moment "how long ago" counts from: the sample records are as old as they were when they were made up. */
function moment_of(current: Manifest | null): Date {
    return current && injection?.sample_data ? new Date(current.generated_at) : new Date();
}

/** Shows which schedules are kept alive, whatever the period: only the last ping of each is known. */
function render_keepalive() {
    const status = document.getElementById("keepalive_status");
    const table = document.getElementById("keepalive_table");
    if (!status || !table) return;
    const now = moment_of(manifest);
    const workflows = keepalive ? kept_workflows(keepalive.records, state.repository, now) : [];
    table.hidden = workflows.length === 0;
    const unreadable = keepalive?.unreadable ?? 0;
    const problems = [
        ...(keepalive_failed ? ["failed to load"] : []),
        ...(unreadable ? [`${format_count(unreadable)} could not be read`] : []),
    ].map((text) => ({ text, is_problem: true }));
    if (workflows.length || problems.length) {
        const remarks = workflows.length ? summarize_keepalive(workflows, now) : [];
        render_remarks(status, [...remarks, ...problems]);
        render_keepalive_table(table, workflows, { now, has_links: !injection?.sample_data });
    } else if (manifest && (keepalive || !manifest.keepalive_at)) {
        // There may be schedules that are not
        status.textContent = "No schedules are kept alive";
        if (manifest.keepalive_at) return;
        const link = document.createElement("a");
        link.href = KEEPALIVE_GUIDE;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = "Set up";
        status.append(". ", link);
    } else status.textContent = load_error ? "—" : "Loading…";
}

/** What the line under the totals says: what went wrong, or how recent the records are. */
function status_text(): string {
    if (load_error) return load_error;
    if (missing_data) return missing_data;
    if (manifest && injection?.sample_data)
        return `Sample data as of ${format_timestamp(new Date(manifest.generated_at))}. None of these runs are real.`;
    if (!manifest) return "";
    return `Records of ${state.source}, last scanned ${format_relative(new Date(manifest.generated_at), new Date())}`;
}

function render_all() {
    const totals_element = document.getElementById("totals");
    if (totals_element) render_totals(totals_element, selection_runs === null ? null : totals(visible_runs()));
    set_status(status_text());
    render_plots();
    render_tables();
    render_keepalive();
}

/** Goes over to the repository that was just saved, from whichever the address named. */
function use_saved_source(repository: string) {
    DEFAULTS.source = saved_source();
    const params = new URLSearchParams(window.location.search);
    params.delete(URL_PARAMS.source);
    // Where the browser did not keep it, the address has to
    if (repository && repository !== DEFAULTS.source) params.set(URL_PARAMS.source, repository);
    window.history.replaceState({}, "", address_with(params, ""));
    sync_from_url();
    refresh_tab_links();
}

/** Goes by what was saved since, in another tab, or before the browser brought back the page just as it was left. */
function catch_up_with_source() {
    if (saved_source() === DEFAULTS.source) return;
    DEFAULTS.source = saved_source();
    const before = state.source;
    sync_from_url();
    if (tab !== "actions") refresh_tab_links();
    if (tab !== "actions" || state.source === before) return;
    loader = null;
    manifest = null;
    start_actions();
}

/** Loads what the actions tab shows, once its address says what that is. */
function start_actions(): Promise<void> {
    window.history.replaceState(window.history.state, "", current_address());
    refresh_tab_links();
    return load_and_render();
}

// ── Start-up ─────────────────────────────────────────────────────────────────

function link_repository() {
    const repository = __REPOSITORY__;
    const source = document.getElementById("source_link") as HTMLAnchorElement | null;
    if (source) source.href = `https://github.com/${repository}`;
}

/** Keeps note of how tall the header is, which takes one row or more, for sections to be scrolled to below it. */
function follow_header_height() {
    const header = document.querySelector<HTMLElement>(".site-header");
    if (!header || typeof ResizeObserver === "undefined") return;
    new ResizeObserver(() => {
        document.documentElement.style.setProperty("--header-height", `${header.offsetHeight}px`);
    }).observe(header);
}

/**
 * Scrolls to the section the address names once the page has its full height, which it does not have when the browser
 * goes there itself, unless the viewer has started to look around by then.
 */
function follow_hash_when_loaded(loaded: Promise<void>) {
    let has_moved = false;
    const note = () => (has_moved = true);
    for (const type of ["wheel", "touchmove", "pointerdown", "keydown"]) {
        window.addEventListener(type, note, { once: true, passive: true });
    }
    const section = document.getElementById(window.location.hash.slice(1));
    const scroll = () => {
        if (section && !has_moved) section.scrollIntoView();
    };
    void loaded.then(() => {
        scroll();
        // And again once the last section is there, which may take longer
        if (manifest?.keepalive_at && !keepalive && !keepalive_failed) void keepalive_loaded.then(scroll);
    });
}

// Theme, settings, and controls are applied before the first paint, so that nothing is seen changing as it loads.
document.addEventListener("DOMContentLoaded", () => {
    init_theme();
    link_repository();
    const version = document.getElementById("site_version");
    if (version) version.textContent = `v${__APP_VERSION__}+${__GIT_HASH__}`;
    tab = open_tab(window.location.search);
    sync_from_url();
    // At once, rather than when the last image and font have loaded, since the page can be used before that
    document.getElementById("theme_toggle_btn")?.addEventListener("click", toggle_theme);
    bind_controls();
    follow_header_height();
    if (tab === "figure") {
        refresh_tab_links();
        const named = new URLSearchParams(window.location.search).get(URL_PARAMS.source) ?? "";
        init_configure({ linked: parse_source(named) ?? named, open_source, on_save: use_saved_source });
    }
    window.requestAnimationFrame(() => document.documentElement.classList.remove("preload"));

    document.querySelectorAll<HTMLAnchorElement>(".section-anchor").forEach((anchor) => {
        anchor.addEventListener("click", (event) => {
            event.preventDefault();
            const href = anchor.getAttribute("href")!;
            window.history.pushState(null, "", window.location.search + href);
            document.querySelector(href)?.scrollIntoView({ behavior: "smooth" });
        });
    });
});

window.addEventListener("load", () => {
    if (tab === "actions") follow_hash_when_loaded(start_actions());
});

window.addEventListener("pageshow", (event) => {
    if (event.persisted) catch_up_with_source();
});
// The actions tab goes on with what it shows, which its address names
window.addEventListener("storage", () => {
    if (tab === "figure") catch_up_with_source();
});
