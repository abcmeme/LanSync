//! Read-only shared folder catalog, strict path-traversal guard, and anti-loop filtering.

use crate::protocol::{
    RemoteDirEntry, RemoteFileManifestItem, RemoteShareInfo, RemoteTreeResponse, SharedFolder,
    SharedFolderSummary,
};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;
use thiserror::Error;

/// Hidden marker placed inside peer-received folders (when local sync dir is inside the shared folder)
/// so received backups are never re-exported outward, preventing sync ping-pong loops.
pub const SYNCED_DIR_MARKER: &str = ".lansync-synced";

#[derive(Debug, Error)]
pub enum CatalogError {
    #[error("Shared folder not found: {0}")]
    ShareNotFound(String),
    #[error("Shared folder is disabled or missing on disk")]
    ShareUnavailable,
    #[error("Invalid or unsafe path: {0}")]
    InvalidPath(String),
    #[error("Path is not a file")]
    NotAFile,
    #[error("Path is not a directory")]
    NotADirectory,
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
}

pub fn should_ignore_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == ".ds_store"
        || lower == "thumbs.db"
        || lower == "desktop.ini"
        || lower == SYNCED_DIR_MARKER
        || lower.ends_with(".lansync.part")
}

pub fn is_synced_received_dir(path: &Path) -> bool {
    path.is_dir() && path.join(SYNCED_DIR_MARKER).exists()
}

/// Sanitize a single directory/file name component so it is valid on macOS, Windows, and Linux.
pub fn sanitize_path_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        let forbidden = matches!(
            ch,
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0'
        ) || (ch as u32) < 32;
        if forbidden {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    let trimmed = out.trim().trim_end_matches('.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "unnamed".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Validate a POSIX relative path and convert it into clean relative path segments.
pub fn validate_rel_path(rel: &str) -> Result<Vec<String>, CatalogError> {
    let trimmed = rel.trim().trim_matches('/').trim_matches('\\');
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if trimmed.contains('\0') {
        return Err(CatalogError::InvalidPath("null byte in path".into()));
    }
    // Normalize separators to check every segment strictly
    let normalized = trimmed.replace('\\', "/");
    let mut segments = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() {
            continue;
        }
        if seg == "." || seg == ".." || seg.contains(':') {
            return Err(CatalogError::InvalidPath(format!(
                "forbidden path segment '{}'",
                seg
            )));
        }
        segments.push(seg.to_string());
    }
    Ok(segments)
}

/// Convert a validated POSIX relative path into an OS-safe PathBuf for local writing.
pub fn rel_path_to_safe_local_buf(rel: &str) -> Result<PathBuf, CatalogError> {
    let segs = validate_rel_path(rel)?;
    let mut buf = PathBuf::new();
    for seg in segs {
        let clean = sanitize_path_component(&seg);
        let p = Path::new(&clean);
        // Double check via std::path::Component
        if p.components().count() != 1
            || !matches!(p.components().next(), Some(Component::Normal(_)))
        {
            return Err(CatalogError::InvalidPath(format!(
                "unsafe component '{}'",
                seg
            )));
        }
        buf.push(clean);
    }
    Ok(buf)
}

/// Strictly resolve a client-supplied relative path inside a shared folder root.
/// Blocks `..`, absolute paths, drive letters, and symlinks escaping the share root.
pub fn resolve_read_only_path(
    share_root: &Path,
    rel_path: &str,
) -> Result<(PathBuf, String), CatalogError> {
    if !share_root.exists() || !share_root.is_dir() {
        return Err(CatalogError::ShareUnavailable);
    }
    let canonical_root = std::fs::canonicalize(share_root)?;
    let segs = validate_rel_path(rel_path)?;

    let mut candidate = canonical_root.clone();
    for seg in &segs {
        candidate.push(seg);
    }

    if !candidate.exists() {
        return Err(CatalogError::Io(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "path does not exist",
        )));
    }

    let canonical_target = std::fs::canonicalize(&candidate)?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err(CatalogError::InvalidPath(
            "path escapes shared folder root".into(),
        ));
    }

    Ok((canonical_target, segs.join("/")))
}

pub fn metadata_mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Default)]
pub struct FolderStats {
    pub exists: bool,
    pub file_count: u64,
    pub total_bytes: u64,
    pub fingerprint: String,
}

