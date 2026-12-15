//! RFC 8489 unauthenticated Binding only. No redirects, alternate ports or error replies.
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};

use tokio::net::UdpSocket;

const MAX: usize = 512;
const COOKIE: [u8; 4] = 0x2112_a442u32.to_be_bytes();
const PER_IP: usize = 128;
const TOTAL: usize = 4096;

pub async fn serve(socket: UdpSocket) {
    let mut packet = [0; MAX + 1];
    let mut window = Instant::now();
    let mut limits = Limits::default();
    loop {
        let Ok((size, source)) = socket.recv_from(&mut packet).await else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        if window.elapsed() >= Duration::from_secs(1) {
            window = Instant::now();
            limits = Limits::default();
        }
        if source.port() != 0
            && let Some(reply) = limits.reply(&packet[..size], source)
        {
            let _ = socket.send_to(&reply, source).await;
        }
    }
}

#[derive(Default)]
struct Limits {
    total: usize,
    sources: HashMap<IpAddr, usize>,
}

impl Limits {
    fn reply(&mut self, packet: &[u8], source: SocketAddr) -> Option<Vec<u8>> {
        if self.total >= TOTAL {
            return None;
        }
        let reply = binding(packet, source)?;
        self.allow(source.ip()).then_some(reply)
    }

    fn allow(&mut self, ip: IpAddr) -> bool {
        if self.total >= TOTAL {
            return false;
        }
        let network = match ip.to_canonical() {
            IpAddr::V6(addr) => IpAddr::V6((u128::from(addr) & (u128::MAX << 64)).into()),
            v4 => v4,
        };
        let count = self.sources.entry(network).or_default();
        if *count >= PER_IP {
            return false;
        }
        *count += 1;
        self.total += 1;
        true
    }
}

// FINGERPRINT uses the IEEE CRC-32, with an additional fixed mask.
fn fingerprint(bytes: &[u8]) -> [u8; 4] {
    let mut crc = !0u32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ if crc & 1 == 0 { 0 } else { 0xedb8_8320 };
        }
    }
    (!crc ^ 0x5354_554e).to_be_bytes()
}

