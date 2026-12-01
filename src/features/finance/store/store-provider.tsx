"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import { FullScreenLoader } from "@/components/ui/fullscreen-loader";
import { LoadError } from "@/components/ui/load-error";
import type { CloudBoot } from "../data/boot";
import { createCloudStore, createLocalStore } from "./create-stores";
import { StoreContext } from "./store";

const subscribeNever = () => () => {};

function CloudLoadError({ message }: { message: string }) {
  const router = useRouter();
  const [retrying, startRetry] = useTransition();
  return (
    <div className="grid min-h-dvh place-items-center px-4">
      <LoadError
        title="ซิงก์ข้อมูลไม่สำเร็จ โหลดข้อมูลจากบัญชีไม่ได้"
        message={message}
        hint="ระบบยังไม่แตะข้อมูลในบัญชีของคุณ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่"
        retrying={retrying}
        onRetry={() => startRetry(() => router.refresh())}
      />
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

function LocalStoreGate({ children }: { children: ReactNode }) {
  const isClient = useSyncExternalStore(subscribeNever, () => true, () => false);
  return isClient ? <LocalStoreProvider>{children}</LocalStoreProvider> : <FullScreenLoader />;
}

export function StoreProvider({ cloud, today, children }: { cloud: CloudBoot | null; today?: string; children: ReactNode }) {
  if (cloud?.kind === "error") return <CloudLoadError message={cloud.message} />;
  if (cloud) return <CloudStoreProvider boot={cloud} today={today}>{children}</CloudStoreProvider>;
  return <LocalStoreGate>{children}</LocalStoreGate>;
}
