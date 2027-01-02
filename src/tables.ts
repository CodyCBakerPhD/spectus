/**
 * HTML tables: the totals summary and the sortable tables each section offers in place of, or beside, its plot.
 */

import type { WorkflowRun } from "./data.js";
import { escape_html, format_count, format_duration, format_percent } from "./format.js";
import { OUTCOME_ICONS, OUTCOME_LABELS, type Outcome, type Totals } from "./stats.js";

export interface TableColumn<Row> {
    label: string;
    /** What the column sorts by: a number (missing values always sink to the bottom) or text. */
    sort_value: (row: Row) => number | string | null;
    /** The cell's HTML; it must escape anything it did not write itself. */
    render: (row: Row) => string;
    align_left?: boolean;
}

interface SortState {
    signature: string;
    column: number;
    ascending: boolean;
}

// Re-rendering a table with fresh rows (a change of period, say) keeps the sort the viewer last chose for it, as
// long as it is still the same table.
const SORT_STATE = new WeakMap<HTMLElement, SortState>();

function compare(a: number | string | null, b: number | string | null, ascending: boolean): number {
    const a_missing = a === null || (typeof a === "number" && !Number.isFinite(a));
    const b_missing = b === null || (typeof b === "number" && !Number.isFinite(b));
    if (a_missing || b_missing) return a_missing === b_missing ? 0 : a_missing ? 1 : -1;
    const factor = ascending ? 1 : -1;
    if (typeof a === "number" && typeof b === "number") return factor * (a - b);
    return factor * String(a).localeCompare(String(b), undefined, { numeric: true });
}

/**
 * Renders rows into a container as a table whose columns sort when their header is clicked, or pressed with the
 * keyboard.  Rows start in the order given unless the viewer has already sorted this table.
 */
export function render_sortable_table<Row>(
    container: HTMLElement,
    title: string,
    columns: Array<TableColumn<Row>>,
    rows: Row[],
    empty_message = "No runs to show."
): void {
    const signature = columns.map((column) => column.label).join("\u0000");
    const remembered = SORT_STATE.get(container);
    let state: SortState | null = remembered?.signature === signature ? remembered : null;

    const render = () => {
        const sorted = state
            ? [...rows].sort((a, b) =>
                  compare(columns[state!.column].sort_value(a), columns[state!.column].sort_value(b), state!.ascending)
              )
            : rows;
        const header = columns
            .map((column, index) => {
                const sorted_here = state?.column === index;
                const indicator = sorted_here ? (state!.ascending ? "▲" : "▼") : "⇅";
                const classes = [sorted_here ? "th-sorted" : "th-sortable", column.align_left ? "cell-left" : ""];
                const aria = sorted_here ? ` aria-sort="${state!.ascending ? "ascending" : "descending"}"` : "";
                return (
                    `<th class="${classes.join(" ").trim()}" data-column="${index}"${aria}>` +
                    `<button type="button">${escape_html(column.label)} ` +
                    `<span class="sort-indicator" aria-hidden="true">${indicator}</span></button></th>`
                );
            })
            .join("");
        const body = sorted.length
            ? sorted
                  .map(
                      (row) =>
                          "<tr>" +
                          columns
                              .map(
                                  (column) =>
                                      `<td${column.align_left ? ' class="cell-left"' : ""}>${column.render(row)}</td>`
                              )
                              .join("") +
                          "</tr>"
                  )
                  .join("")
            : `<tr><td colspan="${columns.length}" class="cell-muted">${escape_html(empty_message)}</td></tr>`;
        container.innerHTML =
            `<div class="plot-table-header"><h3>${escape_html(title)}</h3></div>` +
            `<div class="plot-table-container"><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div>`;

        container.querySelectorAll<HTMLElement>("th[data-column]").forEach((th) => {
            th.addEventListener("click", () => {
                const column = Number(th.dataset.column);
                // A first click sorts numbers high to low and text A to Z; another click reverses it
                const sample = rows.map(columns[column].sort_value).find((value) => value !== null);
                const first_ascending = typeof sample !== "number";
                state = {
                    signature,
                    column,
                    ascending: state?.column === column ? !state.ascending : first_ascending,
                };
                SORT_STATE.set(container, state);
                const was_focused = th.contains(document.activeElement);
                render();
                // The header was replaced along with the rest of the table
                if (was_focused) container.querySelector<HTMLElement>(`th[data-column="${column}"] button`)?.focus();
            });
        });
    };
    render();
}

