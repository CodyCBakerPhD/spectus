/** The con/figure tab, where whoever looks at the page says which repository holds their records. */

import { on_session_change, signed_in_user } from "./auth.js";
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

const by_id = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface ConfigureOptions {
    /** What the address names, or an empty string. */
    linked: string;
    open_source: (source: string) => RunLoader;
    /** Called with the repository that was saved, or an empty string for none. */
    on_save: (repository: string) => void;
}

export function init_configure({ linked, open_source, on_save }: ConfigureOptions): void {
    const input = by_id<HTMLInputElement>("source");
    const status = by_id("source_status");
    const notice = by_id("source_notice");
    const offers = by_id("source_offers");
    by_id<HTMLAnchorElement>("new_source_link").href = new_source_url();
    let saved = saved_source();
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

    /** The repository that whoever is signed in would usually have. */
    function usual(): string | null {
        const user = signed_in_user();
        return user && parse_source(user.login);
    }

    function save(text: string): void {
        // There is nothing to forget, so this is for what the field suggests
        const named = text.trim() || (saved ? "" : (usual() ?? ""));
        const repository = named ? parse_source(named) : "";
        if (repository === null) {
            generation += 1;
            status.textContent = not_a_source(named);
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

    /** Says which repository a token is to be for. */
    function render_token_help(): void {
        const repository = saved || usual();
        by_id<HTMLAnchorElement>("new_token_link").href = new_token_url(repository);
        by_id("token_repository").textContent = repository ?? "your data repository";
    }

    /** Offers what the address names, if that is another, and what is usual for whoever is signed in. */
    function render_offers(): void {
        const other = linked && linked !== saved ? linked : "";
        const is_named = parse_source(other) !== null;
        notice.textContent = !other ? "" : is_named ? `This address is for ${other}.` : not_a_source(other);
        input.placeholder = usual() ?? "owner/repository";
        const offered = new Set([is_named ? other : null, usual()].filter((name) => name && name !== saved));
        offers.replaceChildren(
            ...Array.from(offered, (repository) => {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "action-btn action-btn-quiet";
                button.textContent = `Use ${repository}`;
                button.addEventListener("click", () => {
                    save(repository!);
                    // The button is gone
                    input.focus();
                });
                return button;
            })
        );
    }

    by_id<HTMLFormElement>("source_form").addEventListener("submit", (event) => {
        event.preventDefault();
        save(input.value);
    });
    const render = () => {
        render_offers();
        render_token_help();
    };
    on_session_change(render);
    input.value = saved;
    render();
    if (saved) void check(saved);
}
