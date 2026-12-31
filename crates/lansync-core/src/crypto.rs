//! Share-code key derivation (PBKDF2-HMAC-SHA256), HMAC signing, and 64 KiB
//! framed ChaCha20-Poly1305 authenticated stream encryption with SHA-256 EOF verification.

use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    ChaCha20Poly1305, Nonce,
};
use hmac::{Hmac, Mac};
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use sha2::{Digest, Sha256};
use thiserror::Error;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

type HmacSha256 = Hmac<Sha256>;

const KDF_SALT: &[u8] = b"lansync.v1.kdf.salt";
const KDF_ITERATIONS: u32 = 10_000;
pub const STREAM_CHUNK_SIZE: usize = 64 * 1024;
pub const FRAME_TYPE_DATA: u8 = 0;
pub const FRAME_TYPE_EOF_HASH: u8 = 1;
const MAX_FRAME_CIPHER_LEN: usize = STREAM_CHUNK_SIZE + 64;

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("Share code is empty")]
    EmptyShareCode,
    #[error("Authentication failed")]
    AuthFailed,
    #[error("Encryption failed")]
    EncryptFailed,
    #[error("Decryption failed")]
    DecryptFailed,
    #[error("Invalid stream frame: {0}")]
    InvalidFrame(String),
    #[error("SHA-256 integrity mismatch")]
    IntegrityMismatch,
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone)]
pub struct ShareKeys {
    pub auth_key: [u8; 32],
    pub enc_key: [u8; 32],
}

impl ShareKeys {
    pub fn derive(share_code: &str) -> Option<Self> {
        let trimmed = share_code.trim();
        if trimmed.is_empty() {
            return None;
        }
        let mut derived = [0u8; 64];
        pbkdf2_hmac::<Sha256>(trimmed.as_bytes(), KDF_SALT, KDF_ITERATIONS, &mut derived);
        let mut auth_key = [0u8; 32];
        let mut enc_key = [0u8; 32];
        auth_key.copy_from_slice(&derived[0..32]);
        enc_key.copy_from_slice(&derived[32..64]);
        Some(Self { auth_key, enc_key })
    }

    pub fn sign_hmac_hex(&self, message: &[u8]) -> String {
        let mut mac = <HmacSha256 as Mac>::new_from_slice(&self.auth_key)
            .expect("HMAC accepts any key length");
        mac.update(message);
        hex::encode(mac.finalize().into_bytes())
    }

    pub fn verify_hmac_hex(&self, message: &[u8], expected_hex: &str) -> bool {
        let Ok(sig_bytes) = hex::decode(expected_hex) else {
            return false;
        };
        let mut mac = <HmacSha256 as Mac>::new_from_slice(&self.auth_key)
            .expect("HMAC accepts any key length");
        mac.update(message);
        mac.verify_slice(&sig_bytes).is_ok()
    }

    pub fn derive_request_cipher(&self, nonce_hex: &str) -> ChaCha20Poly1305 {
        let mut mac = <HmacSha256 as Mac>::new_from_slice(&self.enc_key)
            .expect("HMAC accepts any key length");
        mac.update(b"lansync:stream:v1:");
        mac.update(nonce_hex.as_bytes());
        let key_bytes = mac.finalize().into_bytes();
        ChaCha20Poly1305::new_from_slice(&key_bytes).expect("32-byte key")
    }
}

pub fn random_nonce_hex(byte_len: usize) -> String {
    let mut buf = vec![0u8; byte_len];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

pub fn build_http_auth_message(
    method: &str,
    path_and_query: &str,
    node_id: &str,
    ts: i64,
    nonce: &str,
) -> String {
    format!(
        "{}\n{}\n{}\n{}\n{}",
        method, path_and_query, node_id, ts, nonce
    )
}

fn chunk_nonce(index: u64) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[4..12].copy_from_slice(&index.to_le_bytes());
    n
}

fn chunk_aad(index: u64, frame_type: u8) -> [u8; 9] {
    let mut aad = [0u8; 9];
    aad[0..8].copy_from_slice(&index.to_le_bytes());
    aad[8] = frame_type;
    aad
}

