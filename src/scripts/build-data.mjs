/**
 * Bundles the workflow run records of the `data` branch into the built site.
 *
 * Joins the `data/{owner}/{repository}/{YYYYMM}.jsonl` files of a checkout of the `data` branch into one
 * `dist/data/{owner}/{YYYYMM}.jsonl` per owner and month, and writes `dist/data/manifest.json` beside them.  Without a
 * checkout, the manifest lists no repositories and the page says that nothing has been recorded yet.
 *
 * One file per owner keeps the page to a few requests however many repositories there are, and leaves no repository's
 * name in a path: GitHub Pages and the deploy actions leave out directories such as `.github`, which is also the name
 * of a repository many organizations have.
 *
 *     SPECTUS_DATA_DIR=data-branch node src/scripts/build-data.mjs
 *
 * The checkout defaults to `data-branch/` at the root of the repository.
 */

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const MONTH_FILE = /^\d{6}\.jsonl$/;

async function directories_in(path) {
    if (!existsSync(path)) return [];
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/** The records of a repository's runs created in a month, each with the minute it is kept under. */
async function read_records(records_dir, repository, month) {
    const text = await readFile(join(records_dir, repository, `${month}.jsonl`), "utf8");
    return text
        .split("\n")
        .filter((line) => line.trim())
        .flatMap((line) => Object.entries(JSON.parse(line)));
}

function to_timestamp(date) {
    return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Lists the months each repository has records for, under the `data/` directory of a checkout, with when the newest
 * of those records was last updated and when the data was bundled.
 */
export async function build_manifest(records_dir, generated_at = new Date()) {
    const repositories = {};
    let latest_run_at = null;
    for (const owner of await directories_in(records_dir)) {
        for (const name of await directories_in(join(records_dir, owner))) {
            const months = (await readdir(join(records_dir, owner, name)))
                .filter((file) => MONTH_FILE.test(file))
                .map((file) => file.slice(0, 6))
                .sort();
            if (months.length) repositories[`${owner}/${name}`] = months;
            for (const month of months) {
                for (const [, record] of await read_records(records_dir, `${owner}/${name}`, month)) {
                    if (latest_run_at === null || record.updated_at > latest_run_at) latest_run_at = record.updated_at;
                }
            }
        }
    }
    const sorted = Object.fromEntries(Object.entries(repositories).sort(([a], [b]) => a.localeCompare(b)));
    return { generated_at: to_timestamp(generated_at), latest_run_at, repositories: sorted };
}

/**
 * Joins the records of every repository of an owner for one month.  Each is given the name of the repository it is
 * filed under, since a record keeps the name its repository had before it was renamed.
 */
export async function join_month(records_dir, manifest, owner, month) {
    const lines = [];
    for (const [repository, months] of Object.entries(manifest.repositories)) {
        if (!repository.startsWith(`${owner}/`) || !months.includes(month)) continue;
        for (const [minute, record] of await read_records(records_dir, repository, month)) {
            lines.push(JSON.stringify({ [minute]: { ...record, repository } }));
        }
    }
    return lines.map((line) => `${line}\n`).join("");
}

/** Writes the records of a checkout of the `data` branch into `output_dir`, with their manifest. */
export async function bundle_data(data_branch_dir, output_dir) {
    const records_dir = join(data_branch_dir, "data");
    const manifest = await build_manifest(records_dir);
    const months_of = new Map();
    for (const [repository, months] of Object.entries(manifest.repositories)) {
        const owner = repository.split("/")[0];
        months_of.set(owner, new Set([...(months_of.get(owner) ?? []), ...months]));
    }
    for (const [owner, months] of months_of) {
        await mkdir(join(output_dir, owner), { recursive: true });
        for (const month of months) {
            await writeFile(
                join(output_dir, owner, `${month}.jsonl`),
                await join_month(records_dir, manifest, owner, month)
            );
        }
    }
    await mkdir(output_dir, { recursive: true });
    await writeFile(join(output_dir, "manifest.json"), JSON.stringify(manifest, null, 4) + "\n");
    return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const data_branch_dir = resolve(ROOT_DIR, process.env.SPECTUS_DATA_DIR ?? "data-branch");
    const manifest = await bundle_data(data_branch_dir, resolve(ROOT_DIR, "dist", "data"));
    // Has GitHub Pages serve the files as they are, rather than leave out those Jekyll would
    await writeFile(resolve(ROOT_DIR, "dist", ".nojekyll"), "");
    const count = Object.keys(manifest.repositories).length;
    console.log(`Bundled the records of ${count} repositories from ${data_branch_dir}`);
}
