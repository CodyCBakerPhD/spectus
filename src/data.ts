/**
 * Loading the workflow run records the page shows.
 *
 * They come from the `viewer` branch of a repository like https://github.com/CodyCBakerPhD/spectus-data (see source.ts):
 * one `{owner}/{YYYYMM}.jsonl` per owner and month, and a `manifest.json` that lists the months each repository has
 * records for.  Each line of a file is an object whose only key is the minute the run was created and whose value is the
 * record.  The schemas of both are in that repository.
 */

import { read_manifest, read_run } from "./validation.js";

/** One workflow run, as recorded by the scan. */
export interface WorkflowRun {
    id: number;
    repository: string;
    workflow_name: string;
    workflow_path: string | null;
    run_number: number;
    run_attempt: number;
    event: string;
    status: string;
    conclusion: string | null;
    created_at: string;
    updated_at: string;
    /** Every schedule of a scheduled run's workflow, as its `cron` and, unless that is UTC, its timezone. */
    schedules: string[] | null;
    /** When a run on a schedule was due, which can be long before it was created. */
    scheduled_for: string | null;
    /** When its latest attempt was triggered. */
    triggered_at: string | null;
    started_at: string | null;
    completed_at: string | null;
    duration_seconds: number | null;
    /** How many jobs its latest attempt ran, and the most of them in progress at one moment. */
    job_count: number | null;
    max_concurrent_jobs: number | null;
    head_branch: string | null;
    head_sha: string;
    actor: string | null;
    url: string;
}

export interface Manifest {
    /** Which version of this format the files are in. */
    format: number;
    /** When the files were made, which is right after a scan, and where the page's time window ends. */
    generated_at: string;
    /** The months (`YYYYMM`) each repository (`owner/name`) has records for. */
    repositories: Record<string, string[]>;
    /** In how many parts an owner's file for a month (`owner/YYYYMM`) is, where it is too large for one. */
    parts: Record<string, number>;
}

/** The version of the format this page reads. */
export const FORMAT = 1;

/** A file the server answered about without sending it. */
export class ResponseError extends Error {
    constructor(
        path: string,
        readonly status: number
    ) {
        super(`Failed to load ${path} (${status})`);
    }
}

/** A manifest in a format other than the one this page reads, or in none at all. */
export class FormatError extends Error {}

export interface ParsedRuns {
    runs: WorkflowRun[];
    /** How many lines do not hold a record that can be read. */
    unreadable: number;
}

/** Reads the records out of the text of a `.jsonl` file, passing over blank lines and ones that make no sense. */
export function parse_jsonl(text: string): ParsedRuns {
    const lines = text.split("\n").filter((line) => line.trim());
    const runs = lines.map(read_line).filter((run) => run !== null);
    return { runs, unreadable: lines.length - runs.length };
}

function read_line(line: string): WorkflowRun | null {
    let entry: unknown;
    try {
        entry = JSON.parse(line);
    } catch {
        return null;
    }
    const records = typeof entry === "object" && entry !== null ? Object.values(entry) : [];
    return records.length === 1 ? read_run(records[0]) : null;
}

/** The months (`YYYYMM`, UTC) from the one holding `start` to the one holding `end`, oldest first. */
export function months_between(start: Date, end: Date): string[] {
    const months: string[] = [];
    let year = start.getUTCFullYear();
    let month = start.getUTCMonth();
    while (year < end.getUTCFullYear() || (year === end.getUTCFullYear() && month <= end.getUTCMonth())) {
        months.push(`${year}${String(month + 1).padStart(2, "0")}`);
        month += 1;
        if (month === 12) {
            month = 0;
            year += 1;
        }
    }
    return months;
}

/**
 * The repositories a selection covers: "all", an owner (every repository of that owner), or one `owner/name`.
 * A selection the manifest does not know covers nothing.
 */
export function select_repositories(manifest: Manifest, selection: string): string[] {
    const repositories = Object.keys(manifest.repositories).sort((a, b) => a.localeCompare(b));
    if (selection === "all") return repositories;
    if (selection.includes("/")) return repositories.filter((repository) => repository === selection);
    return repositories.filter((repository) => repository.split("/")[0] === selection);
}

