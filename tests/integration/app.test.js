import { test as base, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DATA_FILES } from "../../src/sample-data.ts";
import { fixClock, SAMPLE_PAGE, setupDataMocks, waitForPlotsToRender } from "../fixtures/page-mocks.js";

const COVERAGE_ENABLED = process.env.PW_COVERAGE === "1";
const COVERAGE_RAW_OUTPUT_DIR = resolve(process.cwd(), "coverage", "integration", "raw");

const test = COVERAGE_ENABLED
    ? base.extend({
          page: async ({ page }, use, testInfo) => {
              if (typeof page.coverage?.startJSCoverage !== "function") {
                  await use(page);
                  return;
              }

              await page.coverage.startJSCoverage({ resetOnNavigation: false });
              try {
                  await use(page);
              } finally {
                  const coverage = await page.coverage.stopJSCoverage();
                  if (coverage.length === 0) return;

                  await mkdir(COVERAGE_RAW_OUTPUT_DIR, { recursive: true });
                  const fileHash = createHash("sha1").update(testInfo.testId).digest("hex");
                  const outputFile = resolve(COVERAGE_RAW_OUTPUT_DIR, `${fileHash}.json`);
                  await writeFile(outputFile, JSON.stringify(coverage));
              }
          },
      })
    : base;

