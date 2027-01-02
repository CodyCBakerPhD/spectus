/**
 * What the scan does to keep schedules alive.  GitHub turns a scheduled workflow off once its repository has had no
 * activity for 60 days, without telling anyone; a ping, which is to enable it again, starts that time over.
 */

import { covers, type KeepaliveRecord, type ScheduledWorkflow } from "./data.js";
import { escape_html, format_count, format_relative, format_timestamp } from "./format.js";
import { badge, render_sortable_table, type TableColumn, workflow_link } from "./tables.js";

/** Pings are a week apart, so without one for this long, a workflow is not kept alive any more, whatever the reason. */
const OVERDUE_MS = 14 * 86400000;

/** How a workflow is doing, the worst first. */
const STATES = ["failed", "overdue", "turned_on", "pinged"] as const;
type State = (typeof STATES)[number];

export interface KeptWorkflow extends ScheduledWorkflow {
    repository: string;
}

const last_ping = (workflow: KeptWorkflow): number | null =>
    workflow.pinged_at === null ? null : Date.parse(workflow.pinged_at);

function state_of(workflow: KeptWorkflow, now: Date): State {
    if (workflow.error !== null) return "failed";
    const pinged = last_ping(workflow);
    if (pinged === null || now.getTime() - pinged > OVERDUE_MS) return "overdue";
    return workflow.was_disabled ? "turned_on" : "pinged";
}

/** The scheduled workflows of a selection: those that are not kept alive any more first, then by name. */
export function kept_workflows(records: KeepaliveRecord[], selection: string, now: Date): KeptWorkflow[] {
    const is_well = (workflow: KeptWorkflow) => STATES.indexOf(state_of(workflow, now)) > STATES.indexOf("overdue");
    return records
        .filter(({ repository }) => covers(selection, repository))
        .flatMap(({ repository, workflows }) => workflows.map((workflow) => ({ ...workflow, repository })))
        .sort(
            (a, b) =>
                Number(is_well(a)) - Number(is_well(b)) ||
                a.repository.localeCompare(b.repository) ||
                a.name.localeCompare(b.name)
        );
}

/** Something to say, and whether it is that something is wrong. */
export interface Remark {
    text: string;
    is_problem: boolean;
}

/** What there is to say about them all: how many there are, when one was last pinged, and how many are not well. */
export function summarize_keepalive(workflows: KeptWorkflow[], now: Date): Remark[] {
    const plural = (count: number, one: string, more: string) => `${format_count(count)} ${count === 1 ? one : more}`;
    const repositories = new Set(workflows.map(({ repository }) => repository)).size;
    const newest = workflows.map(last_ping).reduce<number | null>((a, b) => (a === null || (b ?? a) > a ? b : a), null);
    const count_of = (state: State) => workflows.filter((workflow) => state_of(workflow, now) === state).length;
    return [
        {
            text: `${plural(workflows.length, "workflow", "workflows")} in ${plural(repositories, "repository", "repositories")}`,
            is_problem: false,
        },
        newest === null
            ? { text: "never pinged", is_problem: true }
            : { text: `last pinged ${format_relative(new Date(newest), now)}`, is_problem: false },
        ...(["failed", "overdue"] as const).flatMap((state) => {
            const count = count_of(state);
            return count ? [{ text: `${format_count(count)} ${state}`, is_problem: true }] : [];
        }),
    ];
}

/** Shows some remarks in a row. */
export function render_remarks(container: HTMLElement, remarks: Remark[]): void {
    container.replaceChildren(
        ...remarks.flatMap(({ text, is_problem }, index) => {
            const part = document.createElement("span");
            part.textContent = text;
            part.classList.toggle("is-problem", is_problem);
            return index ? [", ", part] : [part];
        })
    );
}

function render_state(workflow: KeptWorkflow, now: Date): string {
    const state = state_of(workflow, now);
    if (state === "pinged") return badge("succeeded", "Pinged");
    if (state === "turned_on") return badge("succeeded", "Turned back on");
    if (state === "overdue") return badge("failed", "Overdue");
    const label = badge("failed", workflow.was_disabled ? "Still off" : "Failed");
    return `${label}<div class="keepalive-error">${escape_html(workflow.error!)}</div>`;
}

/** Shows when each workflow was last pinged.  Made-up ones are not linked to. */
export function render_keepalive_table(
    container: HTMLElement,
    workflows: KeptWorkflow[],
    { now, has_links }: { now: Date; has_links: boolean }
): void {
    const columns: Array<TableColumn<KeptWorkflow>> = [
        {
            label: "Repository",
            sort_value: (row) => row.repository,
            render: (row) => escape_html(row.repository),
            align_left: true,
        },
        {
            label: "Workflow",
            sort_value: (row) => row.name,
            render: (row) => (has_links ? workflow_link(row.repository, row.path, row.name) : escape_html(row.name)),
            align_left: true,
        },
        {
            label: "Last ping",
            sort_value: last_ping,
            render: (row) => {
                if (row.pinged_at === null) return "Never";
                const pinged = new Date(row.pinged_at);
                return `<span title="${format_timestamp(pinged)}">${format_relative(pinged, now)}</span>`;
            },
        },
        {
            label: "Result",
            sort_value: (row) => STATES.length - STATES.indexOf(state_of(row, now)),
            render: (row) => render_state(row, now),
            align_left: true,
        },
        {
            label: "Cron (UTC)",
            sort_value: (row) => row.schedules[0] ?? null,
            render: (row) => row.schedules.map((cron) => `<code>${escape_html(cron)}</code>`).join("<br>") || "—",
        },
    ];
    render_sortable_table(container, "Last ping per scheduled workflow", columns, workflows);
}