/// Encrypt a single framed chunk into wire bytes: [cipher_len: u32 LE][frame_type: u8][ciphertext + tag].
pub fn encrypt_frame(
    cipher: &ChaCha20Poly1305,
    chunk_index: u64,
    frame_type: u8,
    plaintext: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    let nonce_bytes = chunk_nonce(chunk_index);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let aad = chunk_aad(chunk_index, frame_type);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad: &aad,
            },
        )
        .map_err(|_| CryptoError::EncryptFailed)?;
    let len = ciphertext.len() as u32;
    let mut out = Vec::with_capacity(5 + ciphertext.len());
    out.extend_from_slice(&len.to_le_bytes());
    out.push(frame_type);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Encrypt an entire byte slice (e.g. JSON response) using the same authenticated framed stream format.
pub fn encrypt_framed_bytes(
    keys: &ShareKeys,
    nonce_hex: &str,
    plaintext: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    let cipher = keys.derive_request_cipher(nonce_hex);
    let mut hasher = Sha256::new();
    let mut out = Vec::with_capacity(plaintext.len() + 128);
    let mut idx = 0u64;

    for chunk in plaintext.chunks(STREAM_CHUNK_SIZE) {
        hasher.update(chunk);
        let frame = encrypt_frame(&cipher, idx, FRAME_TYPE_DATA, chunk)?;
        out.extend_from_slice(&frame);
        idx += 1;
    }

    let digest = hasher.finalize();
    let eof_frame = encrypt_frame(&cipher, idx, FRAME_TYPE_EOF_HASH, &digest)?;
    out.extend_from_slice(&eof_frame);
    Ok(out)
}

/// Decrypt a complete framed byte buffer and verify its SHA-256 EOF frame.
pub fn decrypt_framed_bytes(
    keys: &ShareKeys,
    nonce_hex: &str,
    wire: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    let cipher = keys.derive_request_cipher(nonce_hex);
    let mut hasher = Sha256::new();
    let mut out = Vec::new();
    let mut pos = 0usize;
    let mut idx = 0u64;

    loop {
        if pos + 5 > wire.len() {
            return Err(CryptoError::InvalidFrame("truncated frame header".into()));
        }
        let len =
            u32::from_le_bytes([wire[pos], wire[pos + 1], wire[pos + 2], wire[pos + 3]]) as usize;
        let frame_type = wire[pos + 4];
        pos += 5;

        if len > MAX_FRAME_CIPHER_LEN {
            return Err(CryptoError::InvalidFrame("frame exceeds max size".into()));
        }
        if pos + len > wire.len() {
            return Err(CryptoError::InvalidFrame("truncated frame payload".into()));
        }
        let ciphertext = &wire[pos..pos + len];
        pos += len;

        let nonce_bytes = chunk_nonce(idx);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let aad = chunk_aad(idx, frame_type);
        let plaintext = cipher
            .decrypt(
                nonce,
                Payload {
                    msg: ciphertext,
                    aad: &aad,
                },
            )
            .map_err(|_| CryptoError::DecryptFailed)?;
        idx += 1;

        match frame_type {
            FRAME_TYPE_DATA => {
                hasher.update(&plaintext);
                out.extend_from_slice(&plaintext);
            }
            FRAME_TYPE_EOF_HASH => {
                if plaintext.len() != 32 {
                    return Err(CryptoError::InvalidFrame(
                        "invalid eof digest length".into(),
                    ));
                }
                let actual = hasher.finalize();
                if actual.as_slice() != plaintext.as_slice() {
                    return Err(CryptoError::IntegrityMismatch);
                }
                if pos != wire.len() {
                    return Err(CryptoError::InvalidFrame(
                        "trailing bytes after EOF frame".into(),
                    ));
                }
                return Ok(out);
            }
            other => {
                return Err(CryptoError::InvalidFrame(format!(
                    "unknown frame type {}",
                    other
                )));
            }
        }
    }
}

