import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  Download,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  HardDriveDownload,
  Laptop,
  LayoutGrid,
  List,
  Loader2,
  Monitor,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Square,
  Terminal,
  User,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  LocalNodeStatus,
  PeerInfo,
  RemoteDirEntry,
  RemoteShareInfo,
  SyncJobSnapshot,
  SyncSelectionItem,
} from "../types";
import {
  calcJobProgressPercent,
  formatBytes,
  formatDateTime,
  formatEta,
  formatOsLabel,
  formatSpeed,
} from "../utils/format";

type ViewMode = "grid" | "list";

interface LanFilesViewProps {
  status: LocalNodeStatus | null;
  peers: PeerInfo[];
  activeJobs: SyncJobSnapshot[];
  lastCompletedJob: SyncJobSnapshot | null;
  onSyncPeer: (peerId: string) => Promise<void>;
  onSyncFolder: (peerId: string, shareId: string, relPath: string) => Promise<void>;
  onSyncSelection: (peerId: string, items: SyncSelectionItem[]) => Promise<void>;
  onCancelJob: (jobId: string) => Promise<void>;
  onRefreshBroadcast: () => Promise<void>;
  onOpenLocalPath: (path: string) => Promise<void>;
  onOpenSettings: () => void;
  onNotifyError: (title: string, msg: string) => void;
}

function PeerOsIcon({ os, className = "w-4 h-4" }: { os: string; className?: string }) {
  const lower = os.toLowerCase();
  if (lower === "macos") return <Laptop className={className} />;
  if (lower === "linux") return <Terminal className={className} />;
  return <Monitor className={className} />;
}

function ItemIcon({
  name,
  isDir,
  large = false,
}: {
  name: string;
  isDir: boolean;
  large?: boolean;
}) {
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
    ["ts", "tsx", "js", "rs", "py", "go", "json", "toml", "yaml", "yml", "html", "css", "sh"].includes(
      ext
    )
  ) {
    return <FileCode className={`${cls} text-indigo-500`} />;
  }
  if (["md", "txt", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv"].includes(ext)) {
    return <FileText className={`${cls} text-sky-600`} />;
  }
  return <File className={`${cls} text-slate-400`} />;
}

/**
 * Per-file status indicator:
 * - syncing  -> mini progress bar
 * - synced   -> small green dot
 * - unsynced -> small gray dot
 */
function SyncStatusIndicator({
  state,
  progressPct,
  compact = false,
}: {
  state: "synced" | "unsynced" | "syncing";
  progressPct: number;
  compact?: boolean;
}) {
  if (state === "syncing") {
    return (
      <div
        className={`flex items-center gap-1.5 ${compact ? "w-full justify-center" : "w-24"}`}
        title={`正在同步 ${progressPct}%`}
      >
        <div className="h-1.5 flex-1 min-w-[44px] bg-slate-200 rounded-full overflow-hidden">
          <div
            className="h-full bg-indigo-600 rounded-full transition-all duration-150"
            style={{ width: `${Math.max(8, progressPct)}%` }}
          />
        </div>
        <span className="text-[10.5px] font-mono text-indigo-600 shrink-0">{progressPct}%</span>
      </div>
    );
  }
  if (state === "synced") {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] text-emerald-600"
        title="已同步"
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
}

