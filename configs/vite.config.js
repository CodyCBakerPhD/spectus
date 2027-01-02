import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));

let gitHash = "unknown";
try {
    gitHash = execSync("git rev-parse --short=8 HEAD").toString().trim();
} catch {
    // Not a git repo or git not available; leave as "unknown"
}

// The repository this is built in, which the page links to
const REPOSITORY = process.env.GITHUB_REPOSITORY ?? "CodyCBakerPhD/spectus";
// Where the worker in `sign-in/` runs, as https://...workers.dev; without it, signing in takes a token
const SIGN_IN_URL = process.env.SPECTUS_SIGN_IN_URL ? new URL(process.env.SPECTUS_SIGN_IN_URL).origin : "";

/** Has GitHub Pages serve the files as they are, rather than leave out those Jekyll would. */
const no_jekyll = {
    name: "spectus-no-jekyll",
    generateBundle() {
        this.emitFile({ type: "asset", fileName: ".nojekyll", source: "" });
    },
};

/**
 * Lets the built page run no script but its own, whatever else should end up in it: the records it shows can be anyone's.
 * The inline script that sets the theme is allowed by its hash.  Not while developing, when Vite adds scripts itself.
 */
const content_security_policy = {
    name: "spectus-content-security-policy",
    apply: "build",
    transformIndexHtml: {
        order: "post",
        handler(html) {
            const hashes = Array.from(
                html.matchAll(/<script>([\s\S]*?)<\/script>/g),
                ([, script]) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`
            );
            const policy = [
                "default-src 'none'",
                `script-src 'self' ${hashes.join(" ")}`,
                // Plotly sets styles on what it draws
                "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
                "font-src https://fonts.gstatic.com",
                // `data:` and `blob:` for downloading a plot as an image
                "img-src 'self' data: blob: https://avatars.githubusercontent.com",
                `connect-src https://raw.githubusercontent.com https://api.github.com ${SIGN_IN_URL}`.trim(),
                "base-uri 'none'",
                "form-action 'none'",
            ].join("; ");
            return [
                {
                    tag: "meta",
                    attrs: { "http-equiv": "Content-Security-Policy", content: policy },
                    injectTo: "head-prepend",
                },
            ];
        },
    },
};

export default defineConfig({
    root: "src",
    publicDir: false,
    base: "./",
    build: {
        outDir: "../dist",
        emptyOutDir: true,
        // Plotly alone is some 4.5 MB minified, and the page has nothing to split off from it
        chunkSizeWarningLimit: 5000,
    },
    plugins: [no_jekyll, content_security_policy],
    define: {
        __APP_VERSION__: JSON.stringify(version),
        __GIT_HASH__: JSON.stringify(gitHash),
        __REPOSITORY__: JSON.stringify(REPOSITORY),
        __SIGN_IN_URL__: JSON.stringify(SIGN_IN_URL),
    },
});
