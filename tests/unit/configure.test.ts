import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    after_each,
    before_each,
    by_id,
    enter,
    fetch_mock,
    fetched_urls,
    hold,
    install_environment,
    load_page,
    plotly,
    query,
    serve,
    settle,
    SOURCE,
    SOURCE_KEY,
} from "./page-harness.js";
import { MANIFEST } from "../../src/sample-data.js";

vi.mock("plotly.js-dist-min", () => ({ default: (globalThis as any).__page_harness_plotly__ }));

install_environment();
beforeEach(before_each);
afterEach(after_each);

const FIGURE = "/?tab=figure";
const TOKEN_KEY = "spectus.github_token";
const USER = "https://api.github.com/user";
const OCTOCAT = { id: 583231, login: "octocat" };
const answer = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });

const input = () => by_id<HTMLInputElement>("source");
const status = () => by_id("source_status").textContent;
/** Trimmed, as its place is kept once there was one. */
const notice = () => by_id("source_notice").textContent!.trim();
const options = () => Array.from(by_id("source_suggestions").querySelectorAll<HTMLElement>("[role=option]"));
/** What the field suggests to whoever goes there. */
function suggested(): string[] {
    input().blur();
    input().focus();
    return options().map((option) => option.querySelector(".suggestion-value")!.textContent!);
}
const saved = () => localStorage.getItem(SOURCE_KEY);
const token = () => by_id<HTMLInputElement>("token");
const token_status = () => by_id("token_status").textContent;
const saved_token = () => localStorage.getItem(TOKEN_KEY);

async function save(text: string): Promise<void> {
    enter("source", text);
    await settle();
}

/** Waits for what is only done once nothing was typed for some time. */
async function pause(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 420));
    await settle();
}

async function enter_token(text: string): Promise<void> {
    enter("token", text);
    await pause();
}

