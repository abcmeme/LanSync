export type ConflictStrategy = "overwrite" | "keep_both";

export type SyncTrigger =
  | "manual_file"
  | "manual_selection"
  | "manual_folder"
  | "manual_peer"
  | "auto_sync";

export type SyncJobStatus =
  | "scanning"
  | "syncing"
  | "completed"
  | "completed_with_errors"
  | "cancelled"
  | "failed";

export type SyncFileStatus =
  | "pending"
  | "transferring"
  | "completed"
  | "skipped"
  | "failed"
  | "cancelled";

export interface LocalNetworkInterface {
  name: string;
  ip: string;
  broadcast: string | null;
}

export interface LocalNodeStatus {
  node_id: string;
  username: string;
  device_name: string;
  detected_username: string;
  detected_device_name: string;
  os: string;
  share_code: string;
  shared_folder_path: string;
  shared_folder_enabled: boolean;
  shared_folder_exists: boolean;
  sync_to_shared_folder: boolean;
  download_dir: string;
  auto_sync_enabled: boolean;
  auto_sync_interval_secs: number;
  conflict_strategy: ConflictStrategy;
  udp_port: number;
  tcp_port: number;
  discovery_active: boolean;
  catalog_rev: number;
  total_shared_files: number;
  total_shared_bytes: number;
  interfaces: LocalNetworkInterface[];
  auto_sync_peers: Record<string, boolean>;
}

export interface PeerInfo {
  node_id: string;
  username: string;
  device_name: string;
  os: string;
  ip: string;
  tcp_port: number;
  catalog_rev: number;
  share_count: number;
  file_count: number;
  total_bytes: number;
  last_seen_ms: number;
  auto_sync_enabled: boolean;
  last_synced_at_ms: number | null;
  last_synced_rev: number | null;
  is_syncing: boolean;
}

export interface RemoteShareInfo {
  id: string;
  name: string;
  file_count: number;
  total_bytes: number;
  synced: boolean;
  local_path: string | null;
}

export interface RemoteDirEntry {
  name: string;
  rel_path: string;
  is_dir: boolean;
  size: number;
  mtime_ms: number;
  synced: boolean;
  local_path: string | null;
}

export interface RemoteTreeResponse {
  share_id: string;
  share_name: string;
  current_path: string;
  entries: RemoteDirEntry[];
}

export interface SyncSelectionItem {
  share_id: string;
  rel_path: string;
  is_dir: boolean;
}

export interface SyncFileRecord {
  share_id: string;
  share_name: string;
  rel_path: string;
  size: number;
  status: SyncFileStatus;
  local_path: string | null;
  error: string | null;
}

export interface SyncJobSnapshot {
  job_id: string;
  trigger: SyncTrigger;
  peer_id: string;
  peer_device_name: string;
  peer_username: string;
  target_dir: string;
  status: SyncJobStatus;
  total_files: number;
  completed_files: number;
  skipped_files: number;
  failed_files: number;
  total_bytes: number;
  transferred_bytes: number;
  speed_bps: number;
  eta_secs: number | null;
  current_file: string | null;
  current_share_id: string | null;
  current_rel_path: string | null;
  current_file_bytes: number;
  current_file_total: number;
  started_at_ms: number;
  finished_at_ms: number | null;
  error_message: string | null;
  recent_files: SyncFileRecord[];
}

export interface ToastMessage {
  id: string;
  kind: "success" | "info" | "warning" | "error";
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
}

export type ViewMode = "grid" | "list";

export type SortField = "name" | "mtime" | "size";
export type SortDirection = "asc" | "desc";

export type SidebarScope =
  | { kind: "mine" }
  | { kind: "all" }
  | { kind: "peer"; peerId: string };

export interface DrillContext {
  source: "local" | "peer";
  ownerId: string;
  ownerName: string;
  shareId: string;
  shareName: string;
  relPath: string;
}

export interface UnifiedItem {
  key: string;
  source: "local" | "peer";
  ownerId: string;
  ownerName: string;
  shareId: string;
  shareName: string;
  name: string;
  relPath: string;
  isDir: boolean;
  isShareRoot?: boolean;
  size: number;
  mtimeMs: number;
  synced: boolean;
  localPath: string | null;
}

export interface ItemSyncVisual {
  state: "local" | "synced" | "unsynced" | "syncing" | "failed";
  pct: number;
  error?: string;
}
