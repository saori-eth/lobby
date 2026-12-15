// The names of a browser's WebRTC types, for the type check of a program that has no browser.
//
// `engine/transport/links.ts` is shared by the page and by a host, and is written in the names a browser
// gives its connections: `RTCPeerConnection`, `RTCDataChannel` and the like. The page's type check knows
// them from the browser's own declarations. The host's type check is made without those, so that nothing
// a host runs can lean on a page by mistake, and so it would not know these names at all. This file
// declares them for it, each with the members `links.ts` uses and no others. A host's connection is the
// WebRTC library's stand-in for a browser's (see `engine/transport/node.ts`), which has all of them.
//
// Nothing here is code, and the page's type check never reads this file.

/** A way to reach one end of a link, as it is signalled to the other end. */
interface RTCIceCandidateInit {
  candidate?: string;
  sdpMLineIndex?: number | null;
  sdpMid?: string | null;
  usernameFragment?: string | null;
}

/** A way to reach this end of a link, as the connection reports it. */
interface RTCIceCandidate {
  toJSON(): RTCIceCandidateInit;
}

/** What a description is: the offer, the answer to it, or one of the two kinds a link never signals. */
type RTCSdpType = 'offer' | 'answer' | 'pranswer' | 'rollback';

/** The description of one end of a link, as it is handed to a connection. */
interface RTCSessionDescriptionInit {
  type: RTCSdpType;
  sdp?: string;
}

/** The description of one end of a link, as a connection gives it. */
interface RTCSessionDescription {
  readonly type: RTCSdpType;
  readonly sdp: string;
}

/** What a channel is made with. */
interface RTCDataChannelInit {
  negotiated?: boolean;
  id?: number;
  ordered?: boolean;
  maxRetransmits?: number;
}

/** One channel of a link. */
interface RTCDataChannel {
  binaryType: 'arraybuffer' | 'blob';
  bufferedAmountLowThreshold: number;
  readonly bufferedAmount: number;
  readonly readyState: 'connecting' | 'open' | 'closing' | 'closed';
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onbufferedamountlow: (() => void) | null;
  send(bytes: Uint8Array<ArrayBuffer>): void;
}

/** The connection of one link. */
interface RTCPeerConnection {
  readonly connectionState: 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed';
  readonly signalingState:
    | 'stable'
    | 'have-local-offer'
    | 'have-remote-offer'
    | 'have-local-pranswer'
    | 'have-remote-pranswer'
    | 'closed';
  readonly localDescription: RTCSessionDescription | null;
  onicecandidate: ((event: { candidate: RTCIceCandidate | null }) => void) | null;
  onconnectionstatechange: (() => void) | null;
  ondatachannel: (() => void) | null;
  createDataChannel(label: string, settings?: RTCDataChannelInit): RTCDataChannel;
  setLocalDescription(): Promise<void>;
  setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void>;
  addIceCandidate(candidate: RTCIceCandidateInit): Promise<void>;
  close(): void;
}