/// Stream-decrypt a framed encrypted AsyncRead into an AsyncWrite, invoking `on_progress(bytes_just_written)`
/// and verifying the authenticated EOF SHA-256 hash. Returns the hex SHA-256 digest and total plaintext bytes.
pub async fn decrypt_stream_to_writer<R, W, F>(
    keys: &ShareKeys,
    nonce_hex: &str,
    mut reader: R,
    mut writer: W,
    mut on_progress: F,
) -> Result<(String, u64), CryptoError>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
    F: FnMut(u64) -> Result<(), CryptoError>,
{
    let cipher = keys.derive_request_cipher(nonce_hex);
    let mut hasher = Sha256::new();
    let mut idx = 0u64;
    let mut total_written = 0u64;
    let mut header = [0u8; 5];

    loop {
        reader.read_exact(&mut header).await.map_err(|e| {
            if e.kind() == std::io::ErrorKind::UnexpectedEof {
                CryptoError::InvalidFrame("unexpected EOF before authenticated end frame".into())
            } else {
                CryptoError::Io(e)
            }
        })?;

        let len = u32::from_le_bytes([header[0], header[1], header[2], header[3]]) as usize;
        let frame_type = header[4];
        if len > MAX_FRAME_CIPHER_LEN {
            return Err(CryptoError::InvalidFrame("frame exceeds max size".into()));
        }

        let mut ciphertext = vec![0u8; len];
        reader.read_exact(&mut ciphertext).await?;

        let nonce_bytes = chunk_nonce(idx);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let aad = chunk_aad(idx, frame_type);
        let plaintext = cipher
            .decrypt(
                nonce,
                Payload {
                    msg: &ciphertext,
                    aad: &aad,
                },
            )
            .map_err(|_| CryptoError::DecryptFailed)?;
        idx += 1;

        match frame_type {
            FRAME_TYPE_DATA => {
                hasher.update(&plaintext);
                writer.write_all(&plaintext).await?;
                let chunk_len = plaintext.len() as u64;
                total_written += chunk_len;
                on_progress(chunk_len)?;
            }
            FRAME_TYPE_EOF_HASH => {
                if plaintext.len() != 32 {
                    return Err(CryptoError::InvalidFrame("invalid eof hash length".into()));
                }
                let actual = hasher.finalize();
                if actual.as_slice() != plaintext.as_slice() {
                    return Err(CryptoError::IntegrityMismatch);
                }
                writer.flush().await?;
                return Ok((hex::encode(actual), total_written));
            }
            other => {
                return Err(CryptoError::InvalidFrame(format!(
                    "unknown frame type {}",
                    other
                )));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_framed_encryption_and_tamper_detection() {
        let keys = ShareKeys::derive("SECRET-CODE-123").unwrap();
        let other = ShareKeys::derive("WRONG-CODE").unwrap();
        let nonce = random_nonce_hex(16);

        // Multi-chunk payload (> 64 KiB)
        let data: Vec<u8> = (0..150_000).map(|i| (i % 251) as u8).collect();
        let encrypted = encrypt_framed_bytes(&keys, &nonce, &data).unwrap();

        let decrypted = decrypt_framed_bytes(&keys, &nonce, &encrypted).unwrap();
        assert_eq!(decrypted, data);

        // Wrong key fails
        assert!(decrypt_framed_bytes(&other, &nonce, &encrypted).is_err());

        // Truncation fails
        let truncated = &encrypted[..encrypted.len() - 10];
        assert!(decrypt_framed_bytes(&keys, &nonce, truncated).is_err());

        // Bit flip fails
        let mut tampered = encrypted.clone();
        tampered[20] ^= 0x01;
        assert!(decrypt_framed_bytes(&keys, &nonce, &tampered).is_err());
    }

    #[test]
    fn roundtrip_empty_payload() {
        let keys = ShareKeys::derive("ABC").unwrap();
        let nonce = random_nonce_hex(16);
        let encrypted = encrypt_framed_bytes(&keys, &nonce, b"").unwrap();
        let decrypted = decrypt_framed_bytes(&keys, &nonce, &encrypted).unwrap();
        assert!(decrypted.is_empty());
    }
}
