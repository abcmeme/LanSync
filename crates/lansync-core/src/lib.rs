//! # lansync-core
//!
//! Serverless LAN peer discovery and encrypted read-only P2P file synchronization engine.
//!
//! - **Discovery** ([`discovery`]): Multi-NIC UDP broadcast beacons authenticated with HMAC-SHA256
//!   derived from a user-defined share code (never sent in plaintext).
//! - **Transfer** ([`server`], [`client`], [`crypto`]): Read-only P2P HTTP server with 64 KiB
//!   framed ChaCha20-Poly1305 streaming encryption and end-to-end SHA-256 verification.
//! - **Sync Engine** ([`sync_engine`], [`catalog`]): Incremental one-way pull/backup with live
//!   progress streaming, anti-loop `.lansync-synced` protection, and reactive `notify` auto-sync.

pub mod catalog;
pub mod client;
pub mod config;
pub mod crypto;
pub mod discovery;
pub mod engine;
pub mod protocol;
pub mod server;
pub mod sync_engine;

pub use engine::{EngineError, EngineOptions, LanSyncEngine};
pub use protocol::*;
