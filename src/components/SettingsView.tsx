import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Network,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  ShieldCheck,
  Shuffle,
  UserCheck,
  Zap,
} from "lucide-react";
import type { ConflictStrategy, LocalNodeStatus, PeerInfo } from "../types";
import { formatBytes, formatOsLabel, generateRandomShareCode } from "../utils/format";

interface SettingsViewProps {
  status: LocalNodeStatus | null;
  peers: PeerInfo[];
  onSaveShareCode: (code: string) => Promise<void>;
  onUpdateIdentity: (username: string, deviceName: string) => Promise<void>;
  onUpdateSettings: (params: {
    downloadDir?: string;
    syncToSharedFolder?: boolean;
    autoSyncEnabled?: boolean;
    autoSyncIntervalSecs?: number;
    conflictStrategy?: ConflictStrategy;
  }) => Promise<void>;
  onTogglePeerAutoSync: (peerId: string, enabled: boolean) => Promise<void>;
  onChangeSharedFolder: () => Promise<void>;
  onToggleSharingEnabled: (enabled: boolean) => Promise<void>;
  onRescanCatalog: () => Promise<void>;
  onChangeDownloadDir: () => Promise<void>;
  onOpenPath: (path: string) => Promise<void>;
}

const INTERVAL_OPTIONS = [
  { value: 5, label: "每 5 秒" },
  { value: 15, label: "每 15 秒（推荐）" },
  { value: 30, label: "每 30 秒" },
  { value: 60, label: "每 1 分钟" },
  { value: 180, label: "每 3 分钟" },
  { value: 300, label: "每 5 分钟" },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  status,
  peers,
  onSaveShareCode,
  onUpdateIdentity,
  onUpdateSettings,
  onTogglePeerAutoSync,
  onChangeSharedFolder,
  onToggleSharingEnabled,
  onRescanCatalog,
  onChangeDownloadDir,
  onOpenPath,
}) => {
  const [draftCode, setDraftCode] = useState(status?.share_code ?? "");
  const [showCode, setShowCode] = useState(true);
  const [copiedCode, setCopiedCode] = useState(false);
  const [savingCode, setSavingCode] = useState(false);

  const [username, setUsername] = useState(status?.username ?? "");
  const [deviceName, setDeviceName] = useState(status?.device_name ?? "");
  const [savingId, setSavingId] = useState(false);
  const [rescanning, setRescanning] = useState(false);

  useEffect(() => {
    if (status) {
      setDraftCode(status.share_code);
      setUsername(status.username);
      setDeviceName(status.device_name);
    }
  }, [status?.share_code, status?.username, status?.device_name]);

  const codeDirty = (status?.share_code ?? "") !== draftCode.trim();
  const idDirty =
    status &&
    (username.trim() !== status.username || deviceName.trim() !== status.device_name);

  const handleApplyShareCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCode(true);
    try {
      await onSaveShareCode(draftCode.trim());
    } finally {
      setSavingCode(false);
    }
  };

  const handleRandomShareCode = async () => {
    const next = generateRandomShareCode();
    setDraftCode(next);
    setShowCode(true);
    setSavingCode(true);
    try {
      await onSaveShareCode(next);
    } finally {
      setSavingCode(false);
    }
  };

  const handleCopyShareCode = async () => {
    if (!draftCode.trim()) return;
    try {
      await navigator.clipboard.writeText(draftCode.trim());
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleSaveIdentity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !deviceName.trim()) return;
    setSavingId(true);
    try {
      await onUpdateIdentity(username.trim(), deviceName.trim());
    } finally {
      setSavingId(false);
    }
  };

  const handleRestoreIdentity = () => {
    if (!status) return;
    setUsername(status.detected_username);
    setDeviceName(status.detected_device_name);
  };

  const handleRescan = async () => {
    setRescanning(true);
    try {
      await onRescanCatalog();
    } finally {
      setTimeout(() => setRescanning(false), 400);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-6 bg-slate-50/70">
      <div className="max-w-3xl mx-auto space-y-5">
        <div className="pb-1">
          <h1 className="text-[18px] font-semibold text-slate-900">系统设置</h1>
          <p className="text-[12.5px] text-slate-500 mt-0.5">
            统一管理共享文件夹、共享码、自动同步开关与本机身份。
          </p>
        </div>

        {/* 1. Unified Single Shared Folder & Sync Destination */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                <FolderOpen className="w-4.5 h-4.5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-[14.5px] font-semibold text-slate-900">共享文件夹</h2>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-emerald-50 text-emerald-700">
                    <ShieldCheck className="w-3 h-3" />
                    对外只读
                  </span>
                </div>
                <p className="text-[12px] text-slate-500">
                  放进此文件夹的文件会共享给同共享码设备；从其他电脑同步下来的文件默认也保存在此文件夹内。
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[12px] text-slate-500">
                {status?.shared_folder_enabled ? "对外共享中" : "已暂停共享"}
              </span>
              <button
                type="button"
                onClick={() => onToggleSharingEnabled(!(status?.shared_folder_enabled ?? true))}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  status?.shared_folder_enabled ? "bg-emerald-500" : "bg-slate-300"
                }`}
              >
                <span
                  className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition-transform ${
                    status?.shared_folder_enabled ? "translate-x-5.5" : "translate-x-1"
                  }`}
                />
              </button>
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span
                    className="font-mono text-[13px] text-slate-800 break-all"
                    title={status?.shared_folder_path}
                  >
                    {status?.shared_folder_path || "加载中..."}
                  </span>
                  {status && !status.shared_folder_exists && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] bg-amber-50 text-amber-700 shrink-0">
                      <AlertTriangle className="w-3 h-3" />
                      目录不存在
                    </span>
                  )}
                </div>
                <div className="text-[11.5px] text-slate-400 mt-1">
                  当前对外共享 {status?.total_shared_files ?? 0} 个文件 ·{" "}
                  {formatBytes(status?.total_shared_bytes ?? 0)}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleRescan}
                  title="重新扫描文件夹"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${rescanning ? "animate-spin text-indigo-600" : ""}`}
                  />
                  扫描
                </button>
                <button
                  type="button"
                  onClick={() =>
                    status?.shared_folder_path && onOpenPath(status.shared_folder_path)
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  打开
                </button>
                <button
                  type="button"
                  onClick={onChangeSharedFolder}
                  className="px-3 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                >
                  更改文件夹
                </button>
              </div>
            </div>

            {/* Local Sync Destination (defaults to inside the Shared Folder) */}
            <div className="pt-2.5 border-t border-slate-200/70 flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <div className="text-slate-500 min-w-0">
                {status?.sync_to_shared_folder ? (
                  <span>
                    本地同步位置：<strong className="text-slate-700">默认在共享文件夹内</strong>
                    （按对方电脑名自动建子目录，不重复回传）
                  </span>
                ) : (
                  <span className="break-all">
                    自定义同步位置：
                    <span className="font-mono text-slate-700">{status?.download_dir}</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!status?.sync_to_shared_folder && (
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ syncToSharedFolder: true })}
                    className="text-indigo-600 hover:text-indigo-700 font-medium cursor-pointer"
                  >
                    恢复默认（共享文件夹内）
                  </button>
                )}
                <button
                  type="button"
                  onClick={onChangeDownloadDir}
                  className="text-slate-500 hover:text-slate-800 underline underline-offset-2 cursor-pointer"
                >
                  另选同步位置
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 2. Share Code */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs p-5 space-y-3.5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <KeyRound className="w-4.5 h-4.5" />
            </div>
            <div>
              <h2 className="text-[14.5px] font-semibold text-slate-900">局域网共享码</h2>
              <p className="text-[12px] text-slate-500">
                同一局域网中输入相同共享码的电脑会自动发现并加密互通。
              </p>
            </div>
          </div>

          <form onSubmit={handleApplyShareCode} className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[220px]">
              <input
                type={showCode ? "text" : "password"}
                value={draftCode}
                onChange={(e) => setDraftCode(e.target.value)}
                placeholder="输入局域网共享码..."
                className="w-full pl-3.5 pr-18 py-2 text-[13.5px] font-mono tracking-wide rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
              />
              <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowCode((v) => !v)}
                  className="p-1 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
                  title={showCode ? "隐藏" : "显示"}
                >
                  {showCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={handleCopyShareCode}
                  className="p-1 rounded text-slate-400 hover:text-indigo-600 cursor-pointer"
                  title="复制共享码"
                >
                  {copiedCode ? (
                    <Check className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={savingCode || !codeDirty}
              className="px-4 py-2 rounded-xl text-[13px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-45 transition-colors cursor-pointer"
            >
              {savingCode ? "应用中..." : "应用共享码"}
            </button>

            <button
              type="button"
              onClick={handleRandomShareCode}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[12.5px] font-medium text-slate-600 border border-slate-200 hover:bg-slate-50 cursor-pointer"
            >
              <Shuffle className="w-3.5 h-3.5" />
              随机生成
            </button>
          </form>
        </section>

        {/* 3. Auto-Sync Settings */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <Zap className="w-4.5 h-4.5" />
            </div>
            <div>
              <h2 className="text-[14.5px] font-semibold text-slate-900">自动同步设置</h2>
              <p className="text-[12px] text-slate-500">
                开启后自动将同组电脑的新增/更新文件单向拉取到本地，并在「局域网」页面底部直接显示文件进度条。
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 p-3.5 rounded-xl bg-slate-50 border border-slate-200/70">
            <div>
              <div className="text-[13.5px] font-semibold text-slate-900">开启自动同步</div>
              <div className="text-[12px] text-slate-500 mt-0.5">
                对端文件变更时即时触发增量拉取，并按间隔定时兜底检查
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                onUpdateSettings({ autoSyncEnabled: !(status?.auto_sync_enabled ?? false) })
              }
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                status?.auto_sync_enabled ? "bg-emerald-500" : "bg-slate-300"
              }`}
            >
              <span
                className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition-transform ${
                  status?.auto_sync_enabled ? "translate-x-5.5" : "translate-x-1"
                }`}
              />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[12px] font-medium text-slate-600 mb-1.5">
                定时轮询检查间隔
              </label>
              <select
                value={status?.auto_sync_interval_secs ?? 15}
                onChange={(e) =>
                  onUpdateSettings({ autoSyncIntervalSecs: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-[13px] font-medium text-slate-800 focus:outline-none focus:border-indigo-500 cursor-pointer"
              >
                {INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-slate-600 mb-1.5">
                同名文件更新冲突处理
              </label>
              <select
                value={status?.conflict_strategy ?? "overwrite"}
                onChange={(e) =>
                  onUpdateSettings({ conflictStrategy: e.target.value as ConflictStrategy })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-[13px] font-medium text-slate-800 focus:outline-none focus:border-indigo-500 cursor-pointer"
              >
                <option value="overwrite">覆盖本地旧版本（推荐）</option>
                <option value="keep_both">保留双份历史副本</option>
              </select>
            </div>
          </div>

          {peers.length > 0 && (
            <div className="pt-2 border-t border-slate-100 space-y-2">
              <div className="text-[12px] font-medium text-slate-600">
                在线电脑独立自动同步开关
              </div>
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200/80 overflow-hidden">
                {peers.map((peer) => (
                  <div
                    key={peer.node_id}
                    className="px-3.5 py-2.5 flex items-center justify-between text-[12.5px] bg-white"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-slate-800">{peer.device_name}</span>
                      <span className="text-slate-400 ml-1.5">
                        @{peer.username} · {peer.ip}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onTogglePeerAutoSync(peer.node_id, !peer.auto_sync_enabled)}
                      className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer ${
                        peer.auto_sync_enabled
                          ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                          : "bg-slate-100 text-slate-500 hover:bg-slate-200"
                      }`}
                    >
                      {peer.auto_sync_enabled ? "已开启" : "已关闭"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* 4. Local Identity */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center">
                <UserCheck className="w-4.5 h-4.5" />
              </div>
              <div>
                <h2 className="text-[14.5px] font-semibold text-slate-900">
                  本机身份（自动读取 · 可修改）
                </h2>
                <p className="text-[12px] text-slate-500">
                  局域网中其他电脑看到的名称，默认自动读取当前系统用户名与电脑名。
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleRestoreIdentity}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              恢复系统默认
            </button>
          </div>

          <form onSubmit={handleSaveIdentity} className="space-y-3.5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-[12px] font-medium text-slate-600 mb-1">电脑名</label>
                <input
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] rounded-xl border border-slate-200 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                />
                <div className="text-[11px] text-slate-400 mt-1">
                  系统检测：{status?.detected_device_name ?? "-"}
                </div>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-slate-600 mb-1">用户名</label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] rounded-xl border border-slate-200 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                />
                <div className="text-[11px] text-slate-400 mt-1">
                  系统检测：{status?.detected_username ?? "-"}
                </div>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingId || !idDirty || !username.trim() || !deviceName.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-[12.5px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-45 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {savingId ? "保存中..." : "保存身份"}
              </button>
            </div>
          </form>
        </section>

        {/* 5. Compact Network Diagnostics */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-slate-800">
              <Network className="w-4 h-4 text-slate-500" />
              <span>网络与加密状态</span>
            </div>
            <span className="inline-flex items-center gap-1 text-[11.5px] text-emerald-700 font-medium">
              <Shield className="w-3.5 h-3.5" />
              HMAC + ChaCha20-Poly1305
            </span>
          </div>

          <div className="text-[12px] text-slate-500 font-mono flex flex-wrap gap-x-5 gap-y-1">
            <span>系统: {formatOsLabel(status?.os ?? "")}</span>
            <span>UDP: :{status?.udp_port ?? "-"}</span>
            <span>TCP: :{status?.tcp_port ?? "-"}</span>
            <span>
              IP:{" "}
              {status?.interfaces && status.interfaces.length > 0
                ? status.interfaces.map((i) => `${i.ip} (${i.name})`).join(" / ")
                : "无活动局域网网卡"}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};
