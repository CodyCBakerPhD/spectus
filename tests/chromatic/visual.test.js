import { expect, test, takeSnapshot } from "@chromatic-com/playwright";
import {
    expectModeBarClearOfTitles,
    expectNoHorizontalOverflow,
    expectPlotsRendered,
    fixClock,
    mockVersion,
    SAMPLE_PAGE,
    setupDataMocks,
    waitForPlotsToRender,
} from "../fixtures/page-mocks.js";

/**
 * Viewports every snapshot is taken at, as a matrix of the two device classes against the two orientations, plus the
 * desktop width the suite started at (the Desktop Chrome default this config runs under).
 *
 * These are per-test rather than per-project because Chromatic keys an archive by the test's title alone: run as
 * Playwright projects, each viewport writes over the last one's manifest and only the project that runs last reaches
 * Chromatic at all.  Naming the viewport in the test title keeps them apart.
 */
const VIEWPORTS = [
    { name: "desktop", width: 1280, height: 720 },
    { name: "tablet-portrait", width: 768, height: 1024 },
    { name: "tablet-landscape", width: 1024, height: 768 },
    { name: "mobile-portrait", width: 390, height: 844 },
    { name: "mobile-landscape", width: 844, height: 390 },
];

test.describe("Spectus Workflow Runs Page", () => {
    // The Chromatic fixture calls takeSnapshot automatically after the test body unless disableAutoSnapshot is set.
    // Since we call takeSnapshot explicitly ourselves, disabling the automatic one prevents two identical captures per
    // test (which would show up as redundant snapshots in Chromatic's UI).
    test.use({ disableAutoSnapshot: true });

    for (const viewport of VIEWPORTS) {
        for (const theme of ["dark", "light"]) {
            test(`${theme} theme — ${viewport.name}`, async ({ page }, testInfo) => {
                await page.setViewportSize({ width: viewport.width, height: viewport.height });
                await page.addInitScript((theme) => {
                    localStorage.setItem("theme", theme);
                }, theme);
                await page.goto(SAMPLE_PAGE);
                await waitForPlotsToRender(page);
                await mockVersion(page);
                await expectPlotsRendered(page);
                await expectNoHorizontalOverflow(page);
                await expectModeBarClearOfTitles(page);
                await takeSnapshot(page, testInfo.title, testInfo);
            });
        }
    }

    for (const theme of ["dark", "light"]) {
        for (const viewport of [VIEWPORTS[0], VIEWPORTS[3]]) {
            test(`con/figure, ${theme} theme — ${viewport.name}`, async ({ page }, testInfo) => {
                await page.setViewportSize({ width: viewport.width, height: viewport.height });
                await page.addInitScript((theme) => {
                    localStorage.setItem("theme", theme);
                }, theme);
                await setupDataMocks(page);
                await fixClock(page);
                const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
                await page.route("https://api.github.com/**", (route) =>
                    route.fulfill({
                        headers: cors,
                        json: /\/user$/.test(route.request().url()) ? { login: "octocat" } : [],
                    })
                );
                await page.goto("/?tab=figure");
                await expect(page.locator("#source")).toBeVisible();
                await mockVersion(page);
                await expectNoHorizontalOverflow(page);
                await takeSnapshot(page, "con/figure", testInfo);
                await page.locator("#token").fill("made_up");
                await expect(page.locator("#token_status")).toHaveText("Username: octocat");
                await expectNoHorizontalOverflow(page);
                await expect(page.locator("#source")).toHaveAttribute("placeholder", "octocat/conspectus-data");
                await page.locator("#source").click();
                await page.keyboard.press("ArrowDown");
                await expect(page.getByRole("option")).toHaveCount(1);
                await takeSnapshot(page, "con/figure with a token and a suggestion", testInfo);
            });
        }
    }
});
