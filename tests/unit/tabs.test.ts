import { beforeEach, describe, expect, it } from "vitest";
import { open_tab } from "../../src/tabs.js";

beforeEach(() => {
    document.body.innerHTML = `
        <nav>
            <a class="site-tab" data-tab="actions">actions</a>
            <a class="site-tab" data-tab="figure">con/figure</a>
        </nav>
        <div data-tab="actions"></div>
        <div data-tab="figure"></div>`;
});

const links = () => Array.from(document.querySelectorAll<HTMLAnchorElement>(".site-tab"));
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
    ])("opens the tab named by %j", (search, expected) => {
        expect(open_tab(search)).toBe(expected);
        expect(visible()).toEqual([expected]);
        const current = links().filter((link) => link.getAttribute("aria-current") === "page");
        expect(current.map((link) => link.dataset.tab)).toEqual([expected]);
    });

    it("titles the page after the tab", () => {
        open_tab("?tab=figure");
        expect(document.title).toBe("con/spectus · con/figure");
    });

    it("links each tab without the settings of the one it is left from", () => {
        open_tab("?repo=con/spectus&period=90");
        expect(links().map((link) => link.getAttribute("href"))).toEqual(["?tab=actions", "?tab=figure"]);
    });

    it("keeps the sample data across tabs", () => {
        open_tab("?test&sample_data=true&period=90");
        expect(links()[1].getAttribute("href")).toBe("?test&sample_data=true&tab=figure");
    });
});
