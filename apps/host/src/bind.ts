// `--rtc-bind auto`: which address of this machine leads to a node.

import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';

import { parseBind, thisMachine } from './args.ts';
import { Refusal, codeOf, messageOf } from './errors.ts';

/**
 * The address of the interface this machine reaches the node at `url` (ws:// or wss://) through. The system
 * is asked by connecting a UDP socket towards the node, which chooses the way and sends nothing, and the
 * socket is closed at once. It gives one address of one interface, and throws a `Refusal` if there is none.
 */
export async function addressTowards(url: string): Promise<string> {
  const { hostname, port, protocol } = new URL(url);
  const socketPort = Number(port) || (protocol === 'wss:' ? 443 : 80);
  try {
    const node = await lookup(hostname.replace(/^\[|\]$/g, ''));
    const address = await new Promise<string>((found, failed) => {
      const socket = createSocket(node.family === 6 ? 'udp6' : 'udp4');
      socket.on('error', (error) => socket.close(() => failed(error)));
      socket.connect(socketPort, node.address, () => {
        const own = socket.address().address;
        socket.close(() => found(own));
      });
    });
    // It is held to the rules of an address that is given: one of this machine's, and never all of them.
    return parseBind(address.includes(':') ? `[${address}]` : address, thisMachine()).address;
  } catch (error) {
    const why = error instanceof Refusal ? messageOf(error) : codeOf(error);
    throw new Refusal(`--rtc-bind auto: no address of this machine is known to lead to ${hostname} (${why}): name one of its addresses in place of auto`);
  }
}
