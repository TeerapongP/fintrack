"use client";

import { useState } from "react";
import { LoadError } from "@/components/ui/load-error";
import { isChunkLoadError } from "@/lib/chunk-error";

export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [reloading, setReloading] = useState(false);
  const retry = () => {
    if (isChunkLoadError(error)) {
      setReloading(true);
      window.location.reload();
      return;
    }
    reset();
  };
  return (
    <div className="grid min-h-dvh place-items-center px-4">
      <LoadError title="โหลดหน้านี้ไม่สำเร็จ" message="เกิดข้อผิดพลาดขณะแสดงหน้านี้ ข้อมูลของคุณยังไม่ถูกเปลี่ยนแปลง" hint="ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่" onRetry={retry} retrying={reloading} />
    </div>
  );
}
