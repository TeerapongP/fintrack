import { beforeEach, vi } from "vitest";

const raw = process.env.FAKE_NOW;
const fakeNow = raw ? new Date(raw) : null;
if (raw && (fakeNow === null || Number.isNaN(fakeNow.getTime()))) throw new Error(`FAKE_NOW is not a date: ${raw}`);

if (fakeNow) {
  const pin = () => void vi.setSystemTime(fakeNow);
  const installFake = vi.useFakeTimers.bind(vi);
  const installReal = vi.useRealTimers.bind(vi);
  vi.useFakeTimers = (config) => {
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
