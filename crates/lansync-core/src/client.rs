use crate::crypto::{
    build_http_auth_message, decrypt_framed_bytes, decrypt_stream_to_writer, random_nonce_hex,
    CryptoError, ShareKeys,
};
use crate::protocol::{
    PeerNodeInfo, RemoteManifestResponse, RemoteShareInfo, RemoteTreeResponse,
};
use crate::server::{HDR_NODE, HDR_NONCE, HDR_SIG, HDR_TS};
use chrono::Utc;
use futures_util::TryStreamExt;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::de::DeserializeOwned;
use std::error::Error as StdError;
use std::time::Duration;
use thiserror::Error;
use tokio::io::AsyncWrite;
use tokio_util::io::StreamReader;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Error)]
pub enum ClientError {
    #[error("{0}")]
    Http(String),
    #[error("对端返回错误状态码 HTTP {0}")]
    Status(u16),
    #[error("加密或完整性校验失败: {0}")]
    Crypto(#[from] CryptoError),
    #[error("数据解析失败: {0}")]
    Json(#[from] serde_json::Error),
    #[error("传输已取消")]
    Cancelled,
}

impl From<reqwest::Error> for ClientError {
    fn from(err: reqwest::Error) -> Self {
        let mut chain = vec![err.to_string()];
        let mut cur: Option<&(dyn StdError + 'static)> = err.source();
        while let Some(src) = cur {
            let s = src.to_string();
            if chain.last().map(|l| l.as_str()) != Some(s.as_str()) {
                chain.push(s);
            }
            cur = src.source();
        }
        let detail = chain.join(" -> ");
        let lower = detail.to_ascii_lowercase();
        let hint = if lower.contains("no route to host") || lower.contains("os error 65") {
            "（提示：macOS 请前往「系统设置 → 隐私与安全性 → 本地网络」开启 LanSync 权限；如仍不通请检查是否开启了路由器无线隔离）"
        } else if lower.contains("connection refused") || lower.contains("os error 61") {
            "（提示：对端端口未就绪或被防火墙拦截，请确认对方 LanSync 正在运行并放行防火墙）"
        } else if lower.contains("timed out") || err.is_timeout() {
            "（提示：连接超时，请检查双方防火墙或局域网连通性）"
        } else {
            ""
        };
        ClientError::Http(format!("{}{}", detail, hint))
    }
}

#[derive(Clone)]
pub struct PeerClient {
    http: reqwest::Client,
}

impl Default for PeerClient {
    fn default() -> Self {
        Self::new()
    }
}

impl PeerClient {
    pub fn new() -> Self {
        // CRITICAL: Always bypass OS/env HTTP & SOCKS proxies (Clash/Surge/V2Ray/etc.)
        // because LanSync communicates directly with peers over private LAN IPs.
        let http = reqwest::Client::builder()
            .no_proxy()
            .tcp_nodelay(true)
            .connect_timeout(Duration::from_secs(6))
            .pool_idle_timeout(Duration::from_secs(30))
            .build()
            .expect("Failed to build reqwest client");
        Self { http }
    }

    fn encode_query_val(v: &str) -> String {
        utf8_percent_encode(v, NON_ALPHANUMERIC).to_string()
    }

    async fn get_encrypted_raw(
        &self,
        ip: &str,
        port: u16,
        path_and_query: &str,
        self_node_id: &str,
        keys: &ShareKeys,
    ) -> Result<(reqwest::Response, String), ClientError> {
        let ts = Utc::now().timestamp();
        let nonce = random_nonce_hex(16);
        let msg = build_http_auth_message("GET", path_and_query, self_node_id, ts, &nonce);
        let sig = keys.sign_hmac_hex(msg.as_bytes());
        let url = format!("http://{}:{}{}", ip, port, path_and_query);

        let resp = self
            .http
            .get(url)
            .header(HDR_NODE, self_node_id)
            .header(HDR_TS, ts.to_string())
            .header(HDR_NONCE, &nonce)
            .header(HDR_SIG, sig)
            .send()
            .await?;

        if !resp.status().is_success() {
            return Err(ClientError::Status(resp.status().as_u16()));
        }
        Ok((resp, nonce))
    }

    async fn get_json<T: DeserializeOwned>(
        &self,
        ip: &str,
        port: u16,
        path_and_query: &str,
        self_node_id: &str,
        keys: &ShareKeys,
    ) -> Result<T, ClientError> {
        let (resp, nonce) = self
            .get_encrypted_raw(ip, port, path_and_query, self_node_id, keys)
            .await?;
        let wire = resp.bytes().await?;
        let plain = decrypt_framed_bytes(keys, &nonce, &wire)?;
        let parsed = serde_json::from_slice(&plain)?;
        Ok(parsed)
    }

    pub async fn fetch_info(
        &self,
        ip: &str,
        port: u16,
        self_node_id: &str,
        keys: &ShareKeys,
    ) -> Result<PeerNodeInfo, ClientError> {
        self.get_json(ip, port, "/api/v1/info", self_node_id, keys)
            .await
    }

    pub async fn fetch_shares(
        &self,
        ip: &str,
        port: u16,
        self_node_id: &str,
        keys: &ShareKeys,
    ) -> Result<Vec<RemoteShareInfo>, ClientError> {
        self.get_json(ip, port, "/api/v1/shares", self_node_id, keys)
            .await
    }

    pub async fn fetch_tree(
        &self,
        ip: &str,
        port: u16,
        share_id: &str,
        rel_path: &str,
        self_node_id: &str,
        keys: &ShareKeys,
    ) -> Result<RemoteTreeResponse, ClientError> {
        let pq = format!(
            "/api/v1/tree?share_id={}&path={}",
            Self::encode_query_val(share_id),
            Self::encode_query_val(rel_path)
        );
        self.get_json(ip, port, &pq, self_node_id, keys).await
    }

    pub async fn fetch_manifest(
        &self,
        ip: &str,
        port: u16,
        share_id: Option<&str>,
        rel_path: Option<&str>,
        self_node_id: &str,
        keys: &ShareKeys,
    ) -> Result<RemoteManifestResponse, ClientError> {
        let mut params = Vec::new();
        if let Some(sid) = share_id {
            if !sid.is_empty() {
                params.push(format!("share_id={}", Self::encode_query_val(sid)));
            }
        }
        if let Some(p) = rel_path {
            if !p.is_empty() {
                params.push(format!("path={}", Self::encode_query_val(p)));
            }
        }
        let pq = if params.is_empty() {
            "/api/v1/manifest".to_string()
        } else {
            format!("/api/v1/manifest?{}", params.join("&"))
        };
        self.get_json(ip, port, &pq, self_node_id, keys).await
    }

    /// Stream-download an encrypted file directly to `writer` while reporting chunk progress
    /// and honoring cancellation. Returns `(sha256_hex, bytes_written)`.
    pub async fn download_file_to_writer<W, F>(
        &self,
        ip: &str,
        port: u16,
        share_id: &str,
        rel_path: &str,
        self_node_id: &str,
        keys: &ShareKeys,
        writer: W,
        cancel: &CancellationToken,
        mut on_chunk: F,
    ) -> Result<(String, u64), ClientError>
    where
        W: AsyncWrite + Unpin,
        F: FnMut(u64),
    {
        if cancel.is_cancelled() {
            return Err(ClientError::Cancelled);
        }
        let pq = format!(
            "/api/v1/file?share_id={}&path={}",
            Self::encode_query_val(share_id),
            Self::encode_query_val(rel_path)
        );
        let (resp, nonce) = self
            .get_encrypted_raw(ip, port, &pq, self_node_id, keys)
            .await?;

        let byte_stream = resp
            .bytes_stream()
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e));
        let reader = StreamReader::new(byte_stream);

        let result = decrypt_stream_to_writer(keys, &nonce, reader, writer, |delta| {
            if cancel.is_cancelled() {
                return Err(CryptoError::Io(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "cancelled",
                )));
            }
            on_chunk(delta);
            Ok(())
        })
        .await;

        match result {
            Ok(v) => Ok(v),
            Err(_) if cancel.is_cancelled() => Err(ClientError::Cancelled),
            Err(e) => Err(ClientError::Crypto(e)),
        }
    }
}
