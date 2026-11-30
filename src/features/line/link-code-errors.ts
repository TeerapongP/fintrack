export function linkCodeRequestError(status: number): string {
  if (status === 401) return "หมดเวลาเข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่แล้วลองอีกครั้ง";
  return "สร้างรหัสไม่สำเร็จ";
}
