import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  Download,
  FilePlus2,
  FolderInput,
  FolderOpen,
  HardDriveDownload,
  LayoutGrid,
  List,
  Loader2,
  RefreshCw,
  RotateCw,
  Search,
} from "lucide-react";
import { api } from "../api";
import type {
  DrillContext,
  ItemSyncVisual,
  LocalNodeStatus,
  PeerInfo,
  SidebarScope,
  SortDirection,
  SortField,
  SyncJobSnapshot,
  SyncSelectionItem,
  UnifiedItem,
  ViewMode,
} from "../types";
import { calcJobProgressPercent } from "../utils/format";
import { BottomSyncBar } from "./BottomSyncBar";
import { OwnerTagBadge } from "./FileBadges";
import { FileBrowserGrid } from "./FileBrowserGrid";
import { FileBrowserTable } from "./FileBrowserTable";
import { FileContextMenu, type ContextMenuItem } from "./FileContextMenu";
import { LanSidebar } from "./LanSidebar";

interface LanFilesViewProps {
  status: LocalNodeStatus | null;
  peers: PeerInfo[];
  activeJobs: SyncJobSnapshot[];
  lastCompletedJob: SyncJobSnapshot | null;
  failedFiles: Record<string, string>;
  failedJob: SyncJobSnapshot | null;
  onSyncPeer: (peerId: string, force?: boolean) => Promise<void>;
  onSyncAllPeers: () => Promise<void>;
  onSyncFolder: (
    peerId: string,
    shareId: string,
    relPath: string,
    force?: boolean
  ) => Promise<void>;
  onSyncSelection: (
    peerId: string,
    items: SyncSelectionItem[],
    force?: boolean
  ) => Promise<void>;
  onRetryFailedJob: (job: SyncJobSnapshot) => Promise<void>;
  onDismissFailedJob: () => void;
  onImportFiles: (targetRelDir: string) => Promise<void>;
  onCancelJob: (jobId: string) => Promise<void>;
  onRefreshBroadcast: () => Promise<void>;
  onOpenLocalPath: (path: string) => Promise<void>;
  onNotifyError: (title: string, msg: string) => void;
}

