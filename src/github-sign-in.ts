/**
 * Signing in with GitHub: over to GitHub, where the user agrees, and back with a code that is traded for a token.
 *
 * The trade takes the secret of a GitHub App, so it goes through the worker in `sign-in/`, whose address the page is built
 * with.  Without one, there is no such button, and signing in takes a token.
 */

import { type Kept, read_item, write_item } from "./storage.js";

declare const __SIGN_IN_URL__: string;

const PENDING_KEY = "spectus.sign_in";
/** What the page made up for one attempt, and where it is to go on. */
interface Pending {
    state: string;
    verifier: string;
    kept: Kept;
    /** The path, query, and fragment of the page that was left. */
    return_to: string;
}

/** Somebody who is back from GitHub. */
export interface Returned {
    code: string;
    verifier: string;
    kept: Kept;
    /** Where to go on, if that is another page than this one: GitHub sends everybody back to the same. */
    go_on_to: string | null;
}

export interface Grant {
    token: string;
    /** When the token expires, in milliseconds since 1970; null if it does not. */
    expires_at: number | null;
}

export const is_available = (): boolean => __SIGN_IN_URL__ !== "";

/** The one address that GitHub sends back to: the site itself, also from the preview of a pull request below it. */
function callback_url(): string {
    return window.location.origin + window.location.pathname.replace(/(pr-preview\/pr-\d+\/)?(index\.html)?$/, "");
}

function encode(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

const random = (): string => encode(crypto.getRandomValues(new Uint8Array(32)));

/** The address to go to for signing in; null where the browser would not let the page remember what it is waiting for. */
export async function begin(kept: Kept): Promise<string | null> {
    const { pathname, search, hash } = window.location;
    const pending: Pending = { state: random(), verifier: random(), kept, return_to: pathname + search + hash };
    write_item("session", PENDING_KEY, JSON.stringify(pending));
    if (read_item("session", PENDING_KEY) === null) return null;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.verifier));
    const query = new URLSearchParams({
        redirect_uri: callback_url(),
        state: pending.state,
        code_challenge: encode(new Uint8Array(digest)),
    });
    return `${__SIGN_IN_URL__}/authorize?${query}`;
}

function take_pending(): Pending | null {
    const text = read_item("session", PENDING_KEY);
    write_item("session", PENDING_KEY, null);
    try {
        return JSON.parse(text ?? "null") as Pending | null;
    } catch {
        return null;
    }
}

/**
 * Takes what GitHub sent somebody back with out of the address, which then is again what it was when they left.  To be
 * called before anything else reads the address.  Returns null if nobody is back from GitHub, whoever wrote the link, and
 * `refused` if they are, but without having agreed.
 */
export function take_return(): Returned | "refused" | null {
    const parameters = new URLSearchParams(window.location.search);
    const state = parameters.get("state");
    const code = parameters.get("code");
    if (state === null || (code === null && !parameters.has("error"))) return null;
    const pending = take_pending();
    const is_ours = pending !== null && pending.state === state;
    const return_to = new URL(is_ours ? pending.return_to : window.location.pathname, window.location.origin);
    const is_elsewhere = return_to.origin !== window.location.origin || return_to.pathname !== window.location.pathname;
    const address = is_elsewhere ? window.location.pathname : return_to.pathname + return_to.search + return_to.hash;
    window.history.replaceState({}, "", address);
    if (!is_ours) return null;
    if (code === null) return "refused";
    const go_on_to = is_elsewhere && return_to.origin === window.location.origin ? return_to.href : null;
    return { code, verifier: pending.verifier, kept: pending.kept === "local" ? "local" : "session", go_on_to };
}

async function ask(path: string, fields: Record<string, string>, keepalive = false): Promise<Response> {
    return fetch(`${__SIGN_IN_URL__}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
        credentials: "omit",
        keepalive,
    });
}

/** Trades the code somebody is back with for a token; null if that does not work. */
export async function trade({ code, verifier }: Returned): Promise<Grant | null> {
    try {
        const response = await ask("/token", { code, code_verifier: verifier, redirect_uri: callback_url() });
        const { access_token: token, expires_in } = (await response.json()) as Record<string, unknown>;
        if (!response.ok || typeof token !== "string") return null;
        return { token, expires_at: typeof expires_in === "number" ? Date.now() + expires_in * 1000 : null };
    } catch {
        return null;
    }
}

/** Has GitHub forget a token.  Nothing waits for it, and the page may be left meanwhile. */
export function revoke(token: string): void {
    ask("/revoke", { access_token: token }, true).catch(() => {});
}
