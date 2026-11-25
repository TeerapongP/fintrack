import { beforeEach, vi } from "vitest";

/**
 * Setup file of `vitest.clock.config.ts` only. It pins `Date` to FAKE_NOW (an ISO instant with offset) so the suite
 * can be run as if today were another date. Tests that switch to fake or real timers reset `Date`, so both are wrapped
 * to put the pinned instant back, and it is re-applied before every test.
 */
const raw = process.env.FAKE_NOW;
const fakeNow = raw ? new Date(raw) : null;
if (raw && (fakeNow === null || Number.isNaN(fakeNow.getTime()))) throw new Error(`FAKE_NOW is not a date: ${raw}`);

if (fakeNow) {
  const pin = () => void vi.setSystemTime(fakeNow);
  const installFake = vi.useFakeTimers.bind(vi);
  const installReal = vi.useRealTimers.bind(vi);
  vi.useFakeTimers = (config) => {
    // A `toFake` list without "Date" leaves the real Date running, which would unpin the suite; the pin needs it faked.
    const toFake = config?.toFake;
    const result = installFake(toFake && !toFake.includes("Date") ? { ...config, toFake: [...toFake, "Date"] } : config);
    if (config?.now === undefined) pin();
    return result;
  };
  vi.useRealTimers = () => {
    const result = installReal();
    pin();
    return result;
  };
  pin();
  beforeEach(pin);
}
