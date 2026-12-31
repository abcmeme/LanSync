import React from "react";
import { CheckCircle2, FolderOpen, Loader2, X } from "lucide-react";
import type { SyncJobSnapshot } from "../types";
import { calcJobProgressPercent, formatBytes, formatEta, formatSpeed } from "../utils/format";

interface BottomSyncBarProps {
  activeJob: SyncJobSnapshot | null;
  activeJobCount: number;
  lastCompletedJob: SyncJobSnapshot | null;
  autoSyncEnabled: boolean;
  intervalSecs: number;
  downloadDir: string;
  onCancelJob: (jobId: string) => Promise<void>;
  onOpenPath: (path: string) => Promise<void>;
}

export const BottomSyncBar: React.FC<BottomSyncBarProps> = ({
  activeJob,
  activeJobCount,
  lastCompletedJob,
  autoSyncEnabled,
  intervalSecs,
  downloadDir,
  onCancelJob,
  onOpenPath,
}) => {
  if (activeJob) {
    const pct = calcJobProgressPercent(
      activeJob.transferred_bytes,
      activeJob.total_bytes,
      activeJob.status
    );
    return (
      <div className="shrink-0 bg-slate-50 border-t border-slate-200 px-5 py-3">
        <div className="flex items-center justify-between gap-4 text-[12px]">
          <div className="flex items-center gap-2 min-w-0">
            <Loader2 className="w-3.5 h-3.5 text-indigo-600 animate-spin shrink-0" />
            <span className="font-medium text-slate-800 truncate">
              {activeJob.trigger === "auto_sync" ? "自动同步中" : "正在同步"} [
              {activeJob.peer_device_name}] ·{" "}
              {activeJob.current_file || "正在扫描文件清单..."}
            </span>
            {activeJobCount > 1 && (
              <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10.5px] shrink-0">
                共 {activeJobCount} 台同步中
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 shrink-0 font-mono text-[11.5px] text-slate-600">
            <span>
              {activeJob.completed_files + activeJob.skipped_files}/{activeJob.total_files} 文件
            </span>
            <span>
              {formatBytes(activeJob.transferred_bytes)} / {formatBytes(activeJob.total_bytes)}
            </span>
            <span className="font-semibold text-indigo-700">
              {formatSpeed(activeJob.speed_bps)}
            </span>
            <span className="text-slate-400">{formatEta(activeJob.eta_secs)}</span>
            <span className="font-semibold text-slate-900">{pct}%</span>
            <button
              type="button"
              onClick={() => onCancelJob(activeJob.job_id)}
              title="取消同步"
              className="p-1 rounded hover:bg-rose-50 text-slate-400 hover:text-rose-600 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <div className="mt-2 h-2 w-full bg-slate-200 rounded-full overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-indigo-600 to-sky-500 rounded-full transition-all duration-150"
            style={{ width: `${Math.max(3, pct)}%` }}
          />
        </div>
      </div>
    );
  }

  if (autoSyncEnabled) {
    const doneFiles = lastCompletedJob?.completed_files ?? 0;
    const skippedFiles = lastCompletedJob?.skipped_files ?? 0;
    return (
      <div className="shrink-0 bg-slate-50/90 border-t border-slate-200 px-5 py-2.5">
        <div className="flex items-center justify-between gap-4 text-[12px]">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className="font-medium text-slate-700 truncate">
              自动同步已开启（每 {intervalSecs} 秒检查 / 变更即时同步）
              {lastCompletedJob ? (
                <span className="text-slate-500 font-normal">
                  {" "}
                  · 最近同步 {doneFiles} 个，已最新 {skippedFiles} 个
                </span>
              ) : (
                <span className="text-slate-500 font-normal"> · 当前已全部最新</span>
              )}
            </span>
          </div>
          {downloadDir && (
            <button
              type="button"
              onClick={() => onOpenPath(lastCompletedJob?.target_dir || downloadDir)}
              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-indigo-600 hover:text-indigo-700 shrink-0 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              打开本地目录
            </button>
          )}
        </div>
        <div className="mt-1.5 h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
          <div className="h-full w-full bg-emerald-500 rounded-full" />
        </div>
      </div>
    );
  }

  return null;
};
