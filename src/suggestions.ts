/**
 * A text field that suggests what could go into it, in a list below it, after the search of
 * https://github.com/NeurodataWithoutBorders/nwb-benchmarks-dashboard: picked with the mouse, or the arrow keys and Enter.
 */

export interface Suggestion {
    value: string;
    /** What there is to say about it. */
    hint: string;
}

export interface SuggestionOptions {
    /** What the list is headed with. */
    label: string;
    /** What goes with the text in the field. */
    suggest: (text: string) => Suggestion[];
    on_choose: (value: string) => void;
}

/** Wires up a field and its list.  Returns what to call when there is something else to suggest. */
export function init_suggestions(
    input: HTMLInputElement,
    list: HTMLElement,
    { label, suggest, on_choose }: SuggestionOptions
): () => void {
    let suggestions: Suggestion[] = [];
    let active = -1;

    function highlight(position: number): void {
        active = position;
        list.querySelectorAll("[role=option]").forEach((option, at) => {
            option.setAttribute("aria-selected", String(at === position));
            if (at === position) option.scrollIntoView({ block: "nearest" });
        });
        if (position < 0) input.removeAttribute("aria-activedescendant");
        else input.setAttribute("aria-activedescendant", `${list.id}_${position}`);
    }

    function close(): void {
        list.hidden = true;
        list.replaceChildren();
        suggestions = [];
        input.setAttribute("aria-expanded", "false");
        highlight(-1);
    }

    function choose({ value }: Suggestion): void {
        close();
        on_choose(value);
    }

    function create_option(suggestion: Suggestion, position: number): HTMLElement {
        const option = document.createElement("li");
        option.id = `${list.id}_${position}`;
        option.className = "suggestion";
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        const [name, about] = [suggestion.value, suggestion.hint].map((text) => {
            const part = document.createElement("span");
            part.textContent = text;
            return part;
        });
        name.className = "suggestion-value";
        about.className = "suggestion-hint";
        option.append(name, " ", about);
        option.addEventListener("click", () => choose(suggestion));
        option.addEventListener("mousemove", () => {
            if (active !== position) highlight(position);
        });
        return option;
    }

    function open(): void {
        const chosen = suggestions[active]?.value;
        suggestions = suggest(input.value);
        if (!suggestions.length) {
            close();
            return;
        }
        const heading = document.createElement("li");
        heading.className = "suggestions-label";
        heading.setAttribute("role", "presentation");
        heading.textContent = label;
        list.replaceChildren(heading, ...suggestions.map(create_option));
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        highlight(suggestions.findIndex(({ value }) => value === chosen));
    }

    for (const event of ["focus", "click", "input"]) input.addEventListener(event, open);
    input.addEventListener("blur", close);
    // Or the field would lose the focus, and with it the list, before the click
    list.addEventListener("mousedown", (event) => event.preventDefault());
    input.addEventListener("keydown", (event) => {
        const { key } = event;
        if (key === "ArrowDown" || key === "ArrowUp") {
            event.preventDefault();
            if (list.hidden) open();
            const count = suggestions.length;
            if (!count) return;
            highlight(key === "ArrowDown" ? (active + 1) % count : active <= 0 ? count - 1 : active - 1);
        } else if (key === "Enter" && active >= 0) {
            event.preventDefault();
            choose(suggestions[active]);
        } else if (key === "Enter" || (key === "Escape" && !list.hidden)) close();
    });
    return () => {
        if (document.activeElement === input) open();
    };
}
