import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { LanFilesView } from "./components/LanFilesView";
import { SettingsView } from "./components/SettingsView";
import { Sidebar, type NavTab } from "./components/Sidebar";
import { ToastContainer } from "./components/ToastContainer";
import type {
  ConflictStrategy,
  LocalNodeStatus,
  PeerInfo,
  SyncJobSnapshot,
  ToastMessage,
} from "./types";
import { formatBytes } from "./utils/format";

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("lan");
  const [status, setStatus] = useState<LocalNodeStatus | null>(null);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [activeJobs, setActiveJobs] = useState<SyncJobSnapshot[]>([]);
  const [lastCompletedJob, setLastCompletedJob] = useState<SyncJobSnapshot | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    const timer = toastTimers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimers.current.delete(id);
    }
  }, []);

  const pushToast = useCallback(
    (msg: Omit<ToastMessage, "id">, durationMs = 4500) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [{ ...msg, id }, ...prev].slice(0, 3));
      const timer = setTimeout(() => dismissToast(id), durationMs);
      toastTimers.current.set(id, timer);
    },
    [dismissToast]
  );

  const loadInitialData = useCallback(async () => {
    try {
      const [st, pr, active, hist] = await Promise.all([
        api.getStatus(),
        api.listPeers(),
        api.listActiveJobs(),
        api.listSyncHistory(),
      ]);
      setStatus(st);
      setPeers(pr);
      setActiveJobs(active);
      setLastCompletedJob(hist[0] ?? null);
    } catch (err) {
      pushToast({
        kind: "error",
        title: "初始化引擎状态失败",
        description: String(err),
      });
    }
  }, [pushToast]);

  useEffect(() => {
    loadInitialData();

    let unlisteners: Array<() => void> = [];
    let cancelled = false;

    (async () => {
      const u1 = await api.onPeersUpdated((nextPeers) => {
        if (!cancelled) setPeers(nextPeers);
      });
      const u2 = await api.onSyncProgress((job) => {
        if (cancelled) return;
        setActiveJobs((prev) => {
          const idx = prev.findIndex((j) => j.job_id === job.job_id);
          if (idx === -1) return [job, ...prev];
          const copy = [...prev];
          copy[idx] = job;
          return copy;
        });
      });
      const u3 = await api.onSyncCompleted((job) => {
        if (cancelled) return;
        setActiveJobs((prev) => prev.filter((j) => j.job_id !== job.job_id));
        setLastCompletedJob(job);

        if (job.status === "completed") {
          const desc =
            job.completed_files === 0 && job.skipped_files > 0
              ? `来自 ${job.peer_device_name} 的文件均已是最新。`
              : `已同步 ${job.completed_files} 个文件（${formatBytes(job.transferred_bytes)}）${
                  job.skipped_files > 0 ? `，跳过最新 ${job.skipped_files} 个` : ""
                }`;
          pushToast(
            {
              kind: "success",
              title: job.trigger === "auto_sync" ? "自动同步完成" : "同步完成",
              description: desc,
              actionLabel: "打开目录",
              onAction: () => {
                api.openLocalPath(job.target_dir).catch(() => {});
              },
            },
            5500
          );
        } else if (job.status === "completed_with_errors") {
          pushToast({
            kind: "warning",
            title: "同步部分完成",
            description: `成功 ${job.completed_files} 个，失败 ${job.failed_files} 个。`,
          });
        } else if (job.status === "failed") {
          pushToast({
            kind: "error",
            title: "同步失败",
            description: job.error_message ?? `与 ${job.peer_device_name} 的同步失败`,
          });
        }
      });
      const u4 = await api.onCatalogUpdated(async () => {
        if (cancelled) return;
        const st = await api.getStatus();
        if (!cancelled) setStatus(st);
      });
      const u5 = await api.onConfigUpdated((nextStatus) => {
        if (!cancelled) setStatus(nextStatus);
      });

      if (cancelled) {
        [u1, u2, u3, u4, u5].forEach((fn) => fn());
      } else {
        unlisteners = [u1, u2, u3, u4, u5];
      }
    })();

    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [loadInitialData, pushToast]);

  const handleUpdateIdentity = async (username: string, deviceName: string) => {
    try {
      const next = await api.updateIdentity(username, deviceName);
      setStatus(next);
      pushToast({
        kind: "success",
        title: "本机身份已更新",
        description: `${next.device_name} (@${next.username})`,
      });
    } catch (err) {
      pushToast({ kind: "error", title: "保存身份失败", description: String(err) });
    }
  };

  const handleSaveShareCode = async (code: string) => {
    try {
      const next = await api.updateShareCode(code);
      setStatus(next);
      pushToast({
        kind: "success",
        title: code ? "共享码已生效" : "已清空共享码",
        description: code ? `当前共享码：${code}` : "设置共享码后将重新加入局域网发现",
      });
    } catch (err) {
      pushToast({ kind: "error", title: "更新共享码失败", description: String(err) });
    }
  };

  const handleUpdateSettings = async (params: {
    downloadDir?: string;
    syncToSharedFolder?: boolean;
    autoSyncEnabled?: boolean;
    autoSyncIntervalSecs?: number;
    conflictStrategy?: ConflictStrategy;
  }) => {
    try {
      const next = await api.updateSettings(params);
      setStatus(next);
      if (params.downloadDir) {
        pushToast({ kind: "success", title: "同步保存位置已更新", description: next.download_dir });
      } else if (params.syncToSharedFolder) {
        pushToast({
          kind: "success",
          title: "已恢复默认同步位置",
          description: `将保存在共享文件夹内：${next.download_dir}`,
        });
      }
    } catch (err) {
      pushToast({ kind: "error", title: "保存设置失败", description: String(err) });
    }
  };

  const handleTogglePeerAutoSync = async (peerId: string, enabled: boolean) => {
    try {
      const next = await api.setPeerAutoSync(peerId, enabled);
      setStatus(next);
    } catch (err) {
      pushToast({ kind: "error", title: "切换自动同步失败", description: String(err) });
    }
  };

  const handleChangeSharedFolder = async () => {
    try {
      const picked = await api.pickDirectory("选择共享文件夹");
      if (!picked) return;
      const next = await api.setSharedFolder(picked);
      setStatus(next);
      pushToast({
        kind: "success",
        title: "共享文件夹已更新",
        description: next.sync_to_shared_folder
          ? `${next.shared_folder_path}（本地同步位置已自动同步更新）`
          : next.shared_folder_path,
      });
    } catch (err) {
      pushToast({ kind: "error", title: "更改共享文件夹失败", description: String(err) });
    }
  };

  const handleToggleSharingEnabled = async (enabled: boolean) => {
    try {
      const next = await api.setSharingEnabled(enabled);
      setStatus(next);
    } catch (err) {
      pushToast({ kind: "error", title: "切换共享状态失败", description: String(err) });
    }
  };

  const handleChangeDownloadDir = async () => {
    const picked = await api.pickDirectory("另选本地同步保存位置");
    if (!picked) return;
    await handleUpdateSettings({ downloadDir: picked, syncToSharedFolder: false });
  };

  const handleImportFiles = async (targetRelDir: string) => {
    try {
      const picked = await api.pickFiles("选择要放入共享文件夹的文件");
      if (picked.length === 0) return;
      const count = await api.importFilesToShared(picked, targetRelDir);
      setStatus(await api.getStatus());
      if (count > 0) {
        pushToast({
          kind: "success",
          title: `已添加 ${count} 个文件到我的共享`,
          description: "已自动广播通知同组局域网电脑",
        });
      }
    } catch (err) {
      pushToast({ kind: "error", title: "添加文件失败", description: String(err) });
    }
  };

  const handleSyncAllPeers = async () => {
    try {
      const jobs = await api.syncAllPeers();
      if (jobs.length === 0) {
        pushToast({ kind: "info", title: "暂无可同步的在线电脑" });
      }
    } catch (err) {
      pushToast({ kind: "error", title: "无法启动全部同步", description: String(err) });
    }
  };

  const handleOpenPath = async (path: string) => {
    try {
      await api.openLocalPath(path);
    } catch (err) {
      pushToast({ kind: "error", title: "无法打开目录", description: String(err) });
    }
  };

  return (
    <div className="h-screen w-screen flex bg-slate-50 text-slate-900 overflow-hidden">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        status={status}
        peerCount={peers.length}
        isSyncing={activeJobs.length > 0}
      />

      <main className="flex-1 min-w-0 h-full overflow-hidden">
        {activeTab === "lan" ? (
          <LanFilesView
            status={status}
            peers={peers}
            activeJobs={activeJobs}
            lastCompletedJob={lastCompletedJob}
            onSyncPeer={async (peerId) => {
              try {
                await api.syncPeer(peerId);
              } catch (err) {
                pushToast({ kind: "error", title: "无法启动同步", description: String(err) });
              }
            }}
            onSyncAllPeers={handleSyncAllPeers}
            onSyncFolder={async (peerId, shareId, relPath) => {
              try {
                await api.syncPeerFolder(peerId, shareId, relPath);
              } catch (err) {
                pushToast({ kind: "error", title: "无法启动目录同步", description: String(err) });
              }
            }}
            onSyncSelection={async (peerId, items) => {
              try {
                await api.syncPeerSelection(peerId, items);
              } catch (err) {
                pushToast({ kind: "error", title: "无法启动同步", description: String(err) });
              }
            }}
            onImportFiles={handleImportFiles}
            onCancelJob={async (jobId) => {
              await api.cancelSyncJob(jobId);
            }}
            onRefreshBroadcast={async () => {
              await api.triggerBroadcastNow();
              setStatus(await api.getStatus());
            }}
            onOpenLocalPath={handleOpenPath}
            onNotifyError={(title, description) =>
              pushToast({ kind: "error", title, description })
            }
          />
        ) : (
          <SettingsView
            status={status}
            peers={peers}
            onSaveShareCode={handleSaveShareCode}
            onUpdateIdentity={handleUpdateIdentity}
            onUpdateSettings={handleUpdateSettings}
            onTogglePeerAutoSync={handleTogglePeerAutoSync}
            onChangeSharedFolder={handleChangeSharedFolder}
            onToggleSharingEnabled={handleToggleSharingEnabled}
            onRescanCatalog={async () => {
              await api.rescanCatalog();
              setStatus(await api.getStatus());
              pushToast({ kind: "info", title: "已完成共享文件夹扫描" });
            }}
            onChangeDownloadDir={handleChangeDownloadDir}
            onOpenPath={handleOpenPath}
          />
        )}
      </main>

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
