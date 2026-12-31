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
  FilePlus2,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  HardDrive,
  HardDriveDownload,
  Laptop,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  Monitor,
  Radio,
  RefreshCw,
  Search,
  Square,
  Terminal,
  User,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  LocalNodeStatus,
  PeerInfo,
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

type SidebarScope =
  | { kind: "mine" }
  | { kind: "all" }
  | { kind: "peer"; peerId: string };

interface DrillContext {
  source: "local" | "peer";
  ownerId: string;
  ownerName: string;
  shareId: string;
  shareName: string;
  relPath: string;
}

interface UnifiedItem {
  key: string;
  source: "local" | "peer";
  ownerId: string;
  ownerName: string;
  shareId: string;
  shareName: string;
  name: string;
  relPath: string;
  isDir: boolean;
  /** True when entry represents a peer's whole share folder (multi-share fallback) */
  isShareRoot?: boolean;
  size: number;
  mtimeMs: number;
  synced: boolean;
  localPath: string | null;
}

interface LanFilesViewProps {
  status: LocalNodeStatus | null;
  peers: PeerInfo[];
  activeJobs: SyncJobSnapshot[];
  lastCompletedJob: SyncJobSnapshot | null;
  onSyncPeer: (peerId: string) => Promise<void>;
  onSyncAllPeers: () => Promise<void>;
  onSyncFolder: (peerId: string, shareId: string, relPath: string) => Promise<void>;
  onSyncSelection: (peerId: string, items: SyncSelectionItem[]) => Promise<void>;
  onImportFiles: (targetRelDir: string) => Promise<void>;
  onCancelJob: (jobId: string) => Promise<void>;
  onRefreshBroadcast: () => Promise<void>;
  onOpenLocalPath: (path: string) => Promise<void>;
  onNotifyError: (title: string, msg: string) => void;
}

const PEER_TAG_PALETTES = [
  { pill: "bg-sky-50 text-sky-700 border-sky-200/80", dot: "bg-sky-500" },
  { pill: "bg-amber-50 text-amber-700 border-amber-200/80", dot: "bg-amber-500" },
  { pill: "bg-violet-50 text-violet-700 border-violet-200/80", dot: "bg-violet-500" },
  { pill: "bg-teal-50 text-teal-700 border-teal-200/80", dot: "bg-teal-500" },
  { pill: "bg-rose-50 text-rose-700 border-rose-200/80", dot: "bg-rose-500" },
  { pill: "bg-orange-50 text-orange-700 border-orange-200/80", dot: "bg-orange-500" },
];

const LOCAL_TAG_STYLE = {
  pill: "bg-indigo-50 text-indigo-700 border-indigo-200/80",
  dot: "bg-indigo-500",
};

function getOwnerTagStyle(source: "local" | "peer", ownerId: string) {
  if (source === "local") return LOCAL_TAG_STYLE;
  let hash = 0;
  for (let i = 0; i < ownerId.length; i++) {
    hash = (hash * 31 + ownerId.charCodeAt(i)) >>> 0;
  }
  return PEER_TAG_PALETTES[hash % PEER_TAG_PALETTES.length];
}

