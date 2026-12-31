//! Shared wire protocol messages, DTOs, and real-time events.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const PROTOCOL_VERSION: u8 = 1;
pub const DEFAULT_UDP_PORT: u16 = 45872;
pub const DEFAULT_TCP_PORT: u16 = 45873;
pub const DEFAULT_SHARE_CODE: &str = "LANSYNC-8888";

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConflictStrategy {
    /// Overwrite local backup copy when remote file changes (default).
    #[default]
    Overwrite,
    /// Preserve existing local file and save updated remote file with timestamp suffix.
    KeepBoth,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SharedFolder {
    pub id: String,
    pub name: String,
    pub path: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedFolderSummary {
    pub id: String,
    pub name: String,
    pub path: String,
    pub enabled: bool,
    pub exists: bool,
    pub file_count: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteShareInfo {
    pub id: String,
    pub name: String,
    pub file_count: u64,
    pub total_bytes: u64,
    #[serde(default)]
    pub synced: bool,
    #[serde(default)]
    pub local_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteDirEntry {
    pub name: String,
    /// Always POSIX forward-slash relative path inside the share
    pub rel_path: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime_ms: i64,
    #[serde(default)]
    pub synced: bool,
    #[serde(default)]
    pub local_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteTreeResponse {
    pub share_id: String,
    pub share_name: String,
    pub current_path: String,
    pub entries: Vec<RemoteDirEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteFileManifestItem {
    pub share_id: String,
    pub share_name: String,
    /// Always POSIX forward-slash relative path inside the share
    pub rel_path: String,
    pub size: u64,
    pub mtime_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteManifestResponse {
    pub node_id: String,
    pub catalog_rev: u64,
    pub files: Vec<RemoteFileManifestItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerNodeInfo {
    pub node_id: String,
    pub username: String,
    pub device_name: String,
    pub os: String,
    pub catalog_rev: u64,
    pub share_count: u64,
    pub file_count: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerInfo {
    pub node_id: String,
    pub username: String,
    pub device_name: String,
    pub os: String,
    pub ip: String,
    pub tcp_port: u16,
    pub catalog_rev: u64,
    pub share_count: u64,
    pub file_count: u64,
    pub total_bytes: u64,
    pub last_seen_ms: i64,
    pub auto_sync_enabled: bool,
    pub last_synced_at_ms: Option<i64>,
    pub last_synced_rev: Option<u64>,
    pub is_syncing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UdpBeacon {
    pub v: u8,
    #[serde(rename = "type")]
    pub msg_type: String,
    pub node_id: String,
    pub username: String,
    pub device_name: String,
    pub os: String,
    pub tcp_port: u16,
    pub catalog_rev: u64,
    pub share_count: u64,
    pub file_count: u64,
    pub total_bytes: u64,
    pub nonce: String,
    pub ts: i64,
    pub mac: String,
}

impl UdpBeacon {
    /// Deterministic canonical payload covered by the HMAC tag.
    pub fn canonical_payload(&self) -> String {
        format!(
            "v={}|t={}|id={}|u={}|d={}|os={}|p={}|rev={}|sc={}|fc={}|tb={}|n={}|ts={}",
            self.v,
            self.msg_type,
            self.node_id,
            self.username,
            self.device_name,
            self.os,
            self.tcp_port,
            self.catalog_rev,
            self.share_count,
            self.file_count,
            self.total_bytes,
            self.nonce,
            self.ts
        )
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SyncTrigger {
    ManualFile,
    ManualSelection,
    ManualFolder,
    ManualPeer,
    AutoSync,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SyncJobStatus {
    Scanning,
    Syncing,
    Completed,
    CompletedWithErrors,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SyncFileStatus {
    Pending,
    Transferring,
    Completed,
    Skipped,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncFileRecord {
    #[serde(default)]
    pub share_id: String,
    pub share_name: String,
    pub rel_path: String,
    pub size: u64,
    pub status: SyncFileStatus,
    pub local_path: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncJobSnapshot {
    pub job_id: String,
    pub trigger: SyncTrigger,
    pub peer_id: String,
    pub peer_device_name: String,
    pub peer_username: String,
    pub target_dir: String,
    pub status: SyncJobStatus,
    pub total_files: u64,
    pub completed_files: u64,
    pub skipped_files: u64,
    pub failed_files: u64,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub speed_bps: u64,
    pub eta_secs: Option<u64>,
    pub current_file: Option<String>,
    #[serde(default)]
    pub current_share_id: Option<String>,
    #[serde(default)]
    pub current_rel_path: Option<String>,
    pub current_file_bytes: u64,
    pub current_file_total: u64,
    pub started_at_ms: i64,
    pub finished_at_ms: Option<i64>,
    pub error_message: Option<String>,
    pub recent_files: Vec<SyncFileRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncSelectionItem {
    pub share_id: String,
    pub rel_path: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalNetworkInterface {
    pub name: String,
    pub ip: String,
    pub broadcast: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalNodeStatus {
    pub node_id: String,
    pub username: String,
    pub device_name: String,
    pub detected_username: String,
    pub detected_device_name: String,
    pub os: String,
    pub share_code: String,
    pub shared_folder_path: String,
    pub shared_folder_enabled: bool,
    pub shared_folder_exists: bool,
    pub sync_to_shared_folder: bool,
    pub download_dir: String,
    pub auto_sync_enabled: bool,
    pub auto_sync_interval_secs: u64,
    pub conflict_strategy: ConflictStrategy,
    pub udp_port: u16,
    pub tcp_port: u16,
    pub discovery_active: bool,
    pub catalog_rev: u64,
    pub total_shared_files: u64,
    pub total_shared_bytes: u64,
    pub interfaces: Vec<LocalNetworkInterface>,
    pub auto_sync_peers: HashMap<String, bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "event", content = "payload", rename_all = "snake_case")]
pub enum CoreEvent {
    PeersUpdated(Vec<PeerInfo>),
    SyncProgress(SyncJobSnapshot),
    SyncCompleted(SyncJobSnapshot),
    CatalogUpdated {
        catalog_rev: u64,
        total_files: u64,
        total_bytes: u64,
    },
    ConfigUpdated(LocalNodeStatus),
}