/// Walk a single shared folder safely (avoiding escaping symlinks, symlink loops,
/// and locally synced received-peer directories marked with `.lansync-synced`)
/// to compute file count, total bytes, and a stable change fingerprint.
pub fn scan_folder_stats(root: &Path) -> FolderStats {
    if !root.exists() || !root.is_dir() {
        return FolderStats::default();
    }
    let Ok(canonical_root) = std::fs::canonicalize(root) else {
        return FolderStats::default();
    };

    let mut stats = FolderStats {
        exists: true,
        file_count: 0,
        total_bytes: 0,
        fingerprint: String::new(),
    };
    let mut entries_for_hash: Vec<String> = Vec::new();
    let mut visited_dirs = HashSet::new();
    let mut stack = vec![(canonical_root.clone(), String::new())];

    while let Some((dir, rel_prefix)) = stack.pop() {
        if !visited_dirs.insert(dir.clone()) {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if should_ignore_filename(&name) {
                continue;
            }
            let path = entry.path();
            let Ok(canonical) = std::fs::canonicalize(&path) else {
                continue;
            };
            if !canonical.starts_with(&canonical_root) {
                continue;
            }
            let Ok(meta) = std::fs::metadata(&canonical) else {
                continue;
            };
            let child_rel = if rel_prefix.is_empty() {
                name
            } else {
                format!("{}/{}", rel_prefix, name)
            };
            if meta.is_dir() {
                if is_synced_received_dir(&canonical) {
                    continue;
                }
                stack.push((canonical, child_rel));
            } else if meta.is_file() {
                let len = meta.len();
                let mtime = metadata_mtime_ms(&meta);
                stats.file_count += 1;
                stats.total_bytes += len;
                entries_for_hash.push(format!("{}|{}|{}", child_rel, len, mtime));
            }
        }
    }

    entries_for_hash.sort();
    let mut hasher = Sha256::new();
    for line in &entries_for_hash {
        hasher.update(line.as_bytes());
        hasher.update(b"\n");
    }
    stats.fingerprint = hex::encode(hasher.finalize());
    stats
}

/// List immediate children of a shared folder directory for the remote file explorer.
pub fn list_share_tree(
    share: &SharedFolder,
    rel_path: &str,
) -> Result<RemoteTreeResponse, CatalogError> {
    if !share.enabled {
        return Err(CatalogError::ShareUnavailable);
    }
    let root = Path::new(&share.path);
    let canonical_root = std::fs::canonicalize(root).map_err(|_| CatalogError::ShareUnavailable)?;
    let (target_dir, clean_rel) = resolve_read_only_path(root, rel_path)?;
    if !target_dir.is_dir() {
        return Err(CatalogError::NotADirectory);
    }

    let mut entries = Vec::new();
    for entry in std::fs::read_dir(&target_dir)?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if should_ignore_filename(&name) {
            continue;
        }
        let path = entry.path();
        let Ok(canonical) = std::fs::canonicalize(&path) else {
            continue;
        };
        if !canonical.starts_with(&canonical_root) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&canonical) else {
            continue;
        };
        let is_dir = meta.is_dir();
        if is_dir && is_synced_received_dir(&canonical) {
            continue;
        }
        if !is_dir && !meta.is_file() {
            continue;
        }
        let child_rel = if clean_rel.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", clean_rel, name)
        };
        entries.push(RemoteDirEntry {
            name,
            rel_path: child_rel,
            is_dir,
            size: if is_dir { 0 } else { meta.len() },
            mtime_ms: metadata_mtime_ms(&meta),
            synced: false,
            local_path: None,
        });
    }

    // Directories first, then alphabetical case-insensitive
    entries.sort_by(|a, b| {
        b.is_dir.cmp(&a.is_dir).then_with(|| {
            a.name
                .to_ascii_lowercase()
                .cmp(&b.name.to_ascii_lowercase())
        })
    });

    Ok(RemoteTreeResponse {
        share_id: share.id.clone(),
        share_name: share.name.clone(),
        current_path: clean_rel,
        entries,
    })
}

