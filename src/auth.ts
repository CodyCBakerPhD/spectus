/**
 * Who is signed in to GitHub, by a token that the page keeps and sends to GitHub alone.
 *
 * It is kept until the tab is closed unless the user asks for longer.  Every page on this origin can read what is kept,
 * which is why previews of pull requests from forks are not deployed next to this one.
 */

import { type Kept, read_item, write_item } from "./storage.js";

const API_URL = "https://api.github.com";
const KEY = "spectus.session";
const TOKEN = /^[\w.-]+$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export interface User {
    id: number;
    login: string;
}

interface Session {
    token: string;
    user: User;
}

/** Why somebody could not be signed in, in words for them. */
export class SignInError extends Error {}

let session: Session | null = null;
const listeners: Array<() => void> = [];

export function signed_in_user(): User | null {
    return session?.user ?? null;
}

/** Calls a function whenever somebody signs in or out. */
export function on_session_change(listener: () => void): void {
    listeners.push(listener);
}

function set_session(next: Session | null, kept: Kept | null): void {
    session = next;
    write_item("session", KEY, next && kept === "session" ? JSON.stringify(next) : null);
    write_item("local", KEY, next && kept === "local" ? JSON.stringify(next) : null);
    for (const listener of listeners) listener();
}

function read_user(value: unknown): User | null {
    const { id, login } = (value ?? {}) as Record<string, unknown>;
    if (!Number.isSafeInteger(id) || typeof login !== "string" || !LOGIN.test(login)) return null;
    return { id: id as number, login };
}

/** Asks GitHub whose a token is. */
async function identify(token: string): Promise<User> {
    let response: Response;
    try {
        response = await fetch(`${API_URL}/user`, {
            headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
            cache: "no-store",
        });
    } catch {
        throw new SignInError("GitHub could not be reached.");
    }
    if (response.status === 401) throw new SignInError("GitHub does not accept this token.");
    const user = response.ok ? read_user(await response.json().catch(() => null)) : null;
    if (!user) throw new SignInError(`GitHub did not say whose token this is (${response.status}).`);
    return user;
}

/** Signs in with a token, for as long as the tab is open or for good. */
export async function sign_in(text: string, kept: Kept): Promise<void> {
    const token = text.trim();
    if (!TOKEN.test(token)) throw new SignInError("This is not a token.");
    set_session({ token, user: await identify(token) }, kept);
}

export function sign_out(): void {
    set_session(null, null);
}

/** Signs in whoever still was on the last visit, and out again if their token is no longer good. */
export async function restore_session(): Promise<void> {
    for (const kept of ["session", "local"] as const) {
        let found: Partial<Session> | null;
        try {
            found = JSON.parse(read_item(kept, KEY) ?? "null");
        } catch {
            found = null;
        }
        const user = read_user(found?.user);
        if (!user || typeof found?.token !== "string" || !TOKEN.test(found.token)) continue;
        const { token } = found;
        set_session({ token, user }, kept);
        try {
            const now = await identify(token);
            // Somebody else may have signed in while GitHub was asked
            if (session?.token === token && now.login !== user.login) set_session({ token, user: now }, kept);
        } catch (error) {
            const is_refused = error instanceof SignInError && error.message.includes("does not accept");
            if (is_refused && session?.token === token) sign_out();
        }
        return;
    }
}
