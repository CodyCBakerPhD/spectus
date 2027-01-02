import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    after_each,
    before_each,
    by_id,
    check,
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
    submit,
} from "./page-harness.js";
import { MANIFEST } from "../../src/sample-data.js";

vi.mock("plotly.js-dist-min", () => ({ default: (globalThis as any).__page_harness_plotly__ }));

install_environment();
beforeEach(before_each);
afterEach(after_each);

const FIGURE = "/?tab=figure";
const SESSION_KEY = "spectus.session";
const USER = "https://api.github.com/user";
const OCTOCAT = { id: 583231, login: "octocat" };
const MONALISA = { id: 2, login: "monalisa" };
const as_octocat = (token = "ghp_good") => JSON.stringify({ token, user: OCTOCAT });
const answer = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });

const input = () => by_id<HTMLInputElement>("source");
const status = () => by_id("source_status").textContent;
const notice = () => by_id("source_notice").textContent;
const offers = () => Array.from(by_id("source_offers").querySelectorAll("button"));
const offered = () => offers().map((button) => button.textContent);
const account = () => by_id("account_btn").textContent;
const dialog = () => by_id<HTMLDialogElement>("account_dialog");
const problem = () => by_id("sign_in_problem").textContent;
const saved = () => localStorage.getItem(SOURCE_KEY);

async function save(text: string): Promise<void> {
    input().value = text;
    submit("source_form");
    await settle();
}

async function sign_in(token: string, stay = false): Promise<void> {
    by_id("account_btn").click();
    by_id<HTMLInputElement>("token").value = token;
    check("stay_signed_in", stay);
    submit("sign_in_form");
    await settle();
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
        expect(offered()).toEqual(["Use dandi/conspectus-data"]);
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
        submit("source_form");
        await settle();
        expect([window.location.search, saved(), notice()]).toEqual(["?tab=figure", SOURCE, ""]);
    });

    it("says nothing of an address that names what is saved, and so of one that names nothing at all", async () => {
        await load_page({ url: `/?source=${SOURCE}&tab=figure` });
        expect([notice(), offered()]).toEqual(["", []]);
        await load_page({ url: "/?source=a/b/c&tab=figure" });
        expect([notice(), offered()]).toEqual(['"a/b/c" is not the name of a GitHub repository.', []]);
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
        await sign_in("ghp_good");
        expect([dialog().open, account()]).toEqual([true, "octocat"]);
        expect(by_id("session_note").textContent).toBe(
            "This browser keeps nothing for the page, so only until you leave it."
        );
    });
});

