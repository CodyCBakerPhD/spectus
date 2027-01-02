/**
 * Where the records come from: the `viewer` branch of a GitHub repository made from
 * https://github.com/CodyCBakerPhD/spectus-template, which scans and stores them.  The page is the same for all of them.
 * Whoever looks at it says which is theirs on the con/figure tab, and the browser remembers; `?source=` in the address
 * goes before that, so that a link can show another.
 */

import { FormatError, ResponseError } from "./data.js";
import { read_item, write_item } from "./storage.js";
import { looks_like_token } from "./token.js";

/** What such a repository is called unless it is said otherwise, so that its owner is enough to name it. */
const USUAL_NAME = "conspectus-data";
const BRANCH = "refs/heads/viewer";
export const SOURCE_KEY = "spectus.data_repository";

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

/** The `owner/name` of the repository some text refers to: that itself, its address, or its owner; null if none. */
export function parse_source(text: string): string | null {
    const name = text
        .trim()
        .replace(/^https:\/\/github\.com\//, "")
        .replace(/\/$/, "")
        .replace(/\.git$/, "");
    const repository = name.includes("/") ? name : `${name}/${USUAL_NAME}`;
    return REPOSITORY.test(repository) && !looks_like_token(repository) ? repository : null;
}

/** Whether two names are those of the same repository, for which GitHub does not go by the case. */
export const is_same_source = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();

/** The address below which the files of a repository's `viewer` branch are. */
export function source_url(repository: string): string {
    return `https://raw.githubusercontent.com/${repository}/${BRANCH}`;
}

/** The repository that was saved on the con/figure tab, or an empty string if there is none. */
export function saved_source(): string {
    return parse_source(read_item(SOURCE_KEY) ?? "") ?? "";
}

/** Saves a repository for every later visit, or forgets the one that was if it is an empty string. */
export function save_source(repository: string): void {
    write_item(SOURCE_KEY, repository || null);
}

/** Where GitHub makes somebody's data repository from the template, with everything filled in. */
export function new_source_url(): string {
    const fields = {
        template_owner: "CodyCBakerPhD",
        template_name: "spectus-template",
        owner: "@me",
        name: USUAL_NAME,
        visibility: "public",
    };
    return `https://github.com/new?${new URLSearchParams(fields)}`;
}

/**
 * Where GitHub makes a token that can change a data repository, with all but the choice of that repository filled in:
 * GitHub takes no more than its owner from the address.  Without one, the token is for whoever makes it.
 */
export function new_token_url(repository: string | null): string {
    const fields = {
        name: "con/spectus",
        description: "For con/spectus, to change what the data repository scans.",
        ...(repository ? { target_name: repository.split("/")[0] } : {}),
        expires_in: "90",
        contents: "write",
    };
    return `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams(fields)}`;
}

/** What to say about some text that names no repository.  A token is not repeated. */
export function not_a_source(text: string): string {
    if (looks_like_token(text)) return "That is a token, not the name of a GitHub repository.";
    return `"${text}" is not the name of a GitHub repository.`;
}

/** What to say when the manifest of a source cannot be loaded. */
export function describe_failure(source: string, error: unknown): string {
    if (error instanceof ResponseError && error.status === 404) return `${source} has no records for this page.`;
    if (error instanceof FormatError) return `The records of ${source} are in a format this page does not read.`;
    return `Failed to load the records of ${source}.`;
}
