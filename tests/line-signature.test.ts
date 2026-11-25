import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyLineSignature } from "@/features/line/signature";

const secret = "s3cret";
const body = '{"events":[{"type":"message"}]}';
const sign = (b: string, s = secret) => createHmac("sha256", s).update(b).digest("base64");

describe("verifyLineSignature", () => {
  it("should accept a valid signature", () => {
    expect(verifyLineSignature(body, sign(body), secret)).toBe(true);
  });
  it("should reject a tampered body", () => {
    expect(verifyLineSignature(body + " ", sign(body), secret)).toBe(false);
  });
  it("should reject a wrong secret, missing or malformed signature", () => {
    expect(verifyLineSignature(body, sign(body, "other"), secret)).toBe(false);
    expect(verifyLineSignature(body, null, secret)).toBe(false);
    expect(verifyLineSignature(body, "not-base64!!", secret)).toBe(false);
  });
});
