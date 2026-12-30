use crate::catalog::{
    build_share_manifest, list_share_tree, resolve_read_only_path, CatalogError, CatalogSnapshot,
};
use crate::config::{current_os_name, AppConfig};
use crate::crypto::{
    build_http_auth_message, encrypt_frame, encrypt_framed_bytes, ShareKeys, FRAME_TYPE_DATA,
    FRAME_TYPE_EOF_HASH, STREAM_CHUNK_SIZE,
};
use crate::discovery::MAX_CLOCK_SKEW_SECS;
use crate::protocol::{PeerNodeInfo, RemoteManifestResponse};
use axum::{
    body::Body,
    extract::{Query, State},
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use bytes::Bytes;
use chrono::Utc;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::Arc;
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, RwLock};

pub const HDR_NODE: &str = "x-lansync-node";
pub const HDR_TS: &str = "x-lansync-ts";
pub const HDR_NONCE: &str = "x-lansync-nonce";
pub const HDR_SIG: &str = "x-lansync-sig";

#[derive(Clone)]
pub struct ServerState {
    pub config: Arc<RwLock<AppConfig>>,
    pub keys: Arc<RwLock<Option<ShareKeys>>>,
    pub catalog: Arc<RwLock<CatalogSnapshot>>,
}

#[derive(Debug, Deserialize)]
struct TreeQuery {
    share_id: String,
    #[serde(default)]
    path: String,
}

