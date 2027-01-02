/**
 * The con/figure tab: the page's settings, which the browser keeps as they are entered.  They say which repository holds
 * the records of whoever looks at the page, and give it access to the hosts of their repositories.
 */

import type { Manifest, RunLoader } from "./data.js";
import { format_count, format_relative } from "./format.js";
import {
    describe_failure,
    is_same_source,
    new_source_url,
    new_token_url,
    not_a_source,
    parse_source,
    save_source,
    saved_source,
    SOURCE_KEY,
} from "./source.js";
import { init_suggestions, type Suggestion } from "./suggestions.js";
import {
    is_token,
    looks_like_token,
    public_repositories,
    save_token,
    saved_token,
    token_owner,
    TOKEN_KEY,
    TokenError,
} from "./token.js";

const by_id = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** How long nothing has to be typed before GitHub is asked about it. */
const PAUSE_MS = 400;

/** What the name of a repository has in it that may be somebody's data repository. */
const LIKELY_NAME = /spectus/i;

/** Hosts that are yet to be supported, as they are listed, and as a request names them. */
const OTHER_HOSTS = {
    GitLab: "GitLab",
    Codeberg: "Codeberg (Forgejo)",
    Bitbucket: "Bitbucket",
    "Another host": "another host",
};
/** Where requests go: a fork takes none. */
const REQUESTS_URL = "https://github.com/con/spectus/issues/new";

export interface ConfigureOptions {
    /** What the address names, or an empty string. */
    linked: string;
    open_source: (source: string) => RunLoader;
    /** Called with the repository that was saved, or an empty string for none. */
    on_save: (repository: string) => void;
}

export function init_configure(options: ConfigureOptions): void {
    init_token(init_source(options));
    init_requests();
}

/** Calls a function when another tab may have changed what the browser keeps, or an earlier page before this one. */
function on_kept_change(key: string, listener: () => void): void {
    window.addEventListener("storage", (event) => {
        if (event.key === key || event.key === null) listener();
    });
    // The browser may bring back a page just as it was left
    window.addEventListener("pageshow", ({ persisted }) => {
        if (persisted) listener();
    });
}

/** Called with whose token there is, or with null while that is not known. */
type OwnerListener = (owner: string | null, token: string, called_off: AbortSignal) => void;

/** Wires up the data repository.  Returns what to call with whose token there is, whose repositories it suggests. */
function init_source({ linked, open_source, on_save }: ConfigureOptions): OwnerListener {
    const input = by_id<HTMLInputElement>("source");
    const status = by_id("source_status");
    const notice = by_id("source_notice");
    by_id<HTMLAnchorElement>("new_source_link").href = new_source_url();
    let saved = saved_source();
    /** Repositories that do hold records, by their names in lower case. */
    const found = new Map<string, Suggestion>();
    /** Those of whoever the token belongs to. */
    let own: string[] = [];
    let generation = 0;
    let pause: ReturnType<typeof setTimeout> | undefined;

    function describe({ repositories, generated_at }: Manifest): string {
        const count = Object.keys(repositories).length;
        const scanned = format_relative(new Date(generated_at), new Date());
        return `${format_count(count)} ${count === 1 ? "repository" : "repositories"}, last scanned ${scanned}`;
    }

    /** Says what a repository holds, so that it can be seen to be the right one. */
    async function check(repository: string): Promise<void> {
        const current = ++generation;
        status.textContent = "Loading…";
        let text: string;
        try {
            text = `Records of ${describe(await open_source(repository).manifest())}`;
        } catch (error) {
            text = describe_failure(repository, error);
        }
        if (saved_source() !== repository) {
            text = `${text.replace(/\.$/, "")}. This browser does not remember it, but the address does.`;
        }
        if (current === generation) status.textContent = text;
    }

    function save(text: string): void {
        clearTimeout(pause);
        const repository = text.trim() ? parse_source(text) : "";
        if (repository === null) {
            generation += 1;
            status.textContent = not_a_source(text.trim());
            // Nor is it to be seen
            if (looks_like_token(text)) input.value = saved;
            return;
        }
        save_source(repository);
        saved = repository;
        linked = "";
        input.value = repository;
        on_save(repository);
        render();
        if (repository) void check(repository);
        else {
            generation += 1;
            status.textContent = "No data repository is set.";
        }
    }

    /** What the address names, if that is another than what is saved. */
    const other = () => (linked && !is_same_source(linked, saved) ? linked : "");

    /** What goes with the text in the field, or everything there is while that is what was saved. */
    function suggest(text: string): Suggestion[] {
        const is_saved = text.trim() === saved;
        const named = parse_source(other());
        // Choosing the one that was saved leaves the address behind
        const first = [
            ...(named ? [{ value: named, hint: "In this address" }] : []),
            ...(other() && saved ? [{ value: saved, hint: "Saved before" }] : []),
        ];
        const rest = Array.from(found.values()).filter(
            ({ value }) =>
                !(is_saved && is_same_source(value, saved)) && !first.some((each) => is_same_source(each.value, value))
        );
        const typed = is_saved ? "" : text.trim().toLowerCase();
        const meant = parse_source(text)?.toLowerCase();
        return [...first, ...rest].filter(({ value }) => {
            const name = value.toLowerCase();
            return name.includes(typed) || name === meant;
        });
    }

    const refresh_suggestions = init_suggestions(input, by_id("source_suggestions"), {
        label: "Data repositories",
        suggest,
        on_choose: save,
    });

    /** Suggests a repository if it holds records. */
    async function look_into(repository: string, called_off?: AbortSignal): Promise<boolean> {
        try {
            const manifest = await open_source(repository).manifest();
            if (called_off?.aborted) return false;
            const key = repository.toLowerCase();
            if (!found.has(key)) found.set(key, { value: repository, hint: describe(manifest) });
        } catch {
            return false;
        }
        refresh_suggestions();
        return true;
    }

    /** Says what the address names, if that is another, and which repository a token is to be for. */
    function render(): void {
        const named = parse_source(other());
        // Once it is there, its place stays, or what is clicked next would move from under the pointer
        const empty = notice.textContent && "\u00a0";
        notice.textContent = !other() ? empty : named ? `This address is for ${other()}.` : not_a_source(other());
        input.placeholder = own[0] ?? "owner/repository";
        const repository = saved || own[0] || null;
        by_id<HTMLAnchorElement>("new_token_link").href = new_token_url(repository);
        by_id("token_repository").textContent = repository ?? "your data repository";
    }

    input.addEventListener("input", () => {
        clearTimeout(pause);
        const typed = input.value.trim() && parse_source(input.value);
        if (typed && !found.has(typed.toLowerCase())) pause = setTimeout(() => void look_into(typed), PAUSE_MS);
    });
    input.addEventListener("change", () => save(input.value));

    /** Shows what is saved now. */
    function show_saved(): void {
        saved = saved_source();
        input.value = saved;
        generation += 1;
        status.textContent = "";
        render();
        if (saved) void check(saved);
    }
    on_kept_change(SOURCE_KEY, () => {
        if (saved_source() !== saved) show_saved();
    });
    show_saved();

    return async (owner, token, called_off) => {
        own.forEach((repository) => found.delete(repository.toLowerCase()));
        own = [];
        refresh_suggestions();
        render();
        if (!owner) return;
        const names = (await public_repositories(owner, token, called_off)).filter((name) => LIKELY_NAME.test(name));
        // The usual one may be there even if GitHub does not say
        const likely = new Set([owner, ...names.map((name) => `${owner}/${name}`)].map(parse_source));
        const repositories = Array.from(likely).filter((repository) => repository !== null);
        const are_found = await Promise.all(repositories.map((repository) => look_into(repository, called_off)));
        if (called_off.aborted) return;
        own = repositories.filter((_, index) => are_found[index]);
        render();
    };
}

