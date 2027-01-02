/**
 * What the browser keeps for the page.  Reaching it throws where the browser blocks site storage, in which case nothing
 * is kept and the page goes on without.
 */

export function read_item(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

/** Keeps a value, or forgets it if it is null. */
export function write_item(key: string, value: string | null): void {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
    } catch {
        // It then lasts for as long as the page is open
    }
}