#[derive(Debug, Deserialize)]
struct ManifestQuery {
    share_id: Option<String>,
    path: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FileQuery {
    share_id: String,
    path: String,
}

pub fn build_router(state: ServerState) -> Router {
    Router::new()
        .route("/api/v1/info", get(handle_info))
        .route("/api/v1/shares", get(handle_shares))
        .route("/api/v1/tree", get(handle_tree))
        .route("/api/v1/manifest", get(handle_manifest))
        .route("/api/v1/file", get(handle_file))
        .with_state(state)
}

async fn authenticate(
    state: &ServerState,
    method: &Method,
    uri: &Uri,
    headers: &HeaderMap,
) -> Result<(ShareKeys, String), StatusCode> {
    let keys_guard = state.keys.read().await;
    let Some(keys) = keys_guard.clone() else {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    };
    drop(keys_guard);

    let node_id = headers
        .get(HDR_NODE)
        .and_then(|v| v.to_str().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let ts_str = headers
        .get(HDR_TS)
        .and_then(|v| v.to_str().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let nonce = headers
        .get(HDR_NONCE)
        .and_then(|v| v.to_str().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let sig = headers
        .get(HDR_SIG)
        .and_then(|v| v.to_str().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;

    let ts: i64 = ts_str.parse().map_err(|_| StatusCode::UNAUTHORIZED)?;
    let now = Utc::now().timestamp();
    if (now - ts).abs() > MAX_CLOCK_SKEW_SECS {
        return Err(StatusCode::UNAUTHORIZED);
    }
    if nonce.len() < 16 {
        return Err(StatusCode::UNAUTHORIZED);
    }

    let path_and_query = uri
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or(uri.path());
    let msg = build_http_auth_message(method.as_str(), path_and_query, node_id, ts, nonce);
    if !keys.verify_hmac_hex(msg.as_bytes(), sig) {
        return Err(StatusCode::FORBIDDEN);
    }

    Ok((keys, nonce.to_string()))
}

fn encrypted_json_response<T: serde::Serialize>(
    keys: &ShareKeys,
    nonce: &str,
    payload: &T,
) -> Response {
    let Ok(json) = serde_json::to_vec(payload) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    match encrypt_framed_bytes(keys, nonce, &json) {
        Ok(wire) => (
            StatusCode::OK,
            [("content-type", "application/octet-stream")],
            wire,
        )
            .into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

fn map_catalog_err(err: CatalogError) -> StatusCode {
    match err {
        CatalogError::ShareNotFound(_) => StatusCode::NOT_FOUND,
        CatalogError::ShareUnavailable => StatusCode::FORBIDDEN,
        CatalogError::InvalidPath(_) => StatusCode::BAD_REQUEST,
        CatalogError::NotAFile | CatalogError::NotADirectory => StatusCode::BAD_REQUEST,
        CatalogError::Io(e) if e.kind() == std::io::ErrorKind::NotFound => StatusCode::NOT_FOUND,
        CatalogError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

async fn handle_info(
    State(state): State<ServerState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    let (keys, nonce) = match authenticate(&state, &method, &uri, &headers).await {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let cfg = state.config.read().await.clone();
    let cat = state.catalog.read().await.clone();
    let info = PeerNodeInfo {
        node_id: cfg.node_id,
        username: cfg.username,
        device_name: cfg.device_name,
        os: current_os_name(),
        catalog_rev: cat.catalog_rev,
        share_count: cat.enabled_share_count,
        file_count: cat.total_files,
        total_bytes: cat.total_bytes,
    };
    encrypted_json_response(&keys, &nonce, &info)
}

async fn handle_shares(
    State(state): State<ServerState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    let (keys, nonce) = match authenticate(&state, &method, &uri, &headers).await {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let cfg = state.config.read().await.clone();
    let cat = state.catalog.read().await.clone();
    let shares = cat.remote_shares(&cfg.shared_folders);
    encrypted_json_response(&keys, &nonce, &shares)
}

async fn handle_tree(
    State(state): State<ServerState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(q): Query<TreeQuery>,
) -> Response {
    let (keys, nonce) = match authenticate(&state, &method, &uri, &headers).await {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let share = {
        let cfg = state.config.read().await;
        cfg.shared_folders
            .iter()
            .find(|s| s.id == q.share_id && s.enabled)
            .cloned()
    };
    let Some(share) = share else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let path = q.path;
    let res = tokio::task::spawn_blocking(move || list_share_tree(&share, &path)).await;
    match res {
        Ok(Ok(tree)) => encrypted_json_response(&keys, &nonce, &tree),
        Ok(Err(e)) => map_catalog_err(e).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn handle_manifest(
    State(state): State<ServerState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(q): Query<ManifestQuery>,
) -> Response {
    let (keys, nonce) = match authenticate(&state, &method, &uri, &headers).await {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let cfg = state.config.read().await.clone();
    let catalog_rev = state.catalog.read().await.catalog_rev;

    let target_shares: Vec<_> = match q.share_id {
        Some(ref sid) if !sid.is_empty() => cfg
            .shared_folders
            .iter()
            .filter(|s| &s.id == sid && s.enabled)
            .cloned()
            .collect(),
        _ => cfg
            .shared_folders
            .iter()
            .filter(|s| s.enabled)
            .cloned()
            .collect(),
    };

    let sub_path = q.path;
    let res = tokio::task::spawn_blocking(move || {
        let mut all_files = Vec::new();
        for share in &target_shares {
            if let Ok(mut items) = build_share_manifest(share, sub_path.as_deref()) {
                all_files.append(&mut items);
            }
        }
        all_files
    })
    .await;

    match res {
        Ok(files) => {
            let resp = RemoteManifestResponse {
                node_id: cfg.node_id,
                catalog_rev,
                files,
            };
            encrypted_json_response(&keys, &nonce, &resp)
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn handle_file(
    State(state): State<ServerState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(q): Query<FileQuery>,
) -> Response {
    let (keys, nonce) = match authenticate(&state, &method, &uri, &headers).await {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let share = {
        let cfg = state.config.read().await;
        cfg.shared_folders
            .iter()
            .find(|s| s.id == q.share_id && s.enabled)
            .cloned()
    };
    let Some(share) = share else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let resolved = {
        let share_path = share.path.clone();
        let req_path = q.path.clone();
        tokio::task::spawn_blocking(move || resolve_read_only_path(Path::new(&share_path), &req_path))
            .await
    };

    let file_path = match resolved {
        Ok(Ok((p, _))) => p,
        Ok(Err(e)) => return map_catalog_err(e).into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };

    let meta = match tokio::fs::metadata(&file_path).await {
        Ok(m) if m.is_file() => m,
        Ok(_) => return StatusCode::BAD_REQUEST.into_response(),
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };
    let file_size = meta.len();

    let mut file = match tokio::fs::File::open(&file_path).await {
        Ok(f) => f,
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };

    // Stream file in 64 KiB encrypted ChaCha20-Poly1305 frames with an authenticated EOF SHA-256 frame
    let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(8);
    tokio::spawn(async move {
        let cipher = keys.derive_request_cipher(&nonce);
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; STREAM_CHUNK_SIZE];
        let mut idx = 0u64;

        loop {
            match file.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => {
                    let slice = &buf[..n];
                    hasher.update(slice);
                    match encrypt_frame(&cipher, idx, FRAME_TYPE_DATA, slice) {
                        Ok(frame) => {
                            if tx.send(Ok(Bytes::from(frame))).await.is_err() {
                                return;
                            }
                        }
                        Err(_) => {
                            let _ = tx
                                .send(Err(std::io::Error::new(
                                    std::io::ErrorKind::Other,
                                    "encryption failed",
                                )))
                                .await;
                            return;
                        }
                    }
                    idx += 1;
                }
                Err(e) => {
                    let _ = tx.send(Err(e)).await;
                    return;
                }
            }
        }

        let digest = hasher.finalize();
        if let Ok(eof_frame) = encrypt_frame(&cipher, idx, FRAME_TYPE_EOF_HASH, &digest) {
            let _ = tx.send(Ok(Bytes::from(eof_frame))).await;
        }
    });

    // Convert channel receiver into an AsyncRead/Stream body
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|item| (item, rx))
    });
    let body = Body::from_stream(stream);

    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "application/octet-stream")
        .header("x-lansync-file-size", file_size.to_string())
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}
