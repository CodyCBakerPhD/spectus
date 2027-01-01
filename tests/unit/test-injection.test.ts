import { describe, expect, it } from "vitest";
import { sample_response } from "../../src/sample-data.js";
import { read_test_injection } from "../../src/test-injection.js";

describe("read_test_injection", () => {
    it.each(["", "?sample_data=true", "?period=7"])("reads %j as an ordinary load", (search) => {
        expect(read_test_injection(search)).toBeNull();
    });

    it.each([
        ["?test", false],
        ["?test&sample_data=true", true],
        ["?test&sample_data", true],
        ["?test&sample_data=false", false],
        ["?period=7&test&sample_data=true", true],
    ])("reads %j as sample_data %s", (search, sample_data) => {
        expect(read_test_injection(search)).toEqual({ sample_data });
    });
});

describe("sample_response", () => {
    it("answers for the files it has, and no others", async () => {
        const manifest = await sample_response("./data/manifest.json").json();
        expect(Object.keys(manifest.repositories).every((name) => name.startsWith("sample-"))).toBe(true);
        expect(sample_response("./data/sample-org/schema/202610.jsonl").ok).toBe(true);
        expect(sample_response("./data/con/spectus/202610.jsonl").status).toBe(404);
    });

    it("links nowhere real", async () => {
        const text = await sample_response("./data/sample-lab/pipeline/202610.jsonl").text();
        expect(text).not.toContain("github.com");
        expect(text).toContain("https://github.invalid/sample-lab/pipeline/actions/runs/");
    });
});
