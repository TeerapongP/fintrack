import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, formatMonthSlash, parseDMY, parseMonthSlash } from "@/features/finance/domain/dates";

describe("formatDate", () => {
  it("should format a date-only ISO string as dd/MM/yyyy", () => {
    expect(formatDate("2026-11-04")).toBe("04/11/2026");
  });

  it("should ignore the time part of a datetime ISO string without shifting the day", () => {
    expect(formatDate("2026-12-31T23:59")).toBe("31/12/2026");
    expect(formatDate("2026-01-01T00:00:00+07:00")).toBe("01/01/2026");
  });
});

describe("formatDateTime", () => {
  it("should format as dd/MM/yyyy HH:mm", () => {
    expect(formatDateTime("2026-11-24T09:05")).toBe("24/11/2026 09:05");
    expect(formatDateTime("2026-11-24T09:05:33.000Z")).toBe("24/11/2026 09:05");
  });
});

describe("parseDMY", () => {
  it("should accept 1-2 digit day and month and pad them", () => {
    expect(parseDMY("4/1/2026")).toBe("2026-01-04");
    expect(parseDMY("24/11/2026")).toBe("2026-11-24");
  });

  it("should accept month ends including 31 in long months and 30 in short months", () => {
    expect(parseDMY("31/01/2026")).toBe("2026-01-31");
    expect(parseDMY("30/04/2026")).toBe("2026-04-30");
    expect(parseDMY("28/02/2026")).toBe("2026-02-28");
  });

  it("should accept 29/02 only in leap years", () => {
    expect(parseDMY("29/02/2028")).toBe("2028-02-29");
    expect(parseDMY("29/02/2000")).toBe("2000-02-29");
    expect(parseDMY("29/02/2026")).toBeNull();
    expect(parseDMY("29/02/1900")).toBeNull();
  });

  it("should reject days beyond the month end", () => {
    expect(parseDMY("31/02/2026")).toBeNull();
    expect(parseDMY("31/04/2026")).toBeNull();
    expect(parseDMY("32/01/2026")).toBeNull();
  });

  it("should reject zero and out of range parts", () => {
    expect(parseDMY("00/00/2026")).toBeNull();
    expect(parseDMY("00/01/2026")).toBeNull();
    expect(parseDMY("01/00/2026")).toBeNull();
    expect(parseDMY("01/13/2026")).toBeNull();
  });

  it("should reject wrong separators, year length and junk", () => {
    expect(parseDMY("01-01-2026")).toBeNull();
    expect(parseDMY("01.01.2026")).toBeNull();
    expect(parseDMY("1/1/26")).toBeNull();
    expect(parseDMY("1/1/20266")).toBeNull();
    expect(parseDMY("2026-01-01")).toBeNull();
    expect(parseDMY("")).toBeNull();
    expect(parseDMY("a/b/cccc")).toBeNull();
  });

  it("should round trip with formatDate", () => {
    for (const iso of ["2026-01-01", "2028-02-29", "2026-12-31", "2026-11-24"]) {
      expect(parseDMY(formatDate(iso))).toBe(iso);
    }
  });
});

describe("month slash", () => {
  it("should format YYYY-MM as MM/yyyy", () => {
    expect(formatMonthSlash("2026-01")).toBe("01/2026");
    expect(formatMonthSlash("2026-12")).toBe("12/2026");
  });

  it("should parse MM/yyyy with 1-2 digit month", () => {
    expect(parseMonthSlash("1/2026")).toBe("2026-01");
    expect(parseMonthSlash("11/2026")).toBe("2026-11");
  });

  it("should reject invalid months, years and separators", () => {
    expect(parseMonthSlash("00/2026")).toBeNull();
    expect(parseMonthSlash("13/2026")).toBeNull();
    expect(parseMonthSlash("11-2026")).toBeNull();
    expect(parseMonthSlash("11/26")).toBeNull();
    expect(parseMonthSlash("")).toBeNull();
  });

  it("should round trip", () => {
    for (const m of ["2026-01", "2026-09", "2026-12"]) expect(parseMonthSlash(formatMonthSlash(m))).toBe(m);
  });
});
