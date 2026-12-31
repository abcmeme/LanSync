import React from "react";
import {
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  Folder,
  Laptop,
  Monitor,
  Terminal,
} from "lucide-react";
import type { ItemSyncVisual } from "../types";
import { getOwnerTagStyle } from "../utils/tags";

export const PeerOsIcon: React.FC<{ os: string; className?: string }> = ({
  os,
  className = "w-4 h-4",
}) => {
  const lower = os.toLowerCase();
  if (lower === "macos") return <Laptop className={className} />;
  if (lower === "linux") return <Terminal className={className} />;
  return <Monitor className={className} />;
};

export const OwnerTagBadge: React.FC<{
  source: "local" | "peer";
  ownerId: string;
  ownerName: string;
}> = ({ source, ownerId, ownerName }) => {
  const style = getOwnerTagStyle(source, ownerId);
  return (
    <span
      className={`inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${style.pill}`}
      title={`来自：${ownerName}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${style.dot}`} />
      <span className="truncate max-w-[104px]">{ownerName}</span>
    </span>
  );
};

export const FileItemIcon: React.FC<{
  name: string;
  isDir: boolean;
  large?: boolean;
}> = ({ name, isDir, large = false }) => {
  const cls = large ? "w-11 h-11 shrink-0" : "w-4.5 h-4.5 shrink-0";
  if (isDir) {
    return <Folder className={`${cls} text-amber-500 fill-amber-400/25`} />;
  }
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "bmp"].includes(ext)) {
    return <FileImage className={`${cls} text-pink-500`} />;
  }
  if (["mp4", "mov", "mkv", "avi", "webm"].includes(ext)) {
    return <FileVideo className={`${cls} text-purple-500`} />;
  }
  if (["mp3", "wav", "flac", "aac", "m4a", "ogg"].includes(ext)) {
    return <FileAudio className={`${cls} text-cyan-500`} />;
  }
  if (["zip", "tar", "gz", "7z", "rar", "dmg", "iso"].includes(ext)) {
    return <FileArchive className={`${cls} text-orange-500`} />;
  }
  if (
    [
      "ts",
      "tsx",
      "js",
      "rs",
      "py",
      "go",
      "json",
      "toml",
      "yaml",
      "yml",
      "html",
      "css",
      "sh",
    ].includes(ext)
  ) {
    return <FileCode className={`${cls} text-indigo-500`} />;
  }
  if (["md", "txt", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv"].includes(ext)) {
    return <FileText className={`${cls} text-sky-600`} />;
  }
  return <File className={`${cls} text-slate-400`} />;
};

export const SyncStatusIndicator: React.FC<{
  visual: ItemSyncVisual;
  compact?: boolean;
}> = ({ visual, compact = false }) => {
  if (visual.state === "local") {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] text-indigo-600"
        title="本机共享文件"
      >
        <span className="w-2.5 h-2.5 rounded-full bg-indigo-500/80 shrink-0" />
        {!compact && <span>本机</span>}
      </span>
    );
  }
  if (visual.state === "syncing") {
    return (
      <div
        className={`flex items-center gap-1.5 ${compact ? "w-full justify-center" : "w-24"}`}
        title={`正在同步 ${visual.pct}%`}
      >
        <div className="h-1.5 flex-1 min-w-[44px] bg-slate-200 rounded-full overflow-hidden">
          <div
            className="h-full bg-indigo-600 rounded-full transition-all duration-150"
            style={{ width: `${Math.max(8, visual.pct)}%` }}
          />
        </div>
        <span className="text-[10.5px] font-mono text-indigo-600 shrink-0">{visual.pct}%</span>
      </div>
    );
  }
  if (visual.state === "failed") {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] text-rose-600 font-medium"
        title={visual.error ? `同步失败：${visual.error}（点击或右键重试）` : "同步失败（点击或右键重试）"}
      >
        <span className="w-2.5 h-2.5 rounded-full bg-rose-500 shadow-xs shadow-rose-500/40 shrink-0" />
        {!compact && <span>同步失败</span>}
      </span>
    );
  }
  if (visual.state === "synced") {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] text-emerald-600"
        title="已同步到本地"
      >
        <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shadow-xs shadow-emerald-500/40 shrink-0" />
        {!compact && <span>已同步</span>}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400" title="未同步">
      <span className="w-2.5 h-2.5 rounded-full bg-slate-300 shrink-0" />
      {!compact && <span>未同步</span>}
    </span>
  );
};
