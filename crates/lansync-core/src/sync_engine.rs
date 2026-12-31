//! Incremental pull/backup sync planner, transfer worker, and progress tracker.

use crate::catalog::{
    metadata_mtime_ms, rel_path_to_safe_local_buf, sanitize_path_component, SYNCED_DIR_MARKER,
};
use crate::client::{ClientError, PeerClient, PeerEndpoint};
use crate::config::AppConfig;
use crate::crypto::ShareKeys;
use crate::protocol::{
    ConflictStrategy, CoreEvent, PeerInfo, RemoteFileManifestItem, RemoteShareInfo,
    RemoteTreeResponse, SyncFileRecord, SyncFileStatus, SyncJobSnapshot, SyncJobStatus,
    SyncSelectionItem, SyncTrigger,
};
use chrono::{Local, Utc};
use filetime::FileTime;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, RwLock};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAX_HISTORY_ITEMS: usize = 100;
const MAX_RECENT_FILES_PER_JOB: usize = 120;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(100);
const MTIME_TOLERANCE_MS: i64 = 2000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncIndexEntry {
    pub size: u64,
    pub remote_mtime_ms: i64,
    pub sha256: String,
    pub local_path: String,
    pub synced_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PeerSyncMeta {
    pub last_synced_at_ms: i64,
    pub last_synced_rev: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SyncIndex {
    #[serde(default)]
    pub files: HashMap<String, SyncIndexEntry>,
    #[serde(default)]
    pub peers: HashMap<String, PeerSyncMeta>,
}

impl SyncIndex {
    pub fn file_key(peer_id: &str, share_id: &str, rel_path: &str) -> String {
        format!("{}|{}|{}", peer_id, share_id, rel_path)
    }

    pub fn load(config_dir: &Path) -> Self {
        let path = config_dir.join("sync_index.json");
        std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, config_dir: &Path) {
        let _ = std::fs::create_dir_all(config_dir);
        let target = config_dir.join("sync_index.json");
        let tmp = config_dir.join("sync_index.json.tmp");
        if let Ok(json) = serde_json::to_string_pretty(self) {
            if std::fs::write(&tmp, json).is_ok() {
                let _ = std::fs::rename(&tmp, &target);
            }
        }
    }
}

pub fn load_history(config_dir: &Path) -> Vec<SyncJobSnapshot> {
    let path = config_dir.join("history.json");
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_history(config_dir: &Path, history: &[SyncJobSnapshot]) {
    let _ = std::fs::create_dir_all(config_dir);
    let target = config_dir.join("history.json");
    let tmp = config_dir.join("history.json.tmp");
    if let Ok(json) = serde_json::to_string_pretty(history) {
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::rename(&tmp, &target);
        }
    }
}

struct ActiveJob {
    snapshot: SyncJobSnapshot,
    cancel: CancellationToken,
}

pub enum SyncScope {
    FullPeer,
    Folder { share_id: String, rel_path: String },
    Selection(Vec<SyncSelectionItem>),
}

pub struct SyncManager {
    config_dir: PathBuf,
    client: PeerClient,
    active_jobs: RwLock<HashMap<String, ActiveJob>>,
    active_peer_jobs: RwLock<HashSet<String>>,
    history: RwLock<Vec<SyncJobSnapshot>>,
    index: RwLock<SyncIndex>,
    event_tx: broadcast::Sender<CoreEvent>,
}

impl SyncManager {
    pub fn new(config_dir: PathBuf, event_tx: broadcast::Sender<CoreEvent>) -> Self {
        let index = SyncIndex::load(&config_dir);
        let history = load_history(&config_dir);
        Self {
            config_dir,
            client: PeerClient::new(),
            active_jobs: RwLock::new(HashMap::new()),
            active_peer_jobs: RwLock::new(HashSet::new()),
            history: RwLock::new(history),
            index: RwLock::new(index),
            event_tx,
        }
    }

    pub fn client(&self) -> &PeerClient {
        &self.client
    }

    pub async fn get_peer_sync_meta(&self, peer_id: &str) -> Option<PeerSyncMeta> {
        self.index.read().await.peers.get(peer_id).cloned()
    }

    pub async fn is_peer_syncing(&self, peer_id: &str) -> bool {
        self.active_peer_jobs.read().await.contains(peer_id)
    }

    pub async fn list_active_jobs(&self) -> Vec<SyncJobSnapshot> {
        let guard = self.active_jobs.read().await;
        let mut jobs: Vec<_> = guard.values().map(|a| a.snapshot.clone()).collect();
        jobs.sort_by_key(|j| std::cmp::Reverse(j.started_at_ms));
        jobs
    }

    pub async fn list_history(&self) -> Vec<SyncJobSnapshot> {
        self.history.read().await.clone()
    }

    pub async fn clear_history(&self) {
        let mut guard = self.history.write().await;
        guard.clear();
        save_history(&self.config_dir, &guard);
    }

    pub async fn cancel_job(&self, job_id: &str) -> bool {
        let guard = self.active_jobs.read().await;
        if let Some(job) = guard.get(job_id) {
            job.cancel.cancel();
            true
        } else {
            false
        }
    }

    pub async fn cancel_all(&self) {
        let guard = self.active_jobs.read().await;
        for job in guard.values() {
            job.cancel.cancel();
        }
    }

    pub fn peer_target_dir(download_dir: &str, peer: &PeerInfo) -> PathBuf {
        let dir_name = sanitize_path_component(&peer.device_name);
        Path::new(download_dir).join(dir_name)
    }

    /// Annotate each file/folder entry in a remote directory listing with whether it is synced locally.
    pub async fn annotate_tree_sync_status(
        &self,
        download_dir: &str,
        peer: &PeerInfo,
        tree: &mut RemoteTreeResponse,
    ) {
        let idx = self.index.read().await;
        let target_dir = Self::peer_target_dir(download_dir, peer);

        for entry in &mut tree.entries {
            let Ok(rel_buf) = rel_path_to_safe_local_buf(&entry.rel_path) else {
                continue;
            };
            let local_path = target_dir.join(rel_buf);
            if entry.is_dir {
                let prefix = format!("{}|{}|{}/", peer.node_id, tree.share_id, entry.rel_path);
                let has_indexed = idx.files.keys().any(|k| k.starts_with(&prefix));
                if local_path.is_dir() && has_indexed {
                    entry.synced = true;
                    entry.local_path = Some(local_path.to_string_lossy().to_string());
                }
            } else {
                let fake_manifest = RemoteFileManifestItem {
                    share_id: tree.share_id.clone(),
                    share_name: tree.share_name.clone(),
                    rel_path: entry.rel_path.clone(),
                    size: entry.size,
                    mtime_ms: entry.mtime_ms,
                };
                if is_local_file_up_to_date(&local_path, &peer.node_id, &fake_manifest, &idx) {
                    entry.synced = true;
                    entry.local_path = Some(local_path.to_string_lossy().to_string());
                }
            }
        }
    }

    /// Annotate remote top-level shared folders with local sync status.
    pub async fn annotate_shares_sync_status(
        &self,
        download_dir: &str,
        peer: &PeerInfo,
        shares: &mut [RemoteShareInfo],
    ) {
        let idx = self.index.read().await;
        let target_dir = Self::peer_target_dir(download_dir, peer);
        for share in shares.iter_mut() {
            let prefix = format!("{}|{}|", peer.node_id, share.id);
            let synced_count = idx.files.keys().filter(|k| k.starts_with(&prefix)).count() as u64;
            if share.file_count == 0 {
                share.synced = target_dir.is_dir();
            } else if target_dir.is_dir() && synced_count >= share.file_count {
                share.synced = true;
            }
            if target_dir.is_dir() {
                share.local_path = Some(target_dir.to_string_lossy().to_string());
            }
        }
    }

    /// Spawn a background sync job for a peer. Returns `Ok(Some(job_id))` if started,
    /// or `Ok(None)` if skipped (for example, auto-sync when peer already has an active job).
    /// When `force` is true, existing up-to-date local files are re-downloaded instead of skipped.
    #[allow(clippy::too_many_arguments)]
    pub async fn start_sync_job(
        self: &Arc<Self>,
        peer: PeerInfo,
        config: AppConfig,
        keys: ShareKeys,
        trigger: SyncTrigger,
        scope: SyncScope,
        force: bool,
        on_peer_state_change: Arc<dyn Fn() + Send + Sync>,
    ) -> Result<Option<String>, String> {
        // Prevent duplicate full/auto sync for the same peer
        {
            let mut active_peers = self.active_peer_jobs.write().await;
            if trigger == SyncTrigger::AutoSync && active_peers.contains(&peer.node_id) {
                return Ok(None);
            }
            if matches!(trigger, SyncTrigger::ManualPeer) && active_peers.contains(&peer.node_id) {
                return Err("该设备正在同步中，请稍候或先取消当前任务".to_string());
            }
            active_peers.insert(peer.node_id.clone());
        }

        let job_id = Uuid::new_v4().to_string();
        let cancel = CancellationToken::new();
        let effective_download_dir = config.effective_download_dir();
        let target_dir = Self::peer_target_dir(&effective_download_dir, &peer);
        let now_ms = Utc::now().timestamp_millis();

        let initial_snapshot = SyncJobSnapshot {
            job_id: job_id.clone(),
            trigger,
            peer_id: peer.node_id.clone(),
            peer_device_name: peer.device_name.clone(),
            peer_username: peer.username.clone(),
            target_dir: target_dir.to_string_lossy().to_string(),
            status: SyncJobStatus::Scanning,
            total_files: 0,
            completed_files: 0,
            skipped_files: 0,
            failed_files: 0,
            total_bytes: 0,
            transferred_bytes: 0,
            speed_bps: 0,
            eta_secs: None,
            current_file: None,
            current_share_id: None,
            current_rel_path: None,
            current_file_bytes: 0,
            current_file_total: 0,
            started_at_ms: now_ms,
            finished_at_ms: None,
            error_message: None,
            recent_files: Vec::new(),
        };

        {
            let mut active = self.active_jobs.write().await;
            active.insert(
                job_id.clone(),
                ActiveJob {
                    snapshot: initial_snapshot.clone(),
                    cancel: cancel.clone(),
                },
            );
        }

        on_peer_state_change();
        if trigger != SyncTrigger::AutoSync {
            let _ = self
                .event_tx
                .send(CoreEvent::SyncProgress(initial_snapshot));
        }

        let manager = Arc::clone(self);
        let job_id_clone = job_id.clone();
        tokio::spawn(async move {
            manager
                .execute_sync_job(
                    job_id_clone,
                    peer,
                    config,
                    keys,
                    trigger,
                    scope,
                    force,
                    target_dir,
                    cancel,
                    on_peer_state_change,
                )
                .await;
        });

        Ok(Some(job_id))
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_sync_job(
        self: Arc<Self>,
        job_id: String,
        peer: PeerInfo,
        config: AppConfig,
        keys: ShareKeys,
        trigger: SyncTrigger,
        scope: SyncScope,
        force: bool,
        target_dir: PathBuf,
        cancel: CancellationToken,
        on_peer_state_change: Arc<dyn Fn() + Send + Sync>,
    ) {
        let mut snapshot = {
            let guard = self.active_jobs.read().await;
            match guard.get(&job_id) {
                Some(a) => a.snapshot.clone(),
                None => return,
            }
        };

        let ep = PeerEndpoint {
            ip: &peer.ip,
            port: peer.tcp_port,
            self_node_id: &config.node_id,
            keys: &keys,
        };

        // 1. Collect manifest of remote files to consider
        let manifest_result: Result<(Vec<RemoteFileManifestItem>, u64), String> = match scope {
            SyncScope::FullPeer => self
                .client
                .fetch_manifest(ep, None, None)
                .await
                .map(|m| (m.files, m.catalog_rev))
                .map_err(|e| format!("获取远端文件清单失败: {}", e)),
            SyncScope::Folder { share_id, rel_path } => {
                let rel_opt = if rel_path.is_empty() {
                    None
                } else {
                    Some(rel_path.as_str())
                };
                self.client
                    .fetch_manifest(ep, Some(&share_id), rel_opt)
                    .await
                    .map(|m| (m.files, m.catalog_rev))
                    .map_err(|e| format!("获取目录清单失败: {}", e))
            }
            SyncScope::Selection(items) => {
                let mut collected = Vec::new();
                let mut seen = HashSet::new();
                let mut latest_rev = peer.catalog_rev;
                let mut first_err: Option<String> = None;

                for sel in items {
                    if cancel.is_cancelled() {
                        break;
                    }
                    let rel_opt = if sel.rel_path.is_empty() {
                        None
                    } else {
                        Some(sel.rel_path.as_str())
                    };
                    match self
                        .client
                        .fetch_manifest(ep, Some(&sel.share_id), rel_opt)
                        .await
                    {
                        Ok(m) => {
                            latest_rev = m.catalog_rev;
                            for f in m.files {
                                let k = format!("{}|{}", f.share_id, f.rel_path);
                                if seen.insert(k) {
                                    collected.push(f);
                                }
                            }
                        }
                        Err(e) => {
                            if first_err.is_none() {
                                first_err = Some(format!("读取远端项目失败: {}", e));
                            }
                        }
                    }
                }
                if collected.is_empty() {
                    if let Some(err) = first_err {
                        Err(err)
                    } else {
                        Ok((collected, latest_rev))
                    }
                } else {
                    Ok((collected, latest_rev))
                }
            }
        };

        let (remote_files, remote_catalog_rev) = match manifest_result {
            Ok(v) => v,
            Err(err_msg) => {
                snapshot.status = SyncJobStatus::Failed;
                snapshot.error_message = Some(err_msg);
                snapshot.finished_at_ms = Some(Utc::now().timestamp_millis());
                self.finish_job(
                    &job_id,
                    &peer.node_id,
                    snapshot,
                    true,
                    &on_peer_state_change,
                )
                .await;
                return;
            }
        };

        // 2. Plan incremental diff against local disk & sync index
        let mut to_download: Vec<(RemoteFileManifestItem, PathBuf)> = Vec::new();
        let mut skipped_records: Vec<SyncFileRecord> = Vec::new();

        {
            let idx = self.index.read().await;
            for item in remote_files {
                let Ok(rel_buf) = rel_path_to_safe_local_buf(&item.rel_path) else {
                    snapshot.failed_files += 1;
                    continue;
                };
                let local_path = target_dir.join(rel_buf);

                if !force && is_local_file_up_to_date(&local_path, &peer.node_id, &item, &idx) {
                    snapshot.skipped_files += 1;
                    if skipped_records.len() < MAX_RECENT_FILES_PER_JOB {
                        skipped_records.push(SyncFileRecord {
                            share_id: item.share_id.clone(),
                            share_name: item.share_name.clone(),
                            rel_path: item.rel_path.clone(),
                            size: item.size,
                            status: SyncFileStatus::Skipped,
                            local_path: Some(local_path.to_string_lossy().to_string()),
                            error: None,
                        });
                    }
                } else {
                    to_download.push((item, local_path));
                }
            }
        }

        snapshot.total_files =
            snapshot.skipped_files + to_download.len() as u64 + snapshot.failed_files;
        snapshot.total_bytes = to_download.iter().map(|(f, _)| f.size).sum();

        // Quietly finish auto-sync if nothing actually changed
        if trigger == SyncTrigger::AutoSync && to_download.is_empty() && snapshot.failed_files == 0
        {
            {
                let mut idx = self.index.write().await;
                idx.peers.insert(
                    peer.node_id.clone(),
                    PeerSyncMeta {
                        last_synced_at_ms: Utc::now().timestamp_millis(),
                        last_synced_rev: remote_catalog_rev,
                    },
                );
                idx.save(&self.config_dir);
            }
            snapshot.status = SyncJobStatus::Completed;
            snapshot.finished_at_ms = Some(Utc::now().timestamp_millis());
            self.finish_job(
                &job_id,
                &peer.node_id,
                snapshot,
                false,
                &on_peer_state_change,
            )
            .await;
            return;
        }

        // Start active syncing state
        snapshot.status = SyncJobStatus::Syncing;
        self.update_active_snapshot(&job_id, &snapshot).await;
        let _ = self
            .event_tx
            .send(CoreEvent::SyncProgress(snapshot.clone()));

        // Create target peer directory with hidden `.lansync-synced` marker before writing files
        // so that when download_dir == shared_folder, pulled files are never re-exported outward.
        if !to_download.is_empty() && tokio::fs::create_dir_all(&target_dir).await.is_ok() {
            let marker = target_dir.join(SYNCED_DIR_MARKER);
            if !marker.exists() {
                let _ = tokio::fs::write(&marker, peer.node_id.as_bytes()).await;
            }
        }

        // Rolling speed tracker over a 1.5s sliding window
        let mut speed_window: VecDeque<(Instant, u64)> = VecDeque::new();
        let mut last_emit = Instant::now();

        for (item, base_local_path) in to_download {
            if cancel.is_cancelled() {
                snapshot.status = SyncJobStatus::Cancelled;
                break;
            }

            let effective_strategy = if force {
                ConflictStrategy::Overwrite
            } else {
                config.conflict_strategy
            };
            let final_path = resolve_destination_path(&base_local_path, effective_strategy);
            if let Some(parent) = final_path.parent() {
                if let Err(e) = tokio::fs::create_dir_all(parent).await {
                    snapshot.failed_files += 1;
                    push_recent_file(
                        &mut snapshot.recent_files,
                        SyncFileRecord {
                            share_id: item.share_id,
                            share_name: item.share_name,
                            rel_path: item.rel_path,
                            size: item.size,
                            status: SyncFileStatus::Failed,
                            local_path: None,
                            error: Some(format!("创建目录失败: {}", e)),
                        },
                    );
                    continue;
                }
            }

            let temp_path = make_temp_part_path(&final_path);
            let file_label = item.rel_path.clone();
            snapshot.current_file = Some(file_label);
            snapshot.current_share_id = Some(item.share_id.clone());
            snapshot.current_rel_path = Some(item.rel_path.clone());
            snapshot.current_file_bytes = 0;
            snapshot.current_file_total = item.size;
            self.update_active_snapshot(&job_id, &snapshot).await;
            let _ = self
                .event_tx
                .send(CoreEvent::SyncProgress(snapshot.clone()));

            let open_res = tokio::fs::File::create(&temp_path).await;
            let temp_file = match open_res {
                Ok(f) => f,
                Err(e) => {
                    snapshot.failed_files += 1;
                    push_recent_file(
                        &mut snapshot.recent_files,
                        SyncFileRecord {
                            share_id: item.share_id,
                            share_name: item.share_name,
                            rel_path: item.rel_path,
                            size: item.size,
                            status: SyncFileStatus::Failed,
                            local_path: None,
                            error: Some(format!("创建临时文件失败: {}", e)),
                        },
                    );
                    continue;
                }
            };

            let dl_res = self
                .client
                .download_file_to_writer(
                    ep,
                    &item.share_id,
                    &item.rel_path,
                    temp_file,
                    &cancel,
                    |delta| {
                        snapshot.current_file_bytes += delta;
                        snapshot.transferred_bytes += delta;
                        let now = Instant::now();
                        speed_window.push_back((now, delta));
                        while let Some((t, _)) = speed_window.front() {
                            if now.duration_since(*t) > Duration::from_millis(1500) {
                                speed_window.pop_front();
                            } else {
                                break;
                            }
                        }
                        if now.duration_since(last_emit) >= PROGRESS_EMIT_INTERVAL {
                            let window_bytes: u64 = speed_window.iter().map(|(_, b)| *b).sum();
                            let window_secs = speed_window
                                .front()
                                .map(|(t, _)| now.duration_since(*t).as_secs_f64().max(0.1))
                                .unwrap_or(0.1);
                            let bps = (window_bytes as f64 / window_secs) as u64;
                            snapshot.speed_bps = bps;
                            let rem = snapshot
                                .total_bytes
                                .saturating_sub(snapshot.transferred_bytes);
                            snapshot.eta_secs = rem.checked_div(bps);
                            let _ = self
                                .event_tx
                                .send(CoreEvent::SyncProgress(snapshot.clone()));
                            last_emit = now;
                        }
                    },
                )
                .await;

            match dl_res {
                Ok((sha256, bytes_written)) => {
                    // Preserve remote mtime for accurate incremental checks
                    let mtime_secs = item.mtime_ms / 1000;
                    let mtime_nanos = ((item.mtime_ms % 1000).max(0) as u32) * 1_000_000;
                    let _ = filetime::set_file_mtime(
                        &temp_path,
                        FileTime::from_unix_time(mtime_secs, mtime_nanos),
                    );

                    if let Err(e) = replace_file_cross_platform(&temp_path, &final_path).await {
                        let _ = tokio::fs::remove_file(&temp_path).await;
                        snapshot.failed_files += 1;
                        push_recent_file(
                            &mut snapshot.recent_files,
                            SyncFileRecord {
                                share_id: item.share_id,
                                share_name: item.share_name,
                                rel_path: item.rel_path,
                                size: item.size,
                                status: SyncFileStatus::Failed,
                                local_path: None,
                                error: Some(format!("保存文件失败: {}", e)),
                            },
                        );
                    } else {
                        snapshot.completed_files += 1;
                        {
                            let mut idx = self.index.write().await;
                            let key =
                                SyncIndex::file_key(&peer.node_id, &item.share_id, &item.rel_path);
                            idx.files.insert(
                                key,
                                SyncIndexEntry {
                                    size: bytes_written,
                                    remote_mtime_ms: item.mtime_ms,
                                    sha256,
                                    local_path: final_path.to_string_lossy().to_string(),
                                    synced_at_ms: Utc::now().timestamp_millis(),
                                },
                            );
                        }
                        push_recent_file(
                            &mut snapshot.recent_files,
                            SyncFileRecord {
                                share_id: item.share_id,
                                share_name: item.share_name,
                                rel_path: item.rel_path,
                                size: bytes_written,
                                status: SyncFileStatus::Completed,
                                local_path: Some(final_path.to_string_lossy().to_string()),
                                error: None,
                            },
                        );
                    }
                    self.update_active_snapshot(&job_id, &snapshot).await;
                    let _ = self
                        .event_tx
                        .send(CoreEvent::SyncProgress(snapshot.clone()));
                }
                Err(ClientError::Cancelled) => {
                    let _ = tokio::fs::remove_file(&temp_path).await;
                    snapshot.status = SyncJobStatus::Cancelled;
                    break;
                }
                Err(e) => {
                    let _ = tokio::fs::remove_file(&temp_path).await;
                    snapshot.failed_files += 1;
                    push_recent_file(
                        &mut snapshot.recent_files,
                        SyncFileRecord {
                            share_id: item.share_id,
                            share_name: item.share_name,
                            rel_path: item.rel_path,
                            size: item.size,
                            status: SyncFileStatus::Failed,
                            local_path: None,
                            error: Some(e.to_string()),
                        },
                    );
                    self.update_active_snapshot(&job_id, &snapshot).await;
                    let _ = self
                        .event_tx
                        .send(CoreEvent::SyncProgress(snapshot.clone()));
                }
            }
        }

        // Append sample of skipped files if space remains in recent_files
        for rec in skipped_records {
            if snapshot.recent_files.len() >= MAX_RECENT_FILES_PER_JOB {
                break;
            }
            snapshot.recent_files.push(rec);
        }

        snapshot.current_file = None;
        snapshot.current_share_id = None;
        snapshot.current_rel_path = None;
        snapshot.speed_bps = 0;
        snapshot.eta_secs = Some(0);
        snapshot.finished_at_ms = Some(Utc::now().timestamp_millis());

        if snapshot.status != SyncJobStatus::Cancelled {
            if snapshot.failed_files == 0 {
                snapshot.status = SyncJobStatus::Completed;
            } else if snapshot.completed_files > 0 || snapshot.skipped_files > 0 {
                snapshot.status = SyncJobStatus::CompletedWithErrors;
                snapshot.error_message = Some(format!("{} 个文件同步失败", snapshot.failed_files));
            } else {
                snapshot.status = SyncJobStatus::Failed;
                snapshot.error_message =
                    Some(format!("全部 {} 个文件同步失败", snapshot.failed_files));
            }
        }

        // Persist sync index & peer revision checkpoint on clean full sync
        {
            let mut idx = self.index.write().await;
            if snapshot.status == SyncJobStatus::Completed
                && matches!(trigger, SyncTrigger::ManualPeer | SyncTrigger::AutoSync)
            {
                idx.peers.insert(
                    peer.node_id.clone(),
                    PeerSyncMeta {
                        last_synced_at_ms: Utc::now().timestamp_millis(),
                        last_synced_rev: remote_catalog_rev,
                    },
                );
            }
            idx.save(&self.config_dir);
        }

        self.finish_job(
            &job_id,
            &peer.node_id,
            snapshot,
            true,
            &on_peer_state_change,
        )
        .await;
    }

    async fn update_active_snapshot(&self, job_id: &str, snapshot: &SyncJobSnapshot) {
        let mut guard = self.active_jobs.write().await;
        if let Some(entry) = guard.get_mut(job_id) {
            entry.snapshot = snapshot.clone();
        }
    }

    async fn finish_job(
        &self,
        job_id: &str,
        peer_id: &str,
        snapshot: SyncJobSnapshot,
        record_and_notify: bool,
        on_peer_state_change: &Arc<dyn Fn() + Send + Sync>,
    ) {
        {
            let mut active = self.active_jobs.write().await;
            active.remove(job_id);
        }
        {
            let mut peers = self.active_peer_jobs.write().await;
            peers.remove(peer_id);
        }
        if record_and_notify {
            {
                let mut hist = self.history.write().await;
                hist.insert(0, snapshot.clone());
                if hist.len() > MAX_HISTORY_ITEMS {
                    hist.truncate(MAX_HISTORY_ITEMS);
                }
                save_history(&self.config_dir, &hist);
            }
            let _ = self.event_tx.send(CoreEvent::SyncCompleted(snapshot));
        }
        on_peer_state_change();
    }
}

fn push_recent_file(vec: &mut Vec<SyncFileRecord>, rec: SyncFileRecord) {
    if vec.len() >= MAX_RECENT_FILES_PER_JOB {
        vec.remove(0);
    }
    vec.push(rec);
}

fn is_local_file_up_to_date(
    local_path: &Path,
    peer_id: &str,
    remote: &RemoteFileManifestItem,
    index: &SyncIndex,
) -> bool {
    let Ok(meta) = std::fs::metadata(local_path) else {
        return false;
    };
    if !meta.is_file() || meta.len() != remote.size {
        return false;
    }
    let local_mtime = metadata_mtime_ms(&meta);
    if (local_mtime - remote.mtime_ms).abs() <= MTIME_TOLERANCE_MS {
        return true;
    }
    let key = SyncIndex::file_key(peer_id, &remote.share_id, &remote.rel_path);
    if let Some(entry) = index.files.get(&key) {
        if entry.size == remote.size && entry.remote_mtime_ms == remote.mtime_ms {
            return true;
        }
    }
    false
}

fn resolve_destination_path(base: &Path, strategy: ConflictStrategy) -> PathBuf {
    if strategy == ConflictStrategy::Overwrite || !base.exists() {
        return base.to_path_buf();
    }
    let parent = base.parent().unwrap_or_else(|| Path::new("."));
    let stem = base
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let ext = base
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();

    let mut candidate = parent.join(format!("{} ({}){}", stem, stamp, ext));
    let mut counter = 2u32;
    while candidate.exists() {
        candidate = parent.join(format!("{} ({}-{}){}", stem, stamp, counter, ext));
        counter += 1;
    }
    candidate
}

fn make_temp_part_path(final_path: &Path) -> PathBuf {
    let file_name = final_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let suffix = &Uuid::new_v4().to_string()[..8];
    let tmp_name = format!(".{}.{}.lansync.part", file_name, suffix);
    final_path.with_file_name(tmp_name)
}

async fn replace_file_cross_platform(src: &Path, dst: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        if dst.exists() {
            let _ = tokio::fs::remove_file(dst).await;
        }
    }
    tokio::fs::rename(src, dst).await
}