/** Wires up the token for GitHub. */
function init_token(on_owner: OwnerListener): void {
    const input = by_id<HTMLInputElement>("token");
    const status = by_id("token_status");
    const reveal = by_id<HTMLButtonElement>("token_reveal_btn");
    let attempt = new AbortController();

    function say(text: string, kind?: "good" | "problem"): void {
        status.textContent = text;
        status.classList.toggle("is-good", kind === "good");
        status.classList.toggle("is-problem", kind === "problem");
    }

    /** Says whose token is in the field, once nothing was typed for some time. */
    async function check(pause: number): Promise<void> {
        attempt.abort();
        const { signal } = (attempt = new AbortController());
        const token = input.value.trim();
        on_owner(null, token, signal);
        if (!is_token(token)) {
            say(token && "This is not a token.", "problem");
            return;
        }
        say("Checking…");
        await new Promise((resolve) => setTimeout(resolve, pause));
        if (signal.aborted) return;
        try {
            const owner = await token_owner(token, signal);
            if (signal.aborted) return;
            on_owner(owner, token, signal);
            if (saved_token() === token) say(`Username: ${owner}`, "good");
            else say(`Username: ${owner}, but this browser does not keep the token.`, "problem");
        } catch (error) {
            if (!(error instanceof TokenError)) throw error;
            if (!signal.aborted) say(error.message, "problem");
        }
    }

    input.addEventListener("input", () => {
        const token = input.value.trim();
        save_token(is_token(token) ? token : "");
        void check(PAUSE_MS);
    });
    reveal.addEventListener("click", () => {
        const is_shown = input.type === "password";
        input.type = is_shown ? "text" : "password";
        reveal.classList.toggle("is-shown", is_shown);
        reveal.title = is_shown ? "Hide token" : "Show token";
        reveal.setAttribute("aria-label", reveal.title);
    });

    on_kept_change(TOKEN_KEY, () => {
        if (saved_token() === input.value.trim()) return;
        input.value = saved_token();
        // It may be being typed in the other tab
        void check(PAUSE_MS);
    });
    input.value = saved_token();
    if (input.value) void check(0);
}

/** Lists the hosts that are yet to be supported, each with where to ask for it. */
function init_requests(): void {
    by_id("other_hosts").replaceChildren(
        ...Object.entries(OTHER_HOSTS).map(([name, in_request]) => {
            const link = document.createElement("a");
            const request = {
                title: `Support for ${in_request}`,
                body: `Please add access to ${in_request} on the con/figure tab, as there is for GitHub.`,
            };
            link.href = `${REQUESTS_URL}?${new URLSearchParams(request)}`;
            link.target = "_blank";
            link.rel = "noopener";
            link.className = "action-btn";
            link.textContent = "Request feature";
            link.setAttribute("aria-label", `Request feature: ${request.title}`);
            const item = document.createElement("li");
            item.append(name, link);
            return item;
        })
    );
}
