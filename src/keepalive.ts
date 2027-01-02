/**
 * What the scan does to keep schedules alive.  GitHub turns a scheduled workflow off once its repository has had no
 * activity for 60 days, without telling anyone; a ping, which is to enable it again, starts that time over.
 */

import { covers, type KeepaliveRecord, type ScheduledWorkflow } from "./data.js";
import { escape_html, format_count, format_relative, format_timestamp } from "./format.js";
import { badge, render_sortable_table, type TableColumn, workflow_link } from "./tables.js";

/** Pings are a week apart, and tried again a day after one that did not work, so by then something is wrong. */
const OVERDUE_MS = 14 * 86400000;

export interface KeptWorkflow extends ScheduledWorkflow {
    repository: string;
}

/** The scheduled workflows of a selection: those that could not be pinged first, then by name. */
export function kept_workflows(records: KeepaliveRecord[], selection: string): KeptWorkflow[] {
    return records
        .filter(({ repository }) => covers(selection, repository))
        .flatMap(({ repository, workflows }) => workflows.map((workflow) => ({ ...workflow, repository })))
        .sort(
            (a, b) =>
                Number(b.error !== null) - Number(a.error !== null) ||
                a.repository.localeCompare(b.repository) ||
                a.name.localeCompare(b.name)
        );
}

const last_ping = (workflow: KeptWorkflow): number | null =>
    workflow.pinged_at === null ? null : Date.parse(workflow.pinged_at);

/** Something to say, and whether it is that something is wrong. */
export interface Remark {
    text: string;
    is_problem: boolean;
}

/** What there is to say about them all: how many there are, when one was last pinged, and how many could not be. */
export function summarize_keepalive(workflows: KeptWorkflow[], now: Date): Remark[] {
    const plural = (count: number, one: string, more: string) => `${format_count(count)} ${count === 1 ? one : more}`;
    const repositories = new Set(workflows.map(({ repository }) => repository)).size;
    const failed = workflows.filter(({ error }) => error !== null).length;
    const pings = workflows.map(last_ping).filter((ping) => ping !== null);
    const newest = pings.length ? Math.max(...pings) : null;
    return [
        {
            text: `${plural(workflows.length, "workflow", "workflows")} in ${plural(repositories, "repository", "repositories")}`,
            is_problem: false,
        },
        {
            text: newest === null ? "never pinged" : `last pinged ${format_relative(new Date(newest), now)}`,
            is_problem: newest === null || now.getTime() - newest > OVERDUE_MS,
        },
        ...(failed ? [{ text: `${format_count(failed)} failed`, is_problem: true }] : []),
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

function render_result({ error, was_disabled }: KeptWorkflow): string {
    if (error === null) return badge("succeeded", was_disabled ? "Turned back on" : "Pinged");
    const label = badge("failed", was_disabled ? "Still off" : "Failed");
    return `${label}<div class="keepalive-error">${escape_html(error)}</div>`;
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
            sort_value: (row) => (row.error !== null ? 2 : row.was_disabled ? 1 : 0),
            render: render_result,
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