describe("the con/figure tab", () => {
    beforeEach(() => serve("/refs/heads/viewer/manifest.json", JSON.stringify(MANIFEST)));

    it("starts empty, and asks for nothing", async () => {
        await load_page({ url: FIGURE, source: null });
        expect(query('.page-content[data-tab="figure"]').hidden).toBe(false);
        expect(query('.page-content[data-tab="actions"]').hidden).toBe(true);
        expect([input().value, input().placeholder, status()]).toEqual(["", "owner/repository", ""]);
        expect(suggested()).toEqual([]);
        expect(fetched_urls()).toEqual([]);
        const create = new URL(by_id<HTMLAnchorElement>("new_source_link").href);
        expect(create.origin + create.pathname).toBe("https://github.com/new");
        expect(Object.fromEntries(create.searchParams)).toEqual({
            template_owner: "CodyCBakerPhD",
            template_name: "spectus-template",
            owner: "@me",
            name: "conspectus-data",
            visibility: "public",
        });
    });

    it("says how to make a token for the data repository, and for nothing else", async () => {
        const steps = () => query('[aria-labelledby="token_title"] ol').textContent!.replace(/\s+/g, " ");
        const link = () => new URL(by_id<HTMLAnchorElement>("new_token_link").href);
        await load_page({ url: FIGURE, source: null });
        expect(steps()).toContain("Only select repositories, and then only your data repository.");
        expect(link().origin + link().pathname).toBe("https://github.com/settings/personal-access-tokens/new");
        // GitHub takes no name over 40 characters, and gives every permission that is named
        expect(Object.fromEntries(link().searchParams)).toEqual({
            name: "con/spectus",
            description: "For con/spectus, to change what the data repository scans.",
            expires_in: "90",
            contents: "write",
        });

        await save("dandi/records");
        expect(steps()).toContain("Only select repositories, and then only dandi/records.");
        expect(link().searchParams.get("target_name")).toBe("dandi");

        await save("");
        serve(USER, answer(200, OCTOCAT));
        await enter_token("github_pat_good");
        expect(steps()).toContain("only octocat/conspectus-data.");
        expect(link().searchParams.get("target_name")).toBe("octocat");
    });

    it("saves a repository for later visits, and says what it holds", async () => {
        await load_page({ url: FIGURE, source: null });
        await save(" https://github.com/dandi/records/ ");
        expect([saved(), input().value]).toEqual(["dandi/records", "dandi/records"]);
        expect(status()).toMatch(/^Records of 5 repositories, last scanned .+ ago$/);
        expect(by_id<HTMLAnchorElement>("data_link").href).toBe("https://github.com/dandi/records");
        // Only what says that it is there, and nothing is drawn where it cannot be seen
        expect(fetched_urls()).toEqual([
            "https://raw.githubusercontent.com/dandi/records/refs/heads/viewer/manifest.json",
        ]);
        window.dispatchEvent(new Event("resize"));
        expect(plotly.newPlot).not.toHaveBeenCalled();
    });

    it("forgets it once the field is emptied", async () => {
        await load_page({ url: FIGURE });
        expect(input().value).toBe(SOURCE);
        await save("");
        expect([saved(), status(), by_id("data_link").hidden]).toEqual([null, "No data repository is set.", true]);
    });

    it("keeps one that has no records yet, but nothing that is no repository", async () => {
        serve("new/one/refs/heads/viewer/manifest.json", () => new Response("", { status: 404 }));
        await load_page({ url: FIGURE });
        await save("new/one");
        expect([saved(), status()]).toEqual(["new/one", "new/one has no records for this page."]);
        await save("../evil");
        expect([saved(), status()]).toEqual(["new/one", '"../evil" is not the name of a GitHub repository.']);
    });

    it("tells what the address names from what is saved, and suggests both", async () => {
        await load_page({ url: "/?source=dandi&tab=figure" });
        expect([input().value, saved()]).toEqual([SOURCE, SOURCE]);
        expect(notice()).toBe("This address is for dandi/conspectus-data.");
        expect(suggested()).toEqual(["dandi/conspectus-data", SOURCE]);
        expect(query('.site-tab[data-tab="actions"]').getAttribute("href")).toBe("?source=dandi&tab=actions");
        options()[0].click();
        await settle();
        expect([window.location.search, saved()]).toEqual(["?tab=figure", "dandi/conspectus-data"]);
        expect([notice(), suggested()]).toEqual(["", []]);
        expect(document.activeElement).toBe(input());
        expect(query('.site-tab[data-tab="actions"]').getAttribute("href")).toBe("?tab=actions");
    });

    it("leaves the address behind for what is saved", async () => {
        await load_page({ url: "/?source=dandi&tab=figure" });
        expect(suggested()).toEqual(["dandi/conspectus-data", SOURCE]);
        options()[1].click();
        await settle();
        expect([window.location.search, saved(), notice()]).toEqual(["?tab=figure", SOURCE, ""]);
    });

    it("says nothing of an address that names what is saved, and so of one that names nothing at all", async () => {
        await load_page({ url: `/?source=${SOURCE}&tab=figure` });
        expect([notice(), suggested()]).toEqual(["", []]);
        await load_page({ url: "/?source=a/b/c&tab=figure" });
        expect([notice(), suggested()]).toEqual(['"a/b/c" is not the name of a GitHub repository.', [SOURCE]]);
    });

    it("says nothing about one once another was named", async () => {
        serve("slow/one/refs/heads/viewer/manifest.json", () => new Response("", { status: 404 }));
        await load_page({ url: FIGURE });
        const release = hold(/slow\/one/);
        await save("slow/one");
        expect(status()).toBe("Loading…");
        await save("quick/one");
        release();
        await settle();
        expect(status()).toMatch(/^Records of 5/);
    });

    it.each(["github_pat_11ABC", " ghp_abc ", "gho_abc/records"])(
        "takes no token for a repository, and repeats it nowhere: %s",
        async (text) => {
            await load_page({ url: FIGURE });
            fetch_mock.mockClear();
            await enter("source", text);
            await pause();
            expect([saved(), input().value, fetched_urls()]).toEqual([SOURCE, SOURCE, []]);
            expect(status()).toBe("That is a token, not the name of a GitHub repository.");
            expect(document.documentElement.outerHTML + window.location.href).not.toContain(text.trim());
        }
    );

    it("does not take another case of its name for another repository", async () => {
        serve(USER, answer(200, OCTOCAT));
        const url = "/?source=OCTOCAT&tab=figure";
        await load_page({ url, source: "octocat/conspectus-data", kept: { [TOKEN_KEY]: "ghp_good" } });
        expect([notice(), suggested()]).toEqual(["", []]);
        expect(query('.site-tab[data-tab="actions"]').getAttribute("href")).toBe("?tab=actions");
    });

    it("follows what another tab saved, or a page before this one", async () => {
        await load_page({ url: FIGURE });
        const actions = () => query('.site-tab[data-tab="actions"]').getAttribute("href");
        const storage_event = (key: string) => window.dispatchEvent(new StorageEvent("storage", { key }));
        localStorage.setItem(SOURCE_KEY, "dandi/records");
        storage_event("something else");
        expect(input().value).toBe(SOURCE);
        storage_event(SOURCE_KEY);
        await settle();
        expect([input().value, actions()]).toEqual(["dandi/records", "?tab=actions"]);
        expect(status()).toMatch(/^Records of 5/);
        expect(by_id<HTMLAnchorElement>("data_link").href).toBe("https://github.com/dandi/records");
        localStorage.removeItem(SOURCE_KEY);
        window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
        expect([input().value, status()]).toEqual(["", ""]);
    });

    it("has the address remember it where the browser does not", async () => {
        const refuse = () => {
            throw new DOMException("blocked", "SecurityError");
        };
        await load_page({ url: FIGURE, source: null });
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
        await save("dandi/records");
        expect(status()).toMatch(/^Records of 5 .+ This browser does not remember it, but the address does\.$/);
        expect(window.location.search).toBe("?tab=figure&source=dandi%2Frecords");
        expect(query('.site-tab[data-tab="actions"]').getAttribute("href")).toBe("?source=dandi%2Frecords&tab=actions");
        serve(USER, answer(200, OCTOCAT));
        serve("no/records/refs/heads/viewer/manifest.json", () => new Response("", { status: 404 }));
        await save("no/records");
        expect(status()).toBe(
            "no/records has no records for this page. This browser does not remember it, but the address does."
        );
        await enter_token("ghp_good");
        expect(token_status()).toBe("Username: octocat, but this browser does not keep the token.");
    });

    it("lists the hosts that are yet to be supported, each with where to ask for it", async () => {
        await load_page({ url: FIGURE });
        const items = Array.from(by_id("other_hosts").children);
        expect(items.map((item) => item.firstChild!.textContent)).toEqual([
            "GitLab",
            "Codeberg",
            "Bitbucket",
            "Another host",
        ]);
        const links = items.map((item) => item.querySelector("a")!);
        expect(new Set(links.map((link) => link.textContent))).toEqual(new Set(["Request feature"]));
        expect(links[0].getAttribute("aria-label")).toBe("Request feature: Support for GitLab");
        const address = new URL(links[0].href);
        expect(address.origin + address.pathname).toBe("https://github.com/con/spectus/issues/new");
        // GitHub shows nothing at all to somebody who may not set what else could be named, such as labels
        expect(Object.fromEntries(address.searchParams)).toEqual({
            title: "Support for GitLab",
            body: "Please add access to GitLab on the con/figure tab, as there is for GitHub.",
        });
    });
});