/** Some label as a badge, with the status color and the icon of a run outcome. */
export function badge(outcome: Outcome, label: string): string {
    return (
        `<span class="outcome-badge outcome-${outcome}" data-icon="${OUTCOME_ICONS[outcome]}">` +
        `${escape_html(label)}</span>`
    );
}

/** A run outcome as a badge: its status color, an icon, and its label. */
export const outcome_badge = (outcome: Outcome): string => badge(outcome, OUTCOME_LABELS[outcome]);

const WORKFLOW_PATH = /^\.github\/workflows\/([\w.-]+\.ya?ml)$/;
const RUN_URL = /^https:\/\/github\.com\/[\w-]+\/(?!\.{1,2}\/)[\w.-]+\/actions\/runs\/\d+$/;

function link(href: string, text: string, title_attribute: string): string {
    return (
        `<a class="table-cell-link" href="${escape_html(href)}" target="_blank" rel="noopener"${title_attribute}>` +
        `${escape_html(text)}</a>`
    );
}

/** A link to a run on GitHub, or the bare text if its address is not that of one. */
export function run_link(run: WorkflowRun, text: string, title: string): string {
    const title_attribute = ` title="${escape_html(title)}"`;
    if (!RUN_URL.test(run.url)) return `<span${title_attribute}>${escape_html(text)}</span>`;
    return link(run.url, text, title_attribute);
}

/** A link to the repository of a run, or only its name if the run is not one on GitHub. */
export function repository_link(run: WorkflowRun): string {
    if (!RUN_URL.test(run.url)) return `<span>${escape_html(run.repository)}</span>`;
    return link(`https://github.com/${run.repository}`, run.repository, "");
}

/** A link to the runs of a workflow on GitHub, or only its name if its path is not that of a workflow file. */
export function workflow_link(repository: string, path: string, name: string): string {
    const file = WORKFLOW_PATH.exec(path)?.[1];
    if (!file) return `<span>${escape_html(name)}</span>`;
    return link(`https://github.com/${repository}/actions/workflows/${file}`, name, "");
}

/** The headline numbers of the selection, as a row of labeled columns; dashes while they are not known. */
export function render_totals(container: HTMLElement, totals: Totals | null): void {
    const count = (value: number | undefined) => (value === undefined ? "—" : format_count(value));
    const metrics: Array<[string, string, string | null]> = [
        ["Runs", count(totals?.runs), null],
        [
            "Success rate",
            format_percent(totals?.success_rate ?? null),
            "Succeeded runs among those that succeeded or failed",
        ],
        ["Failed", count(totals?.failed), "Failed, timed out, or failed to start"],
        ["Workflows", count(totals?.workflows), null],
        ["Repositories", count(totals?.repositories), null],
        [
            "Median duration",
            format_duration(totals?.median_duration ?? null),
            "From the first job starting to the last finishing",
        ],
    ];
    const rows = metrics
        .map(([label, value, tooltip]) => {
            const info = tooltip
                ? `<span class="info-icon" data-tooltip="${escape_html(tooltip)}" tabindex="0" role="img" ` +
                  `aria-label="${escape_html(`${label}: ${tooltip}`)}">i</span>`
                : "";
            return (
                `<tr><th scope="row"><span class="totals-th-inner">${escape_html(label)}${info}</span></th>` +
                `<td>${escape_html(value)}</td></tr>`
            );
        })
        .join("");
    container.innerHTML = `<table class="totals-table"><tbody>${rows}</tbody></table>`;
}