fn binding(packet: &[u8], source: SocketAddr) -> Option<Vec<u8>> {
    if !(20..=MAX).contains(&packet.len())
        || packet[..2] != [0, 1]
        || packet[4..8] != COOKIE
        || usize::from(u16::from_be_bytes([packet[2], packet[3]])) != packet.len() - 20
    {
        return None;
    }
    let mut attrs = &packet[20..];
    let mut signed = false;
    while !attrs.is_empty() {
        let &[a, b, c, d, ..] = attrs else { return None };
        let size = usize::from(u16::from_be_bytes([c, d]));
        match u16::from_be_bytes([a, b]) {
            0x8028 => {
                if size != 4 || attrs.len() != 8 || attrs[4..] != fingerprint(&packet[..packet.len() - 8]) {
                    return None;
                }
                signed = true;
            }
            0..=0x7fff => return None,
            _ => {}
        }
        attrs = attrs.get(4 + size.next_multiple_of(4)..)?;
    }

    let source = SocketAddr::new(source.ip().to_canonical(), source.port());
    let mut reply = Vec::with_capacity(52);
    reply.extend_from_slice(&[1, 1, 0, 0]);
    reply.extend_from_slice(&packet[4..20]);
    reply.extend_from_slice(&[0, 0x20, 0, 0, 0, if source.is_ipv4() { 1 } else { 2 }]);
    reply.extend_from_slice(&(source.port() ^ 0x2112).to_be_bytes());
    match source.ip() {
        IpAddr::V4(ip) => reply.extend_from_slice(&ip.octets()),
        IpAddr::V6(ip) => reply.extend_from_slice(&ip.octets()),
    }
    reply[23] = (reply.len() - 24) as u8;
    for (byte, mask) in reply[28..].iter_mut().zip(&packet[4..20]) {
        *byte ^= mask;
    }
    reply[3] = (reply.len() - 20) as u8 + if signed { 8 } else { 0 };
    if signed {
        let check = fingerprint(&reply);
        reply.extend_from_slice(&[0x80, 0x28, 0, 4]);
        reply.extend_from_slice(&check);
    }
    Some(reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    const REQUEST: [u8; 20] = [0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

    #[test]
    fn only_valid_binding_requests() {
        let addr = "127.0.0.1:12345".parse().unwrap();
        for at in 0..8 {
            let mut bad = REQUEST;
            bad[at] ^= 1;
            assert!(binding(&bad, addr).is_none());
        }
        for extra in [vec![0x80, 0, 0], vec![0x80, 0, 0, 1], vec![0, 6, 0, 0], vec![0x80, 0x28, 0, 4, 0, 0, 0, 0]] {
            let mut bad = REQUEST.to_vec();
            bad[3] = extra.len() as u8;
            bad.extend(extra);
            assert!(binding(&bad, addr).is_none());
        }
        let mut good = REQUEST.to_vec();
        good[3] = 8;
        let check = fingerprint(&good);
        good.extend([0x80, 0x28, 0, 4]);
        good.extend(check);
        let reply = binding(&good, addr).unwrap();
        assert_eq!(reply[36..], fingerprint(&reply[..32]));
        assert_eq!(fingerprint(b"123456789"), (0xcbf4_3926u32 ^ 0x5354_554e).to_be_bytes());
    }

    #[test]
    fn ipv6_uses_cookie_and_transaction_id() {
        let reply = binding(&REQUEST, "[::1]:12345".parse().unwrap()).unwrap();
        assert_eq!(&reply[20..28], &[0, 32, 0, 20, 0, 2, 0x11, 0x2b]);
        assert_eq!(&reply[28..43], &REQUEST[4..19]);
        assert_eq!(reply[43], 13);
    }

    #[test]
    fn mapped_v4_gets_ipv4_and_ipv6_hosts_share_a_prefix_limit() {
        let mapped = "[::ffff:192.0.2.7]:12345".parse().unwrap();
        let v4 = "192.0.2.7:12345".parse().unwrap();
        let mut limits = Limits::default();
        for _ in 0..TOTAL {
            assert!(limits.reply(&[0; 20], v4).is_none());
        }
        assert_eq!(limits.reply(&REQUEST, mapped).unwrap(), binding(&REQUEST, v4).unwrap());
        for host in 0..PER_IP {
            assert!(limits.allow(IpAddr::from([0x2001, 0xdb8, 0, 0, 0, 0, 0, host as u16])));
        }
        assert!(!limits.allow("2001:db8::ffff".parse().unwrap()));
        assert!(limits.allow("2001:db8:0:1::1".parse().unwrap()));
    }

    #[test]
    fn bounded_by_source_and_globally() {
        let mut limits = Limits::default();
        for i in 0..TOTAL / PER_IP {
            let ip = IpAddr::from([127, 0, 0, i as u8]);
            for _ in 0..PER_IP {
                assert!(limits.allow(ip));
            }
            assert!(!limits.allow(ip));
        }
        assert!(!limits.allow(IpAddr::from([127, 0, 0, 254])));
        assert_eq!(limits.sources.len(), TOTAL / PER_IP);
    }

    #[tokio::test]
    async fn same_endpoint_as_websocket() {
        let node =
            crate::NodeServer::bind(crate::NodeOptions::new("127.0.0.1:0".parse().unwrap(), crate::node_id([1; 32])))
                .await
                .unwrap();
        let addr = node.local_addr();
        let _running = node.spawn();
        let client = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        client.send_to(&REQUEST, addr).await.unwrap();
        let mut reply = [0; 64];
        let (len, from) =
            tokio::time::timeout(Duration::from_secs(1), client.recv_from(&mut reply)).await.unwrap().unwrap();
        assert_eq!((len, from), (32, addr));
        assert_eq!(reply[..4], [1, 1, 0, 12]);
        assert_eq!(reply[4..20], REQUEST[4..]);
        assert_eq!(reply[20..26], [0, 32, 0, 8, 0, 1]);
        assert_eq!(reply[26..28], (client.local_addr().unwrap().port() ^ 0x2112).to_be_bytes());
        assert_eq!(reply[28..32], [0x5e, 0x12, 0xa4, 0x43]);
    }
}