export const LanFilesView: React.FC<LanFilesViewProps> = ({
  status,
  peers,
  activeJobs,
  lastCompletedJob,
  failedFiles,
  failedJob,
  onSyncPeer,
  onSyncAllPeers,
  onSyncFolder,
  onSyncSelection,
  onRetryFailedJob,
  onDismissFailedJob,
  onImportFiles,
  onCancelJob,
  onRefreshBroadcast,
  onOpenLocalPath,
  onNotifyError,
}) => {
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [scope, setScope] = useState<SidebarScope>({ kind: "all" });
  const [drill, setDrill] = useState<DrillContext | null>(null);
  const [items, setItems] = useState<UnifiedItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [partialWarning, setPartialWarning] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    header?: string;
    items: ContextMenuItem[];
  } | null>(null);

  const selectedPeer = useMemo(
    () => (scope.kind === "peer" ? peers.find((p) => p.node_id === scope.peerId) ?? null : null),
    [peers, scope]
  );

  // Fall back cleanly to "全部共享" if the currently viewed single peer goes offline
  useEffect(() => {
    if (scope.kind === "peer" && !peers.some((p) => p.node_id === scope.peerId)) {
      setScope({ kind: "all" });
      setDrill(null);
    }
  }, [peers, scope]);

  const totalAllFilesCount = useMemo(
    () => (status?.total_shared_files ?? 0) + peers.reduce((sum, p) => sum + p.file_count, 0),
    [status?.total_shared_files, peers]
  );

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
        if (targetDrill) {
          if (targetDrill.source === "local") {
            setItems(await fetchLocalItems(targetDrill.relPath));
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

        if (targetScope.kind === "mine") {
          setItems(await fetchLocalItems(""));
          return;
        }

        if (targetScope.kind === "peer") {
          const peer = currentPeers.find((p) => p.node_id === targetScope.peerId);
          setItems(peer ? await fetchPeerRootItems(peer) : []);
          return;
        }

        // Aggregated "全部共享": fetch local + all online peers concurrently
        const [localItems, peerSettled] = await Promise.all([
          fetchLocalItems("").catch(() => [] as UnifiedItem[]),
          Promise.allSettled(
            currentPeers.map((peer) => fetchPeerRootItems(peer).then((entries) => entries))
          ),
        ]);

        const merged: UnifiedItem[] = [...localItems];
        const failedPeers: string[] = [];
        peerSettled.forEach((res, idx) => {
          if (res.status === "fulfilled") {
            merged.push(...res.value);
          } else if (currentPeers[idx]) {
            failedPeers.push(currentPeers[idx].device_name);
          }
        });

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

  useEffect(() => {
    loadCurrentView(scope, drill, peers, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, drill]);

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

  const getItemVisual = useCallback(
    (item: UnifiedItem): ItemSyncVisual => {
      if (item.source === "local") return { state: "local", pct: 100 };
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
          return {
            state: "syncing",
            pct: calcJobProgressPercent(job.transferred_bytes, job.total_bytes, job.status),
          };
        }
        const finishedInJob = job.recent_files.some(
          (r) =>
            (r.share_id ? r.share_id === item.shareId : r.share_name === item.shareName) &&
            r.rel_path === item.relPath &&
            (r.status === "completed" || r.status === "skipped")
        );
        if (finishedInJob) return { state: "synced", pct: 100 };
      }

      // Check per-file or descendant-folder failure record
      const directErr = failedFiles[item.key];
      if (directErr) {
        return { state: "failed", pct: 0, error: directErr };
      }
      if (item.isDir) {
        const folderPrefix = item.isShareRoot
          ? `peer:${item.ownerId}:${item.shareId}:`
          : `${item.key}/`;
        const childErrKey = Object.keys(failedFiles).find((k) => k.startsWith(folderPrefix));
        if (childErrKey) {
          return { state: "failed", pct: 0, error: failedFiles[childErrKey] };
        }
      }

      return { state: item.synced ? "synced" : "unsynced", pct: item.synced ? 100 : 0 };
    },
    [activeJobs, failedFiles]
  );

  const handleToggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      // Default to newest-first for mtime, largest-first for size, A-Z for name
      setSortDir(field === "name" ? "asc" : "desc");
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base = q
      ? items.filter(
          (i) => i.name.toLowerCase().includes(q) || i.ownerName.toLowerCase().includes(q)
        )
      : [...items];

    const factor = sortDir === "asc" ? 1 : -1;
    base.sort((a, b) => {
      if (sortField === "mtime") {
        if (a.mtimeMs !== b.mtimeMs) return (a.mtimeMs - b.mtimeMs) * factor;
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "zh-CN");
      }
      if (sortField === "size") {
        if (a.isDir !== b.isDir) return a.isDir ? 1 : -1;
        if (a.size !== b.size) return (a.size - b.size) * factor;
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "zh-CN");
      }
      // Default "name": folders first, then alphabetical
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "zh-CN") * factor;
    });
    return base;
  }, [items, searchQuery, sortField, sortDir]);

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

  const handleSyncItem = (item: UnifiedItem, force = false) => {
    if (item.source !== "peer") return;
    if (item.isDir) {
      onSyncFolder(item.ownerId, item.shareId, item.relPath, force);
    } else {
      onSyncSelection(
        item.ownerId,
        [{ share_id: item.shareId, rel_path: item.relPath, is_dir: false }],
        force
      );
    }
  };

  const handleSyncSelected = async () => {
    const chosen = items.filter((i) => i.source === "peer" && selectedKeys.has(i.key));
    if (chosen.length === 0) return;
    const byPeer = new Map<string, SyncSelectionItem[]>();
    for (const item of chosen) {
      const list = byPeer.get(item.ownerId) ?? [];
      list.push({ share_id: item.shareId, rel_path: item.relPath, is_dir: item.isDir });
      byPeer.set(item.ownerId, list);
    }
    for (const [peerId, sel] of byPeer.entries()) {
      await onSyncSelection(peerId, sel, false);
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
    const vis = getItemVisual(item);
    if (vis.state === "failed") {
      // Clicking a failed file immediately retries syncing it!
      handleSyncItem(item, true);
    } else if (vis.state === "synced" && item.localPath) {
      onOpenLocalPath(item.localPath);
    } else {
      handleSyncItem(item, false);
    }
  };

  const handleItemContextMenu = (e: React.MouseEvent, item: UnifiedItem) => {
    e.preventDefault();
    e.stopPropagation();
    const vis = getItemVisual(item);
    const menuItems: ContextMenuItem[] = [];

    if (item.isDir) {
      menuItems.push({
        id: "open-dir",
        label: "进入文件夹",
        icon: <FolderInput className="w-3.5 h-3.5" />,
        onClick: () =>
          setDrill({
            source: item.source,
            ownerId: item.ownerId,
            ownerName: item.ownerName,
            shareId: item.shareId,
            shareName: item.shareName,
            relPath: item.relPath,
          }),
      });
    }

    if (item.source === "local") {
      if (item.localPath) {
        menuItems.push({
          id: "open-local",
          label: item.isDir ? "在文件管理器中打开" : "打开本地文件",
          icon: <FolderOpen className="w-3.5 h-3.5" />,
          onClick: () => item.localPath && onOpenLocalPath(item.localPath),
        });
      }
    } else {
      if (vis.state === "failed") {
        menuItems.push({
          id: "retry",
          label: item.isDir ? "重试同步此目录" : "重新同步（重试）",
          icon: <RotateCw className="w-3.5 h-3.5" />,
          tone: "danger",
          onClick: () => handleSyncItem(item, true),
        });
      } else if (vis.state === "synced") {
        if (item.localPath) {
          menuItems.push({
            id: "open-synced",
            label: item.isDir ? "打开本地已同步目录" : "打开本地文件",
            icon: <FolderOpen className="w-3.5 h-3.5" />,
            tone: "primary",
            onClick: () => item.localPath && onOpenLocalPath(item.localPath),
          });
        }
        menuItems.push({
          id: "force-resync",
          label: item.isDir ? "强制重新同步此目录" : "重新同步（覆盖本地）",
          icon: <RotateCw className="w-3.5 h-3.5" />,
          dividerBefore: Boolean(item.localPath),
          onClick: () => handleSyncItem(item, true),
        });
      } else {
        menuItems.push({
          id: "sync-now",
          label: item.isDir ? "同步整个目录" : "同步到本地",
          icon: <Download className="w-3.5 h-3.5" />,
          tone: "primary",
          onClick: () => handleSyncItem(item, false),
        });
        if (item.isDir) {
          menuItems.push({
            id: "force-sync-dir",
            label: "强制重新同步（覆盖本地）",
            icon: <RotateCw className="w-3.5 h-3.5" />,
            onClick: () => handleSyncItem(item, true),
          });
        }
      }
    }

    if (menuItems.length > 0) {
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        header: item.name,
        items: menuItems,
      });
    }
  };

  const handlePeerContextMenu = (e: React.MouseEvent, peer: PeerInfo) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      header: `${peer.device_name} (@${peer.username})`,
      items: [
        {
          id: "sync-peer",
          label: "增量同步此电脑",
          icon: <HardDriveDownload className="w-3.5 h-3.5" />,
          tone: "primary",
          onClick: () => onSyncPeer(peer.node_id, false),
        },
        {
          id: "force-sync-peer",
          label: "强制重新同步全部文件",
          icon: <RotateCw className="w-3.5 h-3.5" />,
          onClick: () => onSyncPeer(peer.node_id, true),
        },
      ],
    });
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
    if (!drill?.relPath) return [];
    const parts = drill.relPath.split("/").filter(Boolean);
    return parts.map((name, idx) => ({ name, relPath: parts.slice(0, idx + 1).join("/") }));
  }, [drill]);

  const showOwnerTags = scope.kind === "all" && drill === null;
  const isViewingLocal = scope.kind === "mine" || drill?.source === "local";
  const currentLocalDir = useMemo(() => {
    if (!status?.shared_folder_path) return "";
    return drill?.source === "local" && drill.relPath
      ? `${status.shared_folder_path}/${drill.relPath}`
      : status.shared_folder_path;
  }, [status?.shared_folder_path, drill]);

  const hasAnyFailed = Object.keys(failedFiles).length > 0;

  const showBottomBar =
    Boolean(primaryActiveJob) ||
    Boolean(failedJob) ||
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
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <LanSidebar
          status={status}
          peers={peers}
          scope={scope}
          totalAllFilesCount={totalAllFilesCount}
          onSelectScope={handleSelectScope}
          onRefreshBroadcast={onRefreshBroadcast}
          onPeerContextMenu={handlePeerContextMenu}
        />

        {/* Right File Browser Canvas */}
        <div className="flex-1 flex flex-col min-w-0 bg-white overflow-hidden">
          <header className="shrink-0 px-5 py-3 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
            {/* Breadcrumb Trail */}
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

            {/* Toolbar Controls */}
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
                  {currentLocalDir && (
                    <button
                      type="button"
                      onClick={() => onOpenLocalPath(currentLocalDir)}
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
                (selectedPeer || drill?.source === "peer") && (
                  <button
                    type="button"
                    disabled={Boolean(selectedPeer?.is_syncing)}
                    onClick={() => {
                      if (drill?.source === "peer") {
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

          {/* Status Legend Bar */}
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
              {hasAnyFailed && (
                <span className="inline-flex items-center gap-1.5 text-rose-600">
                  <span className="w-2 h-2 rounded-full bg-rose-500" />
                  失败（点选/右键重试）
                </span>
              )}
            </div>
          </div>

          {/* Content Canvas */}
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
                    {currentLocalDir && (
                      <button
                        type="button"
                        onClick={() => onOpenLocalPath(currentLocalDir)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12.5px] font-medium text-slate-600 border border-slate-200 hover:bg-slate-50 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        打开共享目录
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : viewMode === "grid" ? (
              <FileBrowserGrid
                items={filteredItems}
                showOwnerTags={showOwnerTags}
                selectedKeys={selectedKeys}
                getItemVisual={getItemVisual}
                onToggleSelect={toggleSelect}
                onOpenItem={handleOpenItem}
                onSyncItem={handleSyncItem}
                onItemContextMenu={handleItemContextMenu}
              />
            ) : (
              <FileBrowserTable
                items={filteredItems}
                isViewingLocal={isViewingLocal}
                showOwnerTags={showOwnerTags}
                selectedKeys={selectedKeys}
                allSelectableChecked={
                  selectableItems.length > 0 && selectedKeys.size === selectableItems.length
                }
                sortField={sortField}
                sortDir={sortDir}
                onToggleSort={handleToggleSort}
                getItemVisual={getItemVisual}
                onToggleSelect={toggleSelect}
                onToggleSelectAll={toggleSelectAll}
                onOpenItem={handleOpenItem}
                onSyncItem={handleSyncItem}
                onOpenLocalPath={onOpenLocalPath}
                onItemContextMenu={handleItemContextMenu}
              />
            )}
          </div>
        </div>
      </div>

      {showBottomBar && (
        <BottomSyncBar
          activeJob={primaryActiveJob}
          activeJobCount={activeJobs.length}
          lastCompletedJob={lastCompletedJob}
          failedJob={failedJob}
          autoSyncEnabled={
            Boolean(status?.auto_sync_enabled) || peers.some((p) => p.auto_sync_enabled)
          }
          intervalSecs={status?.auto_sync_interval_secs ?? 15}
          downloadDir={status?.download_dir ?? ""}
          onCancelJob={onCancelJob}
          onRetryFailedJob={onRetryFailedJob}
          onDismissFailedJob={onDismissFailedJob}
          onOpenPath={onOpenLocalPath}
        />
      )}

      {contextMenu && (
        <FileContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          header={contextMenu.header}
          items={contextMenu.items}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
};