describe("the suggested data repositories", () => {
    const LIST = "https://api.github.com/users/octocat/repos?sort=pushed&per_page=100";
    const TOKEN = { [TOKEN_KEY]: "ghp_good" };
    const records_in = (...repositories: string[]) => {
        serve("/refs/heads/viewer/manifest.json", () => new Response("", { status: 404 }));
        for (const each of repositories) serve(`${each}/refs/heads/viewer/manifest.json`, JSON.stringify(MANIFEST));
    };
    const press = (key: string) => {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        input().dispatchEvent(event);
        return event.defaultPrevented;
    };
    const type = (text: string) => {
        input().value = text;
        input().dispatchEvent(new Event("input", { bubbles: true }));
    };
    const picked = () => options().map((option) => option.getAttribute("aria-selected") === "true");

    beforeEach(() => {
        serve(USER, answer(200, OCTOCAT));
        const names = ["hello-world", "Spectus-Records", "spectus", "my-spectus-data"].map((name) => ({ name }));
        serve(LIST, answer(200, [...names, null, { name: 7 }, { name: "spectus data" }]));
    });

    it("are those of whoever the token belongs to that do hold records", async () => {
        records_in("octocat/my-spectus-data", "octocat/Spectus-Records");
        await load_page({ url: FIGURE, source: null, kept: TOKEN });
        expect(suggested()).toEqual(["octocat/Spectus-Records", "octocat/my-spectus-data"]);
        expect(options()[0].textContent).toMatch(/^octocat\/Spectus-Records 5 repositories, last scanned .+ ago$/);
        expect(input().placeholder).toBe("octocat/Spectus-Records");
        // Nothing is asked about those that are called something else
        expect(fetched_urls().filter((url) => /hello-world/.test(url))).toEqual([]);
        await enter_token("");
        expect([suggested(), input().placeholder]).toEqual([[], "owner/repository"]);
    });

    it.each([
        ["an error", answer(403, { message: "rate limited" })],
        ["something else", answer(200, { message: "hello" })],
        [
            "nothing",
            () => {
                throw new TypeError("Failed to fetch");
            },
        ],
    ])("have the usual one among them where GitHub answers %s", async (_, respond) => {
        serve(LIST, respond);
        records_in("octocat/conspectus-data");
        await load_page({ url: FIGURE, source: null, kept: TOKEN });
        expect(suggested()).toEqual(["octocat/conspectus-data"]);
    });

    it("are found by what is typed as well, without a token", async () => {
        records_in("dandi/conspectus-data", "dandi/records");
        await load_page({ url: FIGURE, source: null });
        expect(suggested()).toEqual([]);
        expect(by_id("source_suggestions").hidden).toBe(true);
        for (const text of ["da", "dandi"]) type(text);
        await pause();
        expect(options().map((option) => option.id)).toEqual(["source_suggestions_0"]);
        expect(options()[0].textContent).toContain("dandi/conspectus-data");
        expect(fetched_urls().some((url) => url.includes("/da/"))).toBe(false);
        type("https://github.com/dandi/records");
        await pause();
        expect(options().map((option) => option.textContent!.split(" ")[0])).toEqual(["dandi/records"]);
        type("nobody");
        await pause();
        expect([options(), saved()]).toEqual([[], null]);
    });

    it("are picked with the keys", async () => {
        records_in("octocat/my-spectus-data", "octocat/Spectus-Records");
        await load_page({ url: FIGURE, source: null, kept: TOKEN });
        input().focus();
        expect([input().getAttribute("aria-expanded"), picked()]).toEqual(["true", [false, false]]);
        press("ArrowDown");
        expect(input().getAttribute("aria-activedescendant")).toBe("source_suggestions_0");
        press("ArrowDown");
        press("ArrowDown");
        expect(picked()).toEqual([true, false]);
        press("ArrowUp");
        expect(picked()).toEqual([false, true]);
        press("Escape");
        expect([options(), input().getAttribute("aria-expanded")]).toEqual([[], "false"]);
        expect(input().hasAttribute("aria-activedescendant")).toBe(false);
        press("ArrowUp");
        expect(picked()).toEqual([false, true]);
        expect(press("Enter")).toBe(true);
        await settle();
        expect([saved(), input().value, options()]).toEqual(["octocat/my-spectus-data", "octocat/my-spectus-data", []]);
        // The one that is there is no suggestion, until something else is
        expect(suggested()).toEqual(["octocat/Spectus-Records"]);
        type("my");
        expect(options()).toHaveLength(1);
        // Enter is that of the field where none is picked
        expect(press("Enter")).toBe(false);
        expect(options()).toEqual([]);
        // Not to ask about what was typed during the next test
        await pause();
    });

    it("are picked with the mouse, which does not take the focus away first", async () => {
        records_in("octocat/Spectus-Records");
        await load_page({ url: FIGURE, source: null, kept: TOKEN });
        input().focus();
        options()[0].dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
        expect(picked()).toEqual([true]);
        const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
        options()[0].dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        options()[0].click();
        await settle();
        expect([saved(), document.activeElement]).toEqual(["octocat/Spectus-Records", input()]);
        input().blur();
        expect(by_id("source_suggestions").hidden).toBe(true);
    });
});

