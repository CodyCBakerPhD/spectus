/**
 * The con/figure tab: the page's settings, which the browser keeps as they are entered.  They say which repository holds
 * the records of whoever looks at the page, and give it access to the hosts of their repositories.
 */

import type { RunLoader } from "./data.js";
import { format_count, format_relative } from "./format.js";
import {
    describe_failure,
    new_source_url,
    new_token_url,
    not_a_source,
    parse_source,
    save_source,
    saved_source,
} from "./source.js";
import { is_token, save_token, saved_token, token_owner, TOKEN_KEY, TokenError } from "./token.js";

const by_id = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** How long nothing has to be typed before GitHub is asked about a token. */
const PAUSE_MS = 400;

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
    const render_source = init_source(options);
    init_token(render_source);
    init_requests();
}

/** Wires up the data repository.  Returns what to call with whose token there is, whose usual repository it offers. */
function init_source({ linked, open_source, on_save }: ConfigureOptions): (owner: string | null) => void {
    const input = by_id<HTMLInputElement>("source");
    const status = by_id("source_status");
    const notice = by_id("source_notice");
    const offers = by_id("source_offers");
    by_id<HTMLAnchorElement>("new_source_link").href = new_source_url();
    let saved = saved_source();
    /** What whoever the token belongs to would usually have. */
    let usual: string | null = null;
    let generation = 0;

    /** Says what a repository holds, so that it can be seen to be the right one. */
    async function check(repository: string): Promise<void> {
        const current = ++generation;
        status.textContent = "Loading…";
        let text: string;
        try {
            const manifest = await open_source(repository).manifest();
            const count = Object.keys(manifest.repositories).length;
            const scanned = format_relative(new Date(manifest.generated_at), new Date());
            text = `Records of ${format_count(count)} ${count === 1 ? "repository" : "repositories"}, last scanned ${scanned}`;
        } catch (error) {
            text = describe_failure(repository, error);
        }
        if (saved_source() !== repository) text += ". This browser does not remember it, but the address does.";
        if (current === generation) status.textContent = text;
    }

    function save(text: string): void {
        const repository = text.trim() ? parse_source(text) : "";
        if (repository === null) {
            generation += 1;
            status.textContent = not_a_source(text.trim());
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

    function offer(text: string, repository: string): HTMLButtonElement {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "action-btn action-btn-quiet";
        button.textContent = text;
        button.addEventListener("click", () => {
            save(repository);
            // The button is gone
            input.focus();
        });
        return button;
    }

    /** Offers what the address names, if that is another, and what is usual; and says what a token is to be for. */
    function render(): void {
        const other = linked && linked !== saved ? linked : "";
        const named = parse_source(other);
        notice.textContent = !other ? "" : named ? `This address is for ${other}.` : not_a_source(other);
        input.placeholder = usual ?? "owner/repository";
        const offered = new Set([named, usual].filter((name) => name !== null && name !== saved) as string[]);
        offers.replaceChildren(
            ...Array.from(offered, (repository) => offer(`Use ${repository}`, repository)),
            ...(other && saved ? [offer(`Keep ${saved}`, saved)] : [])
        );
        const repository = saved || usual;
        by_id<HTMLAnchorElement>("new_token_link").href = new_token_url(repository);
        by_id("token_repository").textContent = repository ?? "your data repository";
    }

    input.addEventListener("change", () => save(input.value));
    input.value = saved;
    render();
    if (saved) void check(saved);
    return (owner) => {
        usual = owner && parse_source(owner);
        render();
    };
}

/** Wires up the token for GitHub, and calls a function with whose it is, or with null while that is not known. */
function init_token(on_owner: (owner: string | null) => void): void {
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
        on_owner(null);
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
            on_owner(owner);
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

    /** Shows what is kept now, which another tab may have changed. */
    function catch_up(): void {
        if (saved_token() === input.value.trim()) return;
        input.value = saved_token();
        void check(0);
    }
    window.addEventListener("storage", ({ key }) => {
        if (key === TOKEN_KEY || key === null) catch_up();
    });
    // The browser may bring back a page just as it was left
    window.addEventListener("pageshow", ({ persisted }) => {
        if (persisted) catch_up();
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
            link.className = "action-btn action-btn-quiet";
            link.textContent = "Request feature";
            link.setAttribute("aria-label", `Request feature: ${request.title}`);
            const item = document.createElement("li");
            item.append(name, link);
            return item;
        })
    );
}
