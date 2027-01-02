/**
 * What a page cannot do by itself when somebody signs in with GitHub: trading the code that GitHub sends them back with
 * for a token takes the secret of a GitHub App, and GitHub does not let pages read the answer.
 *
 * It runs as a Cloudflare Worker, keeps nothing, and answers only the origins it is told to.  Both the page's `state` and
 * its PKCE verifier stay with the page, so a code is of no use to anybody else, and neither is this.
 */

export interface Env {
    CLIENT_ID: string;
    CLIENT_SECRET: string;
    /** The origins of the pages that may use this, separated by spaces. */
    PAGE_ORIGINS: string;
    /** Counts the requests of each address, as configured in wrangler.jsonc. */
    LIMITER: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
}

const LONGEST_BODY = 4096;
/** What the page makes up, and what GitHub does: letters, digits, and a few marks, and never very long. */
const OPAQUE = /^[\w.~-]{1,512}$/;

const answer = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
    new Response(body === null ? null : JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
    });

function is_page(address: string, env: Env): boolean {
    try {
        return env.PAGE_ORIGINS.split(/\s+/).includes(new URL(address).origin);
    } catch {
        return false;
    }
}

/** Sends somebody on to GitHub, so that the page need not know the app's client ID. */
function authorize(parameters: URLSearchParams, env: Env): Response {
    const [redirect_uri, state, code_challenge] = ["redirect_uri", "state", "code_challenge"].map(
        (name) => parameters.get(name) ?? ""
    );
    if (!is_page(redirect_uri, env) || !OPAQUE.test(state) || !OPAQUE.test(code_challenge)) {
        return answer(400, { error: "invalid_request" });
    }
    const query = new URLSearchParams({
        client_id: env.CLIENT_ID,
        redirect_uri,
        state,
        code_challenge,
        code_challenge_method: "S256",
    });
    return new Response(null, {
        status: 302,
        headers: { Location: `https://github.com/login/oauth/authorize?${query}`, "Cache-Control": "no-store" },
    });
}

/** Reads a small JSON object of strings such as those above; null if it is anything else. */
async function read_fields(request: Request): Promise<Record<string, string> | null> {
    const text = await request.text();
    if (text.length > LONGEST_BODY) return null;
    try {
        const fields: unknown = JSON.parse(text);
        const is_object = typeof fields === "object" && fields !== null && !Array.isArray(fields);
        if (!is_object || !Object.values(fields).every((value) => typeof value === "string")) return null;
        return fields as Record<string, string>;
    } catch {
        return null;
    }
}

/** Trades a code for a token.  The refresh token, which is good for six months, goes no further than here. */
async function exchange(fields: Record<string, string>, env: Env, headers: Record<string, string>): Promise<Response> {
    const { code = "", code_verifier = "", redirect_uri = "" } = fields;
    if (!OPAQUE.test(code) || !OPAQUE.test(code_verifier) || !is_page(redirect_uri, env)) {
        return answer(400, { error: "invalid_request" }, headers);
    }
    const response = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "con-spectus" },
        body: JSON.stringify({
            client_id: env.CLIENT_ID,
            client_secret: env.CLIENT_SECRET,
            code,
            code_verifier,
            redirect_uri,
        }),
    });
    const granted = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof granted.access_token !== "string") {
        // GitHub answers a refusal with a 200, too
        const error = typeof granted.error === "string" ? granted.error : "unavailable";
        return answer(error === "unavailable" ? 502 : 400, { error }, headers);
    }
    const expires_in = typeof granted.expires_in === "number" ? granted.expires_in : null;
    return answer(200, { access_token: granted.access_token, expires_in }, headers);
}

/** Has GitHub forget a token, for whoever signs out. */
async function revoke(fields: Record<string, string>, env: Env, headers: Record<string, string>): Promise<Response> {
    const { access_token = "" } = fields;
    if (!OPAQUE.test(access_token)) return answer(400, { error: "invalid_request" }, headers);
    const response = await fetch(`https://api.github.com/applications/${env.CLIENT_ID}/token`, {
        method: "DELETE",
        headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Basic ${btoa(`${env.CLIENT_ID}:${env.CLIENT_SECRET}`)}`,
            "Content-Type": "application/json",
            "User-Agent": "con-spectus",
        },
        body: JSON.stringify({ access_token }),
    });
    // One that GitHub does not know any more is as good as forgotten
    const is_gone = response.ok || response.status === 404 || response.status === 422;
    return answer(is_gone ? 204 : 502, is_gone ? null : { error: "unavailable" }, headers);
}

async function respond(request: Request, env: Env): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    if (request.method === "GET" && pathname === "/authorize") return authorize(searchParams, env);

    const action = { "/token": exchange, "/revoke": revoke }[pathname];
    if (!action) return answer(404, { error: "not_found" });
    const origin = request.headers.get("Origin") ?? "";
    if (!is_page(origin, env)) return answer(403, { error: "forbidden" });
    const headers = { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
    if (request.method === "OPTIONS") {
        return answer(204, null, {
            ...headers,
            "Access-Control-Allow-Methods": "POST",
            "Access-Control-Allow-Headers": "Content-Type",
            "Access-Control-Max-Age": "86400",
        });
    }
    if (request.method !== "POST") return answer(405, { error: "method_not_allowed" }, headers);
    // GitHub allows the app 2,000 trades an hour, which one sender could use up for everybody else
    const { success } = await env.LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") ?? "" });
    if (!success) return answer(429, { error: "too_many_requests" }, headers);
    const fields = await read_fields(request);
    if (!fields) return answer(400, { error: "invalid_request" }, headers);
    try {
        return await action(fields, env, headers);
    } catch {
        return answer(502, { error: "unavailable" }, headers);
    }
}

export default { fetch: respond };
