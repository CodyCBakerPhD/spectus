import { describe, expect, it } from "vitest";
import { parse_source, source_url } from "../../src/source.js";

describe("parse_source", () => {
    it.each([
        ["dandi", "dandi/spectus-data"],
        ["dandi/records", "dandi/records"],
        [" dandi/.github ", "dandi/.github"],
        ["https://github.com/dandi/records/", "dandi/records"],
        ["https://github.com/dandi/records.git", "dandi/records"],
        ["https://github.com/dandi", "dandi/spectus-data"],
        ["dandi/", "dandi/spectus-data"],
    ])("takes %j for %s", (text, repository) => {
        expect(parse_source(text)).toBe(repository);
    });

    it.each(["", "a/b/c", "../x", "x/..", "x/.", "a b/c", "x/y?z", "https://evil.invalid/a/b", "x/%2e%2e", "-x/y"])(
        "takes %j for no repository",
        (text) => {
            expect(parse_source(text)).toBeNull();
        }
    );
});

describe("source_url", () => {
    it("is on GitHub, whatever the repository", () => {
        expect(source_url("dandi/spectus-data")).toBe(
            "https://raw.githubusercontent.com/dandi/spectus-data/refs/heads/viewer"
        );
    });
});