describe("signing in", () => {
    beforeEach(() => serve(USER, answer(200, OCTOCAT)));

    it("suggests the usual repository of whoever did, which one click saves", async () => {
        serve("/refs/heads/viewer/manifest.json", JSON.stringify(MANIFEST));
        await load_page({ url: FIGURE, source: null });
        expect(account()).toBe("Sign in");
        await sign_in("  ghp_good\n");
        const [, options] = fetch_mock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
        expect(options.headers.Authorization).toBe("Bearer ghp_good");
        expect([dialog().open, account()]).toEqual([false, "octocat"]);
        expect(query<HTMLImageElement>("#account_btn img").src).toBe(
            "https://avatars.githubusercontent.com/u/583231?s=40"
        );
        expect(by_id<HTMLAnchorElement>("account_link").href).toBe("https://github.com/octocat");
        expect([input().value, input().placeholder]).toEqual(["", "octocat/conspectus-data"]);
        expect(offered()).toEqual(["Use octocat/conspectus-data"]);
        offers()[0].click();
        await settle();
        expect([saved(), offered()]).toEqual(["octocat/conspectus-data", []]);
        // The token goes to GitHub's API alone
        for (const [url, sent] of fetch_mock.mock.calls as unknown as Array<[string, unknown]>) {
            expect(JSON.stringify(sent ?? {}).includes("ghp_good")).toBe(url === USER);
        }
    });

    it.each([
        ["session", false],
        ["local", true],
    ] as const)("is kept in the %s storage if asked to stay: %s", async (kept, stay) => {
        await load_page();
        await sign_in("ghp_good", stay);
        const holds = () => [sessionStorage.getItem(SESSION_KEY) !== null, localStorage.getItem(SESSION_KEY) !== null];
        expect(holds()).toEqual([kept === "session", kept === "local"]);
        expect(by_id<HTMLInputElement>("token").value).toBe("");

        by_id("account_btn").click();
        expect(by_id("sign_in").hidden).toBe(true);
        by_id("sign_out_btn").click();
        expect([account(), dialog().open, by_id("sign_in").hidden]).toEqual(["Sign in", false, false]);
        expect(holds()).toEqual([false, false]);
    });

    it.each([
        ["GitHub does not accept this token.", answer(401, { message: "Bad credentials" })],
        ["GitHub did not say whose token this is (503).", answer(503, {})],
        ["GitHub did not say whose token this is (200).", () => new Response("<html>")],
        ["GitHub did not say whose token this is (200).", answer(200, { id: 1, login: "<img>" })],
        ["GitHub did not say whose token this is (200).", answer(200, { id: "1", login: "octocat" })],
        [
            "GitHub could not be reached.",
            () => {
                throw new TypeError("Failed to fetch");
            },
        ],
    ])("says so if it does not work: %s", async (message, respond) => {
        serve(USER, respond);
        await load_page();
        await sign_in("ghp_bad");
        expect([problem(), dialog().open, account()]).toEqual([message, true, "Sign in"]);
        expect(by_id<HTMLButtonElement>("sign_in_btn").disabled).toBe(false);
        expect(document.activeElement).toBe(by_id("token"));
        expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
        // And no more once the dialog is opened again
        by_id("account_close_btn").click();
        expect([problem(), by_id<HTMLInputElement>("token").value]).toEqual(["", ""]);
    });

    it("sends nothing that cannot be a token", async () => {
        await load_page({ source: null });
        await sign_in("my password");
        expect([problem(), fetched_urls()]).toEqual(["This is not a token.", []]);
    });

    it("lasts from one visit to the next, under the name the user has now", async () => {
        serve(USER, answer(200, { ...OCTOCAT, login: "monalisa" }));
        await load_page({ url: FIGURE, source: null, kept: { local: { [SESSION_KEY]: as_octocat() } } });
        expect([account(), input().placeholder]).toEqual(["monalisa", "monalisa/conspectus-data"]);
        expect(JSON.parse(localStorage.getItem(SESSION_KEY)!).user.login).toBe("monalisa");
    });

    it("ends once GitHub no longer accepts the token, but not for an outage", async () => {
        serve(USER, answer(503, {}));
        await load_page({ kept: { session: { [SESSION_KEY]: as_octocat() } } });
        expect(account()).toBe("octocat");
        serve(USER, answer(401, {}));
        await load_page({ kept: { session: { [SESSION_KEY]: as_octocat() } } });
        expect([account(), sessionStorage.getItem(SESSION_KEY)]).toEqual(["Sign in", null]);
    });

    it.each(["{", "null", '{"token":"a b","user":{"id":1,"login":"x"}}', '{"token":"ghp_good","user":{"login":"x"}}'])(
        "does not trip over what else may be kept: %s",
        async (text) => {
            await load_page({ source: null, kept: { session: { [SESSION_KEY]: text } } });
            expect([account(), fetched_urls()]).toEqual(["Sign in", []]);
        }
    );

    it("saves the repository that the empty field suggests, if none was saved before", async () => {
        serve("/refs/heads/viewer/manifest.json", JSON.stringify(MANIFEST));
        const kept = { session: { [SESSION_KEY]: as_octocat() } };
        await load_page({ url: FIGURE, source: null, kept });
        await save("");
        expect(saved()).toBe("octocat/conspectus-data");
        await save("");
        expect([saved(), input().placeholder]).toEqual([null, "octocat/conspectus-data"]);
    });

    it("is called off by closing the dialog, whatever GitHub answers after that", async () => {
        for (const respond of [answer(200, OCTOCAT), answer(401, {})]) {
            serve(USER, respond);
            await load_page({ source: null });
            const release = hold(/user$/);
            await sign_in("ghp_wrong", true);
            expect(by_id<HTMLButtonElement>("sign_in_btn").disabled).toBe(true);
            dialog().close();
            by_id("account_btn").click();
            expect([by_id<HTMLButtonElement>("sign_in_btn").disabled, document.activeElement]).toEqual([
                false,
                by_id("token"),
            ]);
            release();
            await settle();
            expect([account(), dialog().open, problem()]).toEqual(["Sign in", true, ""]);
            expect(localStorage.getItem(SESSION_KEY)).toBeNull();
        }
    });

    it("closes on a click beside the dialog, but not on its margin or for a press that began inside", async () => {
        await load_page();
        vi.spyOn(dialog(), "getBoundingClientRect").mockReturnValue(new DOMRect(100, 100, 300, 200));
        const press = (type: string, target: HTMLElement, x: number, y: number) =>
            target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
        by_id("account_btn").click();
        press("mousedown", dialog(), 105, 105);
        press("click", dialog(), 105, 105);
        press("mousedown", by_id("token"), 200, 150);
        press("click", dialog(), 20, 150);
        expect(dialog().open).toBe(true);
        press("mousedown", dialog(), 20, 150);
        press("click", dialog(), 20, 150);
        expect(dialog().open).toBe(false);
    });

    it("leaves no token in the field of a page that is left", async () => {
        await load_page();
        by_id("account_btn").click();
        by_id<HTMLInputElement>("token").value = "ghp_typed";
        window.dispatchEvent(new Event("pagehide"));
        expect(by_id<HTMLInputElement>("token").value).toBe("");
    });

    it("is not done within the page of somebody else", async () => {
        vi.spyOn(window, "top", "get").mockReturnValue({} as Window & typeof globalThis);
        await load_page({ source: null, kept: { local: { [SESSION_KEY]: as_octocat() } } });
        expect(account()).toBe("Sign in");
        await sign_in("ghp_good");
        expect([problem(), fetched_urls()]).toEqual(["Open the page itself to sign in.", []]);
    });
});

