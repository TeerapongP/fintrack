import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

/** `pnpm test:clock`: the same suite with `Date` pinned to FAKE_NOW (see tests/setup/fake-clock.ts). */
export default mergeConfig(base, defineConfig({ test: { setupFiles: ["tests/setup/fake-clock.ts"] } }));
