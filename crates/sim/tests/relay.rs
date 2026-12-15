//! Each client starts on a different preferred node. They must share an
//! introduction before either can relay. Slots are local to each client.

use mv_client_core::{Client, ClientConfig, ClientOutput, NodeSlot, RelayEvent};
use mv_identity::Bytes32;
use mv_node_core::{ConnId, Node, NodeConfig, NodeOutput};
use mv_proto::{ClientToNode, Message, NodeId, NodeToClient, Pose, RelayClass, Transform};

const T: u64 = 1_800_000_000_000;
const A: NodeSlot = NodeSlot(0);
const B: NodeSlot = NodeSlot(1);

struct Route {
    node: Node,
    slots: [NodeSlot; 2],
}

impl Route {
    fn new(n: u8, slots: [NodeSlot; 2]) -> Self {
        let mut config = NodeConfig::new(NodeId(Bytes32([n; 32])));
        config.nodes = vec![NodeId(Bytes32([1; 32])), NodeId(Bytes32([2; 32]))];
        if n == 1 {
            config.relay.total_blob = 0;
        }
        Self { node: Node::new(config, [n; 32]), slots }
    }

    fn join(&mut self, clients: &mut [Client; 2], i: usize) {
        let now = T + 250 * self.node.stats().sessions as u64;
        clients[i].node_connected(self.slots[i], self.node.config().id, now);
        self.node.connected(ConnId(i as u64), now);
        self.pump(clients, now);
        self.pump(clients, now + 250);
    }

    fn pump(&mut self, clients: &mut [Client; 2], now: u64) {
        loop {
            for (i, c) in clients.iter_mut().enumerate() {
                while let Some(out) = c.poll_output() {
                    match out {
                        ClientOutput::SendNode { node, message } => {
                            assert_eq!(node, self.slots[i]);
                            self.node.received(ConnId(i as u64), ClientToNode::decode(&message.encode()).unwrap(), now);
                        }
                        ClientOutput::Event(_) | ClientOutput::OpenLink { .. } => {}
                        other => panic!("unexpected {other:?}"),
                    }
                }
            }
            self.node.tick(now);
            let mut sent = false;
            while let Some(output) = self.node.poll_output() {
                let NodeOutput::Send { conn, message } = output else { panic!("lost node") };
                let i = conn.0 as usize;
                clients[i].node_received(self.slots[i], NodeToClient::decode(&message.encode()).unwrap(), now);
                sent = true;
            }
            if !sent {
                return;
            }
        }
    }

    fn open(&mut self, clients: &mut [Client; 2], now: u64) {
        for i in 0..2 {
            let peer = clients[i ^ 1].key();
            let slot = clients[i].relay_routes(peer)[0];
            assert_eq!(slot, self.slots[i]);
            assert!(clients[i].start_relay(peer, slot, now));
        }
        self.pump(clients, now);
        for i in 0..2 {
            assert_eq!(clients[i].poll_relay(), Some(RelayEvent::Opened(clients[i ^ 1].key())));
        }
    }
}

#[test]
fn different_home_nodes_common_introduction_busy_then_reopen_elsewhere() {
    let mut clients = [1, 2].map(|i| {
        let mut c = Client::new(ClientConfig::default(), mv_sim::device_identity(777, i, 0));
        c.set_pose(
            Pose {
                position: [0.; 3],
                velocity: [0.; 3],
                head: Transform::at([0.; 3]),
                left_hand: None,
                right_hand: None,
            },
            T,
        );
        c
    });
    let (a, b) = (clients[0].key(), clients[1].key());
    let mut one = Route::new(1, [A, B]);
    let mut two = Route::new(2, [B, A]);
    one.join(&mut clients, 0);
    two.join(&mut clients, 1);
    assert!(clients[0].relay_routes(b).is_empty());
    assert!(!clients[1].start_relay(a, A, T));
    one.join(&mut clients, 1);
    two.join(&mut clients, 0);
    assert_eq!(clients[0].relay_routes(b), [A, B]);
    assert_eq!(clients[1].relay_routes(a), [B, A]);
    one.open(&mut clients, T + 800);
    assert!(clients[0].send_relay(b, RelayClass::Blob, b"chunk"));
    one.pump(&mut clients, T + 801);
    assert_eq!(clients[0].poll_relay(), Some(RelayEvent::Closed(b)));
    assert_eq!(clients[1].poll_relay(), Some(RelayEvent::Closed(a)));
    // Losing the busy node leaves both peers introduced through the other.
    clients[0].node_disconnected(A, T + 802);
    clients[1].node_disconnected(B, T + 802);
    assert_eq!(clients[1].poll_relay(), None);
    two.open(&mut clients, T + 803);
    assert!(clients[0].send_relay(b, RelayClass::Blob, b"chunk"));
    two.pump(&mut clients, T + 803);
    assert_eq!(clients[1].poll_relay(), Some(RelayEvent::Message(a, RelayClass::Blob, b"chunk".to_vec())));
}

#[test]
fn one_mebibyte_is_paced_without_losing_the_link() {
    let mut clients = [1, 2].map(|i| {
        let mut c = Client::new(ClientConfig::default(), mv_sim::device_identity(778, i, 0));
        c.set_pose(
            Pose {
                position: [0.; 3],
                velocity: [0.; 3],
                head: Transform::at([0.; 3]),
                left_hand: None,
                right_hand: None,
            },
            T,
        );
        c
    });
    let mut r = Route::new(2, [A, A]);
    r.join(&mut clients, 0);
    r.join(&mut clients, 1);
    r.open(&mut clients, T + 800);
    let b = clients[1].key();
    let mut received = 0;
    let mut sent = 0;
    for i in 0..400 {
        let now = T + 1000 + i * 20;
        if sent < 64 && clients[0].relay_queued(b) < 65536 {
            assert!(clients[0].send_relay_at(b, RelayClass::Blob, &[1; 16384], now));
            sent += 1;
        }
        for c in &mut clients {
            c.tick(now);
        }
        r.pump(&mut clients, now);
        assert_eq!(clients[0].poll_relay(), None);
        while let Some(e) = clients[1].poll_relay() {
            let RelayEvent::Message(_, RelayClass::Blob, bytes) = e else { panic!() };
            received += bytes.len();
        }
    }
    assert_eq!(received, 1024 * 1024);
}
