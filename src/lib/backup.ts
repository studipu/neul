import type { BackupInfo } from "../types";

export const BACKUP_KIND: Record<BackupInfo["kind"], string> = {
  daily: "자동 백업",
  migration: "업데이트 전 백업",
  manual: "직접 만든 백업",
  before_restore: "되돌리기 직전",
  before_import: "가져오기 직전",
};

export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
