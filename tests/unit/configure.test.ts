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
const notice = () => by_id("source_notice").textContent;
const offers = () => Array.from(by_id("source_offers").querySelectorAll("button"));
const offered = () => offers().map((button) => button.textContent);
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
        expect(offered()).toEqual([]);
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

    it("tells what the address names from what is saved, and offers to save it", async () => {
        await load_page({ url: "/?source=dandi&tab=figure" });
        expect([input().value, saved()]).toEqual([SOURCE, SOURCE]);
        expect(notice()).toBe("This address is for dandi/conspectus-data.");
        expect(offered()).toEqual(["Use dandi/conspectus-data", `Keep ${SOURCE}`]);
        expect(query('.site-tab[data-tab="actions"]').getAttribute("href")).toBe("?source=dandi&tab=actions");
        offers()[0].click();
        await settle();
        expect([window.location.search, saved()]).toEqual(["?tab=figure", "dandi/conspectus-data"]);
        expect([notice(), offered()]).toEqual(["", []]);
        expect(document.activeElement).toBe(input());
        expect(query('.site-tab[data-tab="actions"]').getAttribute("href")).toBe("?tab=actions");
    });

    it("leaves the address behind for what is saved", async () => {
        await load_page({ url: "/?source=dandi&tab=figure" });
        expect(offered()).toEqual(["Use dandi/conspectus-data", `Keep ${SOURCE}`]);
        offers()[1].click();
        await settle();
        expect([window.location.search, saved(), notice()]).toEqual(["?tab=figure", SOURCE, ""]);
    });

    it("says nothing of an address that names what is saved, and so of one that names nothing at all", async () => {
        await load_page({ url: `/?source=${SOURCE}&tab=figure` });
        expect([notice(), offered()]).toEqual(["", []]);
        await load_page({ url: "/?source=a/b/c&tab=figure" });
        expect([notice(), offered()]).toEqual(['"a/b/c" is not the name of a GitHub repository.', [`Keep ${SOURCE}`]]);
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
        const [, options] = fetch_mock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
        expect(options.headers.Authorization).toBe("Bearer ghp_good");
        expect([input().value, input().placeholder]).toEqual(["", "octocat/conspectus-data"]);
        expect(offered()).toEqual(["Use octocat/conspectus-data"]);
        offers()[0].click();
        await settle();
        expect([saved(), offered()]).toEqual(["octocat/conspectus-data", []]);
        // It goes to GitHub's API alone
        for (const [url, sent] of fetch_mock.mock.calls as unknown as Array<[string, unknown]>) {
            expect(JSON.stringify(sent ?? {}).includes("ghp_good")).toBe(url === USER);
        }
    });

    it("is there on later visits, and is forgotten once the field is emptied", async () => {
        await load_page({ url: FIGURE, kept: { [TOKEN_KEY]: "ghp_good" } });
        expect([token().value, token_status()]).toEqual(["ghp_good", "Username: octocat"]);
        const looks_good = () => by_id("token_status").classList.contains("is-good");
        expect(looks_good()).toBe(true);
        await enter_token("");
        expect([saved_token(), token_status(), offered()]).toEqual([null, "", []]);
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
        expect([token().value, saved_token(), offered()]).toEqual(["ghp_bad", "ghp_bad", []]);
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
        expect(offered()).toEqual([]);
    });

    it("follows what another tab, or a page before this one, did with it", async () => {
        const storage_event = (key: string | null) => window.dispatchEvent(new StorageEvent("storage", { key }));
        await load_page({ url: FIGURE, source: null, kept: { [TOKEN_KEY]: "ghp_good" } });
        localStorage.setItem(TOKEN_KEY, "ghp_other");
        storage_event("something else");
        expect(token().value).toBe("ghp_good");
        storage_event(TOKEN_KEY);
        expect(token().value).toBe("ghp_other");
        localStorage.clear();
        window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
        expect([token().value, token_status(), offered()]).toEqual(["", "", []]);
        localStorage.setItem(TOKEN_KEY, "ghp_good");
        storage_event(null);
        await pause();
        expect(token_status()).toBe("Username: octocat");
    });
});