export const LanFilesView: React.FC<LanFilesViewProps> = ({
  status,
  peers,
  activeJobs,
  lastCompletedJob,
  onSyncPeer,
  onSyncFolder,
  onSyncSelection,
  onCancelJob,
  onRefreshBroadcast,
  onOpenLocalPath,
  onOpenSettings,
  onNotifyError,
}) => {
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [shares, setShares] = useState<RemoteShareInfo[]>([]);
  const [activeShare, setActiveShare] = useState<RemoteShareInfo | null>(null);
  const [currentPath, setCurrentPath] = useState("");
  const [entries, setEntries] = useState<RemoteDirEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  const selectedPeer = useMemo(
    () => peers.find((p) => p.node_id === selectedPeerId) ?? null,
    [peers, selectedPeerId]
  );

  const peerActiveJob = useMemo(() => {
    if (!selectedPeerId) return activeJobs[0] ?? null;
    return activeJobs.find((j) => j.peer_id === selectedPeerId) ?? activeJobs[0] ?? null;
  }, [activeJobs, selectedPeerId]);

  // Auto-select first online peer
  useEffect(() => {
    if (peers.length === 0) {
      setSelectedPeerId(null);
      setShares([]);
      setActiveShare(null);
      setEntries([]);
      return;
    }
    if (!selectedPeerId || !peers.some((p) => p.node_id === selectedPeerId)) {
      setSelectedPeerId(peers[0].node_id);
    }
  }, [peers, selectedPeerId]);

  const loadTree = useCallback(
    async (peerId: string, share: RemoteShareInfo, relPath: string, silent = false) => {
      if (!silent) setLoading(true);
      setBrowseError(null);
      setSelectedKeys(new Set());
      try {
        const res = await api.browsePeerTree(peerId, share.id, relPath);
        setActiveShare(share);
        setCurrentPath(res.current_path);
        setEntries(res.entries);
      } catch (err) {
        const msg = String(err);
        setBrowseError(msg);
        if (!silent) onNotifyError("无法读取远端目录", msg);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [onNotifyError]
  );

  const loadPeerRoot = useCallback(async (peerId: string, silent = false) => {
    if (!silent) setLoading(true);
    setBrowseError(null);
    setSelectedKeys(new Set());
    setSearchQuery("");
    try {
      const list = await api.browsePeerShares(peerId);
      setShares(list);
      // If the peer has 1 shared folder, go straight into its files!
      if (list.length === 1) {
        const onlyShare = list[0];
        const res = await api.browsePeerTree(peerId, onlyShare.id, "");
        setActiveShare(onlyShare);
        setCurrentPath(res.current_path);
        setEntries(res.entries);
      } else {
        setActiveShare(null);
        setCurrentPath("");
        setEntries([]);
      }
    } catch (err) {
      setBrowseError(String(err));
      setShares([]);
      setActiveShare(null);
      setEntries([]);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  // Load selected peer's files whenever selection changes
  useEffect(() => {
    if (selectedPeerId) {
      loadPeerRoot(selectedPeerId);
    }
  }, [selectedPeerId, loadPeerRoot]);

  // Auto-refresh file sync dots when sync completes or peer catalog updates
  const selectedPeerRev = selectedPeer?.catalog_rev ?? 0;
  const lastCompletedId = lastCompletedJob?.job_id ?? "";
  useEffect(() => {
    if (!selectedPeerId) return;
    if (!lastCompletedId && selectedPeerRev === 0) return;
    if (activeShare) {
      loadTree(selectedPeerId, activeShare, currentPath, true);
    } else {
      loadPeerRoot(selectedPeerId, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastCompletedId, selectedPeerRev]);

  const handleRefresh = async () => {
    await onRefreshBroadcast();
    if (!selectedPeerId) return;
    if (activeShare) {
      await loadTree(selectedPeerId, activeShare, currentPath);
    } else {
      await loadPeerRoot(selectedPeerId);
    }
  };

  const getEntrySyncVisual = useCallback(
    (entry: RemoteDirEntry): { state: "synced" | "unsynced" | "syncing"; pct: number } => {
      if (selectedPeerId && activeShare) {
        const job = activeJobs.find((j) => j.peer_id === selectedPeerId);
        if (job) {
          const sameShare = job.current_share_id === activeShare.id;
          const isCurrentFile =
            sameShare && !entry.is_dir && job.current_rel_path === entry.rel_path;
          const isCurrentFolder =
            sameShare &&
            entry.is_dir &&
            Boolean(job.current_rel_path?.startsWith(`${entry.rel_path}/`));

          if (isCurrentFile) {
            const pct =
              job.current_file_total > 0
                ? Math.min(100, Math.round((job.current_file_bytes / job.current_file_total) * 100))
                : 50;
            return { state: "syncing", pct };
          }
          if (isCurrentFolder) {
            const pct = calcJobProgressPercent(job.transferred_bytes, job.total_bytes, job.status);
            return { state: "syncing", pct };
          }

          const completedInJob = job.recent_files.some(
            (r) =>
              r.share_name === activeShare.name &&
              r.rel_path === entry.rel_path &&
              (r.status === "completed" || r.status === "skipped")
          );
          if (completedInJob) {
            return { state: "synced", pct: 100 };
          }
        }
      }

      return { state: entry.synced ? "synced" : "unsynced", pct: entry.synced ? 100 : 0 };
    },
    [activeJobs, selectedPeerId, activeShare]
  );

  const getShareSyncVisual = useCallback(
    (share: RemoteShareInfo): { state: "synced" | "unsynced" | "syncing"; pct: number } => {
      if (selectedPeerId) {
        const job = activeJobs.find((j) => j.peer_id === selectedPeerId);
        if (job && job.current_share_id === share.id) {
          const pct = calcJobProgressPercent(job.transferred_bytes, job.total_bytes, job.status);
          return { state: "syncing", pct };
        }
      }
      return { state: share.synced ? "synced" : "unsynced", pct: share.synced ? 100 : 0 };
    },
    [activeJobs, selectedPeerId]
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, searchQuery]);

  const filteredShares = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return shares;
    return shares.filter((s) => s.name.toLowerCase().includes(q));
  }, [shares, searchQuery]);

  const breadcrumbs = useMemo(() => {
    if (!currentPath) return [];
    const parts = currentPath.split("/").filter(Boolean);
    return parts.map((name, idx) => ({
      name,
      relPath: parts.slice(0, idx + 1).join("/"),
    }));
  }, [currentPath]);

  const toggleSelect = (relPath: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedKeys.size === filteredEntries.length && filteredEntries.length > 0) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(filteredEntries.map((e) => e.rel_path)));
    }
  };

  const handleSyncSelected = async () => {
    if (!selectedPeer || !activeShare || selectedKeys.size === 0) return;
    const items: SyncSelectionItem[] = entries
      .filter((e) => selectedKeys.has(e.rel_path))
      .map((e) => ({
        share_id: activeShare.id,
        rel_path: e.rel_path,
        is_dir: e.is_dir,
      }));
    await onSyncSelection(selectedPeer.node_id, items);
    setSelectedKeys(new Set());
  };

  const handleGoUp = () => {
    if (!selectedPeer || !activeShare) return;
    if (!currentPath) {
      if (shares.length > 1) {
        setActiveShare(null);
        setEntries([]);
        setSelectedKeys(new Set());
      }
      return;
    }
    const parts = currentPath.split("/").filter(Boolean);
    parts.pop();
    loadTree(selectedPeer.node_id, activeShare, parts.join("/"));
  };

  const showBottomBar =
    Boolean(peerActiveJob) ||
    Boolean(status?.auto_sync_enabled) ||
    Boolean(selectedPeer?.auto_sync_enabled);

  // Empty state when no peers discovered
  if (peers.length === 0) {
    return (
      <div className="h-full flex flex-col overflow-hidden">
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200/80 shadow-xs p-8 text-center">
            <div className="relative mx-auto w-18 h-18 flex items-center justify-center mb-5">
              <span className="absolute inset-0 rounded-full bg-indigo-400/20 animate-radar" />
              <span
                className="absolute inset-2 rounded-full bg-indigo-400/25 animate-radar"
                style={{ animationDelay: "0.7s" }}
              />
              <div className="relative w-13 h-13 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center border border-indigo-100">
                <Radio className="w-6 h-6" />
              </div>
            </div>

            <h2 className="text-[16px] font-semibold text-slate-900">
              正在搜索局域网同共享码电脑...
            </h2>
            <p className="text-[12.5px] text-slate-500 mt-2 leading-relaxed">
              在局域网其他电脑启动 LanSync 并设置相同共享码后，电脑列表和共享文件会自动显示在这里。
            </p>

            <div className="mt-5 px-4 py-3 rounded-xl bg-slate-50 border border-slate-200/70 text-[12px] flex items-center justify-between">
              <span className="text-slate-500">当前共享码</span>
              <span className="font-mono font-semibold text-indigo-700">
                {status?.share_code || "未设置"}
              </span>
            </div>

            <div className="mt-4 flex items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={onRefreshBroadcast}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12.5px] font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                重新搜索
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12.5px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5" />
                系统设置
              </button>
            </div>
          </div>
        </div>

        {status?.auto_sync_enabled && (
          <BottomSyncProgressBar
            activeJob={null}
            lastCompletedJob={lastCompletedJob}
            autoSyncEnabled={true}
            intervalSecs={status.auto_sync_interval_secs}
            downloadDir={status.download_dir}
            onCancelJob={onCancelJob}
            onOpenPath={onOpenLocalPath}
          />
        )}
      </div>
    );
  }

  const canGoUp = Boolean(activeShare && (currentPath || shares.length > 1));

  return (
    <div className="h-full flex flex-col bg-white overflow-hidden">
      {/* Main Split: Left Computer List + Right File Icons/List */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Computer List */}
        <div className="w-64 shrink-0 border-r border-slate-200/80 bg-slate-50/50 flex flex-col overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200/70 flex items-center justify-between">
            <span className="text-[12.5px] font-semibold text-slate-700">
              局域网电脑 ({peers.length})
            </span>
            <button
              type="button"
              onClick={onRefreshBroadcast}
              title="刷新发现局域网电脑"
              className="p-1 rounded-md text-slate-400 hover:text-indigo-600 hover:bg-slate-200/60 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {peers.map((peer) => {
              const active = peer.node_id === selectedPeerId;
              return (
                <button
                  key={peer.node_id}
                  type="button"
                  onClick={() => setSelectedPeerId(peer.node_id)}
                  className={`w-full text-left rounded-xl p-2.5 border transition-all cursor-pointer ${
                    active
                      ? "bg-white border-indigo-300 shadow-2xs ring-2 ring-indigo-500/10"
                      : "bg-transparent border-transparent hover:bg-white/80 hover:border-slate-200/80"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          active
                            ? "bg-indigo-50 text-indigo-600"
                            : "bg-slate-200/60 text-slate-600"
                        }`}
                      >
                        <PeerOsIcon os={peer.os} className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-slate-900 truncate">
                          {peer.device_name}
                        </div>
                        <div className="flex items-center gap-1 text-[11px] text-slate-500 truncate">
                          <User className="w-2.5 h-2.5 shrink-0" />
                          <span className="truncate">{peer.username}</span>
                          <span className="text-slate-300">·</span>
                          <span>{formatOsLabel(peer.os)}</span>
                        </div>
                      </div>
                    </div>

                    {peer.is_syncing ? (
                      <Loader2 className="w-3.5 h-3.5 text-indigo-600 animate-spin shrink-0" />
                    ) : (
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                    )}
                  </div>

                  <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400">
                    <span className="font-mono">{peer.ip}</span>
                    <span>
                      {peer.file_count} 文件 · {formatBytes(peer.total_bytes)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right File Icons / List Panel */}
        <div className="flex-1 flex flex-col min-w-0 bg-white overflow-hidden">
          {/* Top File Toolbar */}
          <header className="shrink-0 px-5 py-3 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
            {/* Breadcrumb Navigation */}
            <div className="flex items-center gap-1 text-[13px] min-w-0 overflow-x-auto">
              {canGoUp && (
                <button
                  type="button"
                  onClick={handleGoUp}
                  className="p-1 mr-1 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer shrink-0"
                  title="返回上一级"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}

              {shares.length > 1 ? (
                <button
                  type="button"
                  onClick={() => {
                    setActiveShare(null);
                    setCurrentPath("");
                    setEntries([]);
                    setSelectedKeys(new Set());
                  }}
                  className={`px-1.5 py-0.5 rounded hover:bg-slate-100 cursor-pointer shrink-0 ${
                    !activeShare ? "font-semibold text-slate-900" : "text-slate-600"
                  }`}
                >
                  {selectedPeer?.device_name}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    selectedPeer &&
                    activeShare &&
                    loadTree(selectedPeer.node_id, activeShare, "")
                  }
                  className={`px-1.5 py-0.5 rounded hover:bg-slate-100 cursor-pointer shrink-0 ${
                    !currentPath ? "font-semibold text-slate-900" : "text-slate-600"
                  }`}
                >
                  {selectedPeer?.device_name}
                </button>
              )}

              {shares.length > 1 && activeShare && (
                <>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <button
                    type="button"
                    onClick={() =>
                      selectedPeer && loadTree(selectedPeer.node_id, activeShare, "")
                    }
                    className={`px-1.5 py-0.5 rounded hover:bg-slate-100 cursor-pointer shrink-0 ${
                      !currentPath ? "font-semibold text-slate-900" : "text-slate-600"
                    }`}
                  >
                    {activeShare.name}
                  </button>
                </>
              )}

              {breadcrumbs.map((crumb, idx) => (
                <React.Fragment key={crumb.relPath}>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <button
                    type="button"
                    onClick={() =>
                      selectedPeer &&
                      activeShare &&
                      loadTree(selectedPeer.node_id, activeShare, crumb.relPath)
                    }
                    className={`px-1.5 py-0.5 rounded hover:bg-slate-100 cursor-pointer truncate max-w-[160px] ${
                      idx === breadcrumbs.length - 1
                        ? "font-semibold text-slate-900"
                        : "text-slate-600"
                    }`}
                  >
                    {crumb.name}
                  </button>
                </React.Fragment>
              ))}
            </div>

            {/* Right Actions: Search + Icon/List Toggle + Refresh + Click Sync */}
            <div className="flex items-center gap-2 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="筛选文件..."
                  className="w-34 focus:w-44 pl-8 pr-2.5 py-1.5 text-[12px] rounded-lg border border-slate-200 bg-slate-50/70 focus:bg-white focus:outline-none focus:border-indigo-500 transition-all"
                />
              </div>

              <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200/70">
                <button
                  type="button"
                  onClick={() => setViewMode("grid")}
                  title="文件图标视图"
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12px] font-medium transition-all cursor-pointer ${
                    viewMode === "grid"
                      ? "bg-white text-slate-900 shadow-2xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>图标</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("list")}
                  title="文件列表视图"
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12px] font-medium transition-all cursor-pointer ${
                    viewMode === "list"
                      ? "bg-white text-slate-900 shadow-2xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  <span>列表</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleRefresh}
                title="刷新"
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 border border-slate-200/80 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loading ? "animate-spin text-indigo-600" : ""}`}
                />
              </button>

              {selectedKeys.size > 0 ? (
                <button
                  type="button"
                  onClick={handleSyncSelected}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  同步所选 ({selectedKeys.size})
                </button>
              ) : (
                selectedPeer && (
                  <button
                    type="button"
                    disabled={selectedPeer.is_syncing}
                    onClick={() => onSyncPeer(selectedPeer.node_id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 shadow-xs cursor-pointer"
                  >
                    {selectedPeer.is_syncing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <HardDriveDownload className="w-3.5 h-3.5" />
                    )}
                    点击同步
                  </button>
                )
              )}
            </div>
          </header>

          {/* Subtle Dot Legend Strip */}
          <div className="shrink-0 px-5 py-1.5 bg-slate-50/70 border-b border-slate-100 flex items-center justify-between text-[11px] text-slate-400">
            <span>点击文件即可同步（已同步文件点击直接打开）</span>
            <div className="flex items-center gap-3.5">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                已同步
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-slate-300" />
                未同步
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-5 h-1.5 rounded-full bg-indigo-500 inline-block" />
                同步中
              </span>
            </div>
          </div>

          {/* File Grid / File List Content */}
          <div className="flex-1 overflow-y-auto">
            {loading ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
                <span className="text-[12.5px]">正在读取共享文件...</span>
              </div>
            ) : browseError ? (
              <div className="h-full flex flex-col items-center justify-center p-8 text-center">
                <p className="text-[13px] text-rose-600">{browseError}</p>
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="mt-3 px-3.5 py-1.5 rounded-lg text-[12px] font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer"
                >
                  重试
                </button>
              </div>
            ) : !activeShare ? (
              filteredShares.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-slate-400 p-8">
                  <FolderOpen className="w-10 h-10 text-slate-300 mb-2" />
                  <span className="text-[13.5px] text-slate-500">该电脑暂未共享任何文件夹</span>
                </div>
              ) : viewMode === "grid" ? (
                <div className="p-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                  {filteredShares.map((share) => {
                    const vis = getShareSyncVisual(share);
                    return (
                      <div
                        key={share.id}
                        onClick={() => selectedPeer && loadTree(selectedPeer.node_id, share, "")}
                        className="group relative rounded-2xl border border-slate-200/80 hover:border-indigo-300 hover:bg-indigo-50/20 hover:shadow-xs p-4 flex flex-col items-center text-center transition-all cursor-pointer bg-white"
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectedPeer && onSyncFolder(selectedPeer.node_id, share.id, "");
                          }}
                          title="同步此目录"
                          className="absolute top-2.5 right-2.5 opacity-0 group-hover:opacity-100 p-1.5 rounded-lg bg-white border border-slate-200 text-indigo-600 hover:bg-indigo-600 hover:text-white shadow-2xs transition-all cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>

                        <div className="mt-1 mb-2.5">
                          <ItemIcon name={share.name} isDir={true} large />
                        </div>
                        <div
                          className="text-[13px] font-medium text-slate-800 truncate w-full"
                          title={share.name}
                        >
                          {share.name}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {share.file_count} 项 · {formatBytes(share.total_bytes)}
                        </div>
                        <div className="mt-2.5 w-full flex justify-center min-h-[16px] items-center">
                          <SyncStatusIndicator state={vis.state} progressPct={vis.pct} compact />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead className="sticky top-0 bg-slate-50/95 border-b border-slate-200/80 text-[11.5px] font-semibold text-slate-500">
                    <tr>
                      <th className="py-2.5 pl-5 pr-2">共享目录</th>
                      <th className="py-2.5 px-3 w-28">状态</th>
                      <th className="py-2.5 px-3 w-28 text-right">大小</th>
                      <th className="py-2.5 pr-5 pl-3 w-24 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-[13px]">
                    {filteredShares.map((share) => {
                      const vis = getShareSyncVisual(share);
                      return (
                        <tr
                          key={share.id}
                          onClick={() => selectedPeer && loadTree(selectedPeer.node_id, share, "")}
                          className="hover:bg-slate-50/90 transition-colors cursor-pointer"
                        >
                          <td className="py-2.5 pl-5 pr-2">
                            <div className="flex items-center gap-2.5">
                              <ItemIcon name={share.name} isDir={true} />
                              <span className="font-medium text-slate-800">{share.name}</span>
                              <span className="text-[11.5px] text-slate-400">
                                ({share.file_count} 项)
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <SyncStatusIndicator state={vis.state} progressPct={vis.pct} />
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-[12px] text-slate-500">
                            {formatBytes(share.total_bytes)}
                          </td>
                          <td className="py-2.5 pr-5 pl-3 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                selectedPeer && onSyncFolder(selectedPeer.node_id, share.id, "");
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-600 hover:text-white transition-colors cursor-pointer"
                            >
                              <Download className="w-3 h-3" />
                              同步
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )
            ) : filteredEntries.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-400 p-8">
                <FolderOpen className="w-9 h-9 text-slate-300 mb-2" />
                <span className="text-[13px]">
                  {searchQuery ? "没有匹配的文件" : "该目录为空"}
                </span>
              </div>
            ) : viewMode === "grid" ? (
              <div className="p-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                {filteredEntries.map((entry) => {
                  const checked = selectedKeys.has(entry.rel_path);
                  const vis = getEntrySyncVisual(entry);
                  return (
                    <div
                      key={entry.rel_path}
                      onClick={() => {
                        if (entry.is_dir && selectedPeer) {
                          loadTree(selectedPeer.node_id, activeShare, entry.rel_path);
                        } else if (vis.state === "synced" && entry.local_path) {
                          onOpenLocalPath(entry.local_path);
                        } else if (selectedPeer) {
                          onSyncSelection(selectedPeer.node_id, [
                            { share_id: activeShare.id, rel_path: entry.rel_path, is_dir: false },
                          ]);
                        }
                      }}
                      className={`group relative rounded-2xl border p-4 flex flex-col items-center text-center transition-all cursor-pointer ${
                        checked
                          ? "bg-indigo-50/50 border-indigo-400 shadow-xs"
                          : "bg-white border-slate-200/80 hover:border-indigo-300 hover:bg-slate-50/60 hover:shadow-xs"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSelect(entry.rel_path);
                        }}
                        className={`absolute top-2.5 left-2.5 p-0.5 rounded transition-opacity cursor-pointer ${
                          checked
                            ? "opacity-100 text-indigo-600"
                            : "opacity-0 group-hover:opacity-100 text-slate-400 hover:text-indigo-600"
                        }`}
                      >
                        {checked ? (
                          <CheckSquare className="w-4 h-4" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!selectedPeer) return;
                          if (entry.is_dir) {
                            onSyncFolder(selectedPeer.node_id, activeShare.id, entry.rel_path);
                          } else {
                            onSyncSelection(selectedPeer.node_id, [
                              {
                                share_id: activeShare.id,
                                rel_path: entry.rel_path,
                                is_dir: false,
                              },
                            ]);
                          }
                        }}
                        title={entry.is_dir ? "同步整个目录" : "点击同步此文件"}
                        className="absolute top-2.5 right-2.5 opacity-0 group-hover:opacity-100 p-1.5 rounded-lg bg-white border border-slate-200 text-indigo-600 hover:bg-indigo-600 hover:text-white shadow-2xs transition-all cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>

                      <div className="mt-1.5 mb-2.5">
                        <ItemIcon name={entry.name} isDir={entry.is_dir} large />
                      </div>

                      <div
                        className="text-[12.5px] font-medium text-slate-800 truncate w-full"
                        title={entry.name}
                      >
                        {entry.name}
                      </div>

                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {entry.is_dir ? "文件夹" : formatBytes(entry.size)}
                      </div>

                      <div className="mt-2.5 w-full flex justify-center min-h-[16px] items-center">
                        <SyncStatusIndicator state={vis.state} progressPct={vis.pct} compact />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-slate-50/95 backdrop-blur-xs border-b border-slate-200/80 text-[11.5px] font-semibold text-slate-500">
                  <tr>
                    <th className="w-10 pl-5 py-2.5">
                      <button
                        type="button"
                        onClick={toggleSelectAll}
                        className="text-slate-400 hover:text-indigo-600 cursor-pointer flex items-center"
                        title="全选"
                      >
                        {selectedKeys.size === filteredEntries.length &&
                        filteredEntries.length > 0 ? (
                          <CheckSquare className="w-4 h-4 text-indigo-600" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                    </th>
                    <th className="py-2.5 px-2">名称</th>
                    <th className="py-2.5 px-3 w-28">状态</th>
                    <th className="py-2.5 px-3 w-24 text-right">大小</th>
                    <th className="py-2.5 px-3 w-36 text-right">修改时间</th>
                    <th className="py-2.5 pr-5 pl-3 w-24 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[13px]">
                  {filteredEntries.map((entry) => {
                    const checked = selectedKeys.has(entry.rel_path);
                    const vis = getEntrySyncVisual(entry);
                    return (
                      <tr
                        key={entry.rel_path}
                        className={`group transition-colors ${
                          checked ? "bg-indigo-50/50" : "hover:bg-slate-50/90"
                        }`}
                      >
                        <td className="pl-5 py-2.5">
                          <button
                            type="button"
                            onClick={() => toggleSelect(entry.rel_path)}
                            className="text-slate-400 hover:text-indigo-600 cursor-pointer flex items-center"
                          >
                            {checked ? (
                              <CheckSquare className="w-4 h-4 text-indigo-600" />
                            ) : (
                              <Square className="w-4 h-4" />
                            )}
                          </button>
                        </td>
                        <td className="py-2.5 px-2 max-w-[260px]">
                          <button
                            type="button"
                            onClick={() => {
                              if (entry.is_dir && selectedPeer) {
                                loadTree(selectedPeer.node_id, activeShare, entry.rel_path);
                              } else {
                                toggleSelect(entry.rel_path);
                              }
                            }}
                            className="flex items-center gap-2.5 text-left w-full min-w-0 cursor-pointer"
                          >
                            <ItemIcon name={entry.name} isDir={entry.is_dir} />
                            <span
                              className={`truncate ${
                                entry.is_dir
                                  ? "font-medium text-slate-900 group-hover:text-indigo-700"
                                  : "text-slate-700"
                              }`}
                              title={entry.name}
                            >
                              {entry.name}
                            </span>
                          </button>
                        </td>
                        <td className="py-2.5 px-3">
                          <SyncStatusIndicator state={vis.state} progressPct={vis.pct} />
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-[12px] text-slate-500">
                          {entry.is_dir ? "文件夹" : formatBytes(entry.size)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-[11.5px] text-slate-400">
                          {formatDateTime(entry.mtime_ms)}
                        </td>
                        <td className="py-2.5 pr-5 pl-3 text-right">
                          {vis.state === "synced" && entry.local_path && !entry.is_dir ? (
                            <button
                              type="button"
                              onClick={() =>
                                entry.local_path && onOpenLocalPath(entry.local_path)
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 transition-colors cursor-pointer"
                            >
                              <FolderOpen className="w-3 h-3" />
                              打开
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                if (!selectedPeer) return;
                                if (entry.is_dir) {
                                  onSyncFolder(
                                    selectedPeer.node_id,
                                    activeShare.id,
                                    entry.rel_path
                                  );
                                } else {
                                  onSyncSelection(selectedPeer.node_id, [
                                    {
                                      share_id: activeShare.id,
                                      rel_path: entry.rel_path,
                                      is_dir: false,
                                    },
                                  ]);
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium text-indigo-700 bg-indigo-50/80 hover:bg-indigo-600 hover:text-white transition-colors cursor-pointer"
                            >
                              <Download className="w-3 h-3" />
                              同步
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* Bottom File Progress Bar (shown when syncing or when Auto-Sync is enabled) */}
      {showBottomBar && (
        <BottomSyncProgressBar
          activeJob={peerActiveJob}
          lastCompletedJob={lastCompletedJob}
          autoSyncEnabled={
            Boolean(status?.auto_sync_enabled) || Boolean(selectedPeer?.auto_sync_enabled)
          }
          intervalSecs={status?.auto_sync_interval_secs ?? 15}
          downloadDir={status?.download_dir ?? ""}
          onCancelJob={onCancelJob}
          onOpenPath={onOpenLocalPath}
        />
      )}
    </div>
  );
};

interface BottomSyncProgressBarProps {
  activeJob: SyncJobSnapshot | null;
  lastCompletedJob: SyncJobSnapshot | null;
  autoSyncEnabled: boolean;
  intervalSecs: number;
  downloadDir: string;
  onCancelJob: (jobId: string) => Promise<void>;
  onOpenPath: (path: string) => Promise<void>;
}

const BottomSyncProgressBar: React.FC<BottomSyncProgressBarProps> = ({
  activeJob,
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
              {activeJob.trigger === "auto_sync" ? "自动同步中" : "正在同步"} ·{" "}
              {activeJob.current_file || `扫描 ${activeJob.peer_device_name} 文件清单...`}
            </span>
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
