/**
 * Where the records come from: the `viewer` branch of a GitHub repository such as
 * https://github.com/CodyCBakerPhD/spectus-data, which scans and stores them.  The page is the same for all of them, and
 * `?source=` names the one to show.
 */

/** What such a repository is called unless it is said otherwise, so that its owner is enough to name it. */
const USUAL_NAME = "spectus-data";
const BRANCH = "refs/heads/viewer";

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

/** The `owner/name` of the repository some text refers to: that itself, its address, or its owner; null if none. */
export function parse_source(text: string): string | null {
    const name = text
        .trim()
        .replace(/^https:\/\/github\.com\//, "")
        .replace(/\/$/, "")
        .replace(/\.git$/, "");
    const repository = name.includes("/") ? name : `${name}/${USUAL_NAME}`;
    return REPOSITORY.test(repository) ? repository : null;
}

/** The address below which the files of a repository's `viewer` branch are. */
export function source_url(repository: string): string {
    return `https://raw.githubusercontent.com/${repository}/${BRANCH}`;
}