/**
 * The data files holding the runs of some repositories created in some months: `owner/YYYYMM.jsonl`, and where that is in
 * several parts, `owner/YYYYMM.2.jsonl` and so on.
 */
export function data_files(manifest: Manifest, repositories: string[], months: string[]): string[] {
    const wanted = new Set(months);
    const files = repositories.flatMap((repository) =>
        (manifest.repositories[repository] ?? [])
            .filter((month) => wanted.has(month))
            .map((month) => `${repository.split("/")[0]}/${month}`)
    );
    return Array.from(new Set(files)).flatMap((file) => [
        `${file}.jsonl`,
        ...Array.from({ length: (manifest.parts[file] ?? 1) - 1 }, (_, index) => `${file}.${index + 2}.jsonl`),
    ]);
}

/**
 * Each run once, in its latest recorded state.  A run that was re-run after it was first recorded is recorded again,
 * with a later `updated_at`; the earlier record is history, not another run.
 */
export function latest_records(runs: WorkflowRun[]): WorkflowRun[] {
    const latest = new Map<number, WorkflowRun>();
    for (const run of runs) {
        const previous = latest.get(run.id);
        if (!previous || run.updated_at > previous.updated_at) latest.set(run.id, run);
    }
    return Array.from(latest.values());
}

/** Requests a file by its path on the `viewer` branch. */
export type Fetcher = (path: string) => Promise<Response>;

export interface LoadedRuns extends ParsedRuns {
    /** The files that did not. */
    failed: string[];
}

/** Fetches the manifest and data files, each file at most once, a few at a time. */
export class RunLoader {
    private readonly files = new Map<string, Promise<ParsedRuns>>();
    private readonly loaded = new Set<string>();

    constructor(
        private readonly fetcher: Fetcher,
        private readonly concurrency = 6,
        /** How long to wait, in milliseconds, before each new attempt at a file the server or network failed on. */
        private readonly retry_delays = [500, 2000]
    ) {}

    /** The manifest, which says what there is to load. */
    async manifest(): Promise<Manifest> {
        const text = await this.fetch_text("manifest.json");
        let content: unknown;
        try {
            content = JSON.parse(text);
        } catch {
            throw new FormatError("The manifest is not JSON");
        }
        const manifest = read_manifest(content, new Date());
        if (manifest?.format !== FORMAT) throw new FormatError(`The manifest is not in format ${FORMAT}`);
        return manifest;
    }

    /** Whether all of the given data files have already been loaded. */
    has(paths: string[]): boolean {
        return paths.every((path) => this.loaded.has(path));
    }

    /** The records of the given data files, along with which of the files could not be loaded. */
    async load(paths: string[]): Promise<LoadedRuns> {
        const results: ParsedRuns[] = [];
        const failed: string[] = [];
        const queue = [...paths];
        const worker = async () => {
            for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
                try {
                    results.push(await this.load_file(path));
                } catch (error) {
                    console.error(error);
                    failed.push(path);
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(this.concurrency, paths.length) }, worker));
        return {
            runs: results.flatMap(({ runs }) => runs),
            unreadable: results.reduce((sum, { unreadable }) => sum + unreadable, 0),
            failed,
        };
    }

    private load_file(path: string): Promise<ParsedRuns> {
        let file = this.files.get(path);
        if (!file) {
            file = this.fetch_text(path).then(parse_jsonl);
            // A failed file is fetched again next time rather than remembered as failed.
            file.then(
                () => this.loaded.add(path),
                () => this.files.delete(path)
            );
            this.files.set(path, file);
        }
        return file;
    }

    private async fetch_text(path: string): Promise<string> {
        for (let attempt = 0; ; attempt++) {
            let error: unknown;
            let may_pass = true;
            try {
                const response = await this.fetcher(path);
                if (response.ok) return await response.text();
                error = new ResponseError(path, response.status);
                may_pass = response.status >= 500 || response.status === 429;
            } catch (network_error) {
                error = network_error;
            }
            if (!may_pass || attempt >= this.retry_delays.length) throw error;
            await new Promise((resolve) => setTimeout(resolve, this.retry_delays[attempt]));
        }
    }
}