describe("several tabs and earlier pages", () => {
    const local = () => localStorage.getItem(SESSION_KEY);
    const session = () => sessionStorage.getItem(SESSION_KEY);
    const storage_event = (key: string | null) => window.dispatchEvent(new StorageEvent("storage", { key }));
    const brought_back = () =>
        window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }) as unknown as Event);

    beforeEach(() => serve(USER, answer(200, OCTOCAT)));

    it("follow who signs in to stay, or out, in another one", async () => {
        await load_page({ kept: { local: { [SESSION_KEY]: as_octocat() } } });
        localStorage.setItem(SESSION_KEY, JSON.stringify({ token: "ghp_other", user: MONALISA }));
        storage_event("something else");
        expect(account()).toBe("octocat");
        storage_event(SESSION_KEY);
        expect(account()).toBe("monalisa");
        localStorage.clear();
        storage_event(null);
        expect(account()).toBe("Sign in");
    });

    it("are signed out as well where they were signed in by themselves", async () => {
        await load_page({ kept: { session: { [SESSION_KEY]: as_octocat() } } });
        const other = new BroadcastChannel("spectus.signed_out");
        const arrives = () => new Promise((resolve) => setTimeout(resolve, 30));
        other.postMessage(MONALISA.id);
        await arrives();
        expect(account()).toBe("octocat");
        other.postMessage(OCTOCAT.id);
        await arrives();
        expect([account(), session()]).toEqual(["Sign in", null]);

        const heard = vi.fn();
        other.addEventListener("message", ({ data }) => heard(data));
        await sign_in("ghp_good");
        by_id("sign_out_btn").click();
        await arrives();
        expect(heard).toHaveBeenCalledExactlyOnceWith(OCTOCAT.id);
        other.close();
    });

    it("are not signed in any more when the browser brings them back after signing out", async () => {
        await load_page({ kept: { local: { [SESSION_KEY]: as_octocat() } } });
        localStorage.removeItem(SESSION_KEY);
        window.dispatchEvent(new Event("pageshow"));
        expect(account()).toBe("octocat");
        brought_back();
        expect(account()).toBe("Sign in");
    });

    it("do not have a renamed user signed in again after signing out", async () => {
        serve(USER, answer(200, { ...OCTOCAT, login: "renamed" }));
        const release = hold(/user$/);
        await load_page({ kept: { local: { [SESSION_KEY]: as_octocat() } }, before_load: () => {} });
        by_id("sign_out_btn").click();
        release();
        await settle();
        expect([account(), local()]).toEqual(["Sign in", null]);
    });

    it("leave the lasting sign-in alone when they are signed in by themselves", async () => {
        const lasting = JSON.stringify({ token: "ghp_lasting", user: MONALISA });
        await load_page({ kept: { session: { [SESSION_KEY]: as_octocat() }, local: { [SESSION_KEY]: lasting } } });
        expect([account(), local()]).toEqual(["octocat", lasting]);

        // Nor does it go when the tab's own is refused, which then takes it over
        serve(USER, answer(401, {}));
        fetch_mock.mockClear();
        let asked = 0;
        serve(USER, () => answer(asked++ ? 200 : 401, asked > 1 ? MONALISA : {})());
        await load_page({ kept: { session: { [SESSION_KEY]: as_octocat() }, local: { [SESSION_KEY]: lasting } } });
        expect([account(), session(), local()]).toEqual(["monalisa", null, lasting]);
    });

    it("show the repository that was saved since, when the browser brings them back", async () => {
        serve("/refs/heads/viewer/manifest.json", JSON.stringify(MANIFEST));
        await load_page({ source: null });
        const actions = query('.page-content[data-tab="actions"]');
        brought_back();
        expect(actions.classList.contains("is-empty")).toBe(true);
        localStorage.setItem(SOURCE_KEY, "dandi/records");
        brought_back();
        await settle();
        expect(actions.classList.contains("is-empty")).toBe(false);
        const asked_of = () => new Set(fetched_urls().map((url) => url.split("/refs/")[0].split(".com/")[1]));
        expect(asked_of()).toEqual(new Set(["dandi/records"]));
        // One that names its own stays with it
        localStorage.setItem(SOURCE_KEY, "other/records");
        brought_back();
        await settle();
        expect(asked_of()).toEqual(new Set(["dandi/records"]));
    });
});

