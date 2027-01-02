// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../../sign-in/worker.js";

const limit = vi.fn(async (_: { key: string }) => ({ success: true }));
const ENV: Env = {
    LIMITER: { limit },
    CLIENT_ID: "Iv1.abc",
    CLIENT_SECRET: "the-secret",
    PAGE_ORIGINS: "https://con.github.io http://localhost:5173",
};
const PAGE = "https://con.github.io/spectus/";
const WORKER = "https://sign-in.example";
const github = vi.fn<(address: string, options: RequestInit) => Promise<Response>>();

beforeEach(() => {
    github.mockReset();
    limit.mockClear();
    vi.stubGlobal("fetch", github);
});
afterEach(() => vi.unstubAllGlobals());

const ask = (path: string, options: RequestInit = {}) => worker.fetch(new Request(WORKER + path, options), ENV);
const post = (path: string, body: unknown, origin = "https://con.github.io") =>
    ask(path, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
    });
const says = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const TRADE = { code: "abc123", code_verifier: "v".repeat(43), redirect_uri: PAGE };

describe("/authorize", () => {
    const query = (fields: Record<string, string>) =>
        `/authorize?${new URLSearchParams({ redirect_uri: PAGE, state: "s-1", code_challenge: "c_2", ...fields })}`;

    it("leads on to GitHub, with the client ID that the page does not know", async () => {
        const response = await ask(query({}));
        expect(response.status).toBe(302);
        const address = new URL(response.headers.get("Location")!);
        expect(address.origin + address.pathname).toBe("https://github.com/login/oauth/authorize");
        expect(Object.fromEntries(address.searchParams)).toEqual({
            client_id: "Iv1.abc",
            redirect_uri: PAGE,
            state: "s-1",
            code_challenge: "c_2",
            code_challenge_method: "S256",
        });
    });

    it.each<Record<string, string>>([
        { redirect_uri: "https://evil.example/" },
        { redirect_uri: "https://con.github.io.evil.example/" },
        { redirect_uri: "not an address" },
        { state: "" },
        { code_challenge: "a b" },
    ])("leads nowhere for %j", async (fields) => {
        expect((await ask(query(fields))).status).toBe(400);
    });
});

describe("/token", () => {
    it("trades a code for a token, and keeps the refresh token to itself", async () => {
        github.mockImplementation(
            says(200, { access_token: "ghu_1", expires_in: 28800, refresh_token: "ghr_1", token_type: "bearer" })
        );
        const response = await post("/token", TRADE);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ access_token: "ghu_1", expires_in: 28800 });
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://con.github.io");
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        const [address, options] = github.mock.calls[0];
        expect(address).toBe("https://github.com/login/oauth/access_token");
        expect(JSON.parse(options.body as string)).toEqual({
            client_id: "Iv1.abc",
            client_secret: "the-secret",
            ...TRADE,
        });
    });

    it("says that a token does not expire, if so", async () => {
        github.mockImplementation(says(200, { access_token: "ghu_1" }));
        expect(await (await post("/token", TRADE)).json()).toEqual({ access_token: "ghu_1", expires_in: null });
    });

    it.each([
        [400, "bad_verification_code", says(200, { error: "bad_verification_code", error_description: "…" })],
        [502, "unavailable", async () => new Response("<html>", { status: 503 })],
        [
            502,
            "unavailable",
            async () => {
                throw new TypeError("connection lost, the-secret");
            },
        ],
    ])("passes a refusal on as %i %s, and never the secret", async (status, error, respond) => {
        github.mockImplementation(respond);
        const response = await post("/token", TRADE);
        const text = await response.text();
        expect([response.status, JSON.parse(text)]).toEqual([status, { error }]);
        expect(text + JSON.stringify([...response.headers])).not.toContain("the-secret");
        // Or the page could not read why
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://con.github.io");
    });

    it.each([
        {},
        { ...TRADE, code: "a b" },
        { ...TRADE, code: "a".repeat(600) },
        { ...TRADE, code_verifier: "" },
        { ...TRADE, redirect_uri: "https://evil.example/" },
        { ...TRADE, code: 7 },
        [],
        "{",
        "null",
        JSON.stringify({ code: "a".repeat(5000) }),
    ])("does not bother GitHub with %j", async (body) => {
        expect((await post("/token", body)).status).toBe(400);
        expect(github).not.toHaveBeenCalled();
    });
});

describe("/revoke", () => {
    it("has GitHub forget a token", async () => {
        github.mockImplementation(async () => new Response(null, { status: 204 }));
        expect((await post("/revoke", { access_token: "ghu_1" })).status).toBe(204);
        const [address, options] = github.mock.calls[0];
        expect([options.method, address]).toEqual(["DELETE", "https://api.github.com/applications/Iv1.abc/token"]);
        expect((options.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa("Iv1.abc:the-secret")}`);
        expect(JSON.parse(options.body as string)).toEqual({ access_token: "ghu_1" });
    });

    it.each([
        [204, 422],
        [204, 404],
        [502, 500],
    ])("answers %i where GitHub does %i", async (status, from_github) => {
        github.mockImplementation(says(from_github, {}));
        expect((await post("/revoke", { access_token: "ghu_1" })).status).toBe(status);
    });

    it("does not bother GitHub without a token", async () => {
        expect((await post("/revoke", {})).status).toBe(400);
        expect(github).not.toHaveBeenCalled();
    });
});

describe("everything else", () => {
    it("is allowed to the page alone", async () => {
        for (const origin of ["https://evil.example", "null", ""]) {
            const response = await post("/token", TRADE, origin);
            expect(response.status).toBe(403);
            expect(response.headers.has("Access-Control-Allow-Origin")).toBe(false);
        }
        expect(github).not.toHaveBeenCalled();
    });

    it("has to wait for whoever asks too often, by where they are", async () => {
        limit.mockResolvedValueOnce({ success: false });
        const headers = { Origin: "https://con.github.io", "CF-Connecting-IP": "203.0.113.7" };
        const response = await ask("/token", { method: "POST", headers, body: JSON.stringify(TRADE) });
        expect([response.status, await response.json()]).toEqual([429, { error: "too_many_requests" }]);
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://con.github.io");
        expect(limit).toHaveBeenCalledExactlyOnceWith({ key: "203.0.113.7" });
        expect(github).not.toHaveBeenCalled();
    });

    it("answers what the browser asks ahead", async () => {
        const response = await ask("/token", { method: "OPTIONS", headers: { Origin: "http://localhost:5173" } });
        expect(response.status).toBe(204);
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
        expect(response.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type");
    });

    it("is turned down", async () => {
        expect((await ask("/")).status).toBe(404);
        expect((await ask("/token", { headers: { Origin: "https://con.github.io" } })).status).toBe(405);
        expect((await ask("/authorize", { method: "POST" })).status).toBe(404);
    });
});
