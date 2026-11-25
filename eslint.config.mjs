import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const EFFECT_HOOKS = ["useEffect", "useLayoutEffect", "useInsertionEffect"];
const EFFECT_PATTERN = "^use(Effect|LayoutEffect|InsertionEffect)$";
const EFFECT_MESSAGE = "Project rule: do not use useEffect, useLayoutEffect or useInsertionEffect, however they are imported or aliased.";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "no-restricted-imports": ["error", { paths: [
        { name: "react", importNames: EFFECT_HOOKS, message: EFFECT_MESSAGE },
      ] }],
      "no-restricted-syntax": ["error",
        { selector: `Identifier[name=/${EFFECT_PATTERN}/]`, message: EFFECT_MESSAGE },
        { selector: `Literal[value=/${EFFECT_PATTERN}/]`, message: EFFECT_MESSAGE },
      ],
    },
  },
  // This file spells the banned hook names out as data, so the syntax ban cannot apply to it. Everything else keeps it.
  { files: ["eslint.config.mjs"], rules: { "no-restricted-syntax": "off" } },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