describe("signing in with GitHub", () => {
    const WORKER = "https://sign-in.example";
    const PENDING_KEY = "spectus.sign_in";
    const TOKEN_URL = `${WORKER}/token`;
    const github = () => by_id<HTMLButtonElement>("github_btn");
    const PENDING = { state: "s1", verifier: "v1", kept: "session", return_to: "/?tab=figure" };
    const pending = (fields = {}) => ({ session: { [PENDING_KEY]: JSON.stringify({ ...PENDING, ...fields }) } });
    const sent_to = (url: string) =>
        (fetch_mock.mock.calls as unknown as Array<[string, RequestInit]>)
            .filter(([address]) => address === url)
            .map(([, options]) => JSON.parse(options.body as string));

    beforeEach(() => {
        serve(USER, answer(200, OCTOCAT));
        serve(TOKEN_URL, answer(200, { access_token: "ghu_1", expires_in: 28800 }));
        serve(`${WORKER}/revoke`, () => new Response(null, { status: 204 }));
    });

    it("is not offered where there is no worker for it, and a token is the only way", async () => {
        await load_page();
        by_id("account_btn").click();
        expect([github().hidden, by_id<HTMLDetailsElement>("token_details").open]).toEqual([true, true]);
        expect(document.activeElement).toBe(by_id("token"));
    });

    it("leaves for GitHub with what only this tab can complete", async () => {
        const left_for = vi.fn();
        await load_page({ url: "/?source=dandi&period=90", sign_in_url: WORKER });
        const before = window.location.pathname + window.location.search;
        by_id("account_btn").click();
        expect([github().hidden, by_id<HTMLDetailsElement>("token_details").open]).toEqual([false, false]);
        expect(document.activeElement).toBe(github());
        check("stay_signed_in", true);

        // jsdom goes nowhere, so the address is taken from what it is asked to go to
        const { begin } = await import("../../src/github-sign-in.js");
        left_for(await begin("local"));
        const address = new URL(left_for.mock.calls[0][0]);
        expect(address.origin + address.pathname).toBe(`${WORKER}/authorize`);
        expect(address.searchParams.get("redirect_uri")).toBe(`${window.location.origin}/`);
        const kept = JSON.parse(sessionStorage.getItem(PENDING_KEY)!);
        expect(kept).toMatchObject({ kept: "local", return_to: before });
        expect(address.searchParams.get("state")).toBe(kept.state);
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(kept.verifier));
        expect(address.searchParams.get("code_challenge")).toBe(Buffer.from(digest).toString("base64url"));
        // Neither of which is the verifier, or the same another time
        expect(address.href).not.toContain(kept.verifier);
        expect(await begin("local")).not.toBe(address.href);
    });

    it("signs in whoever comes back, and has the address as it was", async () => {
        await load_page({ url: "/?code=c1&state=s1", source: null, sign_in_url: WORKER, kept: pending() });
        expect(window.location.search).toBe("?tab=figure");
        expect(sent_to(TOKEN_URL)).toEqual([
            { code: "c1", code_verifier: "v1", redirect_uri: `${window.location.origin}/` },
        ]);
        expect([account(), by_id("account_btn").hasAttribute("disabled")]).toEqual(["octocat", false]);
        expect(input().placeholder).toBe("octocat/conspectus-data");
        expect(sessionStorage.getItem(PENDING_KEY)).toBeNull();
        const { token, expires_at } = JSON.parse(sessionStorage.getItem(SESSION_KEY)!);
        expect(token).toBe("ghu_1");
        expect(Math.abs(expires_at - Date.now() - 28800_000)).toBeLessThan(60_000);

        by_id("account_btn").click();
        by_id("sign_out_btn").click();
        await settle();
        expect(sent_to(`${WORKER}/revoke`)).toEqual([{ access_token: "ghu_1" }]);
    });

    it("stays signed in if that was chosen before leaving, until the token expires", async () => {
        await load_page({ url: "/?code=c1&state=s1", sign_in_url: WORKER, kept: pending({ kept: "local" }) });
        const kept = localStorage.getItem(SESSION_KEY)!;
        expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
        await load_page({ sign_in_url: WORKER, kept: { local: { [SESSION_KEY]: kept } } });
        expect(account()).toBe("octocat");
        const expired = JSON.stringify({ ...JSON.parse(kept), expires_at: Date.now() - 1000 });
        await load_page({ sign_in_url: WORKER, kept: { local: { [SESSION_KEY]: expired } } });
        expect(account()).toBe("Sign in");
    });

    it.each([
        ["without having left from here", {}],
        ["with the state of somebody else", pending({ state: "other" })],
        ["with what is kept in disorder", { session: { [PENDING_KEY]: "{" } }],
    ])("ignores a link that has somebody come back %s", async (_, kept) => {
        await load_page({ url: "/?code=c1&state=s1", sign_in_url: WORKER, kept });
        expect(sent_to(TOKEN_URL)).toEqual([]);
        expect([account(), dialog().open]).toEqual(["Sign in", false]);
        expect(window.location.search).not.toMatch(/code|state/);
        // It is of no more use to anybody else
        expect(sessionStorage.getItem(PENDING_KEY)).toBeNull();
    });

    it("leaves whoever did not agree as they were", async () => {
        const url = "/?error=access_denied&state=s1";
        const session = { [PENDING_KEY]: JSON.stringify(PENDING), [SESSION_KEY]: as_octocat() };
        await load_page({ url, sign_in_url: WORKER, kept: { session } });
        expect([account(), dialog().open, window.location.search]).toEqual(["octocat", false, "?tab=figure"]);
        expect(sent_to(TOKEN_URL)).toEqual([]);
    });

    it.each([
        ["refuses the code", "bad_verification_code", answer(400, { error: "bad_verification_code" })],
        ["gives no reason", "no token", answer(200, {})],
        ["cannot be read", "no answer", () => new Response("<html>")],
        [
            "cannot be reached",
            "no answer",
            () => {
                throw new TypeError("Failed to fetch");
            },
        ],
    ])("says so if the worker %s", async (_, reason, respond) => {
        serve(TOKEN_URL, respond);
        await load_page({ url: "/?code=c1&state=s1", sign_in_url: WORKER, kept: pending() });
        expect([account(), dialog().open]).toEqual(["Sign in", true]);
        expect(problem()).toBe(`Signing in with GitHub did not work (${reason}). Please try again.`);
        expect(by_id("problem_link").hidden).toBe(true);
    });

    const revoked = () => sent_to(`${WORKER}/revoke`).map(({ access_token }) => access_token);
    const given = (token: string, user = OCTOCAT, lasts = 60_000) =>
        JSON.stringify({ token, user, expires_at: Date.now() + lasts });

    it("has GitHub forget a token that the page did not get to use", async () => {
        serve(USER, answer(503, {}));
        await load_page({ url: "/?code=c1&state=s1", sign_in_url: WORKER, kept: pending() });
        expect(problem()).toBe("GitHub did not say whose token this is (503).");
        expect(revoked()).toEqual(["ghu_1"]);
    });

    it("says what GitHub has against it, unless the user just did not agree", async () => {
        const url = "/?error=application_suspended&error_description=x&state=s1";
        await load_page({ url, sign_in_url: WORKER, kept: pending() });
        expect([dialog().open, problem()]).toEqual([true, "GitHub did not allow signing in (application_suspended)."]);
    });

    it("offers the way back to a preview if it does not work", async () => {
        serve(TOKEN_URL, answer(400, { error: "bad_verification_code" }));
        const kept = pending({ return_to: "/spectus/pr-preview/pr-7/?tab=figure" });
        await load_page({ url: "/spectus/?code=c1&state=s1", sign_in_url: WORKER, kept });
        const link = by_id<HTMLAnchorElement>("problem_link");
        expect([link.hidden, link.textContent]).toEqual([false, "Back to where you were"]);
        expect(link.href).toBe(`${window.location.origin}/spectus/pr-preview/pr-7/?tab=figure`);
        by_id("account_close_btn").click();
        expect(link.hidden).toBe(true);
    });

    it("goes by the lasting sign-in of another tab if its own does not work", async () => {
        serve(TOKEN_URL, answer(400, { error: "bad_verification_code" }));
        const kept = { ...pending(), local: { [SESSION_KEY]: given("ghu_other") } };
        await load_page({ url: "/?code=c1&state=s1", sign_in_url: WORKER, kept });
        expect([account(), dialog().open]).toEqual(["octocat", false]);
    });

    it("has GitHub forget the tokens of all tabs when signing out in one", async () => {
        const kept = { session: { [SESSION_KEY]: given("ghu_a") }, local: { [SESSION_KEY]: given("ghu_b", MONALISA) } };
        await load_page({ sign_in_url: WORKER, kept });
        by_id("account_btn").click();
        by_id("sign_out_btn").click();
        await settle();
        expect(revoked().sort()).toEqual(["ghu_a", "ghu_b"]);
        expect([account(), dialog().open]).toEqual(["Sign in", false]);

        // And what only another one can reach, by that one
        fetch_mock.mockClear();
        await load_page({ sign_in_url: WORKER, kept: { session: { [SESSION_KEY]: given("ghu_c") } } });
        const other = new BroadcastChannel("spectus.signed_out");
        other.postMessage(OCTOCAT.id);
        await new Promise((resolve) => setTimeout(resolve, 30));
        other.close();
        expect([revoked(), account()]).toEqual([["ghu_c"], "Sign in"]);
    });

    it("says so if GitHub could not be told to forget a token", async () => {
        for (const respond of [answer(502, {}), answer(429, {})]) {
            serve(`${WORKER}/revoke`, respond);
            await load_page({ sign_in_url: WORKER, kept: { session: { [SESSION_KEY]: given("ghu_a") } } });
            by_id("account_btn").click();
            by_id("sign_out_btn").click();
            await settle();
            expect([account(), dialog().open]).toEqual(["Sign in", true]);
            expect(problem()).toMatch(/^You are signed out, but GitHub could not be told/);
            expect(by_id<HTMLAnchorElement>("problem_link").href).toBe(
                "https://github.com/settings/apps/authorizations"
            );
        }
    });

    it("ends when the token expires, also with the page open or the computer asleep", async () => {
        await load_page({ sign_in_url: WORKER, kept: { session: { [SESSION_KEY]: given("ghu_a", OCTOCAT, 200) } } });
        expect(account()).toBe("octocat");
        await new Promise((resolve) => setTimeout(resolve, 1400));
        expect(account()).toBe("Sign in");

        await load_page({ sign_in_url: WORKER, kept: { session: { [SESSION_KEY]: given("ghu_a") } } });
        document.dispatchEvent(new Event("visibilitychange"));
        expect(account()).toBe("octocat");
        vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
        document.dispatchEvent(new Event("visibilitychange"));
        expect(account()).toBe("Sign in");
    });

    it("does not go to GitHub where the browser keeps nothing", async () => {
        await load_page({ sign_in_url: WORKER });
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new DOMException("blocked", "SecurityError");
        });
        by_id("account_btn").click();
        github().click();
        await settle();
        expect(problem()).toBe("This browser keeps nothing for the page, which signing in with GitHub needs.");
        expect(github().disabled).toBe(false);
    });

    it("comes back to the site from a preview, which goes on to where it was left", async () => {
        await load_page({ url: "/spectus/pr-preview/pr-7/?tab=figure", sign_in_url: WORKER });
        const { begin, take_return } = await import("../../src/github-sign-in.js");
        const address = new URL((await begin("session"))!);
        expect(address.searchParams.get("redirect_uri")).toBe(`${window.location.origin}/spectus/`);
        const { state } = JSON.parse(sessionStorage.getItem(PENDING_KEY)!);
        window.history.replaceState({}, "", `/spectus/?code=c1&state=${state}`);
        expect(take_return()).toMatchObject({
            code: "c1",
            go_on_to: `${window.location.origin}/spectus/pr-preview/pr-7/?tab=figure`,
        });
        expect(window.location.pathname + window.location.search).toBe("/spectus/");

        // Never to another site, whatever is kept
        sessionStorage.setItem(PENDING_KEY, JSON.stringify({ ...PENDING, return_to: "//evil.example/x" }));
        window.history.replaceState({}, "", "/spectus/?code=c1&state=s1");
        expect(take_return()).toMatchObject({ go_on_to: null });
    });
});
