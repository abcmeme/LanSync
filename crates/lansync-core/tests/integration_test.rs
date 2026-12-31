use lansync_core::{
    ConflictStrategy, CoreEvent, EngineOptions, LanSyncEngine, SyncJobStatus, SyncSelectionItem,
};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

async fn start_test_node(
    udp_port: u16,
    share_code: &str,
    username: &str,
    device_name: &str,
) -> (Arc<LanSyncEngine>, tempfile::TempDir, tempfile::TempDir) {
    let cfg_dir = tempfile::tempdir().unwrap();
    let data_dir = tempfile::tempdir().unwrap();

    let engine = LanSyncEngine::start(EngineOptions {
        config_dir: Some(cfg_dir.path().to_path_buf()),
        default_data_base: Some(data_dir.path().to_path_buf()),
        udp_port_override: Some(udp_port),
        extra_broadcast_targets: vec![],
        initial_share_code: Some(share_code.to_string()),
        initial_username: Some(username.to_string()),
        initial_device_name: Some(device_name.to_string()),
    })
    .await
    .expect("engine should start");

    (engine, cfg_dir, data_dir)
}

async fn wait_until<F, Fut>(timeout: Duration, mut pred: F) -> bool
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let deadline = tokio::time::Instant::now() + timeout;
    while tokio::time::Instant::now() < deadline {
        if pred().await {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
    false
}

#[tokio::test]
async fn test_udp_discovery_share_code_isolation_and_identity_edit() {
    let port = 46871;
    let (node_a, _ca, _da) = start_test_node(port, "TEAM-999", "alice", "Alice-Mac").await;
    let (node_b, _cb, _db) = start_test_node(port, "TEAM-999", "bob", "Bob-Win").await;
    let (node_c, _cc, _dc) = start_test_node(port, "OTHER-111", "charlie", "Charlie-Linux").await;

    // A and B must discover each other via UDP broadcast, while C (different share code) is isolated
    let found = wait_until(Duration::from_secs(6), || async {
        let pa = node_a.list_peers().await;
        let pb = node_b.list_peers().await;
        pa.len() == 1
            && pb.len() == 1
            && pa[0].device_name == "Bob-Win"
            && pb[0].device_name == "Alice-Mac"
    })
    .await;
    assert!(
        found,
        "Peers with identical share code should discover each other via UDP broadcast"
    );

    // Verify C sees nobody and A/B do not see C
    assert!(node_c.list_peers().await.is_empty());
    assert_eq!(node_a.list_peers().await.len(), 1);

    // Edit Alice's username & device name dynamically
    node_a
        .update_identity("alice-pro".into(), "Studio-MacBook".into())
        .await
        .unwrap();

    let updated = wait_until(Duration::from_secs(5), || async {
        let pb = node_b.list_peers().await;
        pb.len() == 1 && pb[0].username == "alice-pro" && pb[0].device_name == "Studio-MacBook"
    })
    .await;
    assert!(
        updated,
        "Peer B should observe updated username and device name"
    );

    // Now switch Charlie to the same share code
    node_c.update_share_code("TEAM-999".into()).await.unwrap();
    let c_joined = wait_until(Duration::from_secs(5), || async {
        node_a.list_peers().await.len() == 2 && node_c.list_peers().await.len() == 2
    })
    .await;
    assert!(
        c_joined,
        "Peer C should join LAN group after switching share code"
    );

    // Graceful shutdown sends UDP "bye"
    node_c.shutdown().await;
    let c_left = wait_until(Duration::from_secs(4), || async {
        node_a.list_peers().await.len() == 1
    })
    .await;
    assert!(
        c_left,
        "Peer A should remove Peer C immediately on graceful bye"
    );

    node_a.shutdown().await;
    node_b.shutdown().await;
}

#[tokio::test]
async fn test_readonly_browse_manual_sync_progress_and_incremental_skip() {
    let port = 46872;
    let (node_a, _ca, data_a) = start_test_node(port, "SYNC-LAB", "sender", "Sender-PC").await;
    let (node_b, _cb, data_b) = start_test_node(port, "SYNC-LAB", "receiver", "Receiver-PC").await;

    // Populate Sender's single shared folder directly with nested files + a 1.5 MB binary file
    let shared_root = data_a.path().to_path_buf();
    std::fs::create_dir_all(shared_root.join("docs")).unwrap();
    std::fs::write(
        shared_root.join("docs/hello.txt"),
        b"Hello LanSync Encrypted World!",
    )
    .unwrap();
    let big_data: Vec<u8> = (0..(1500 * 1024)).map(|i| ((i * 31) % 256) as u8).collect();
    std::fs::write(shared_root.join("payload.bin"), &big_data).unwrap();
    node_a.rescan_catalog().await;

    // Wait for discovery
    let discovered = wait_until(Duration::from_secs(6), || async {
        node_b.list_peers().await.len() == 1
    })
    .await;
    assert!(discovered);

    let peer_a = node_b.list_peers().await.remove(0);

    // Browse shares and directory tree
    let shares = node_b.browse_peer_shares(&peer_a.node_id).await.unwrap();
    assert_eq!(shares.len(), 1);
    let share_id = shares[0].id.clone();

    let root_tree = node_b
        .browse_peer_tree(&peer_a.node_id, &share_id, "")
        .await
        .unwrap();
    assert_eq!(root_tree.entries.len(), 2);
    assert!(root_tree.entries[0].is_dir);
    assert_eq!(root_tree.entries[0].name, "docs");
    assert!(
        !root_tree.entries[1].synced,
        "file should show unsynced (gray dot) before sync"
    );

    // Path traversal must be rejected
    assert!(node_b
        .browse_peer_tree(&peer_a.node_id, &share_id, "../../etc")
        .await
        .is_err());

    // Subscribe to events and run full manual sync
    let mut rx = node_b.subscribe_events();
    let job_id = node_b.sync_peer(&peer_a.node_id).await.unwrap();

    let mut saw_progress = false;
    let mut completed_snap = None;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(ev)) = tokio::time::timeout(Duration::from_millis(500), rx.recv()).await {
            match ev {
                CoreEvent::SyncProgress(snap) if snap.job_id == job_id => {
                    saw_progress = true;
                }
                CoreEvent::SyncCompleted(snap) if snap.job_id == job_id => {
                    completed_snap = Some(snap);
                    break;
                }
                _ => {}
            }
        }
    }

    let snap = completed_snap.expect("sync should complete");
    assert!(saw_progress, "should emit live SyncProgress events");
    assert_eq!(snap.status, SyncJobStatus::Completed);
    assert_eq!(snap.completed_files, 2);
    assert_eq!(snap.skipped_files, 0);
    assert_eq!(snap.failed_files, 0);

    // Verify synced files land directly inside Receiver's shared folder under `<shared_folder>/<PeerName>/...`
    let target_dir = PathBuf::from(&snap.target_dir);
    assert_eq!(target_dir, data_b.path().join("Sender-PC"));
    let synced_hello = target_dir.join("docs/hello.txt");
    let synced_bin = target_dir.join("payload.bin");
    assert_eq!(
        std::fs::read(&synced_hello).unwrap(),
        b"Hello LanSync Encrypted World!"
    );
    assert_eq!(std::fs::read(&synced_bin).unwrap(), big_data);

    // Verify Receiver does NOT re-export received Sender-PC folder outward (no sync loop!)
    node_b.rescan_catalog().await;
    let status_b = node_b.get_status().await;
    assert_eq!(
        status_b.total_shared_files, 0,
        "pulled peer folder inside shared folder must not be re-shared outward"
    );

    // Verify local shared browsing on Sender shows its own files (marked synced=true with local_path)
    // and on Receiver hides the `.lansync-synced` peer backup directory
    let local_a = node_a.browse_local_tree("").await.unwrap();
    assert_eq!(local_a.entries.len(), 2);
    assert!(local_a
        .entries
        .iter()
        .all(|e| e.synced && e.local_path.is_some()));

    let local_b = node_b.browse_local_tree("").await.unwrap();
    assert!(
        local_b.entries.is_empty(),
        "local shared browsing should not display synced peer folders"
    );

    // Verify importing an external file into Receiver's local shared folder works and updates catalog
    let ext_tmp = tempfile::tempdir().unwrap();
    let ext_file = ext_tmp.path().join("my_doc.txt");
    std::fs::write(&ext_file, b"shared from receiver").unwrap();
    let imported = node_b
        .import_files_to_shared(vec![ext_file.to_string_lossy().to_string()], "")
        .await
        .unwrap();
    assert_eq!(imported, 1);
    let local_b_after = node_b.browse_local_tree("").await.unwrap();
    assert_eq!(local_b_after.entries.len(), 1);
    assert_eq!(local_b_after.entries[0].name, "my_doc.txt");

    // After sync, browse_peer_tree must report synced == true (green dot)
    let root_tree_after = node_b
        .browse_peer_tree(&peer_a.node_id, &share_id, "")
        .await
        .unwrap();
    assert!(
        root_tree_after.entries.iter().all(|e| e.synced),
        "all synced entries should report synced == true after sync"
    );

    // Second manual sync should skip both unchanged files!
    let job_id_2 = node_b.sync_peer(&peer_a.node_id).await.unwrap();
    let mut completed_2 = None;
    let deadline2 = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < deadline2 {
        if let Ok(Ok(CoreEvent::SyncCompleted(s))) =
            tokio::time::timeout(Duration::from_millis(500), rx.recv()).await
        {
            if s.job_id == job_id_2 {
                completed_2 = Some(s);
                break;
            }
        }
    }
    let snap2 = completed_2.expect("second sync should complete");
    assert_eq!(snap2.completed_files, 0);
    assert_eq!(snap2.skipped_files, 2);

    // Forced re-sync must re-download all files instead of skipping them
    let job_id_force = node_b
        .sync_peer_with_options(&peer_a.node_id, true)
        .await
        .unwrap();
    let mut completed_force = None;
    let deadline_force = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < deadline_force {
        if let Ok(Ok(CoreEvent::SyncCompleted(s))) =
            tokio::time::timeout(Duration::from_millis(500), rx.recv()).await
        {
            if s.job_id == job_id_force {
                completed_force = Some(s);
                break;
            }
        }
    }
    let snap_force = completed_force.expect("forced re-sync should complete");
    assert_eq!(snap_force.completed_files, 2);
    assert_eq!(snap_force.skipped_files, 0);

    // Verify single-file selection download also works
    std::fs::write(shared_root.join("single.txt"), b"one file only").unwrap();
    node_a.rescan_catalog().await;
    let job_id_3 = node_b
        .sync_peer_selection(
            &peer_a.node_id,
            vec![SyncSelectionItem {
                share_id: share_id.clone(),
                rel_path: "single.txt".into(),
                is_dir: false,
            }],
        )
        .await
        .unwrap();
    let mut completed_3 = None;
    let deadline3 = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < deadline3 {
        if let Ok(Ok(CoreEvent::SyncCompleted(s))) =
            tokio::time::timeout(Duration::from_millis(500), rx.recv()).await
        {
            if s.job_id == job_id_3 {
                completed_3 = Some(s);
                break;
            }
        }
    }
    let snap3 = completed_3.expect("single file sync should complete");
    assert_eq!(snap3.completed_files, 1);
    assert_eq!(
        std::fs::read(target_dir.join("single.txt")).unwrap(),
        b"one file only"
    );

    // Verify Receiver's shared folder holds synced files and Sender's files remain untouched
    assert!(data_b.path().join("Sender-PC").exists());
    assert_eq!(
        std::fs::read(shared_root.join("docs/hello.txt")).unwrap(),
        b"Hello LanSync Encrypted World!"
    );

    node_a.shutdown().await;
    node_b.shutdown().await;
}