/// Recursively collect flat file manifest for one share (optionally restricted to `sub_path`).
pub fn build_share_manifest(
    share: &SharedFolder,
    sub_path: Option<&str>,
) -> Result<Vec<RemoteFileManifestItem>, CatalogError> {
    if !share.enabled {
        return Err(CatalogError::ShareUnavailable);
    }
    let root = Path::new(&share.path);
    let canonical_root = std::fs::canonicalize(root).map_err(|_| CatalogError::ShareUnavailable)?;
    let (start_path, base_rel) = match sub_path {
        Some(p) if !p.trim().is_empty() => resolve_read_only_path(root, p)?,
        _ => (canonical_root.clone(), String::new()),
    };

    let mut items = Vec::new();
    let meta = std::fs::metadata(&start_path)?;
    if meta.is_file() {
        items.push(RemoteFileManifestItem {
            share_id: share.id.clone(),
            share_name: share.name.clone(),
            rel_path: base_rel,
            size: meta.len(),
            mtime_ms: metadata_mtime_ms(&meta),
        });
        return Ok(items);
    }

    let mut visited_dirs = HashSet::new();
    let mut stack = vec![(start_path, base_rel)];

    while let Some((dir, rel_prefix)) = stack.pop() {
        if !visited_dirs.insert(dir.clone()) {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if should_ignore_filename(&name) {
                continue;
            }
            let path = entry.path();
            let Ok(canonical) = std::fs::canonicalize(&path) else {
                continue;
            };
            if !canonical.starts_with(&canonical_root) {
                continue;
            }
            let Ok(meta) = std::fs::metadata(&canonical) else {
                continue;
            };
            let child_rel = if rel_prefix.is_empty() {
                name
            } else {
                format!("{}/{}", rel_prefix, name)
            };
            if meta.is_dir() {
                if is_synced_received_dir(&canonical) {
                    continue;
                }
                stack.push((canonical, child_rel));
            } else if meta.is_file() {
                items.push(RemoteFileManifestItem {
                    share_id: share.id.clone(),
                    share_name: share.name.clone(),
                    rel_path: child_rel,
                    size: meta.len(),
                    mtime_ms: metadata_mtime_ms(&meta),
                });
            }
        }
    }

    items.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    Ok(items)
}

#[derive(Debug, Clone, Default)]
pub struct CatalogSnapshot {
    pub catalog_rev: u64,
    pub fingerprint: String,
    pub folder_stats: HashMap<String, FolderStats>,
    pub total_files: u64,
    pub total_bytes: u64,
    pub enabled_share_count: u64,
}

impl CatalogSnapshot {
    pub fn compute(shares: &[SharedFolder], prev: Option<&CatalogSnapshot>) -> Self {
        let mut folder_stats = HashMap::new();
        let mut total_files = 0u64;
        let mut total_bytes = 0u64;
        let mut enabled_share_count = 0u64;
        let mut hasher = Sha256::new();

        for share in shares {
            let stats = scan_folder_stats(Path::new(&share.path));
            if share.enabled && stats.exists {
                enabled_share_count += 1;
                total_files += stats.file_count;
                total_bytes += stats.total_bytes;
                hasher.update(share.id.as_bytes());
                hasher.update(b"|");
                hasher.update(share.name.as_bytes());
                hasher.update(b"|");
                hasher.update(stats.fingerprint.as_bytes());
                hasher.update(b"\n");
            }
            folder_stats.insert(share.id.clone(), stats);
        }

        let fingerprint = hex::encode(hasher.finalize());
        let catalog_rev = match prev {
            Some(p) if p.fingerprint == fingerprint && p.catalog_rev > 0 => p.catalog_rev,
            Some(p) => p.catalog_rev + 1,
            None => 1,
        };

        Self {
            catalog_rev,
            fingerprint,
            folder_stats,
            total_files,
            total_bytes,
            enabled_share_count,
        }
    }

    pub fn summaries(&self, shares: &[SharedFolder]) -> Vec<SharedFolderSummary> {
        shares
            .iter()
            .map(|s| {
                let st = self.folder_stats.get(&s.id).cloned().unwrap_or_default();
                SharedFolderSummary {
                    id: s.id.clone(),
                    name: s.name.clone(),
                    path: s.path.clone(),
                    enabled: s.enabled,
                    exists: st.exists,
                    file_count: st.file_count,
                    total_bytes: st.total_bytes,
                }
            })
            .collect()
    }

    pub fn remote_shares(&self, shares: &[SharedFolder]) -> Vec<RemoteShareInfo> {
        shares
            .iter()
            .filter(|s| s.enabled)
            .filter_map(|s| {
                let st = self.folder_stats.get(&s.id)?;
                if !st.exists {
                    return None;
                }
                Some(RemoteShareInfo {
                    id: s.id.clone(),
                    name: s.name.clone(),
                    file_count: st.file_count,
                    total_bytes: st.total_bytes,
                    synced: false,
                    local_path: None,
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_traversal_is_blocked() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("hello.txt");
        std::fs::write(&file, b"ok").unwrap();

        assert!(resolve_read_only_path(dir.path(), "hello.txt").is_ok());
        assert!(resolve_read_only_path(dir.path(), "../secret.txt").is_err());
        assert!(resolve_read_only_path(dir.path(), "a/../../etc/passwd").is_err());
        assert!(resolve_read_only_path(dir.path(), "C:\\Windows\\System32").is_err());
    }
}
