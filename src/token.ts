/**
 * Access to GitHub, by a token that con/figure takes, the browser keeps, and the page sends to GitHub alone.
 *
 * Every page on this origin can read what is kept, which is why previews of pull requests that hold code nobody here has
 * seen are not deployed next to this one.
 */

import { read_item, write_item } from "./storage.js";

export const TOKEN_KEY = "spectus.github_token";
const TOKEN = /^[\w.-]+$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** After this long, GitHub is not going to answer. */
const PATIENCE_MS = 15_000;

/** What is wrong with a token, in words for its user. */
export class TokenError extends Error {}

/** Whether some text is a token by the looks of it, wherever it was entered. */
export const looks_like_token = (text: string): boolean => /^(github_pat_|gh[oprsu]_)/.test(text.trim());

/** Whether some text could be a token, and so may be sent to GitHub. */
export const is_token = (text: string): boolean => TOKEN.test(text);

/** The token that the browser keeps, or an empty string if there is none. */
export function saved_token(): string {
    const token = read_item(TOKEN_KEY) ?? "";
    return is_token(token) ? token : "";
}

/** Keeps a token for every later visit, or forgets the one that was if it is an empty string. */
export function save_token(token: string): void {
    write_item(TOKEN_KEY, token || null);
}

function ask_github(path: string, token: string, called_off: AbortSignal): Promise<Response> {
    return fetch(`https://api.github.com${path}`, {
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: AbortSignal.any([called_off, AbortSignal.timeout(PATIENCE_MS)]),
    });
}

/** Asks GitHub whose token this is, which takes no permission. */
export async function token_owner(token: string, called_off: AbortSignal): Promise<string> {
    let response: Response;
    try {
        response = await ask_github("/user", token, called_off);
    } catch {
        throw new TokenError("GitHub could not be reached to check this token.");
    }
    if (response.status === 401) throw new TokenError("GitHub does not accept this token. It may have expired.");
    const { login } = ((response.ok && (await response.json().catch(() => null))) || {}) as Record<string, unknown>;
    if (typeof login !== "string" || !LOGIN.test(login)) {
        throw new TokenError(`GitHub did not say whose token this is (${response.status}).`);
    }
    return login;
}

/** The names of somebody's public repositories, the hundred that were pushed to last; none if GitHub does not say. */
export async function public_repositories(owner: string, token: string, called_off: AbortSignal): Promise<string[]> {
    try {
        const response = await ask_github(`/users/${owner}/repos?sort=pushed&per_page=100`, token, called_off);
        const repositories: unknown = response.ok ? await response.json() : [];
        if (!Array.isArray(repositories)) return [];
        return repositories.map((each) => each?.name).filter((name) => typeof name === "string");
    } catch {
        return [];
    }
}
