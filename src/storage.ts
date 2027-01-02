/**
 * What the browser keeps for the page: until the tab is closed (`session`), or for good (`local`).  Reaching either throws
 * where the browser blocks site storage, in which case nothing is kept and the page goes on without.
 */

export type Kept = "session" | "local";

const storage = (kept: Kept): Storage => (kept === "local" ? window.localStorage : window.sessionStorage);

export function read_item(kept: Kept, key: string): string | null {
    try {
        return storage(kept).getItem(key);
    } catch {
        return null;
    }
}

/** Keeps a value, or forgets it if it is null. */
export function write_item(kept: Kept, key: string, value: string | null): void {
    try {
        if (value === null) storage(kept).removeItem(key);
        else storage(kept).setItem(key, value);
    } catch {
        // It then lasts for as long as the page is open
    }
}
