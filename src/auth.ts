/**
 * Who is signed in to GitHub, by a token that the page keeps and sends to GitHub alone.
 *
 * It is kept for this tab only, unless the user asks to stay signed in.  A tab may be signed in by itself while others
 * share the lasting sign-in, so each touches only what it was signed in from, except for signing out, which ends it all.
 *
 * Every page on this origin can read what is kept, which is why previews of pull requests that hold code nobody here has
 * seen are not deployed next to this one.
 */

import { type Agreed, revoke, trade } from "./github-sign-in.js";
import { type Kept, read_item, write_item } from "./storage.js";

const API_URL = "https://api.github.com";
const KEY = "spectus.session";
const TOKEN = /^[\w.-]+$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** After this long, GitHub is not going to answer. */
const PATIENCE_MS = 15_000;

export interface User {
    id: number;
    login: string;
}

interface Session {
    token: string;
    user: User;
    /** For a token that the page was given by signing in with GitHub: when it expires, and that it can be revoked. */
    expires_at?: number | null;
}

/** Why somebody could not be signed in, in words for them. */
export class SignInError extends Error {}

/** That GitHub does not accept a token, as opposed to not answering. */
class RefusedError extends SignInError {}

let session: Session | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners: Array<() => void> = [];
/** Tells the other tabs who signed out, since what one of them keeps for itself cannot be reached from here. */
const signed_out = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("spectus.signed_out");

export function signed_in_user(): User | null {
    return session?.user ?? null;
}

/** Whether the sign-in outlasts the page; not where the browser blocks site storage. */
export function is_session_kept(): boolean {
    return session !== null && kept_session()?.token === session.token;
}

/** Calls a function whenever somebody signs in or out. */
export function on_session_change(listener: () => void): void {
    listeners.push(listener);
}

function set_session(next: Session | null): void {
    session = next;
    clearTimeout(expiry);
    if (next?.expires_at) expiry = setTimeout(end_if_expired, next.expires_at - Date.now() + 1000);
    for (const listener of listeners) listener();
}

function read_user(value: unknown): User | null {
    const { id, login } = (value ?? {}) as Record<string, unknown>;
    if (!Number.isSafeInteger(id) || typeof login !== "string" || !LOGIN.test(login)) return null;
    return { id: id as number, login };
}

function read_session(kept: Kept): Session | null {
    try {
        const found = JSON.parse(read_item(kept, KEY) ?? "{}") as Record<string, unknown>;
        const { token, expires_at } = found;
        const user = read_user(found.user);
        if (!user || typeof token !== "string" || !TOKEN.test(token)) return null;
        if (expires_at === undefined) return { token, user };
        if (typeof expires_at !== "number") return { token, user, expires_at: null };
        return expires_at > Date.now() ? { token, user, expires_at } : null;
    } catch {
        return null;
    }
}

/** The sign-in of this tab, or else the lasting one. */
function kept_session(): Session | null {
    return read_session("session") ?? read_session("local");
}

/** Signs out somebody whose token is no longer good.  Not by what is kept, as the browser may keep nothing. */
function end_if_expired(): void {
    if (session?.expires_at && session.expires_at <= Date.now()) set_session(kept_session());
}

/** Takes over what is kept now, which another tab, or a later page in this one, may have changed. */
function catch_up(): void {
    const now = kept_session();
    if (now?.token !== session?.token) set_session(now);
}

/** Asks GitHub whose a token is. */
async function identify(token: string, called_off?: AbortSignal): Promise<User> {
    const signals = [AbortSignal.timeout(PATIENCE_MS), ...(called_off ? [called_off] : [])];
    let response: Response;
    try {
        response = await fetch(`${API_URL}/user`, {
            headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
            cache: "no-store",
            signal: AbortSignal.any(signals),
        });
    } catch {
        throw new SignInError("GitHub could not be reached.");
    }
    if (response.status === 401) throw new RefusedError("GitHub does not accept this token.");
    const user = response.ok ? read_user(await response.json().catch(() => null)) : null;
    if (!user) throw new SignInError(`GitHub did not say whose token this is (${response.status}).`);
    return user;
}

