//! The signalling payloads two ends of a link exchange through a relay.

use serde::{Deserialize, Serialize};

/// One signalling payload, as the JSON text described in the crate documentation.
///
/// The shapes match what a browser produces with `JSON.stringify(pc.localDescription)` and, for a candidate,
/// `JSON.stringify({type: "candidate", ...event.candidate.toJSON()})`. Fields this crate does not use are ignored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(crate) enum Signal {
    /// The initiator's session description, with its candidates inside.
    Offer {
        /// The session description text.
        sdp: String,
    },
    /// The other side's session description, with its candidates inside.
    Answer {
        /// The session description text.
        sdp: String,
    },
    /// One more address the sender can be reached at, sent after its offer or answer.
    Candidate {
        /// The candidate line, starting with `candidate:`. Missing, null or empty means "no more candidates".
        #[serde(default)]
        candidate: Option<String>,
    },
}

impl Signal {
    /// Parses a payload. `None` means the payload is not one of the known shapes.
    pub(crate) fn parse(payload: &[u8]) -> Option<Self> {
        serde_json::from_slice(payload).ok()
    }

    /// Writes the payload as JSON text.
    pub(crate) fn to_payload(&self) -> Vec<u8> {
        // Serialising an enum of strings cannot fail.
        serde_json::to_vec(self).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_offer_is_written_the_way_a_browser_writes_a_session_description() {
        let payload = Signal::Offer { sdp: "v=0\r\n".into() }.to_payload();
        assert_eq!(payload, br#"{"type":"offer","sdp":"v=0\r\n"}"#);
    }

    #[test]
    fn an_answer_round_trips() {
        let answer = Signal::Answer { sdp: "v=0\r\n".into() };
        assert_eq!(Signal::parse(&answer.to_payload()), Some(answer));
    }

    #[test]
    fn a_browser_candidate_parses_and_its_extra_fields_are_ignored() {
        let payload = br#"{"type":"candidate","candidate":"candidate:1 1 udp 2113937151 127.0.0.1 5000 typ host","sdpMid":"0","sdpMLineIndex":0,"usernameFragment":"abcd"}"#;
        assert_eq!(
            Signal::parse(payload),
            Some(Signal::Candidate { candidate: Some("candidate:1 1 udp 2113937151 127.0.0.1 5000 typ host".into()) })
        );
    }

    #[test]
    fn the_end_of_candidates_marker_parses_in_all_its_forms() {
        for payload in [
            &br#"{"type":"candidate"}"#[..],
            br#"{"type":"candidate","candidate":null}"#,
            br#"{"type":"candidate","candidate":""}"#,
        ] {
            assert!(matches!(Signal::parse(payload), Some(Signal::Candidate { .. })));
        }
    }

    #[test]
    fn payloads_of_unknown_shape_do_not_parse() {
        for payload in [
            &b""[..],
            b"not json",
            b"{}",
            b"[]",
            b"null",
            br#"{"type":"rollback"}"#,
            br#"{"type":"offer"}"#,
            br#"{"type":"offer","sdp":7}"#,
            br#"{"sdp":"v=0"}"#,
            &[0xff, 0xfe, 0x00, 0x01],
        ] {
            assert_eq!(Signal::parse(payload), None, "{:?}", String::from_utf8_lossy(payload));
        }
    }
}
