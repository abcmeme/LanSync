import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type {
  ConflictStrategy,
  LocalNodeStatus,
  PeerInfo,
  RemoteShareInfo,
  RemoteTreeResponse,
  SharedFolderSummary,
  SyncJobSnapshot,
  SyncSelectionItem,
} from "./types";

export const api = {
  getStatus: () => invoke<LocalNodeStatus>("get_status"),

  updateIdentity: (username: string, deviceName: string) =>
    invoke<LocalNodeStatus>("update_identity", {
      username,
      deviceName,
    }),

  updateShareCode: (shareCode: string) =>
    invoke<LocalNodeStatus>("update_share_code", { shareCode }),

  setSharedFolder: (path: string) =>
    invoke<LocalNodeStatus>("set_shared_folder", { path }),

  setSharingEnabled: (enabled: boolean) =>
    invoke<LocalNodeStatus>("set_sharing_enabled", { enabled }),

  updateSettings: (params: {
    downloadDir?: string;
    syncToSharedFolder?: boolean;
    autoSyncEnabled?: boolean;
    autoSyncIntervalSecs?: number;
    conflictStrategy?: ConflictStrategy;
  }) =>
    invoke<LocalNodeStatus>("update_settings", {
      downloadDir: params.downloadDir ?? null,
      syncToSharedFolder: params.syncToSharedFolder ?? null,
      autoSyncEnabled: params.autoSyncEnabled ?? null,
      autoSyncIntervalSecs: params.autoSyncIntervalSecs ?? null,
      conflictStrategy: params.conflictStrategy ?? null,
    }),

  setPeerAutoSync: (peerId: string, enabled: boolean) =>
    invoke<LocalNodeStatus>("set_peer_auto_sync", { peerId, enabled }),

  listSharedFolders: () => invoke<SharedFolderSummary[]>("list_shared_folders"),

  addSharedFolder: (path: string, name?: string) =>
    invoke<SharedFolderSummary[]>("add_shared_folder", {
      path,
      name: name ?? null,
    }),

  removeSharedFolder: (shareId: string) =>
    invoke<SharedFolderSummary[]>("remove_shared_folder", { shareId }),

  toggleSharedFolder: (shareId: string, enabled: boolean) =>
    invoke<SharedFolderSummary[]>("toggle_shared_folder", { shareId, enabled }),

  renameSharedFolder: (shareId: string, name: string) =>
    invoke<SharedFolderSummary[]>("rename_shared_folder", { shareId, name }),

  rescanCatalog: () => invoke<void>("rescan_catalog"),

  listPeers: () => invoke<PeerInfo[]>("list_peers"),

  triggerBroadcastNow: () => invoke<void>("trigger_broadcast_now"),

  browseLocalTree: (relPath: string) =>
    invoke<RemoteTreeResponse>("browse_local_tree", { relPath }),

  importFilesToShared: (sourcePaths: string[], targetRelDir: string) =>
    invoke<number>("import_files_to_shared", { sourcePaths, targetRelDir }),

  syncAllPeers: () => invoke<string[]>("sync_all_peers"),

  browsePeerShares: (peerId: string) =>
    invoke<RemoteShareInfo[]>("browse_peer_shares", { peerId }),

  browsePeerTree: (peerId: string, shareId: string, relPath: string) =>
    invoke<RemoteTreeResponse>("browse_peer_tree", {
      peerId,
      shareId,
      relPath,
    }),

  syncPeer: (peerId: string) => invoke<string>("sync_peer", { peerId }),

  syncPeerFolder: (peerId: string, shareId: string, relPath: string) =>
    invoke<string>("sync_peer_folder", { peerId, shareId, relPath }),

  syncPeerSelection: (peerId: string, items: SyncSelectionItem[]) =>
    invoke<string>("sync_peer_selection", { peerId, items }),

  cancelSyncJob: (jobId: string) => invoke<boolean>("cancel_sync_job", { jobId }),

  listActiveJobs: () => invoke<SyncJobSnapshot[]>("list_active_jobs"),

  listSyncHistory: () => invoke<SyncJobSnapshot[]>("list_sync_history"),

  clearSyncHistory: () => invoke<void>("clear_sync_history"),

  openLocalPath: (path: string) => invoke<void>("open_local_path", { path }),

  pickDirectory: async (title: string): Promise<string | null> => {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title,
    });
    if (typeof selected === "string") {
      return selected;
    }
    return null;
  },

  pickFiles: async (title: string): Promise<string[]> => {
    const selected = await openDialog({
      directory: false,
      multiple: true,
      title,
    });
    if (Array.isArray(selected)) {
      return selected.filter((s): s is string => typeof s === "string");
    }
    if (typeof selected === "string") {
      return [selected];
    }
    return [];
  },

  onPeersUpdated: (cb: (peers: PeerInfo[]) => void): Promise<UnlistenFn> =>
    listen<PeerInfo[]>("lansync://peers-updated", (e) => cb(e.payload)),

  onSyncProgress: (cb: (job: SyncJobSnapshot) => void): Promise<UnlistenFn> =>
    listen<SyncJobSnapshot>("lansync://sync-progress", (e) => cb(e.payload)),

  onSyncCompleted: (cb: (job: SyncJobSnapshot) => void): Promise<UnlistenFn> =>
    listen<SyncJobSnapshot>("lansync://sync-completed", (e) => cb(e.payload)),

  onCatalogUpdated: (
    cb: (data: { catalog_rev: number; total_files: number; total_bytes: number }) => void
  ): Promise<UnlistenFn> =>
    listen("lansync://catalog-updated", (e) =>
      cb(e.payload as { catalog_rev: number; total_files: number; total_bytes: number })
    ),

  onConfigUpdated: (cb: (status: LocalNodeStatus) => void): Promise<UnlistenFn> =>
    listen<LocalNodeStatus>("lansync://config-updated", (e) => cb(e.payload)),
};