/** A page within another could have its user click on what they do not see. */
const is_framed = (): boolean => window.top !== window.self;

/** Signs in with a token, for this tab or to stay, unless that is called off before GitHub has answered. */
export async function sign_in(text: string, kept: Kept, signal: AbortSignal): Promise<void> {
    if (is_framed()) throw new SignInError("Open the page itself to sign in.");
    const token = text.trim();
    if (!TOKEN.test(token)) throw new SignInError("This is not a token.");
    const user = await identify(token, signal);
    if (!signal.aborted) take_up({ token, user }, kept);
}

function take_up(next: Session, kept: Kept): void {
    write_item(kept, KEY, JSON.stringify(next));
    // Or this tab would go on with the one before
    if (kept === "local") write_item("session", KEY, null);
    set_session(next);
}

/** Signs in whoever is back from GitHub. */
export async function sign_in_with_github(agreed: Agreed): Promise<void> {
    if (is_framed()) throw new SignInError("Open the page itself to sign in.");
    try {
        const grant = await trade(agreed);
        if (typeof grant === "string") {
            throw new SignInError(`Signing in with GitHub did not work (${grant}). Please try again.`);
        }
        try {
            take_up({ ...grant, user: await identify(grant.token) }, agreed.kept);
        } catch (error) {
            // Nobody is going to use it
            void revoke(grant.token);
            throw error;
        }
    } catch (error) {
        // Another tab may have signed in to stay meanwhile
        await restore();
        throw error;
    }
}

/** The tokens, here and in the browser, that GitHub gave the page, and that it can have GitHub forget. */
function revocable_sessions(): Session[] {
    const all = [session, read_session("session"), read_session("local")];
    const given = all.filter((each): each is Session => each?.expires_at !== undefined);
    return Array.from(new Map(given.map((each) => [each.token, each])).values());
}

/**
 * Forgets every token of whoever is signed in, here and in the other tabs, and says whether GitHub has forgotten those
 * it gave the page.  Nobody is signed in any more in any case.
 */
export async function sign_out(): Promise<boolean> {
    const users = new Set([session, read_session("session"), read_session("local")].map((each) => each?.user.id));
    const revoked = revocable_sessions().map(({ token }) => revoke(token));
    write_item("session", KEY, null);
    write_item("local", KEY, null);
    set_session(null);
    for (const id of users) if (id !== undefined) signed_out?.postMessage(id);
    return (await Promise.all(revoked)).every(Boolean);
}

/** Signs in whoever still is, and goes on to the next one kept if GitHub no longer accepts a token. */
async function restore(): Promise<void> {
    for (const kept of ["session", "local"] as const) {
        const found = read_session(kept);
        if (!found) continue;
        set_session(found);
        // Somebody may have signed in or out while GitHub was asked
        const is_current = () => read_session(kept)?.token === found.token;
        try {
            const user = await identify(found.token);
            if (user.login !== found.user.login && is_current()) {
                write_item(kept, KEY, JSON.stringify({ ...found, user }));
                set_session({ ...found, user });
            }
            return;
        } catch (error) {
            if (!(error instanceof RefusedError)) return;
            if (is_current()) write_item(kept, KEY, null);
            if (session?.token === found.token) set_session(null);
        }
    }
}

/** Takes up the sign-in there is, and follows it from then on. */
export async function init_session(): Promise<void> {
    if (is_framed()) return;
    follow_session();
    await restore();
}

/** Follows what becomes of the sign-in elsewhere. */
export function follow_session(): void {
    window.addEventListener("storage", (event) => {
        if (event.key === KEY || event.key === null) catch_up();
    });
    // The browser may bring back a page just as it was left, with what was signed out of since
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) catch_up();
    });
    signed_out?.addEventListener("message", ({ data }) => {
        const own = read_session("session");
        if (own && own.user.id === data) {
            if (own.expires_at !== undefined) void revoke(own.token);
            write_item("session", KEY, null);
        }
        catch_up();
    });
    // No timer runs while the computer sleeps
    document.addEventListener("visibilitychange", end_if_expired);
}
