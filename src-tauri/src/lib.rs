use lansync_core::{
    ConflictStrategy, CoreEvent, EngineOptions, LanSyncEngine, LocalNodeStatus, PeerInfo,
    RemoteShareInfo, RemoteTreeResponse, SharedFolderSummary, SyncJobSnapshot, SyncSelectionItem,
};
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

struct AppState {
    engine: Arc<LanSyncEngine>,
}

#[tauri::command]
async fn get_status(state: State<'_, AppState>) -> Result<LocalNodeStatus, String> {
    Ok(state.engine.get_status().await)
}

#[tauri::command]
async fn update_identity(
    state: State<'_, AppState>,
    username: String,
    device_name: String,
) -> Result<LocalNodeStatus, String> {
    state
        .engine
        .update_identity(username, device_name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn update_share_code(
    state: State<'_, AppState>,
    share_code: String,
) -> Result<LocalNodeStatus, String> {
    state
        .engine
        .update_share_code(share_code)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_shared_folder(
    state: State<'_, AppState>,
    path: String,
) -> Result<LocalNodeStatus, String> {
    state
        .engine
        .set_shared_folder(path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_sharing_enabled(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<LocalNodeStatus, String> {
    state
        .engine
        .set_sharing_enabled(enabled)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn update_settings(
    state: State<'_, AppState>,
    download_dir: Option<String>,
    sync_to_shared_folder: Option<bool>,
    auto_sync_enabled: Option<bool>,
    auto_sync_interval_secs: Option<u64>,
    conflict_strategy: Option<ConflictStrategy>,
) -> Result<LocalNodeStatus, String> {
    state
        .engine
        .update_settings(
            download_dir,
            sync_to_shared_folder,
            auto_sync_enabled,
            auto_sync_interval_secs,
            conflict_strategy,
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_peer_auto_sync(
    state: State<'_, AppState>,
    peer_id: String,
    enabled: bool,
) -> Result<LocalNodeStatus, String> {
    state
        .engine
        .set_peer_auto_sync(peer_id, enabled)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_shared_folders(
    state: State<'_, AppState>,
) -> Result<Vec<SharedFolderSummary>, String> {
    Ok(state.engine.list_shared_folders().await)
}

#[tauri::command]
async fn add_shared_folder(
    state: State<'_, AppState>,
    path: String,
    name: Option<String>,
) -> Result<Vec<SharedFolderSummary>, String> {
    state
        .engine
        .add_shared_folder(path, name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn remove_shared_folder(
    state: State<'_, AppState>,
    share_id: String,
) -> Result<Vec<SharedFolderSummary>, String> {
    state
        .engine
        .remove_shared_folder(&share_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn toggle_shared_folder(
    state: State<'_, AppState>,
    share_id: String,
    enabled: bool,
) -> Result<Vec<SharedFolderSummary>, String> {
    state
        .engine
        .toggle_shared_folder(&share_id, enabled)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn rename_shared_folder(
    state: State<'_, AppState>,
    share_id: String,
    name: String,
) -> Result<Vec<SharedFolderSummary>, String> {
    state
        .engine
        .rename_shared_folder(&share_id, name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn rescan_catalog(state: State<'_, AppState>) -> Result<(), String> {
    state.engine.rescan_catalog().await;
    Ok(())
}

#[tauri::command]
async fn list_peers(state: State<'_, AppState>) -> Result<Vec<PeerInfo>, String> {
    Ok(state.engine.list_peers().await)
}

#[tauri::command]
async fn trigger_broadcast_now(state: State<'_, AppState>) -> Result<(), String> {
    state.engine.trigger_broadcast_now().await;
    Ok(())
}

#[tauri::command]
async fn browse_local_tree(
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<RemoteTreeResponse, String> {
    state
        .engine
        .browse_local_tree(&rel_path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn import_files_to_shared(
    state: State<'_, AppState>,
    source_paths: Vec<String>,
    target_rel_dir: String,
) -> Result<u64, String> {
    state
        .engine
        .import_files_to_shared(source_paths, &target_rel_dir)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sync_all_peers(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state
        .engine
        .sync_all_peers()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn browse_peer_shares(
    state: State<'_, AppState>,
    peer_id: String,
) -> Result<Vec<RemoteShareInfo>, String> {
    state
        .engine
        .browse_peer_shares(&peer_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn browse_peer_tree(
    state: State<'_, AppState>,
    peer_id: String,
    share_id: String,
    rel_path: String,
) -> Result<RemoteTreeResponse, String> {
    state
        .engine
        .browse_peer_tree(&peer_id, &share_id, &rel_path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sync_peer(state: State<'_, AppState>, peer_id: String) -> Result<String, String> {
    state
        .engine
        .sync_peer(&peer_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sync_peer_folder(
    state: State<'_, AppState>,
    peer_id: String,
    share_id: String,
    rel_path: String,
) -> Result<String, String> {
    state
        .engine
        .sync_peer_folder(&peer_id, share_id, rel_path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sync_peer_selection(
    state: State<'_, AppState>,
    peer_id: String,
    items: Vec<SyncSelectionItem>,
) -> Result<String, String> {
    state
        .engine
        .sync_peer_selection(&peer_id, items)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cancel_sync_job(state: State<'_, AppState>, job_id: String) -> Result<bool, String> {
    Ok(state.engine.cancel_sync_job(&job_id).await)
}

#[tauri::command]
async fn list_active_jobs(state: State<'_, AppState>) -> Result<Vec<SyncJobSnapshot>, String> {
    Ok(state.engine.list_active_jobs().await)
}

#[tauri::command]
async fn list_sync_history(state: State<'_, AppState>) -> Result<Vec<SyncJobSnapshot>, String> {
    Ok(state.engine.list_sync_history().await)
}

#[tauri::command]
async fn clear_sync_history(state: State<'_, AppState>) -> Result<(), String> {
    state.engine.clear_sync_history().await;
    Ok(())
}

#[tauri::command]
async fn open_local_path(app: AppHandle, path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        // Fallback to parent directory if target folder hasn't been created yet
        if let Some(parent) = p.parent() {
            if parent.exists() {
                return app
                    .opener()
                    .open_path(parent.to_string_lossy().to_string(), None::<&str>)
                    .map_err(|e| format!("无法打开目录: {}", e));
            }
        }
        return Err("路径不存在".into());
    }
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| format!("无法打开路径: {}", e))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .try_init();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir().ok();
            let engine = tauri::async_runtime::block_on(async move {
                LanSyncEngine::start(EngineOptions {
                    config_dir,
                    ..Default::default()
                })
                .await
            })
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;

            // Forward CoreEvents to Tauri frontend
            let mut rx = engine.subscribe_events();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    match rx.recv().await {
                        Ok(event) => match event {
                            CoreEvent::PeersUpdated(peers) => {
                                let _ = handle.emit("lansync://peers-updated", peers);
                            }
                            CoreEvent::SyncProgress(job) => {
                                let _ = handle.emit("lansync://sync-progress", job);
                            }
                            CoreEvent::SyncCompleted(job) => {
                                let _ = handle.emit("lansync://sync-completed", job);
                            }
                            CoreEvent::CatalogUpdated {
                                catalog_rev,
                                total_files,
                                total_bytes,
                            } => {
                                let _ = handle.emit(
                                    "lansync://catalog-updated",
                                    serde_json::json!({
                                        "catalog_rev": catalog_rev,
                                        "total_files": total_files,
                                        "total_bytes": total_bytes,
                                    }),
                                );
                            }
                            CoreEvent::ConfigUpdated(status) => {
                                let _ = handle.emit("lansync://config-updated", status);
                            }
                        },
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            });

            app.manage(AppState { engine });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_status,
            update_identity,
            update_share_code,
            set_shared_folder,
            set_sharing_enabled,
            update_settings,
            set_peer_auto_sync,
            list_shared_folders,
            add_shared_folder,
            remove_shared_folder,
            toggle_shared_folder,
            rename_shared_folder,
            rescan_catalog,
            list_peers,
            trigger_broadcast_now,
            browse_local_tree,
            import_files_to_shared,
            sync_all_peers,
            browse_peer_shares,
            browse_peer_tree,
            sync_peer,
            sync_peer_folder,
            sync_peer_selection,
            cancel_sync_job,
            list_active_jobs,
            list_sync_history,
            clear_sync_history,
            open_local_path,
        ])
        .build(tauri::generate_context!())
        .expect("error while building LanSync application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                let engine = Arc::clone(&state.engine);
                tauri::async_runtime::block_on(async move {
                    engine.shutdown().await;
                });
            }
        }
    });
}
