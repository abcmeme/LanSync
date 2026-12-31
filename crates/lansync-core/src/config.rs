//! Persistent configuration and cross-platform OS identity detection (`whoami`).

use crate::protocol::{
    ConflictStrategy, SharedFolder, DEFAULT_SHARE_CODE, DEFAULT_TCP_PORT, DEFAULT_UDP_PORT,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub node_id: String,
    pub username: String,
    pub device_name: String,
    pub share_code: String,
    pub shared_folders: Vec<SharedFolder>,
    /// When true (default), synced files are saved directly inside the shared folder.
    #[serde(default = "default_true")]
    pub sync_to_shared_folder: bool,
    pub download_dir: String,
    pub auto_sync_enabled: bool,
    pub auto_sync_interval_secs: u64,
    pub conflict_strategy: ConflictStrategy,
    pub udp_port: u16,
    /// 0 means bind to an ephemeral OS port (ideal for zero conflicts & multi-instance)
    pub tcp_port: u16,
    /// Per-peer override for auto-sync (`node_id -> enabled`). Missing means follow global `auto_sync_enabled`.
    #[serde(default)]
    pub auto_sync_peers: HashMap<String, bool>,
}

pub fn detect_os_username() -> String {
    let raw = whoami::username();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        std::env::var("USER")
            .or_else(|_| std::env::var("USERNAME"))
            .unwrap_or_else(|_| "User".to_string())
    } else {
        trimmed.to_string()
    }
}

pub fn detect_os_device_name() -> String {
    let dev = whoami::devicename();
    let trimmed = dev.trim();
    if !trimmed.is_empty() && trimmed != "Unknown" {
        return trimmed.to_string();
    }
    let host = whoami::fallible::hostname().unwrap_or_else(|_| "My-Computer".to_string());
    let cleaned = host.trim().trim_end_matches(".local");
    if cleaned.is_empty() {
        "My-Computer".to_string()
    } else {
        cleaned.to_string()
    }
}

pub fn current_os_name() -> String {
    if cfg!(target_os = "macos") {
        "macos".to_string()
    } else if cfg!(target_os = "windows") {
        "windows".to_string()
    } else if cfg!(target_os = "linux") {
        "linux".to_string()
    } else {
        std::env::consts::OS.to_string()
    }
}

pub fn default_config_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("com.lansync.desktop")
}

pub fn default_base_data_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LanSync")
}

impl AppConfig {
    pub fn default_with_base_dir(base_dir: &Path) -> Self {
        let shared_dir = base_dir.to_path_buf();
        let _ = std::fs::create_dir_all(&shared_dir);
        let shared_str = shared_dir.to_string_lossy().to_string();

        Self {
            node_id: Uuid::new_v4().to_string(),
            username: detect_os_username(),
            device_name: detect_os_device_name(),
            share_code: DEFAULT_SHARE_CODE.to_string(),
            shared_folders: vec![SharedFolder {
                id: Uuid::new_v4().to_string(),
                name: "共享文件夹".to_string(),
                path: shared_str.clone(),
                enabled: true,
            }],
            sync_to_shared_folder: true,
            download_dir: shared_str,
            auto_sync_enabled: false,
            auto_sync_interval_secs: 15,
            conflict_strategy: ConflictStrategy::Overwrite,
            udp_port: DEFAULT_UDP_PORT,
            tcp_port: DEFAULT_TCP_PORT,
            auto_sync_peers: HashMap::new(),
        }
    }

    pub fn primary_shared_folder(&self) -> Option<&SharedFolder> {
        self.shared_folders.first()
    }

    pub fn effective_download_dir(&self) -> String {
        if self.sync_to_shared_folder {
            if let Some(primary) = self.primary_shared_folder() {
                if !primary.path.trim().is_empty() {
                    return primary.path.clone();
                }
            }
        }
        self.download_dir.clone()
    }

    pub fn load_or_create(
        config_dir: &Path,
        default_data_base: Option<&Path>,
    ) -> Result<Self, ConfigError> {
        std::fs::create_dir_all(config_dir)?;
        let path = config_dir.join("config.json");
        if path.exists() {
            let content = std::fs::read_to_string(&path)?;
            match serde_json::from_str::<AppConfig>(&content) {
                Ok(mut cfg) => {
                    if cfg.node_id.trim().is_empty() {
                        cfg.node_id = Uuid::new_v4().to_string();
                    }
                    if cfg.username.trim().is_empty() {
                        cfg.username = detect_os_username();
                    }
                    if cfg.device_name.trim().is_empty() {
                        cfg.device_name = detect_os_device_name();
                    }
                    if cfg.auto_sync_interval_secs < 5 {
                        cfg.auto_sync_interval_secs = 5;
                    }
                    // Ensure single primary shared folder exists
                    if cfg.shared_folders.is_empty() {
                        let base = default_data_base
                            .map(PathBuf::from)
                            .unwrap_or_else(default_base_data_dir);
                        let _ = std::fs::create_dir_all(&base);
                        cfg.shared_folders.push(SharedFolder {
                            id: Uuid::new_v4().to_string(),
                            name: "共享文件夹".to_string(),
                            path: base.to_string_lossy().to_string(),
                            enabled: true,
                        });
                    } else if cfg.shared_folders.len() > 1 {
                        cfg.shared_folders.truncate(1);
                    }
                    if cfg.sync_to_shared_folder {
                        cfg.download_dir = cfg.shared_folders[0].path.clone();
                    }
                    let _ = std::fs::create_dir_all(&cfg.download_dir);
                    return Ok(cfg);
                }
                Err(e) => {
                    tracing::warn!(
                        "Failed to parse existing config.json ({}), recreating defaults",
                        e
                    );
                }
            }
        }

        let base = default_data_base
            .map(PathBuf::from)
            .unwrap_or_else(default_base_data_dir);
        let cfg = Self::default_with_base_dir(&base);
        cfg.save(config_dir)?;
        Ok(cfg)
    }

    pub fn save(&self, config_dir: &Path) -> Result<(), ConfigError> {
        std::fs::create_dir_all(config_dir)?;
        let target = config_dir.join("config.json");
        let tmp = config_dir.join("config.json.tmp");
        let json = serde_json::to_string_pretty(self)?;
        std::fs::write(&tmp, json)?;
        std::fs::rename(&tmp, &target)?;
        Ok(())
    }

    pub fn is_peer_auto_sync_enabled(&self, peer_id: &str) -> bool {
        self.auto_sync_peers
            .get(peer_id)
            .copied()
            .unwrap_or(self.auto_sync_enabled)
    }
}
