/**
 * The tabs in the page's header.  Each is a link there and the element with the same `data-tab` below it, so adding one
 * takes nothing here.  A tab that is yet to be built has no `data-tab`, and cannot be opened.
 */

/** Parameters that hold on every tab; the others belong to the tab they were set on. */
const KEPT_PARAMETERS = ["test", "sample_data"];

/** Opens the tab the address names, or the first one, and marks its link. */
export function open_tab(search: string): void {
    const parameters = new URLSearchParams(search);
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>(".site-tab[data-tab]"));
    const names = links.map((link) => link.dataset.tab!);
    const requested = parameters.get("tab");
    const current = requested !== null && names.includes(requested) ? requested : names[0];

    for (const [index, link] of links.entries()) {
        if (names[index] === current) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
        const kept = KEPT_PARAMETERS.filter((name) => parameters.has(name)).map((name) => {
            const value = parameters.get(name)!;
            return value ? `${name}=${encodeURIComponent(value)}` : name;
        });
        link.href = `?${[...kept, `tab=${encodeURIComponent(names[index])}`].join("&")}`;
    }
    // Into view, where the tabs do not all fit
    const open = links[names.indexOf(current)];
    const row = open.parentElement!;
    row.scrollLeft = open.offsetLeft - row.offsetLeft - (row.clientWidth - open.offsetWidth) / 2;
    document.querySelectorAll<HTMLElement>("[data-tab]:not(.site-tab)").forEach((panel) => {
        panel.hidden = panel.dataset.tab !== current;
    });
    document.title = `con/spectus · ${open.textContent!.trim()}`;
}
