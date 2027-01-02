/** The con/figure tab, where whoever looks at the page says which repository holds their records. */

import { on_session_change, signed_in_user } from "./auth.js";
import type { RunLoader } from "./data.js";
import { format_count, format_relative } from "./format.js";
import { describe_failure, new_source_url, parse_source, save_source } from "./source.js";

const by_id = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface ConfigureOptions {
    /** The repository the page reads from now, or an empty string. */
    source: string;
    open_source: (source: string) => RunLoader;
    /** Called once another repository, or none, has been saved. */
    on_save: () => void;
}

export function init_configure({ source, open_source, on_save }: ConfigureOptions): void {
    const input = by_id<HTMLInputElement>("source");
    const status = by_id("source_status");
    const suggestion = by_id<HTMLButtonElement>("source_suggestion");
    by_id<HTMLAnchorElement>("new_source_link").href = new_source_url();
    input.value = source;
    let generation = 0;

    /** Says what a repository holds, so that it can be seen to be the right one. */
    async function check(repository: string): Promise<void> {
        const current = ++generation;
        status.textContent = repository ? "Loading…" : "";
        if (!repository) return;
        let text: string;
        try {
            const manifest = await open_source(repository).manifest();
            const count = Object.keys(manifest.repositories).length;
            const scanned = format_relative(new Date(manifest.generated_at), new Date());
            text = `Records of ${format_count(count)} ${count === 1 ? "repository" : "repositories"}, last scanned ${scanned}`;
        } catch (error) {
            text = describe_failure(repository, error);
        }
        if (current === generation) status.textContent = text;
    }

    function save(text: string): void {
        const repository = text.trim() ? parse_source(text) : "";
        if (repository === null) {
            generation += 1;
            status.textContent = `"${text}" is not the name of a GitHub repository.`;
            return;
        }
        save_source(repository);
        input.value = repository;
        on_save();
        suggest();
        void check(repository);
    }

    /** Offers the repository that whoever is signed in would usually have. */
    function suggest(): void {
        const user = signed_in_user();
        const usual = user ? parse_source(user.login)! : null;
        input.placeholder = usual ?? "owner/repository";
        suggestion.hidden = usual === null || usual === parse_source(input.value);
        suggestion.textContent = `Use ${usual}`;
        suggestion.value = usual ?? "";
    }

    by_id<HTMLFormElement>("source_form").addEventListener("submit", (event) => {
        event.preventDefault();
        save(input.value);
    });
    suggestion.addEventListener("click", () => save(suggestion.value));
    on_session_change(suggest);
    suggest();
    void check(parse_source(source) ?? "");
}
