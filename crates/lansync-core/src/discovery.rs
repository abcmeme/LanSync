//! Cross-platform multi-NIC UDP broadcast discovery and signed beacon verification.

use crate::config::current_os_name;
use crate::crypto::{random_nonce_hex, ShareKeys};
use crate::protocol::{LocalNetworkInterface, UdpBeacon, PROTOCOL_VERSION};
use chrono::Utc;
use socket2::{Domain, Protocol, Socket, Type};
use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use tokio::net::UdpSocket;

pub const BEACON_INTERVAL_MS: u64 = 2000;
pub const PEER_TIMEOUT_MS: i64 = 9000;
pub const MAX_CLOCK_SKEW_SECS: i64 = 300;

fn is_virtual_tunnel_iface(name: &str, ip: Ipv4Addr) -> bool {
    let oct = ip.octets();
    // Skip RFC 2544 benchmark / Clash / Mihomo / Surge Fake-IP TUN range (198.18.0.0/15)
    if oct[0] == 198 && (oct[1] == 18 || oct[1] == 19) {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    lower.starts_with("utun")
        || lower.starts_with("tun")
        || lower.starts_with("tap")
        || lower.starts_with("awdl")
        || lower.starts_with("llw")
        || lower.starts_with("bridge")
}

/// List all non-loopback active IPv4 network interfaces with their subnet broadcast addresses.
pub fn list_ipv4_interfaces() -> Vec<LocalNetworkInterface> {
    let Ok(ifaces) = if_addrs::get_if_addrs() else {
        return Vec::new();
    };
    let mut primary = Vec::new();
    let mut fallback = Vec::new();
    for iface in ifaces {
        if iface.is_loopback() {
            continue;
        }
        if let if_addrs::IfAddr::V4(v4) = iface.addr {
            let ip = v4.ip;
            if ip.is_link_local() {
                continue;
            }
            let broadcast = v4
                .broadcast
                .map(|b| b.to_string())
                .or_else(|| compute_subnet_broadcast(ip, v4.netmask).map(|b| b.to_string()));
            let entry = LocalNetworkInterface {
                name: iface.name.clone(),
                ip: ip.to_string(),
                broadcast,
            };
            if is_virtual_tunnel_iface(&iface.name, ip) {
                fallback.push(entry);
            } else {
                primary.push(entry);
            }
        }
    }
    if primary.is_empty() {
        fallback
    } else {
        primary
    }
}

fn compute_subnet_broadcast(ip: Ipv4Addr, netmask: Ipv4Addr) -> Option<Ipv4Addr> {
    let ip_u = u32::from(ip);
    let mask_u = u32::from(netmask);
    if mask_u == 0 || mask_u == u32::MAX {
        return None;
    }
    let bcast = ip_u | !mask_u;
    Some(Ipv4Addr::from(bcast))
}

/// Collect unique UDP broadcast destination addresses across all active IPv4 LAN interfaces.
pub fn collect_broadcast_targets(udp_port: u16, extra_targets: &[SocketAddr]) -> Vec<SocketAddr> {
    let mut targets: HashSet<SocketAddr> = HashSet::new();
    for iface in list_ipv4_interfaces() {
        if let Some(bcast_str) = iface.broadcast {
            if let Ok(ip) = bcast_str.parse::<Ipv4Addr>() {
                targets.insert(SocketAddr::V4(SocketAddrV4::new(ip, udp_port)));
            }
        }
    }
    targets.insert(SocketAddr::V4(SocketAddrV4::new(
        Ipv4Addr::BROADCAST,
        udp_port,
    )));
    for t in extra_targets {
        targets.insert(*t);
    }
    targets.into_iter().collect()
}

/// Create a cross-platform UDP socket bound to `0.0.0.0:<port>` with SO_REUSEADDR (+ SO_REUSEPORT on Unix)
/// and broadcast enabled.
pub fn bind_udp_discovery_socket(udp_port: u16) -> std::io::Result<UdpSocket> {
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    socket.set_reuse_address(true)?;
    #[cfg(unix)]
    {
        let _ = socket.set_reuse_port(true);
    }
    socket.set_broadcast(true)?;
    socket.set_nonblocking(true)?;
    let addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, udp_port);
    socket.bind(&addr.into())?;
    let std_sock: std::net::UdpSocket = socket.into();
    UdpSocket::from_std(std_sock)
}

/// Create an unbound broadcast-capable UDP sender socket (`0.0.0.0:0`).
pub fn bind_udp_sender_socket() -> std::io::Result<UdpSocket> {
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    socket.set_broadcast(true)?;
    socket.set_nonblocking(true)?;
    let addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0);
    socket.bind(&addr.into())?;
    let std_sock: std::net::UdpSocket = socket.into();
    UdpSocket::from_std(std_sock)
}

/// Parameters required to construct and sign a LAN UDP presence beacon.
pub struct BeaconParams<'a> {
    pub msg_type: &'a str,
    pub node_id: &'a str,
    pub username: &'a str,
    pub device_name: &'a str,
    pub tcp_port: u16,
    pub catalog_rev: u64,
    pub share_count: u64,
    pub file_count: u64,
    pub total_bytes: u64,
}

pub fn build_signed_beacon(params: BeaconParams<'_>, keys: &ShareKeys) -> UdpBeacon {
    let mut beacon = UdpBeacon {
        v: PROTOCOL_VERSION,
        msg_type: params.msg_type.to_string(),
        node_id: params.node_id.to_string(),
        username: params.username.to_string(),
        device_name: params.device_name.to_string(),
        os: current_os_name(),
        tcp_port: params.tcp_port,
        catalog_rev: params.catalog_rev,
        share_count: params.share_count,
        file_count: params.file_count,
        total_bytes: params.total_bytes,
        nonce: random_nonce_hex(8),
        ts: Utc::now().timestamp(),
        mac: String::new(),
    };
    let canonical = beacon.canonical_payload();
    beacon.mac = keys.sign_hmac_hex(canonical.as_bytes());
    beacon
}

pub fn verify_beacon(beacon: &UdpBeacon, keys: &ShareKeys, self_node_id: &str) -> bool {
    if beacon.v != PROTOCOL_VERSION {
        return false;
    }
    if beacon.node_id == self_node_id || beacon.node_id.is_empty() {
        return false;
    }
    let now = Utc::now().timestamp();
    if (now - beacon.ts).abs() > MAX_CLOCK_SKEW_SECS {
        return false;
    }
    let canonical = beacon.canonical_payload();
    keys.verify_hmac_hex(canonical.as_bytes(), &beacon.mac)
}

/// Prefer private LAN IPv4 addresses over loopback when a peer is heard on multiple interfaces.
pub fn should_replace_peer_ip(current_ip: &str, new_ip: IpAddr) -> bool {
    let Ok(cur) = current_ip.parse::<IpAddr>() else {
        return true;
    };
    if cur == new_ip {
        return false;
    }
    if cur.is_loopback() && !new_ip.is_loopback() {
        return true;
    }
    if !cur.is_loopback() && new_ip.is_loopback() {
        return false;
    }
    true
}
