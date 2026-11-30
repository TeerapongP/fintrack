"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import type { CloudBoot } from "../data/boot";
import { createCloudStore, createLocalStore } from "./create-stores";
import { StoreContext } from "./store";

const subscribeNever = () => () => {};

function Loading() {
  return <div className="grid min-h-screen place-items-center px-4 text-sm text-muted">กำลังโหลด…</div>;
}

function CloudLoadError({ message }: { message: string }) {
  const router = useRouter();
  return (
    <div className="grid min-h-screen place-items-center px-4">
      <div role="alert" className="flex max-w-md flex-col items-center gap-3 text-center text-sm">
        <p className="font-medium text-danger-text">ซิงก์ข้อมูลไม่สำเร็จ โหลดข้อมูลจากบัญชีไม่ได้</p>
        <p className="text-muted">{message}</p>
        <p className="text-muted">ระบบยังไม่แตะข้อมูลในบัญชีของคุณ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่</p>
        <button type="button" className="rounded-lg border border-border px-4 py-2 hover:bg-surface-2" onClick={() => router.refresh()}>
          ลองใหม่
        </button>
      </div>
    </div>
  );
}

function CloudStoreProvider({ boot, today, children }: { boot: Extract<CloudBoot, { kind: "ready" }>; today?: string; children: ReactNode }) {
  const [store] = useState(() => createCloudStore(boot, undefined, undefined, today));
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

function LocalStoreProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => createLocalStore());
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

/**
 * Local mode reads localStorage, so it mounts only on the client; the server renders the placeholder. Nothing the server
 * rendered has to match, and those pages may be prerendered at build time, so the client clock supplies today's date.
 */
function LocalStoreGate({ children }: { children: ReactNode }) {
  const isClient = useSyncExternalStore(subscribeNever, () => true, () => false);
  return isClient ? <LocalStoreProvider>{children}</LocalStoreProvider> : <Loading />;
}

/**
 * `cloud` comes from the server layout: null = local mode, `error` = the account could not be read. `today` is the
 * Bangkok date the server rendered the signed-in (per-request) page with; the cloud store uses it for its first render,
 * so the server and the client agree even when they render on either side of Bangkok midnight.
 */
export function StoreProvider({ cloud, today, children }: { cloud: CloudBoot | null; today?: string; children: ReactNode }) {
  if (cloud?.kind === "error") return <CloudLoadError message={cloud.message} />;
  if (cloud) return <CloudStoreProvider boot={cloud} today={today}>{children}</CloudStoreProvider>;
  return <LocalStoreGate>{children}</LocalStoreGate>;
}