function OwnerTagBadge({
  source,
  ownerId,
  ownerName,
}: {
  source: "local" | "peer";
  ownerId: string;
  ownerName: string;
}) {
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

function SyncStatusIndicator({
  state,
  progressPct,
  compact = false,
}: {
  state: "local" | "synced" | "unsynced" | "syncing";
  progressPct: number;
  compact?: boolean;
}) {
  if (state === "local") {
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
}

export const LanFilesView: React.FC<LanFilesViewProps> = ({
  status,
  peers,
  activeJobs,
  lastCompletedJob,
  onSyncPeer,
  onSyncAllPeers,
  onSyncFolder,
  onSyncSelection,
  onImportFiles,
  onCancelJob,
  onRefreshBroadcast,
  onOpenLocalPath,
  onNotifyError,
}) => {
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  // Default to "all" (全部共享) so user immediately sees both own shared files + all online LAN files!
  const [scope, setScope] = useState<SidebarScope>({ kind: "all" });
  const [drill, setDrill] = useState<DrillContext | null>(null);
  const [items, setItems] = useState<UnifiedItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [partialWarning, setPartialWarning] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  const selectedPeer = useMemo(() => {
    if (scope.kind !== "peer") return null;
    return peers.find((p) => p.node_id === scope.peerId) ?? null;
  }, [peers, scope]);

  // If the selected single peer went offline, switch gracefully back to 全部共享
  useEffect(() => {
    if (scope.kind === "peer" && !peers.some((p) => p.node_id === scope.peerId)) {
      setScope({ kind: "all" });
      setDrill(null);
    }
  }, [peers, scope]);

  const totalAllFilesCount = useMemo(() => {
    const localCount = status?.total_shared_files ?? 0;
    const peersCount = peers.reduce((acc, p) => acc + p.file_count, 0);
    return localCount + peersCount;
  }, [status?.total_shared_files, peers]);

  const primaryActiveJob = useMemo(() => {
    if (scope.kind === "peer") {
      return activeJobs.find((j) => j.peer_id === scope.peerId) ?? activeJobs[0] ?? null;
    }
    return activeJobs[0] ?? null;
  }, [activeJobs, scope]);

  const fetchPeerRootItems = useCallback(async (peer: PeerInfo): Promise<UnifiedItem[]> => {
    const shares = await api.browsePeerShares(peer.node_id);
    if (shares.length === 0) return [];
    if (shares.length === 1) {
      const share = shares[0];
      const tree = await api.browsePeerTree(peer.node_id, share.id, "");
      return tree.entries.map((e) => ({
        key: `peer:${peer.node_id}:${share.id}:${e.rel_path}`,
        source: "peer",
        ownerId: peer.node_id,
        ownerName: peer.device_name,
        shareId: share.id,
        shareName: share.name,
        name: e.name,
        relPath: e.rel_path,
        isDir: e.is_dir,
        size: e.size,
        mtimeMs: e.mtime_ms,
        synced: e.synced,
        localPath: e.local_path,
      }));
    }
    return shares.map((s) => ({
      key: `peer:${peer.node_id}:${s.id}:`,
      source: "peer",
      ownerId: peer.node_id,
      ownerName: peer.device_name,
      shareId: s.id,
      shareName: s.name,
      name: s.name,
      relPath: "",
      isDir: true,
      isShareRoot: true,
      size: s.total_bytes,
      mtimeMs: 0,
      synced: s.synced,
      localPath: s.local_path,
    }));
  }, []);

  const fetchLocalItems = useCallback(async (relPath: string): Promise<UnifiedItem[]> => {
    const tree = await api.browseLocalTree(relPath);
    return tree.entries.map((e) => ({
      key: `local:${e.rel_path}`,
      source: "local",
      ownerId: "local",
      ownerName: "本机",
      shareId: tree.share_id,
      shareName: tree.share_name,
      name: e.name,
      relPath: e.rel_path,
      isDir: e.is_dir,
      size: e.size,
      mtimeMs: e.mtime_ms,
      synced: true,
      localPath: e.local_path,
    }));
  }, []);

  const loadCurrentView = useCallback(
    async (
      targetScope: SidebarScope,
      targetDrill: DrillContext | null,
      currentPeers: PeerInfo[],
      silent = false
    ) => {
      if (!silent) {
        setLoading(true);
        setSelectedKeys(new Set());
      }
      setBrowseError(null);
      setPartialWarning(null);

      try {
        // Case 1: Drilled down into a specific local or peer folder
        if (targetDrill) {
          if (targetDrill.source === "local") {
            const list = await fetchLocalItems(targetDrill.relPath);
            setItems(list);
          } else {
            const tree = await api.browsePeerTree(
              targetDrill.ownerId,
              targetDrill.shareId,
              targetDrill.relPath
            );
            setItems(
              tree.entries.map((e) => ({
                key: `peer:${targetDrill.ownerId}:${targetDrill.shareId}:${e.rel_path}`,
                source: "peer",
                ownerId: targetDrill.ownerId,
                ownerName: targetDrill.ownerName,
                shareId: targetDrill.shareId,
                shareName: targetDrill.shareName,
                name: e.name,
                relPath: e.rel_path,
                isDir: e.is_dir,
                size: e.size,
                mtimeMs: e.mtime_ms,
                synced: e.synced,
                localPath: e.local_path,
              }))
            );
          }
          return;
        }

        // Case 2: Root of "我的共享"
        if (targetScope.kind === "mine") {
          const list = await fetchLocalItems("");
          setItems(list);
          return;
        }

        // Case 3: Root of a single LAN peer
        if (targetScope.kind === "peer") {
          const peer = currentPeers.find((p) => p.node_id === targetScope.peerId);
          if (!peer) {
            setItems([]);
            return;
          }
          const list = await fetchPeerRootItems(peer);
          setItems(list);
          return;
        }

        // Case 4: Root of "全部共享" (Aggregate local + all online peers in parallel!)
        const localPromise = fetchLocalItems("").catch(() => [] as UnifiedItem[]);
        const peerPromises = currentPeers.map((peer) =>
          fetchPeerRootItems(peer).then((entries) => ({ peer, entries }))
        );

        const [localItems, peerSettled] = await Promise.all([
          localPromise,
          Promise.allSettled(peerPromises),
        ]);

        const merged: UnifiedItem[] = [...localItems];
        const failedPeers: string[] = [];

        peerSettled.forEach((res, idx) => {
          if (res.status === "fulfilled") {
            merged.push(...res.value.entries);
          } else {
            const p = currentPeers[idx];
            if (p) failedPeers.push(p.device_name);
          }
        });

        // Sort: folders first, then local first or alphabetical
        merged.sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "zh-CN");
        });

        setItems(merged);
        if (failedPeers.length > 0) {
          setPartialWarning(`部分电脑暂无法读取：${failedPeers.join("、")}`);
        }
      } catch (err) {
        const msg = String(err);
        setBrowseError(msg);
        if (!silent) onNotifyError("读取共享文件失败", msg);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [fetchLocalItems, fetchPeerRootItems, onNotifyError]
  );

  // Reload on scope or drill change
  useEffect(() => {
    loadCurrentView(scope, drill, peers, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, drill]);

  // Silent auto-refresh when peers join/leave/update, local catalog updates, or sync completes
  const peersFingerprint = useMemo(
    () => peers.map((p) => `${p.node_id}:${p.catalog_rev}:${p.file_count}`).join("|"),
    [peers]
  );
  const localCatalogRev = status?.catalog_rev ?? 0;
  const lastCompletedId = lastCompletedJob?.job_id ?? "";

  useEffect(() => {
    loadCurrentView(scope, drill, peers, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peersFingerprint, localCatalogRev, lastCompletedId]);

  const handleSelectScope = (next: SidebarScope) => {
    setScope(next);
    setDrill(null);
    setSearchQuery("");
    setSelectedKeys(new Set());
  };

  const handleRefresh = async () => {
    await onRefreshBroadcast();
    await loadCurrentView(scope, drill, peers, false);
  };

  // Real-time sync state per item
  const getItemSyncVisual = useCallback(
    (item: UnifiedItem): { state: "local" | "synced" | "unsynced" | "syncing"; pct: number } => {
      if (item.source === "local") {
        return { state: "local", pct: 100 };
      }
      const job = activeJobs.find((j) => j.peer_id === item.ownerId);
      if (job) {
        const sameShare = job.current_share_id === item.shareId;
        const isCurrentFile = sameShare && !item.isDir && job.current_rel_path === item.relPath;
        const isCurrentFolder =
          sameShare &&
          item.isDir &&
          (item.isShareRoot || Boolean(job.current_rel_path?.startsWith(`${item.relPath}/`)));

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
            r.share_name === item.shareName &&
            r.rel_path === item.relPath &&
            (r.status === "completed" || r.status === "skipped")
        );
        if (completedInJob) {
          return { state: "synced", pct: 100 };
        }
      }
      return { state: item.synced ? "synced" : "unsynced", pct: item.synced ? 100 : 0 };
    },
    [activeJobs]
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) => i.name.toLowerCase().includes(q) || i.ownerName.toLowerCase().includes(q)
    );
  }, [items, searchQuery]);

  // Selectable items = remote items (local items don't need syncing)
  const selectableItems = useMemo(
    () => filteredItems.filter((i) => i.source === "peer"),
    [filteredItems]
  );

  const toggleSelect = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedKeys.size === selectableItems.length && selectableItems.length > 0) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(selectableItems.map((i) => i.key)));
    }
  };

  const handleSyncSelected = async () => {
    const chosen = items.filter((i) => i.source === "peer" && selectedKeys.has(i.key));
    if (chosen.length === 0) return;
    // Group by peerId so multi-peer selection in "全部共享" works seamlessly!
    const byPeer = new Map<string, SyncSelectionItem[]>();
    for (const item of chosen) {
      const list = byPeer.get(item.ownerId) ?? [];
      list.push({
        share_id: item.shareId,
        rel_path: item.relPath,
        is_dir: item.isDir,
      });
      byPeer.set(item.ownerId, list);
    }
    for (const [peerId, sel] of byPeer.entries()) {
      await onSyncSelection(peerId, sel);
    }
    setSelectedKeys(new Set());
  };

  const handleOpenItem = (item: UnifiedItem) => {
    if (item.isDir) {
      setDrill({
        source: item.source,
        ownerId: item.ownerId,
        ownerName: item.ownerName,
        shareId: item.shareId,
        shareName: item.shareName,
        relPath: item.relPath,
      });
      return;
    }
    if (item.source === "local") {
      if (item.localPath) onOpenLocalPath(item.localPath);
      return;
    }
    const vis = getItemSyncVisual(item);
    if (vis.state === "synced" && item.localPath) {
      onOpenLocalPath(item.localPath);
    } else {
      onSyncSelection(item.ownerId, [
        { share_id: item.shareId, rel_path: item.relPath, is_dir: false },
      ]);
    }
  };

  const handleGoUp = () => {
    if (!drill) return;
    const parts = drill.relPath.split("/").filter(Boolean);
    if (parts.length <= 1) {
      setDrill(null);
    } else {
      parts.pop();
      setDrill({ ...drill, relPath: parts.join("/") });
    }
  };

  const breadcrumbs = useMemo(() => {
    if (!drill || !drill.relPath) return [];
    const parts = drill.relPath.split("/").filter(Boolean);
    return parts.map((name, idx) => ({
      name,
      relPath: parts.slice(0, idx + 1).join("/"),
    }));
  }, [drill]);

  // Show owner tags on cards/rows when viewing "全部共享" root
  const showOwnerTags = scope.kind === "all" && drill === null;

  // Whether we are currently viewing a local folder ("我的共享" or drilled into local folder)
  const isViewingLocal =
    scope.kind === "mine" || (drill !== null && drill.source === "local");

  const currentLocalDirToOpen = useMemo(() => {
    if (!status?.shared_folder_path) return "";
    if (drill?.source === "local" && drill.relPath) {
      return `${status.shared_folder_path}/${drill.relPath}`;
    }
    return status.shared_folder_path;
  }, [status?.shared_folder_path, drill]);

  const showBottomBar =
    Boolean(primaryActiveJob) ||
    Boolean(status?.auto_sync_enabled) ||
    peers.some((p) => p.auto_sync_enabled);

  const rootTitle =
    scope.kind === "mine"
      ? "我的共享"
      : scope.kind === "all"
      ? "全部共享"
      : selectedPeer?.device_name ?? "局域网";

  return (
    <div className="h-full flex flex-col bg-white overflow-hidden">
      {/* Main Split: Left Navigation List (Mine + All + Peers) & Right Unified File View */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Column */}
        <div className="w-64 shrink-0 border-r border-slate-200/80 bg-slate-50/50 flex flex-col overflow-hidden select-none">
          {/* Top Pinned Views: 我的共享 & 全部共享 */}
          <div className="p-2.5 space-y-1.5 border-b border-slate-200/70">
            <button
              type="button"
              onClick={() => handleSelectScope({ kind: "mine" })}
              className={`w-full text-left rounded-xl p-2.5 border transition-all cursor-pointer ${
                scope.kind === "mine"
                  ? "bg-white border-indigo-300 shadow-2xs ring-2 ring-indigo-500/10"
                  : "bg-transparent border-transparent hover:bg-white/80 hover:border-slate-200/80"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      scope.kind === "mine"
                        ? "bg-indigo-50 text-indigo-600"
                        : "bg-slate-200/60 text-slate-600"
                    }`}
                  >
                    <HardDrive className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-slate-900 truncate">
                      我的共享
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {status?.total_shared_files ?? 0} 文件 ·{" "}
                      {formatBytes(status?.total_shared_bytes ?? 0)}
                    </div>
                  </div>
                </div>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                    status?.shared_folder_enabled
                      ? "bg-indigo-50 text-indigo-600"
                      : "bg-amber-50 text-amber-700"
                  }`}
                >
                  {status?.shared_folder_enabled ? "本机" : "已暂停"}
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleSelectScope({ kind: "all" })}
              className={`w-full text-left rounded-xl p-2.5 border transition-all cursor-pointer ${
                scope.kind === "all"
                  ? "bg-white border-indigo-300 shadow-2xs ring-2 ring-indigo-500/10"
                  : "bg-transparent border-transparent hover:bg-white/80 hover:border-slate-200/80"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      scope.kind === "all"
                        ? "bg-indigo-50 text-indigo-600"
                        : "bg-slate-200/60 text-slate-600"
                    }`}
                  >
                    <Layers className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-slate-900 truncate">
                      全部共享
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      本机 + {peers.length} 台电脑
                    </div>
                  </div>
                </div>
                <span className="px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold bg-slate-100 text-slate-600 shrink-0">
                  {totalAllFilesCount}
                </span>
              </div>
            </button>
          </div>

          {/* Individual LAN Computers List */}
          <div className="px-4 py-2.5 flex items-center justify-between">
            <span className="text-[11.5px] font-semibold text-slate-500">
              局域网电脑 ({peers.length})
            </span>
            <button
              type="button"
              onClick={onRefreshBroadcast}
              title="立即发送 UDP 广播刷新发现"
              className="p-1 rounded-md text-slate-400 hover:text-indigo-600 hover:bg-slate-200/60 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-1.5">
            {peers.length === 0 ? (
              <div className="mx-1 mt-1 rounded-xl border border-dashed border-slate-200 bg-white/60 p-4 text-center">
                <div className="relative mx-auto w-9 h-9 flex items-center justify-center mb-2">
                  <span className="absolute inset-0 rounded-full bg-indigo-400/20 animate-radar" />
                  <Radio className="relative w-4 h-4 text-indigo-500" />
                </div>
                <div className="text-[12px] font-medium text-slate-600">正在搜索同组电脑...</div>
                <div className="text-[11px] text-slate-400 mt-1 font-mono truncate">
                  共享码：{status?.share_code || "未设置"}
                </div>
              </div>
            ) : (
              peers.map((peer) => {
                const active = scope.kind === "peer" && scope.peerId === peer.node_id;
                const tagStyle = getOwnerTagStyle("peer", peer.node_id);
                return (
                  <button
                    key={peer.node_id}
                    type="button"
                    onClick={() => handleSelectScope({ kind: "peer", peerId: peer.node_id })}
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
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${tagStyle.dot}`}
                          title="在线"
                        />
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
              })
            )}
          </div>
        </div>

        {/* Right File Icons / List Panel */}
        <div className="flex-1 flex flex-col min-w-0 bg-white overflow-hidden">
          {/* Top Toolbar */}
          <header className="shrink-0 px-5 py-3 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
            {/* Breadcrumb Navigation */}
            <div className="flex items-center gap-1 text-[13px] min-w-0 overflow-x-auto">
              {drill && (
                <button
                  type="button"
                  onClick={handleGoUp}
                  className="p-1 mr-1 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer shrink-0"
                  title="返回上一级"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setDrill(null)}
                className={`px-1.5 py-0.5 rounded hover:bg-slate-100 cursor-pointer shrink-0 ${
                  !drill ? "font-semibold text-slate-900" : "text-slate-600"
                }`}
              >
                {rootTitle}
              </button>

              {drill && scope.kind === "all" && (
                <>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <OwnerTagBadge
                    source={drill.source}
                    ownerId={drill.ownerId}
                    ownerName={drill.ownerName}
                  />
                </>
              )}

              {breadcrumbs.map((crumb, idx) => (
                <React.Fragment key={crumb.relPath}>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <button
                    type="button"
                    onClick={() => drill && setDrill({ ...drill, relPath: crumb.relPath })}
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

            {/* Right Controls */}
            <div className="flex items-center gap-2 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={showOwnerTags ? "搜文件名或电脑..." : "筛选文件..."}
                  className="w-36 focus:w-48 pl-8 pr-2.5 py-1.5 text-[12px] rounded-lg border border-slate-200 bg-slate-50/70 focus:bg-white focus:outline-none focus:border-indigo-500 transition-all"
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

              {/* Context-aware Primary CTA */}
              {isViewingLocal ? (
                <>
                  <button
                    type="button"
                    onClick={() => onImportFiles(drill?.source === "local" ? drill.relPath : "")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs cursor-pointer"
                  >
                    <FilePlus2 className="w-3.5 h-3.5" />
                    添加文件
                  </button>
                  {currentLocalDirToOpen && (
                    <button
                      type="button"
                      onClick={() => onOpenLocalPath(currentLocalDirToOpen)}
                      title="在文件管理器中打开本机共享目录"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-slate-600 border border-slate-200 hover:bg-slate-50 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      打开目录
                    </button>
                  )}
                </>
              ) : selectedKeys.size > 0 ? (
                <button
                  type="button"
                  onClick={handleSyncSelected}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  同步所选 ({selectedKeys.size})
                </button>
              ) : scope.kind === "all" && !drill ? (
                peers.length > 0 ? (
                  <button
                    type="button"
                    onClick={onSyncAllPeers}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs cursor-pointer"
                  >
                    <HardDriveDownload className="w-3.5 h-3.5" />
                    同步全部
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onImportFiles("")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs cursor-pointer"
                  >
                    <FilePlus2 className="w-3.5 h-3.5" />
                    添加文件
                  </button>
                )
              ) : (
                (selectedPeer || (drill && drill.source === "peer")) && (
                  <button
                    type="button"
                    disabled={Boolean(selectedPeer?.is_syncing)}
                    onClick={() => {
                      if (drill && drill.source === "peer") {
                        onSyncFolder(drill.ownerId, drill.shareId, drill.relPath);
                      } else if (selectedPeer) {
                        onSyncPeer(selectedPeer.node_id);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 shadow-xs cursor-pointer"
                  >
                    {selectedPeer?.is_syncing ? (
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

          {/* Subtle Status & Legend Strip */}
          <div className="shrink-0 px-5 py-1.5 bg-slate-50/70 border-b border-slate-100 flex items-center justify-between gap-3 text-[11px] text-slate-400">
            <span className="truncate">
              {partialWarning ? (
                <span className="text-amber-600">{partialWarning}</span>
              ) : isViewingLocal ? (
                "本机对外只读共享内容（自动隐藏他人同步目录，避免重复回传）"
              ) : (
                "点击文件即可同步（本机或已同步文件点击直接打开）"
              )}
            </span>
            <div className="flex items-center gap-3.5 shrink-0">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-indigo-500/80" />
                本机
              </span>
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

          {/* File Grid / List Canvas */}
          <div className="flex-1 overflow-y-auto">
            {loading ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
                <span className="text-[12.5px]">正在读取共享文件...</span>
              </div>
            ) : browseError ? (
              <div className="h-full flex flex-col items-center justify-center p-8 text-center max-w-lg mx-auto">
                <p className="text-[13px] text-rose-600 leading-relaxed">{browseError}</p>
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="mt-3 px-3.5 py-1.5 rounded-lg text-[12px] font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer"
                >
                  重试
                </button>
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-400 p-8 text-center">
                <FolderOpen className="w-10 h-10 text-slate-300 mb-2.5" />
                <div className="text-[13.5px] font-medium text-slate-600">
                  {searchQuery
                    ? "没有匹配的文件"
                    : isViewingLocal
                    ? "你的共享文件夹目前是空的"
                    : "当前目录暂无共享文件"}
                </div>
                {!searchQuery && (isViewingLocal || (scope.kind === "all" && !drill)) && (
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onImportFiles(drill?.source === "local" ? drill.relPath : "")}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12.5px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                    >
                      <FilePlus2 className="w-3.5 h-3.5" />
                      添加文件到我的共享
                    </button>
                    {currentLocalDirToOpen && (
                      <button
                        type="button"
                        onClick={() => onOpenLocalPath(currentLocalDirToOpen)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium text-slate-600 border border-slate-200 hover:bg-slate-50 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        打开共享目录
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : viewMode === "grid" ? (
              /* Icon Grid View */
              <div className="p-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                {filteredItems.map((item) => {
                  const checked = selectedKeys.has(item.key);
                  const vis = getItemSyncVisual(item);
                  return (
                    <div
                      key={item.key}
                      onClick={() => handleOpenItem(item)}
                      className={`group relative rounded-2xl border p-3.5 flex flex-col items-center text-center transition-all cursor-pointer ${
                        checked
                          ? "bg-indigo-50/50 border-indigo-400 shadow-xs"
                          : "bg-white border-slate-200/80 hover:border-indigo-300 hover:bg-slate-50/60 hover:shadow-xs"
                      }`}
                    >
                      {/* Checkbox (for remote syncable items) */}
                      {item.source === "peer" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelect(item.key);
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
                      )}

                      {/* Quick sync button on hover (for remote items) */}
                      {item.source === "peer" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (item.isDir) {
                              onSyncFolder(item.ownerId, item.shareId, item.relPath);
                            } else {
                              onSyncSelection(item.ownerId, [
                                { share_id: item.shareId, rel_path: item.relPath, is_dir: false },
                              ]);
                            }
                          }}
                          title={item.isDir ? "同步整个目录" : "点击同步此文件"}
                          className="absolute top-2.5 right-2.5 opacity-0 group-hover:opacity-100 p-1.5 rounded-lg bg-white border border-slate-200 text-indigo-600 hover:bg-indigo-600 hover:text-white shadow-2xs transition-all cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      )}

                      {/* Owner Tag Badge at top of card in "全部共享" */}
                      {showOwnerTags && (
                        <div className="mb-2 max-w-[130px]">
                          <OwnerTagBadge
                            source={item.source}
                            ownerId={item.ownerId}
                            ownerName={item.ownerName}
                          />
                        </div>
                      )}

                      <div className={showOwnerTags ? "mb-2" : "mt-1.5 mb-2.5"}>
                        <ItemIcon name={item.name} isDir={item.isDir} large />
                      </div>

                      <div
                        className="text-[12.5px] font-medium text-slate-800 truncate w-full"
                        title={item.name}
                      >
                        {item.name}
                      </div>

                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {item.isDir
                          ? item.isShareRoot && item.size > 0
                            ? formatBytes(item.size)
                            : "文件夹"
                          : formatBytes(item.size)}
                      </div>

                      {/* Bottom per-item indicator: 本机 / 小绿点 / 小灰点 / 小进度条 */}
                      <div className="mt-2.5 w-full flex justify-center min-h-[16px] items-center">
                        <SyncStatusIndicator state={vis.state} progressPct={vis.pct} compact />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              /* File List View */
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-slate-50/95 backdrop-blur-xs border-b border-slate-200/80 text-[11.5px] font-semibold text-slate-500">
                  <tr>
                    {!isViewingLocal && (
                      <th className="w-10 pl-5 py-2.5">
                        <button
                          type="button"
                          onClick={toggleSelectAll}
                          className="text-slate-400 hover:text-indigo-600 cursor-pointer flex items-center"
                          title="全选可同步项"
                        >
                          {selectedKeys.size === selectableItems.length &&
                          selectableItems.length > 0 ? (
                            <CheckSquare className="w-4 h-4 text-indigo-600" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      </th>
                    )}
                    <th className={`py-2.5 ${isViewingLocal ? "pl-5 pr-2" : "px-2"}`}>名称</th>
                    {showOwnerTags && <th className="py-2.5 px-3 w-36">来源</th>}
                    <th className="py-2.5 px-3 w-28">状态</th>
                    <th className="py-2.5 px-3 w-24 text-right">大小</th>
                    <th className="py-2.5 px-3 w-36 text-right">修改时间</th>
                    <th className="py-2.5 pr-5 pl-3 w-24 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[13px]">
                  {filteredItems.map((item) => {
                    const checked = selectedKeys.has(item.key);
                    const vis = getItemSyncVisual(item);
                    return (
                      <tr
                        key={item.key}
                        className={`group transition-colors ${
                          checked ? "bg-indigo-50/50" : "hover:bg-slate-50/90"
                        }`}
                      >
                        {!isViewingLocal && (
                          <td className="pl-5 py-2.5">
                            {item.source === "peer" ? (
                              <button
                                type="button"
                                onClick={() => toggleSelect(item.key)}
                                className="text-slate-400 hover:text-indigo-600 cursor-pointer flex items-center"
                              >
                                {checked ? (
                                  <CheckSquare className="w-4 h-4 text-indigo-600" />
                                ) : (
                                  <Square className="w-4 h-4" />
                                )}
                              </button>
                            ) : (
                              <span className="inline-block w-4" />
                            )}
                          </td>
                        )}
                        <td
                          className={`py-2.5 max-w-[260px] ${
                            isViewingLocal ? "pl-5 pr-2" : "px-2"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleOpenItem(item)}
                            className="flex items-center gap-2.5 text-left w-full min-w-0 cursor-pointer"
                          >
                            <ItemIcon name={item.name} isDir={item.isDir} />
                            <span
                              className={`truncate ${
                                item.isDir
                                  ? "font-medium text-slate-900 group-hover:text-indigo-700"
                                  : "text-slate-700"
                              }`}
                              title={item.name}
                            >
                              {item.name}
                            </span>
                          </button>
                        </td>
                        {showOwnerTags && (
                          <td className="py-2.5 px-3">
                            <OwnerTagBadge
                              source={item.source}
                              ownerId={item.ownerId}
                              ownerName={item.ownerName}
                            />
                          </td>
                        )}
                        <td className="py-2.5 px-3">
                          <SyncStatusIndicator state={vis.state} progressPct={vis.pct} />
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-[12px] text-slate-500">
                          {item.isDir ? "文件夹" : formatBytes(item.size)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-[11.5px] text-slate-400">
                          {item.mtimeMs > 0 ? formatDateTime(item.mtimeMs) : "-"}
                        </td>
                        <td className="py-2.5 pr-5 pl-3 text-right">
                          {item.source === "local" ? (
                            item.localPath && (
                              <button
                                type="button"
                                onClick={() => item.localPath && onOpenLocalPath(item.localPath)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors cursor-pointer"
                              >
                                <FolderOpen className="w-3 h-3" />
                                打开
                              </button>
                            )
                          ) : vis.state === "synced" && item.localPath && !item.isDir ? (
                            <button
                              type="button"
                              onClick={() => item.localPath && onOpenLocalPath(item.localPath)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 transition-colors cursor-pointer"
                            >
                              <FolderOpen className="w-3 h-3" />
                              打开
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                if (item.isDir) {
                                  onSyncFolder(item.ownerId, item.shareId, item.relPath);
                                } else {
                                  onSyncSelection(item.ownerId, [
                                    {
                                      share_id: item.shareId,
                                      rel_path: item.relPath,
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
          activeJob={primaryActiveJob}
          activeJobCount={activeJobs.length}
          lastCompletedJob={lastCompletedJob}
          autoSyncEnabled={
            Boolean(status?.auto_sync_enabled) || peers.some((p) => p.auto_sync_enabled)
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
  activeJobCount: number;
  lastCompletedJob: SyncJobSnapshot | null;
  autoSyncEnabled: boolean;
  intervalSecs: number;
  downloadDir: string;
  onCancelJob: (jobId: string) => Promise<void>;
  onOpenPath: (path: string) => Promise<void>;
}

const BottomSyncProgressBar: React.FC<BottomSyncProgressBarProps> = ({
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
