import { randomInt } from "node:crypto";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const LINK_CODE_LENGTH = 8;
export const LINK_CODE_TTL_MS = 10 * 60 * 1000;

export function generateLinkCode(): string {
  let code = "";
  for (let i = 0; i < LINK_CODE_LENGTH; i += 1) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

/** Extracts CODE from "ผูก CODE" (case-insensitive code). */
export function parseLinkMessage(text: string): string | null {
  const m = text.trim().match(/^ผูก\s+([A-Za-z0-9]{8})$/);
  return m ? m[1].toUpperCase() : null;
}
