import { beforeEach, describe, expect, it } from "vitest";
import { link_tabs, open_tab } from "../../src/tabs.js";

beforeEach(() => {
    document.body.innerHTML = `
        <nav>
            <a class="site-tab" data-tab="actions">actions</a>
            <a class="site-tab" data-tab="figure">con/figure</a>
            <a class="site-tab" role="link" aria-disabled="true">security</a>
        </nav>
        <div data-tab="actions"></div>
        <div data-tab="figure"></div>`;
});

const links = () => Array.from(document.querySelectorAll<HTMLAnchorElement>(".site-tab[data-tab]"));
const visible = () =>
    Array.from(document.querySelectorAll<HTMLElement>("div[data-tab]"))
        .filter((panel) => !panel.hidden)
        .map((panel) => panel.dataset.tab);

describe("open_tab", () => {
    it.each([
        ["", "actions"],
        ["?tab=actions", "actions"],
        ["?tab=figure", "figure"],
        ["?tab=nothing", "actions"],
        ["?tab=security", "actions"],
    ])("opens the tab named by %j", (search, expected) => {
        open_tab(search);
        expect(visible()).toEqual([expected]);
        const current = links().filter((link) => link.getAttribute("aria-current") === "page");
        expect(current.map((link) => link.dataset.tab)).toEqual([expected]);
    });

    it("brings the open tab into view where they do not all fit", () => {
        const [nav] = document.getElementsByTagName("nav");
        const lay_out = (element: HTMLElement, left: number, width: number) => {
            Object.defineProperty(element, "offsetLeft", { value: left });
            Object.defineProperty(element, "offsetWidth", { value: width });
            Object.defineProperty(element, "clientWidth", { value: width });
        };
        lay_out(nav, 10, 100);
        lay_out(links()[0], 10, 80);
        lay_out(links()[1], 90, 80);
        open_tab("?tab=figure");
        expect(nav.scrollLeft).toBe(70);
    });

    it("titles the page after the tab", () => {
        open_tab("?tab=figure");
        expect(document.title).toBe("con/spectus · con/figure");
    });

    it("links each tab without the settings of the one it is left from", () => {
        open_tab("?repo=con/spectus&period=90");
        expect(links().map((link) => link.getAttribute("href"))).toEqual(["?tab=actions", "?tab=figure"]);
    });

    it("leaves a tab that is yet to be built without a link", () => {
        open_tab("");
        const unbuilt = document.querySelector('.site-tab[aria-disabled="true"]')!;
        expect([unbuilt.hasAttribute("href"), unbuilt.hasAttribute("aria-current")]).toEqual([false, false]);
    });

    it("keeps the source across tabs, also one chosen since", () => {
        open_tab("?period=90");
        link_tabs("?source=dandi%2Frecords&period=90");
        expect(links()[1].getAttribute("href")).toBe("?source=dandi%2Frecords&tab=figure");
    });

    it("keeps the sample data across tabs", () => {
        open_tab("?test&sample_data=true&period=90");
        expect(links()[1].getAttribute("href")).toBe("?test&sample_data=true&tab=figure");
    });
});