#[tokio::test]
async fn test_reactive_auto_sync_and_keep_both_conflict_strategy() {
    let port = 46873;
    let (node_a, _ca, data_a) = start_test_node(port, "AUTO-777", "host", "Host-Mac").await;
    let (node_b, _cb, _db) = start_test_node(port, "AUTO-777", "backup", "Backup-Linux").await;

    // Enable Auto-Sync with KeepBoth conflict policy on Node B
    node_b
        .update_settings(
            None,
            None,
            Some(true),
            Some(5),
            Some(ConflictStrategy::KeepBoth),
        )
        .await
        .unwrap();

    // Wait for discovery
    let discovered = wait_until(Duration::from_secs(6), || async {
        node_b.list_peers().await.len() == 1
    })
    .await;
    assert!(discovered);

    // Drop a new file into Host's single shared folder — watcher should bump catalog_rev and trigger auto-sync on Backup!
    let shared_root = data_a.path().to_path_buf();
    let src_file = shared_root.join("auto_note.txt");
    std::fs::write(&src_file, b"version 1").unwrap();

    let peer_a = node_b.list_peers().await.remove(0);
    let status_b = node_b.get_status().await;
    let peer_dir =
        lansync_core::sync_engine::SyncManager::peer_target_dir(&status_b.download_dir, &peer_a);
    let expected_file = peer_dir.join("auto_note.txt");

    let synced_v1 = wait_until(Duration::from_secs(10), || async {
        expected_file.exists()
            && std::fs::read(&expected_file).ok().as_deref() == Some(b"version 1")
    })
    .await;
    assert!(
        synced_v1,
        "Auto-sync should automatically pull newly created file"
    );

    // Wait slightly so mtime differs clearly, then update the file on Host
    tokio::time::sleep(Duration::from_secs(3)).await;
    std::fs::write(&src_file, b"version 2 updated content").unwrap();

    let synced_v2 = wait_until(Duration::from_secs(10), || async {
        let Ok(rd) = std::fs::read_dir(&peer_dir) else {
            return false;
        };
        let files: Vec<_> = rd
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("auto_note"))
            .collect();
        files.len() >= 2
    })
    .await;
    assert!(
        synced_v2,
        "Auto-sync with KeepBoth should preserve v1 and save v2 as timestamped copy"
    );

    // Original v1 is still intact!
    assert_eq!(std::fs::read(&expected_file).unwrap(), b"version 1");

    node_a.shutdown().await;
    node_b.shutdown().await;
}
