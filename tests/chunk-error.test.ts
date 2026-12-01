import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isChunkLoadError } from "@/lib/chunk-error";

describe("isChunkLoadError", () => {
  it("should detect a ChunkLoadError by name", () => {
    expect(isChunkLoadError({ name: "ChunkLoadError", message: "x" })).toBe(true);
  });

  it("should detect a webpack chunk failure by message", () => {
    expect(isChunkLoadError(new Error("Loading chunk 36084 failed."))).toBe(true);
  });

  it("should detect a failed dynamic import by message", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: http://x/a.js"))).toBe(true);
  });

  it("should not flag a generic error", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
  });

  it("should not flag a missing error or message", () => {
    expect(isChunkLoadError(undefined)).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError({ name: "Error" })).toBe(false);
  });
});

describe("route error boundary wiring", () => {
  const source = readFileSync(join(__dirname, "..", "src/app/error.tsx"), "utf8");

  it("should reload the page for chunk failures and call reset for other errors", () => {
    expect(source).toContain("isChunkLoadError(error)");
    expect(source).toContain("window.location.reload()");
    expect(source).toContain("reset();");
    expect(source).toContain("retrying={reloading}");
  });
});
