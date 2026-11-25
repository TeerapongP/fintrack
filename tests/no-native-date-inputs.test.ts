import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const SCAN_DIRS = ["src", "e2e", "tests"].map((dir) => join(ROOT, dir));
const SKIP_DIRS = new Set(["node_modules", ".next", "test-results", "playwright-report"]);
const SELF = join(__dirname, "no-native-date-inputs.test.ts");
const TEXT_EXTENSION = /\.(tsx?|jsx?|mjs|cjs|css|scss|html?|mdx?|json)$/;

const NATIVE_TYPE = "(?:date|datetime-local|month|week|time)";
const QUOTE = "[\"'`]";
const FORBIDDEN: { name: string; pattern: RegExp }[] = [
  { name: 'type="date" (JSX attribute)', pattern: new RegExp(`\\btype\\s*=\\s*${QUOTE}${NATIVE_TYPE}${QUOTE}`) },
  { name: 'type={"date"} (JSX expression)', pattern: new RegExp(`\\btype\\s*=\\s*\\{\\s*${QUOTE}${NATIVE_TYPE}${QUOTE}\\s*\\}`) },
  { name: 'type: "date" (props object or createElement)', pattern: new RegExp(`\\btype\\s*:\\s*${QUOTE}${NATIVE_TYPE}${QUOTE}`) },
  { name: 'type = "date" (DOM property)', pattern: new RegExp(`\\.type\\s*=\\s*${QUOTE}${NATIVE_TYPE}${QUOTE}`) },
  { name: 'setAttribute("type", "date")', pattern: new RegExp(`setAttribute\\(\\s*${QUOTE}type${QUOTE}\\s*,\\s*${QUOTE}${NATIVE_TYPE}${QUOTE}`) },
  { name: "[type=date] selector", pattern: new RegExp(`\\[\\s*type\\s*=\\s*${QUOTE}?${NATIVE_TYPE}${QUOTE}?\\s*\\]`) },
  { name: "showPicker", pattern: /showPicker/ },
  { name: "toLocaleDateString", pattern: /toLocaleDateString/ },
  { name: "dateLabel(", pattern: /\bdateLabel\(/ },
];

function textFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : textFiles(path);
    return TEXT_EXTENSION.test(entry.name) && path !== SELF ? [path] : [];
  });
}

describe("no native date pickers or locale date formatting", () => {
  const files = SCAN_DIRS.flatMap(textFiles);

  it("should scan the sources, the e2e specs and the tests", () => {
    for (const dir of ["src", "e2e", "tests"]) {
      expect(files.filter((f) => f.startsWith(join(ROOT, dir))).length, dir).toBeGreaterThan(3);
    }
    expect(files.some((f) => f.endsWith(".tsx"))).toBe(true);
    expect(files.some((f) => f.endsWith(".css"))).toBe(true);
  });

  it.each(FORBIDDEN)("should not use $name anywhere in src, e2e or tests", ({ pattern }) => {
    const offenders = files.filter((file) => pattern.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("should recognise every spelling it is meant to forbid", () => {
    const samples = [
      '<input type="date" />', "<input type='month'/>", '<input type={"date"} />', "<input type={`time`} />",
      'createElement("input", { type: "datetime-local" })', 'el.type = "date"', 'el.setAttribute("type", "week")',
      'page.locator(\'input[type="date"]\')', "input[type=month]",
    ];
    for (const sample of samples) {
      expect(FORBIDDEN.some((f) => f.pattern.test(sample)), sample).toBe(true);
    }
    for (const fine of ['<input type="text" />', 'type="number"', "const kind = 'monthly'"]) {
      expect(FORBIDDEN.some((f) => f.pattern.test(fine)), fine).toBe(false);
    }
  });
});