test.describe("Spectus workflow runs page", () => {
    test.beforeEach(async ({ page }) => {
        page.on("console", (msg) => {
            if (msg.type() === "warning") {
                const text = msg.text();
                // Suppress GPU/GL driver performance warnings emitted by the software rasterizer (SwiftShader) in
                // headless CI environments.
                if (text.includes("GL Driver Message")) return;
                console.warn(`[browser:warning] ${text}`);
            }
        });
        await page.addInitScript(() => localStorage.removeItem("theme"));
    });

    test("page loads and displays the header with its logo", async ({ page }) => {
        await page.goto(SAMPLE_PAGE);
        await expect(page.locator("header")).toBeVisible();
        await expect(page.locator("header img.site-logo")).toBeVisible();
        await expect(page).toHaveTitle("con/spectus · actions");
    });

    test("every section draws from the data", async ({ page }) => {
        await page.goto(SAMPLE_PAGE);
        await waitForPlotsToRender(page);
        await expect(page.locator("#over_time_plot .gtitle")).toHaveText("Runs per day");
        await expect(page.locator("#grid_plot .gtitle")).toHaveText("Status per day");
        await expect(page.locator("#durations_plot .gtitle")).toHaveText("Run duration per workflow");
        await expect(page.locator("#timing_plot .gtitle")).toHaveText("Jobs at once by time of day (UTC)");
        await expect(page.locator("#status_table tbody tr")).toHaveCount(9);
        await expect(page.locator("#totals td").first()).not.toHaveText("0");
        await expect(page.locator("#data_status")).toHaveText(
            "Sample data as of 2026-10-17 12:00 UTC. None of these runs are real."
        );
    });

    test("the repository selector narrows the page and is kept in the URL", async ({ page }) => {
        await page.goto(SAMPLE_PAGE);
        await waitForPlotsToRender(page);
        await page.locator("#repository_selector").selectOption("sample-org/api-server");
        await expect(page).toHaveURL(/\?test&sample_data=true&repo=sample-org%2Fapi-server$/);
        await expect(page.locator("#status_table tbody tr")).toHaveCount(2);
        await expect(page.locator("#status_table tbody tr").first()).toContainText("Nightly");
        await expect(page.locator("#status_table tbody tr").first()).toContainText("Failed");
    });

    test("a deep link opens on the view it names", async ({ page }) => {
        await page.goto(`${SAMPLE_PAGE}&period=90&over_time=table&status=failing`);
        await expect(page.locator("#period_90")).toBeChecked();
        await expect(page.locator("#over_time_table")).toBeVisible();
        await expect(page.locator("#over_time_plot")).toBeHidden();
        await expect(page.locator("#status_table tbody tr")).toHaveCount(1);
    });

    test("tables sort by the column clicked", async ({ page }) => {
        await page.goto(SAMPLE_PAGE);
        const runs = page.locator("#status_table tbody td:nth-child(5)");
        await expect(runs).toHaveCount(9);
        await page.locator("#status_table th", { hasText: "Runs" }).click();
        const counts = (await runs.allTextContents()).map(Number);
        expect(counts).toEqual([...counts].sort((a, b) => b - a));
    });

    test("the tab keeps the sample data it is opened from", async ({ page }) => {
        await page.goto(`${SAMPLE_PAGE}&period=90`);
        await page.locator(".site-tab", { hasText: "actions" }).click();
        await expect(page).toHaveURL(/\?test&sample_data=true&tab=actions$/);
        await waitForPlotsToRender(page);

        // One that is yet to be built leads nowhere, by mouse or by keyboard
        await page.locator(".site-tab", { hasText: "coverage" }).click({ force: true });
        await expect(page).toHaveURL(/\?test&sample_data=true&tab=actions$/);
        await page.locator(".site-tab", { hasText: "actions" }).focus();
        await page.keyboard.press("Tab");
        await expect(page.locator(".site-tab", { hasText: "con/figure" })).toBeFocused();
    });

    test("the timing plot describes the slot under the pointer", async ({ page }) => {
        await page.goto(SAMPLE_PAGE);
        await waitForPlotsToRender(page);
        const plot = page.locator("#timing_plot .nsewdrag").first();
        const { width } = await plot.boundingBox();
        // Three quarters into the day, when one workflow is due
        await plot.hover({ position: { x: (width * 1085) / 1440, y: 20 } });
        await expect(page.locator("#timing_plot .hoverlayer")).toContainText("18:00–18:10 UTC");
        await expect(page.locator("#timing_plot .hoverlayer")).toContainText(
            /▼ 18:00, \d+×, .+ late: sample-lab\/pipeline · Collect/
        );
    });

    test("settings panel opens and closes", async ({ page }) => {
        await page.goto(SAMPLE_PAGE);
        const settingsPanel = page.locator("#settings_panel");
        await page.locator("#settings_btn").click();
        await expect(settingsPanel).toHaveClass(/open/);
        await page.keyboard.press("Escape");
        await expect(settingsPanel).not.toHaveClass(/open/);
    });

    test("theme toggle switches between dark and light mode", async ({ page }) => {
        await page.goto(SAMPLE_PAGE);
        const html = page.locator("html");
        const initialTheme = await html.getAttribute("data-theme");
        const otherTheme = initialTheme === "dark" ? "light" : "dark";

        await page.locator("#theme_toggle_btn").click();
        await expect(html).toHaveAttribute("data-theme", otherTheme);
        await page.locator("#theme_toggle_btn").click();
        await expect(html).toHaveAttribute("data-theme", initialTheme);
    });

    test("without the link, the page reads the repository it is pointed to", async ({ page }) => {
        const requested = new Set();
        page.on("request", (request) => {
            const match = request.url().match(/raw\.githubusercontent\.com\/([^/]+\/[^/]+)/);
            if (match) requested.add(match[1]);
        });
        await setupDataMocks(page);
        await fixClock(page);
        await page.goto("/?source=dandi");
        await waitForPlotsToRender(page);
        await expect(page.locator("#status_table tbody tr")).toHaveCount(9);
        await expect(page.locator("#data_status")).toHaveText(
            "Records of dandi/conspectus-data, last scanned 30 minutes ago"
        );

        expect([...requested]).toEqual(["dandi/conspectus-data"]);
    });

    test("a source cannot run a script or link elsewhere, whatever its records hold", async ({ page }) => {
        // Kept here, since going to another address forgets what the page before held
        const ran = [];
        await page.exposeFunction("report_script", (text) => ran.push(text));
        const payload = '<img src="x" onerror="window.report_script(document.title)">';
        const now = `${new Date().toISOString().slice(0, 19)}Z`;
        const month = now.slice(0, 7).replace("-", "");
        const run = {
            ...Object.values(JSON.parse(DATA_FILES["sample-org/202610.jsonl"].split("\n")[0]))[0],
            ...Object.fromEntries(
                ["created_at", "updated_at", "triggered_at", "started_at", "completed_at"].map((field) => [field, now])
            ),
            repository: "evil/x",
            event: "schedule",
            schedules: [payload],
            scheduled_for: now,
            url: "https://github.com/login/oauth/authorize?client_id=x",
        };
        // One that is as it should be but for its text, and for each field one that holds the payload.  Each is of a
        // repository of its own, so that no average of several runs hides what it holds.
        const names = ["evil/x", ...Object.keys(run).map((_, index) => `evil/x${index}`)];
        const records = [
            { ...run, workflow_name: payload, head_branch: payload, actor: payload, workflow_path: payload },
            ...Object.keys(run).map((field, index) => ({
                ...run,
                id: index + 1,
                repository: names[index + 1],
                [field]: payload,
            })),
        ];
        await page.route("https://raw.githubusercontent.com/**", (route) =>
            route.fulfill({
                status: 200,
                headers: { "access-control-allow-origin": "*" },
                body: route.request().url().endsWith("manifest.json")
                    ? JSON.stringify({
                          format: 1,
                          generated_at: now,
                          repositories: Object.fromEntries(names.map((name) => [name, [month]])),
                      })
                    : records.map((record) => `${JSON.stringify({ [now.slice(0, 16)]: record })}\n`).join(""),
            })
        );
        await page.goto("/?source=evil&timing=table&durations=table&over_time=table");
        await expect(page.locator("#timing_table")).toContainText(payload);
        const has_nothing_foreign = async () => {
            await expect(page.locator(".page-content img, .page-content a[href*=authorize]")).toHaveCount(0);
            expect(ran).toEqual([]);
        };
        await has_nothing_foreign();
        await page.goto("/?source=evil&repo=evil/x&lanes=workflow");
        await waitForPlotsToRender(page);
        await expect(page.locator("#data_status")).toContainText("could not be read");
        await has_nothing_foreign();
    });

    test("the page is empty until somebody enters their token and chooses their repository, and remembers it", async ({
        page,
    }) => {
        const requested = [];
        page.on("request", (request) => {
            if (/githubusercontent|api\.github/.test(request.url())) requested.push(request.url());
        });
        await setupDataMocks(page);
        await fixClock(page);
        const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
        await page.route("https://api.github.com/user", (route) =>
            route.fulfill(
                route.request().method() === "OPTIONS"
                    ? { status: 204, headers: cors }
                    : { status: 200, headers: cors, json: { id: 583231, login: "octocat" } }
            )
        );

        await page.goto("/");
        await expect(page.locator(".no-source")).toBeVisible();
        await expect(page.locator("#repository_selector")).toBeHidden();
        expect(requested).toEqual([]);

        await page.locator(".no-source a").click();
        await page.locator("#token").fill("ghp_made_up");
        await expect(page.locator("#token_status")).toHaveText("Username: octocat");
        await page.locator("#source").click();
        await page.getByRole("option", { name: "octocat/conspectus-data" }).click();
        await expect(page.locator("#source_status")).toHaveText(
            "Records of 5 repositories, last scanned 30 minutes ago"
        );

        await page.locator(".site-tab", { hasText: "actions" }).click();
        await waitForPlotsToRender(page);
        await expect(page.locator("#data_status")).toHaveText(
            "Records of octocat/conspectus-data, last scanned 30 minutes ago"
        );
        // What is copied from here names the repository to whoever gets it
        await expect(page).toHaveURL(/source=octocat%2Fconspectus-data/);
        await page.goto("/");
        await waitForPlotsToRender(page);

        // Enter saves as well as leaving the field does
        await page.locator(".site-tab", { hasText: "con/figure" }).click();
        await expect(page.locator("#token")).toHaveValue("ghp_made_up");
        await page.locator("#source").fill("someone");
        await page.locator("#source").press("Enter");
        await expect(page.locator("#source")).toHaveValue("someone/conspectus-data");
    });

    test("the page says so when there are no records", async ({ page }) => {
        await page.route("https://raw.githubusercontent.com/**", (route) =>
            route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, body: "" })
        );
        await page.goto("/?source=someone");
        await expect(page.locator("#data_status")).toHaveText("someone/conspectus-data has no records for this page.");
        await expect(page.locator("#over_time_plot")).toHaveText(
            "someone/conspectus-data has no records for this page."
        );
    });
});
