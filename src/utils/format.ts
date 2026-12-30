import type { SyncJobStatus, SyncTrigger } from "../types";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "0 B/s";
  return `${formatBytes(bps)}/s`;
}

export function formatEta(secs: number | null): string {
  if (secs === null || !Number.isFinite(secs) || secs < 0) return "计算中...";
  if (secs === 0) return "即将完成";
  if (secs < 60) return `约 ${secs} 秒`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  if (m < 60) return `约 ${m} 分 ${s} 秒`;
  const h = Math.floor(m / 60);
  return `约 ${h} 小时 ${m % 60} 分`;
}

export function formatDurationMs(startMs: number, endMs: number | null): string {
  if (!endMs) return "-";
  const diffSec = Math.max(0, Math.round((endMs - startMs) / 1000));
  if (diffSec < 1) return "< 1 秒";
  if (diffSec < 60) return `${diffSec} 秒`;
  const m = Math.floor(diffSec / 60);
  const s = diffSec % 60;
  return `${m} 分 ${s} 秒`;
}

export function formatDateTime(ms: number | null): string {
  if (!ms) return "-";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatRelativeTime(ms: number | null): string {
  if (!ms) return "从未同步";
  const diff = Math.max(0, Date.now() - ms);
  if (diff < 15_000) return "刚刚";
  if (diff < 60_000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return formatDateTime(ms);
}

export function formatOsLabel(os: string): string {
  switch (os.toLowerCase()) {
    case "macos":
      return "macOS";
    case "windows":
      return "Windows";
    case "linux":
      return "Linux";
    default:
      return os;
  }
}

export function formatTriggerLabel(trigger: SyncTrigger): string {
  switch (trigger) {
    case "manual_file":
      return "单文件下载";
    case "manual_selection":
      return "手动点选同步";
    case "manual_folder":
      return "目录点击同步";
    case "manual_peer":
      return "整机一键同步";
    case "auto_sync":
      return "自动同步";
  }
}

export function formatStatusLabel(status: SyncJobStatus): string {
  switch (status) {
    case "scanning":
      return "正在扫描清单";
    case "syncing":
      return "正在同步";
    case "completed":
      return "同步完成";
    case "completed_with_errors":
      return "部分完成";
    case "cancelled":
      return "已取消";
    case "failed":
      return "同步失败";
  }
}

export function generateRandomShareCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const part = (len: number) =>
    Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return `LAN-${part(4)}-${part(4)}`;
}

export function calcJobProgressPercent(transferred: number, total: number, status: SyncJobStatus): number {
  if (status === "completed") return 100;
  if (total <= 0) return status === "syncing" ? 100 : 0;
  return Math.min(100, Math.round((transferred / total) * 100));
}
