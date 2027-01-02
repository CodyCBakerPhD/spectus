/**
 * Live smoke-test URL parameters (`?test&...`), the scheme the brain-bbqs HEARTH apps use: a link that puts the
 * deployed page into a known state, for a person to look over and for the Playwright suites to open.
 *
 * This module only parses the query string into a plan.  main.ts substitutes the fake at the one point the real page
 * would have read the network, so what is seen is the real page and not a mockup of it.  `?test` alone changes
 * nothing.  The links are listed in docs/dashboard/README.md.
 */

/** What a `?test&...` URL asks the page to fake. */
export interface TestInjection {
    /** Draw the page from the made-up records of sample-data.ts instead of those of a repository. */
    sample_data: boolean;
}

/** Reads `?test&...` out of a query string; null on an ordinary load. */
export function read_test_injection(search: string): TestInjection | null {
    const params = new URLSearchParams(search);
    if (!params.has("test")) return null;
    return { sample_data: params.has("sample_data") && params.get("sample_data") !== "false" };
}
