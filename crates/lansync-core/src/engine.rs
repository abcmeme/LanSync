//! Top-level `LanSyncEngine` orchestrating UDP discovery, the read-only P2P server,
//! filesystem watcher, incremental sync jobs, and the auto-sync scheduler.

use crate::catalog::{
    list_share_tree, resolve_read_only_path, sanitize_path_component, CatalogSnapshot,
};
use crate::client::PeerEndpoint;
use crate::config::{
    current_os_name, default_config_dir, detect_os_device_name, detect_os_username, AppConfig,
};
use crate::crypto::ShareKeys;
use crate::discovery::{
    bind_udp_discovery_socket, bind_udp_sender_socket, build_signed_beacon,
    collect_broadcast_targets, list_ipv4_interfaces, should_replace_peer_ip, verify_beacon,
    BeaconParams, BEACON_INTERVAL_MS, PEER_TIMEOUT_MS,
};
use crate::protocol::{
    ConflictStrategy, CoreEvent, LocalNodeStatus, PeerInfo, RemoteShareInfo, RemoteTreeResponse,
    SharedFolder, SharedFolderSummary, SyncJobSnapshot, SyncSelectionItem, SyncTrigger, UdpBeacon,
};
use crate::server::{build_router, ServerState};
use crate::sync_engine::{SyncManager, SyncScope};
use chrono::Utc;
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use thiserror::Error;
use tokio::net::TcpListener;
use tokio::sync::{broadcast, mpsc, Notify, RwLock};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum EngineError {
    #[error("Config error: {0}")]
    Config(#[from] crate::config::ConfigError),
    #[error("Network IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Message(String),
}

#[derive(Debug, Clone, Default)]
pub struct EngineOptions {
    pub config_dir: Option<PathBuf>,
    pub default_data_base: Option<PathBuf>,
    /// Override UDP port (useful in tests)
    pub udp_port_override: Option<u16>,
    /// Extra UDP destinations to send beacons to (e.g. localhost in isolated tests)
    pub extra_broadcast_targets: Vec<SocketAddr>,
    /// Override initial share code on fresh config (useful in tests)
    pub initial_share_code: Option<String>,
    /// Override initial username / device name on fresh config (useful in tests)
    pub initial_username: Option<String>,
    pub initial_device_name: Option<String>,
}

#[derive(Debug, Clone)]
struct InternalPeer {
    node_id: String,
    username: String,
    device_name: String,
    os: String,
    ip: String,
    tcp_port: u16,
    catalog_rev: u64,
    share_count: u64,
    file_count: u64,
    total_bytes: u64,
    last_seen_ms: i64,
}

pub struct LanSyncEngine {
    config_dir: PathBuf,
    config: Arc<RwLock<AppConfig>>,
    keys: Arc<RwLock<Option<ShareKeys>>>,
    catalog: Arc<RwLock<CatalogSnapshot>>,
    peers: Arc<RwLock<HashMap<String, InternalPeer>>>,
    sync_manager: Arc<SyncManager>,
    event_tx: broadcast::Sender<CoreEvent>,
    beacon_notify: Arc<Notify>,
    watcher_reload: Arc<Notify>,
    auto_sync_notify: Arc<Notify>,
    shutdown: CancellationToken,
    bound_tcp_port: u16,
    udp_port: u16,
    extra_broadcast_targets: Vec<SocketAddr>,
    discovery_active: Arc<AtomicBool>,
}

impl LanSyncEngine {
    pub async fn start(opts: EngineOptions) -> Result<Arc<Self>, EngineError> {
        let config_dir = opts.config_dir.unwrap_or_else(default_config_dir);
        let mut cfg = AppConfig::load_or_create(&config_dir, opts.default_data_base.as_deref())?;

        let mut mutated = false;
        if let Some(p) = opts.udp_port_override {
            cfg.udp_port = p;
            mutated = true;
        }
        if let Some(sc) = opts.initial_share_code {
            cfg.share_code = sc;
            mutated = true;
        }
        if let Some(u) = opts.initial_username {
            cfg.username = u;
            mutated = true;
        }
        if let Some(d) = opts.initial_device_name {
            cfg.device_name = d;
            mutated = true;
        }
        if mutated {
            cfg.save(&config_dir)?;
        }

        let keys = ShareKeys::derive(&cfg.share_code);
        let initial_catalog = CatalogSnapshot::compute(&cfg.shared_folders, None);

        // Bind TCP server first so we know our real bound_tcp_port for UDP beacons
        let bind_addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, cfg.tcp_port);
        let listener = match TcpListener::bind(bind_addr).await {
            Ok(l) => l,
            Err(_) if cfg.tcp_port != 0 => {
                // Fallback to ephemeral port if configured fixed port is busy
                TcpListener::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0)).await?
            }
            Err(e) => return Err(EngineError::Io(e)),
        };
        let bound_tcp_port = listener.local_addr()?.port();
        let udp_port = cfg.udp_port;

        let (event_tx, _) = broadcast::channel(256);
        let sync_manager = Arc::new(SyncManager::new(config_dir.clone(), event_tx.clone()));

        let engine = Arc::new(Self {
            config_dir,
            config: Arc::new(RwLock::new(cfg)),
            keys: Arc::new(RwLock::new(keys)),
            catalog: Arc::new(RwLock::new(initial_catalog)),
            peers: Arc::new(RwLock::new(HashMap::new())),
            sync_manager,
            event_tx,
            beacon_notify: Arc::new(Notify::new()),
            watcher_reload: Arc::new(Notify::new()),
            auto_sync_notify: Arc::new(Notify::new()),
            shutdown: CancellationToken::new(),
            bound_tcp_port,
            udp_port,
            extra_broadcast_targets: opts.extra_broadcast_targets,
            discovery_active: Arc::new(AtomicBool::new(false)),
        });

        // 1. Spawn Read-Only Encrypted P2P HTTP Server
        {
            let server_state = ServerState {
                config: Arc::clone(&engine.config),
                keys: Arc::clone(&engine.keys),
                catalog: Arc::clone(&engine.catalog),
            };
            let app = build_router(server_state);
            let shutdown = engine.shutdown.clone();
            tokio::spawn(async move {
                let server = axum::serve(listener, app).with_graceful_shutdown(async move {
                    shutdown.cancelled().await;
                });
                if let Err(e) = server.await {
                    tracing::error!("P2P TCP server exited with error: {}", e);
                }
            });
        }

        // 2. Spawn UDP Discovery Receiver & Broadcaster
        engine.spawn_discovery_tasks();

        // 3. Spawn Local Filesystem Watcher
        engine.spawn_catalog_watcher();

        // 4. Spawn Auto-Sync Scheduler
        engine.spawn_auto_sync_scheduler();

        // Trigger initial immediate beacon
        engine.beacon_notify.notify_one();

        Ok(engine)
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<CoreEvent> {
        self.event_tx.subscribe()
    }

    pub fn bound_tcp_port(&self) -> u16 {
        self.bound_tcp_port
    }

    pub fn udp_port(&self) -> u16 {
        self.udp_port
    }

    pub async fn get_status(&self) -> LocalNodeStatus {
        let cfg = self.config.read().await.clone();
        let cat = self.catalog.read().await.clone();
        let primary = cfg.primary_shared_folder();
        let shared_folder_path = primary.map(|p| p.path.clone()).unwrap_or_default();
        let shared_folder_enabled = primary.map(|p| p.enabled).unwrap_or(false);
        let shared_folder_exists = primary
            .and_then(|p| cat.folder_stats.get(&p.id))
            .map(|s| s.exists)
            .unwrap_or_else(|| Path::new(&shared_folder_path).is_dir());
        let download_dir = cfg.effective_download_dir();

        LocalNodeStatus {
            node_id: cfg.node_id,
            username: cfg.username,
            device_name: cfg.device_name,
            detected_username: detect_os_username(),
            detected_device_name: detect_os_device_name(),
            os: current_os_name(),
            share_code: cfg.share_code,
            shared_folder_path,
            shared_folder_enabled,
            shared_folder_exists,
            sync_to_shared_folder: cfg.sync_to_shared_folder,
            download_dir,
            auto_sync_enabled: cfg.auto_sync_enabled,
            auto_sync_interval_secs: cfg.auto_sync_interval_secs,
            conflict_strategy: cfg.conflict_strategy,
            udp_port: self.udp_port,
            tcp_port: self.bound_tcp_port,
            discovery_active: self.discovery_active.load(Ordering::Relaxed),
            catalog_rev: cat.catalog_rev,
            total_shared_files: cat.total_files,
            total_shared_bytes: cat.total_bytes,
            interfaces: list_ipv4_interfaces(),
            auto_sync_peers: cfg.auto_sync_peers,
        }
    }

    pub async fn update_identity(
        &self,
        username: String,
        device_name: String,
    ) -> Result<LocalNodeStatus, EngineError> {
        let u = username.trim().to_string();
        let d = device_name.trim().to_string();
        if u.is_empty() || d.is_empty() {
            return Err(EngineError::Message("用户名和电脑名不能为空".into()));
        }
        {
            let mut cfg = self.config.write().await;
            cfg.username = u;
            cfg.device_name = d;
            cfg.save(&self.config_dir)?;
        }
        let status = self.get_status().await;
        let _ = self.event_tx.send(CoreEvent::ConfigUpdated(status.clone()));
        self.beacon_notify.notify_one();
        Ok(status)
    }

    pub async fn update_share_code(
        &self,
        share_code: String,
    ) -> Result<LocalNodeStatus, EngineError> {
        let trimmed = share_code.trim().to_string();
        let new_keys = ShareKeys::derive(&trimmed);
        {
            let mut cfg = self.config.write().await;
            cfg.share_code = trimmed;
            cfg.save(&self.config_dir)?;
        }
        {
            let mut k = self.keys.write().await;
            *k = new_keys;
        }
        // Clear peers discovered under the previous share code immediately
        {
            let mut p = self.peers.write().await;
            p.clear();
        }
        self.emit_peers_updated().await;

        let status = self.get_status().await;
        let _ = self.event_tx.send(CoreEvent::ConfigUpdated(status.clone()));
        self.beacon_notify.notify_one();
        Ok(status)
    }

    pub async fn set_shared_folder(&self, path: String) -> Result<LocalNodeStatus, EngineError> {
        let p = Path::new(path.trim());
        if !p.exists() || !p.is_dir() {
            return Err(EngineError::Message("所选路径不存在或不是文件夹".into()));
        }
        let canonical = std::fs::canonicalize(p)?;
        let canonical_str = canonical.to_string_lossy().to_string();

        {
            let mut cfg = self.config.write().await;
            if let Some(first) = cfg.shared_folders.first_mut() {
                first.path = canonical_str.clone();
                first.name = "共享文件夹".to_string();
            } else {
                cfg.shared_folders.push(SharedFolder {
                    id: Uuid::new_v4().to_string(),
                    name: "共享文件夹".to_string(),
                    path: canonical_str.clone(),
                    enabled: true,
                });
            }
            cfg.shared_folders.truncate(1);
            if cfg.sync_to_shared_folder {
                cfg.download_dir = canonical_str;
            }
            cfg.save(&self.config_dir)?;
        }

        self.rescan_catalog().await;
        self.watcher_reload.notify_one();
        let status = self.get_status().await;
        let _ = self.event_tx.send(CoreEvent::ConfigUpdated(status.clone()));
        Ok(status)
    }

    pub async fn set_sharing_enabled(&self, enabled: bool) -> Result<LocalNodeStatus, EngineError> {
        {
            let mut cfg = self.config.write().await;
            if let Some(first) = cfg.shared_folders.first_mut() {
                first.enabled = enabled;
            }
            cfg.save(&self.config_dir)?;
        }
        self.rescan_catalog().await;
        self.watcher_reload.notify_one();
        let status = self.get_status().await;
        let _ = self.event_tx.send(CoreEvent::ConfigUpdated(status.clone()));
        Ok(status)
    }

    pub async fn update_settings(
        &self,
        download_dir: Option<String>,
        sync_to_shared_folder: Option<bool>,
        auto_sync_enabled: Option<bool>,
        auto_sync_interval_secs: Option<u64>,
        conflict_strategy: Option<ConflictStrategy>,
    ) -> Result<LocalNodeStatus, EngineError> {
        {
            let mut cfg = self.config.write().await;
            if let Some(sync_in_shared) = sync_to_shared_folder {
                cfg.sync_to_shared_folder = sync_in_shared;
                if sync_in_shared {
                    if let Some(primary) = cfg.primary_shared_folder() {
                        cfg.download_dir = primary.path.clone();
                    }
                }
            }
            if let Some(dir) = download_dir {
                let trimmed = dir.trim().to_string();
                if !trimmed.is_empty() {
                    std::fs::create_dir_all(&trimmed)?;
                    cfg.download_dir = trimmed;
                    if sync_to_shared_folder.is_none() {
                        let same_as_shared = cfg
                            .primary_shared_folder()
                            .map(|p| p.path == cfg.download_dir)
                            .unwrap_or(false);
                        cfg.sync_to_shared_folder = same_as_shared;
                    }
                }
            }
            if let Some(en) = auto_sync_enabled {
                cfg.auto_sync_enabled = en;
            }
            if let Some(iv) = auto_sync_interval_secs {
                cfg.auto_sync_interval_secs = iv.clamp(5, 3600);
            }
            if let Some(cs) = conflict_strategy {
                cfg.conflict_strategy = cs;
            }
            cfg.save(&self.config_dir)?;
        }

        let status = self.get_status().await;
        let _ = self.event_tx.send(CoreEvent::ConfigUpdated(status.clone()));
        self.emit_peers_updated().await;
        self.auto_sync_notify.notify_one();
        Ok(status)
    }

    pub async fn set_peer_auto_sync(
        &self,
        peer_id: String,
        enabled: bool,
    ) -> Result<LocalNodeStatus, EngineError> {
        {
            let mut cfg = self.config.write().await;
            cfg.auto_sync_peers.insert(peer_id, enabled);
            cfg.save(&self.config_dir)?;
        }
        let status = self.get_status().await;
        let _ = self.event_tx.send(CoreEvent::ConfigUpdated(status.clone()));
        self.emit_peers_updated().await;
        if enabled {
            self.auto_sync_notify.notify_one();
        }
        Ok(status)
    }

    pub async fn list_shared_folders(&self) -> Vec<SharedFolderSummary> {
        let cfg = self.config.read().await;
        let cat = self.catalog.read().await;
        cat.summaries(&cfg.shared_folders)
    }

    pub async fn add_shared_folder(
        &self,
        path: String,
        name: Option<String>,
    ) -> Result<Vec<SharedFolderSummary>, EngineError> {
        let p = Path::new(path.trim());
        if !p.exists() || !p.is_dir() {
            return Err(EngineError::Message("所选路径不存在或不是文件夹".into()));
        }
        let canonical = std::fs::canonicalize(p)?;
        let canonical_str = canonical.to_string_lossy().to_string();

        let folder_name = name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| {
                canonical
                    .file_name()
                    .map(|f| f.to_string_lossy().to_string())
                    .unwrap_or_else(|| "共享文件夹".to_string())
            });

        {
            let mut cfg = self.config.write().await;
            if cfg.shared_folders.iter().any(|s| {
                std::fs::canonicalize(&s.path).ok().as_deref() == Some(canonical.as_path())
            }) {
                return Err(EngineError::Message("该文件夹已在共享列表中".into()));
            }
            cfg.shared_folders.push(SharedFolder {
                id: Uuid::new_v4().to_string(),
                name: folder_name,
                path: canonical_str,
                enabled: true,
            });
            cfg.save(&self.config_dir)?;
        }

        self.rescan_catalog().await;
        self.watcher_reload.notify_one();
        Ok(self.list_shared_folders().await)
    }

    pub async fn remove_shared_folder(
        &self,
        share_id: &str,
    ) -> Result<Vec<SharedFolderSummary>, EngineError> {
        {
            let mut cfg = self.config.write().await;
            cfg.shared_folders.retain(|s| s.id != share_id);
            cfg.save(&self.config_dir)?;
        }
        self.rescan_catalog().await;
        self.watcher_reload.notify_one();
        Ok(self.list_shared_folders().await)
    }

    pub async fn toggle_shared_folder(
        &self,
        share_id: &str,
        enabled: bool,
    ) -> Result<Vec<SharedFolderSummary>, EngineError> {
        {
            let mut cfg = self.config.write().await;
            if let Some(f) = cfg.shared_folders.iter_mut().find(|s| s.id == share_id) {
                f.enabled = enabled;
            }
            cfg.save(&self.config_dir)?;
        }
        self.rescan_catalog().await;
        self.watcher_reload.notify_one();
        Ok(self.list_shared_folders().await)
    }

    pub async fn rename_shared_folder(
        &self,
        share_id: &str,
        name: String,
    ) -> Result<Vec<SharedFolderSummary>, EngineError> {
        let trimmed = name.trim().to_string();
        if trimmed.is_empty() {
            return Err(EngineError::Message("共享名称不能为空".into()));
        }
        {
            let mut cfg = self.config.write().await;
            if let Some(f) = cfg.shared_folders.iter_mut().find(|s| s.id == share_id) {
                f.name = trimmed;
            }
            cfg.save(&self.config_dir)?;
        }
        self.rescan_catalog().await;
        Ok(self.list_shared_folders().await)
    }

    pub async fn rescan_catalog(&self) {
        let shares = self.config.read().await.shared_folders.clone();
        let prev_snap = self.catalog.read().await.clone();
        let prev_rev = prev_snap.catalog_rev;
        let new_snap = tokio::task::spawn_blocking(move || {
            CatalogSnapshot::compute(&shares, Some(&prev_snap))
        })
        .await
        .unwrap_or_default();

        let rev = new_snap.catalog_rev;
        let total_files = new_snap.total_files;
        let total_bytes = new_snap.total_bytes;

        {
            let mut guard = self.catalog.write().await;
            *guard = new_snap;
        }
        if rev != prev_rev {
            let _ = self.event_tx.send(CoreEvent::CatalogUpdated {
                catalog_rev: rev,
                total_files,
                total_bytes,
            });
            self.beacon_notify.notify_one();
        }
    }

    pub async fn list_peers(&self) -> Vec<PeerInfo> {
        let cfg = self.config.read().await.clone();
        let peers_map = self.peers.read().await.clone();
        let mut out = Vec::with_capacity(peers_map.len());

        for p in peers_map.into_values() {
            let meta = self.sync_manager.get_peer_sync_meta(&p.node_id).await;
            let is_syncing = self.sync_manager.is_peer_syncing(&p.node_id).await;
            let auto_sync_enabled = cfg.is_peer_auto_sync_enabled(&p.node_id);
            out.push(PeerInfo {
                node_id: p.node_id,
                username: p.username,
                device_name: p.device_name,
                os: p.os,
                ip: p.ip,
                tcp_port: p.tcp_port,
                catalog_rev: p.catalog_rev,
                share_count: p.share_count,
                file_count: p.file_count,
                total_bytes: p.total_bytes,
                last_seen_ms: p.last_seen_ms,
                auto_sync_enabled,
                last_synced_at_ms: meta.as_ref().map(|m| m.last_synced_at_ms),
                last_synced_rev: meta.as_ref().map(|m| m.last_synced_rev),
                is_syncing,
            });
        }

        out.sort_by(|a, b| {
            a.device_name
                .to_ascii_lowercase()
                .cmp(&b.device_name.to_ascii_lowercase())
                .then_with(|| a.node_id.cmp(&b.node_id))
        });
        out
    }

    async fn resolve_peer_and_keys(
        &self,
        peer_id: &str,
    ) -> Result<(PeerInfo, AppConfig, ShareKeys), EngineError> {
        let keys = self
            .keys
            .read()
            .await
            .clone()
            .ok_or_else(|| EngineError::Message("请先设置共享码".into()))?;
        let cfg = self.config.read().await.clone();
        let peers = self.list_peers().await;
        let peer = peers
            .into_iter()
            .find(|p| p.node_id == peer_id)
            .ok_or_else(|| EngineError::Message("目标设备当前不在线或共享码不匹配".into()))?;
        Ok((peer, cfg, keys))
    }

    pub async fn browse_local_tree(
        &self,
        rel_path: &str,
    ) -> Result<RemoteTreeResponse, EngineError> {
        let share = {
            let cfg = self.config.read().await;
            cfg.primary_shared_folder().cloned()
        }
        .ok_or_else(|| EngineError::Message("未配置共享文件夹".into()))?;

        let rel = rel_path.to_string();
        let share_root = PathBuf::from(&share.path);
        // Allow browsing local shared folder in UI even if outward sharing is paused
        let mut browsing_share = share.clone();
        browsing_share.enabled = true;

        let mut tree = tokio::task::spawn_blocking(move || list_share_tree(&browsing_share, &rel))
            .await
            .map_err(|e| EngineError::Message(e.to_string()))?
            .map_err(|e| EngineError::Message(format!("读取本机共享目录失败: {}", e)))?;

        for entry in &mut tree.entries {
            entry.synced = true;
            if let Ok((abs_path, _)) = resolve_read_only_path(&share_root, &entry.rel_path) {
                entry.local_path = Some(abs_path.to_string_lossy().to_string());
            }
        }
        Ok(tree)
    }

    /// Copy user-selected files into the local shared folder (or a subfolder inside it)
    /// and immediately rescan & broadcast catalog update.
    pub async fn import_files_to_shared(
        &self,
        source_paths: Vec<String>,
        target_rel_dir: &str,
    ) -> Result<u64, EngineError> {
        if source_paths.is_empty() {
            return Ok(0);
        }
        let share = {
            let cfg = self.config.read().await;
            cfg.primary_shared_folder().cloned()
        }
        .ok_or_else(|| EngineError::Message("未配置共享文件夹".into()))?;

        let share_root = PathBuf::from(&share.path);
        std::fs::create_dir_all(&share_root)?;

        let target_dir = if target_rel_dir.trim().is_empty() {
            std::fs::canonicalize(&share_root)?
        } else {
            let (resolved, _) = resolve_read_only_path(&share_root, target_rel_dir)
                .map_err(|e| EngineError::Message(format!("目标子目录无效: {}", e)))?;
            if !resolved.is_dir() {
                return Err(EngineError::Message("目标路径不是目录".into()));
            }
            resolved
        };

        let copied = tokio::task::spawn_blocking(move || -> Result<u64, std::io::Error> {
            let mut count = 0u64;
            for src_str in source_paths {
                let src = PathBuf::from(&src_str);
                if !src.is_file() {
                    continue;
                }
                let raw_name = src
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "file".to_string());
                let clean_name = sanitize_path_component(&raw_name);
                let mut dst = target_dir.join(&clean_name);

                // Skip copying onto itself
                if let (Ok(c_src), Ok(c_dst)) =
                    (std::fs::canonicalize(&src), std::fs::canonicalize(&dst))
                {
                    if c_src == c_dst {
                        continue;
                    }
                }

                // Avoid clobbering existing file by adding numeric suffix
                if dst.exists() {
                    let stem = Path::new(&clean_name)
                        .file_stem()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| "file".to_string());
                    let ext = Path::new(&clean_name)
                        .extension()
                        .map(|e| format!(".{}", e.to_string_lossy()))
                        .unwrap_or_default();
                    let mut n = 2u32;
                    loop {
                        let cand = target_dir.join(format!("{} ({}){}", stem, n, ext));
                        if !cand.exists() {
                            dst = cand;
                            break;
                        }
                        n += 1;
                    }
                }

                std::fs::copy(&src, &dst)?;
                count += 1;
            }
            Ok(count)
        })
        .await
        .map_err(|e| EngineError::Message(e.to_string()))??;

        if copied > 0 {
            self.rescan_catalog().await;
        }
        Ok(copied)
    }

    pub async fn sync_all_peers(self: &Arc<Self>) -> Result<Vec<String>, EngineError> {
        let peers = self.list_peers().await;
        let mut started = Vec::new();
        for peer in peers {
            if peer.is_syncing {
                continue;
            }
            if let Ok(job_id) = self.sync_peer(&peer.node_id).await {
                started.push(job_id);
            }
        }
        Ok(started)
    }

    pub async fn browse_peer_shares(
        &self,
        peer_id: &str,
    ) -> Result<Vec<RemoteShareInfo>, EngineError> {
        let (peer, cfg, keys) = self.resolve_peer_and_keys(peer_id).await?;
        let ep = PeerEndpoint {
            ip: &peer.ip,
            port: peer.tcp_port,
            self_node_id: &cfg.node_id,
            keys: &keys,
        };
        let mut shares = self
            .sync_manager
            .client()
            .fetch_shares(ep)
            .await
            .map_err(|e| EngineError::Message(format!("读取对方共享目录失败: {}", e)))?;
        let dl_dir = cfg.effective_download_dir();
        self.sync_manager
            .annotate_shares_sync_status(&dl_dir, &peer, &mut shares)
            .await;
        Ok(shares)
    }

    pub async fn browse_peer_tree(
        &self,
        peer_id: &str,
        share_id: &str,
        rel_path: &str,
    ) -> Result<RemoteTreeResponse, EngineError> {
        let (peer, cfg, keys) = self.resolve_peer_and_keys(peer_id).await?;
        let ep = PeerEndpoint {
            ip: &peer.ip,
            port: peer.tcp_port,
            self_node_id: &cfg.node_id,
            keys: &keys,
        };
        let mut tree = self
            .sync_manager
            .client()
            .fetch_tree(ep, share_id, rel_path)
            .await
            .map_err(|e| EngineError::Message(format!("读取目录内容失败: {}", e)))?;
        let dl_dir = cfg.effective_download_dir();
        self.sync_manager
            .annotate_tree_sync_status(&dl_dir, &peer, &mut tree)
            .await;
        Ok(tree)
    }

    fn peer_state_callback(self: &Arc<Self>) -> Arc<dyn Fn() + Send + Sync> {
        let engine = Arc::clone(self);
        Arc::new(move || {
            let eng = Arc::clone(&engine);
            tokio::spawn(async move {
                eng.emit_peers_updated().await;
            });
        })
    }

    pub async fn sync_peer(self: &Arc<Self>, peer_id: &str) -> Result<String, EngineError> {
        self.sync_peer_with_options(peer_id, false).await
    }

    pub async fn sync_peer_with_options(
        self: &Arc<Self>,
        peer_id: &str,
        force: bool,
    ) -> Result<String, EngineError> {
        let (peer, cfg, keys) = self.resolve_peer_and_keys(peer_id).await?;
        self.sync_manager
            .start_sync_job(
                peer,
                cfg,
                keys,
                SyncTrigger::ManualPeer,
                SyncScope::FullPeer,
                force,
                self.peer_state_callback(),
            )
            .await
            .map_err(EngineError::Message)?
            .ok_or_else(|| EngineError::Message("同步任务未能启动".into()))
    }

    pub async fn sync_peer_folder(
        self: &Arc<Self>,
        peer_id: &str,
        share_id: String,
        rel_path: String,
    ) -> Result<String, EngineError> {
        self.sync_peer_folder_with_options(peer_id, share_id, rel_path, false)
            .await
    }

    pub async fn sync_peer_folder_with_options(
        self: &Arc<Self>,
        peer_id: &str,
        share_id: String,
        rel_path: String,
        force: bool,
    ) -> Result<String, EngineError> {
        let (peer, cfg, keys) = self.resolve_peer_and_keys(peer_id).await?;
        self.sync_manager
            .start_sync_job(
                peer,
                cfg,
                keys,
                SyncTrigger::ManualFolder,
                SyncScope::Folder { share_id, rel_path },
                force,
                self.peer_state_callback(),
            )
            .await
            .map_err(EngineError::Message)?
            .ok_or_else(|| EngineError::Message("同步任务未能启动".into()))
    }

    pub async fn sync_peer_selection(
        self: &Arc<Self>,
        peer_id: &str,
        items: Vec<SyncSelectionItem>,
    ) -> Result<String, EngineError> {
        self.sync_peer_selection_with_options(peer_id, items, false)
            .await
    }

    pub async fn sync_peer_selection_with_options(
        self: &Arc<Self>,
        peer_id: &str,
        items: Vec<SyncSelectionItem>,
        force: bool,
    ) -> Result<String, EngineError> {
        if items.is_empty() {
            return Err(EngineError::Message("请至少选择一个文件或文件夹".into()));
        }
        let trigger = if items.len() == 1 && !items[0].is_dir {
            SyncTrigger::ManualFile
        } else {
            SyncTrigger::ManualSelection
        };
        let (peer, cfg, keys) = self.resolve_peer_and_keys(peer_id).await?;
        self.sync_manager
            .start_sync_job(
                peer,
                cfg,
                keys,
                trigger,
                SyncScope::Selection(items),
                force,
                self.peer_state_callback(),
            )
            .await
            .map_err(EngineError::Message)?
            .ok_or_else(|| EngineError::Message("同步任务未能启动".into()))
    }

    pub async fn cancel_sync_job(&self, job_id: &str) -> bool {
        self.sync_manager.cancel_job(job_id).await
    }

    pub async fn list_active_jobs(&self) -> Vec<SyncJobSnapshot> {
        self.sync_manager.list_active_jobs().await
    }

    pub async fn list_sync_history(&self) -> Vec<SyncJobSnapshot> {
        self.sync_manager.list_history().await
    }

    pub async fn clear_sync_history(&self) {
        self.sync_manager.clear_history().await;
    }

    pub async fn trigger_broadcast_now(&self) {
        self.beacon_notify.notify_one();
    }

    pub async fn shutdown(&self) {
        // Send graceful UDP "bye" packet before cancelling tasks
        self.send_single_beacon("bye").await;
        self.sync_manager.cancel_all().await;
        self.shutdown.cancel();
    }

    async fn emit_peers_updated(&self) {
        let peers = self.list_peers().await;
        let _ = self.event_tx.send(CoreEvent::PeersUpdated(peers));
    }

    async fn send_single_beacon(&self, msg_type: &str) {
        let keys_opt = self.keys.read().await.clone();
        let Some(keys) = keys_opt else {
            return;
        };
        let cfg = self.config.read().await.clone();
        let cat = self.catalog.read().await.clone();
        let beacon = build_signed_beacon(
            BeaconParams {
                msg_type,
                node_id: &cfg.node_id,
                username: &cfg.username,
                device_name: &cfg.device_name,
                tcp_port: self.bound_tcp_port,
                catalog_rev: cat.catalog_rev,
                share_count: cat.enabled_share_count,
                file_count: cat.total_files,
                total_bytes: cat.total_bytes,
            },
            &keys,
        );
        let Ok(payload) = serde_json::to_vec(&beacon) else {
            return;
        };
        let Ok(sender) = bind_udp_sender_socket() else {
            return;
        };
        let targets = collect_broadcast_targets(self.udp_port, &self.extra_broadcast_targets);
        for target in targets {
            let _ = sender.send_to(&payload, target).await;
        }
    }

    fn spawn_discovery_tasks(self: &Arc<Self>) {
        // Receiver task
        {
            let engine = Arc::clone(self);
            tokio::spawn(async move {
                let socket = match bind_udp_discovery_socket(engine.udp_port) {
                    Ok(s) => {
                        engine.discovery_active.store(true, Ordering::Relaxed);
                        s
                    }
                    Err(e) => {
                        tracing::error!(
                            "Failed to bind UDP discovery socket on port {}: {}",
                            engine.udp_port,
                            e
                        );
                        return;
                    }
                };

                let mut buf = vec![0u8; 4096];
                loop {
                    tokio::select! {
                        _ = engine.shutdown.cancelled() => break,
                        recv_res = socket.recv_from(&mut buf) => {
                            let Ok((len, src_addr)) = recv_res else {
                                continue;
                            };
                            let Ok(beacon) = serde_json::from_slice::<UdpBeacon>(&buf[..len]) else {
                                continue;
                            };
                            engine.handle_incoming_beacon(beacon, src_addr).await;
                        }
                    }
                }
                engine.discovery_active.store(false, Ordering::Relaxed);
            });
        }

        // Broadcaster & peer pruner task
        {
            let engine = Arc::clone(self);
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_millis(BEACON_INTERVAL_MS));
                loop {
                    tokio::select! {
                        _ = engine.shutdown.cancelled() => break,
                        _ = ticker.tick() => {
                            engine.send_single_beacon("announce").await;
                            engine.prune_stale_peers().await;
                        }
                        _ = engine.beacon_notify.notified() => {
                            engine.send_single_beacon("announce").await;
                        }
                    }
                }
            });
        }
    }

    async fn handle_incoming_beacon(&self, beacon: UdpBeacon, src_addr: SocketAddr) {
        let keys_opt = self.keys.read().await.clone();
        let Some(keys) = keys_opt else {
            return;
        };
        let self_node_id = self.config.read().await.node_id.clone();

        if !verify_beacon(&beacon, &keys, &self_node_id) {
            return;
        }

        let mut changed = false;
        let mut rev_advanced = false;
        let now_ms = Utc::now().timestamp_millis();

        {
            let mut peers = self.peers.write().await;
            if beacon.msg_type == "bye" {
                if peers.remove(&beacon.node_id).is_some() {
                    changed = true;
                }
            } else if beacon.msg_type == "announce" {
                let src_ip = src_addr.ip();
                match peers.get_mut(&beacon.node_id) {
                    Some(existing) => {
                        if existing.username != beacon.username
                            || existing.device_name != beacon.device_name
                            || existing.tcp_port != beacon.tcp_port
                            || existing.catalog_rev != beacon.catalog_rev
                            || existing.share_count != beacon.share_count
                            || existing.file_count != beacon.file_count
                            || existing.total_bytes != beacon.total_bytes
                        {
                            changed = true;
                        }
                        if beacon.catalog_rev > existing.catalog_rev {
                            rev_advanced = true;
                        }
                        if should_replace_peer_ip(&existing.ip, src_ip) {
                            existing.ip = src_ip.to_string();
                            changed = true;
                        }
                        existing.username = beacon.username;
                        existing.device_name = beacon.device_name;
                        existing.os = beacon.os;
                        existing.tcp_port = beacon.tcp_port;
                        existing.catalog_rev = beacon.catalog_rev;
                        existing.share_count = beacon.share_count;
                        existing.file_count = beacon.file_count;
                        existing.total_bytes = beacon.total_bytes;
                        existing.last_seen_ms = now_ms;
                    }
                    None => {
                        peers.insert(
                            beacon.node_id.clone(),
                            InternalPeer {
                                node_id: beacon.node_id,
                                username: beacon.username,
                                device_name: beacon.device_name,
                                os: beacon.os,
                                ip: src_ip.to_string(),
                                tcp_port: beacon.tcp_port,
                                catalog_rev: beacon.catalog_rev,
                                share_count: beacon.share_count,
                                file_count: beacon.file_count,
                                total_bytes: beacon.total_bytes,
                                last_seen_ms: now_ms,
                            },
                        );
                        changed = true;
                        rev_advanced = true;
                    }
                }
            }
        }

        if changed {
            self.emit_peers_updated().await;
        }
        if rev_advanced {
            self.auto_sync_notify.notify_one();
        }
    }

    async fn prune_stale_peers(&self) {
        let now_ms = Utc::now().timestamp_millis();
        let removed = {
            let mut peers = self.peers.write().await;
            let before = peers.len();
            peers.retain(|_, p| now_ms - p.last_seen_ms <= PEER_TIMEOUT_MS);
            peers.len() != before
        };
        if removed {
            self.emit_peers_updated().await;
        }
    }

    fn spawn_catalog_watcher(self: &Arc<Self>) {
        let engine = Arc::clone(self);
        tokio::spawn(async move {
            let (fs_tx, mut fs_rx) = mpsc::channel::<()>(32);

            let build_watcher =
                |paths: Vec<PathBuf>, tx: mpsc::Sender<()>| -> Option<RecommendedWatcher> {
                    let mut watcher =
                        notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                            if let Ok(event) = res {
                                let relevant = matches!(
                                    event.kind,
                                    EventKind::Create(_)
                                        | EventKind::Modify(_)
                                        | EventKind::Remove(_)
                                        | EventKind::Any
                                );
                                if relevant {
                                    let _ = tx.try_send(());
                                }
                            }
                        })
                        .ok()?;

                    for path in paths {
                        if path.exists() && path.is_dir() {
                            let _ = watcher.watch(&path, RecursiveMode::Recursive);
                        }
                    }
                    Some(watcher)
                };

            let collect_paths = || async {
                let cfg = engine.config.read().await;
                cfg.shared_folders
                    .iter()
                    .filter(|s| s.enabled)
                    .map(|s| PathBuf::from(&s.path))
                    .collect::<Vec<_>>()
            };

            let mut _watcher = build_watcher(collect_paths().await, fs_tx.clone());
            let mut pending_rescan = false;
            let mut debounce_deadline = tokio::time::Instant::now() + Duration::from_secs(3600);

            loop {
                tokio::select! {
                    _ = engine.shutdown.cancelled() => break,
                    _ = engine.watcher_reload.notified() => {
                        let paths = collect_paths().await;
                        _watcher = build_watcher(paths, fs_tx.clone());
                    }
                    Some(()) = fs_rx.recv() => {
                        pending_rescan = true;
                        debounce_deadline = tokio::time::Instant::now() + Duration::from_millis(500);
                    }
                    _ = tokio::time::sleep_until(debounce_deadline), if pending_rescan => {
                        pending_rescan = false;
                        engine.rescan_catalog().await;
                    }
                }
            }
        });
    }

    fn spawn_auto_sync_scheduler(self: &Arc<Self>) {
        let engine = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                let interval_secs = engine.config.read().await.auto_sync_interval_secs.max(5);
                tokio::select! {
                    _ = engine.shutdown.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_secs(interval_secs)) => {
                        engine.run_auto_sync_pass(false).await;
                    }
                    _ = engine.auto_sync_notify.notified() => {
                        // Brief settle delay before reactive auto-sync
                        tokio::time::sleep(Duration::from_millis(350)).await;
                        engine.run_auto_sync_pass(true).await;
                    }
                }
            }
        });
    }

    async fn run_auto_sync_pass(self: &Arc<Self>, rev_only: bool) {
        let keys_opt = self.keys.read().await.clone();
        let Some(keys) = keys_opt else {
            return;
        };
        let cfg = self.config.read().await.clone();
        let peers = self.list_peers().await;

        for peer in peers {
            if !peer.auto_sync_enabled || peer.is_syncing {
                continue;
            }
            if rev_only {
                if let Some(last_rev) = peer.last_synced_rev {
                    if last_rev >= peer.catalog_rev {
                        continue;
                    }
                }
            }
            let _ = self
                .sync_manager
                .start_sync_job(
                    peer,
                    cfg.clone(),
                    keys.clone(),
                    SyncTrigger::AutoSync,
                    SyncScope::FullPeer,
                    false,
                    self.peer_state_callback(),
                )
                .await;
        }
    }
}