describe("the token for GitHub", () => {
    beforeEach(() => serve(USER, answer(200, OCTOCAT)));

    it("is kept as it is entered, and suggests the usual repository of whoever it belongs to", async () => {
        serve("/refs/heads/viewer/manifest.json", JSON.stringify(MANIFEST));
        await load_page({ url: FIGURE, source: null });
        expect([token().value, token_status(), fetched_urls()]).toEqual(["", "", []]);
        enter("token", "  ghp_good\n");
        expect([saved_token(), token_status()]).toEqual(["ghp_good", "Checking…"]);
        await pause();
        expect(token_status()).toBe("Username: octocat");
        const [, asked] = fetch_mock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
        expect(asked.headers.Authorization).toBe("Bearer ghp_good");
        expect([input().value, input().placeholder]).toEqual(["", "octocat/conspectus-data"]);
        expect(suggested()).toEqual(["octocat/conspectus-data"]);
        options()[0].click();
        await settle();
        expect([saved(), suggested()]).toEqual(["octocat/conspectus-data", []]);
        // It goes to GitHub's API alone
        for (const [url, sent] of fetch_mock.mock.calls as unknown as Array<[string, unknown]>) {
            expect(JSON.stringify(sent ?? {}).includes("ghp_good")).toBe(url.startsWith("https://api.github.com/"));
        }
    });

    it("is there on later visits, and is forgotten once the field is emptied", async () => {
        await load_page({ url: FIGURE, kept: { [TOKEN_KEY]: "ghp_good" } });
        expect([token().value, token_status()]).toEqual(["ghp_good", "Username: octocat"]);
        const looks_good = () => by_id("token_status").classList.contains("is-good");
        expect(looks_good()).toBe(true);
        await enter_token("");
        expect([saved_token(), token_status(), suggested()]).toEqual([null, "", []]);
        expect(looks_good()).toBe(false);
    });

    it("is used nowhere but on con/figure so far", async () => {
        await load_page({ source: null, kept: { [TOKEN_KEY]: "ghp_good" } });
        expect(fetched_urls()).toEqual([]);
    });

    it("is hidden until it is asked for", async () => {
        await load_page({ url: FIGURE, kept: { [TOKEN_KEY]: "ghp_good" } });
        const button = by_id("token_reveal_btn");
        const shown = () => [token().type, button.getAttribute("aria-label"), button.classList.contains("is-shown")];
        expect(shown()).toEqual(["password", "Show token", false]);
        button.click();
        expect(shown()).toEqual(["text", "Hide token", true]);
        button.click();
        expect(shown()).toEqual(["password", "Show token", false]);
    });

    it.each([
        ["GitHub does not accept this token. It may have expired.", answer(401, { message: "Bad credentials" })],
        ["GitHub did not say whose token this is (503).", answer(503, {})],
        ["GitHub did not say whose token this is (200).", () => new Response("<html>")],
        ["GitHub did not say whose token this is (200).", answer(200, null)],
        ["GitHub did not say whose token this is (200).", answer(200, { login: "<img>" })],
        [
            "GitHub could not be reached to check this token.",
            () => {
                throw new TypeError("Failed to fetch");
            },
        ],
    ])("says so if it does not work, and stays to be corrected: %s", async (message, respond) => {
        serve(USER, respond);
        await load_page({ url: FIGURE, source: null, kept: { [TOKEN_KEY]: "ghp_bad" } });
        expect([token_status(), by_id("token_status").classList.contains("is-problem")]).toEqual([message, true]);
        expect([token().value, saved_token(), suggested()]).toEqual(["ghp_bad", "ghp_bad", []]);
        serve(USER, answer(200, OCTOCAT));
        await enter_token("ghp_good");
        expect(by_id("token_status").classList.contains("is-problem")).toBe(false);
    });

    it("is neither kept nor sent if it cannot be one", async () => {
        await load_page({ url: FIGURE, source: null, kept: { [TOKEN_KEY]: "a b" } });
        expect([token().value, token_status()]).toEqual(["", ""]);
        await enter_token("my password");
        expect([token_status(), saved_token(), fetched_urls()]).toEqual(["This is not a token.", null, []]);
    });

    it("is only asked about once it is typed in full, and only the last one counts", async () => {
        await load_page({ url: FIGURE, source: null });
        for (const text of ["g", "gh", "ghp_first"]) enter("token", text);
        const release = hold(/user$/);
        await pause();
        expect(fetched_urls()).toEqual([USER]);
        serve(USER, answer(401, {}));
        await enter_token("ghp_second");
        release();
        await settle();
        expect(token_status()).toMatch(/^GitHub does not accept this token/);
        expect(suggested()).toEqual([]);
    });

    it("follows what another tab, or a page before this one, did with it", async () => {
        const storage_event = (key: string | null) => window.dispatchEvent(new StorageEvent("storage", { key }));
        await load_page({ url: FIGURE, source: null, kept: { [TOKEN_KEY]: "ghp_good" } });
        localStorage.setItem(TOKEN_KEY, "ghp_other");
        storage_event("something else");
        expect(token().value).toBe("ghp_good");
        fetch_mock.mockClear();
        storage_event(TOKEN_KEY);
        expect(token().value).toBe("ghp_other");
        // It may be being typed there
        await settle();
        expect(fetched_urls()).toEqual([]);
        localStorage.clear();
        window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
        expect([token().value, token_status(), suggested()]).toEqual(["", "", []]);
        localStorage.setItem(TOKEN_KEY, "ghp_good");
        storage_event(null);
        await pause();
        expect(token_status()).toBe("Username: octocat");
    });
});
