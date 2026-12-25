// `mv-host` as it is, but for this: the host of the block in the folder named `SERVE_BREAKS` breaks once the file
// `SERVE_BREAKS_ON` is there. From then on its transport throws whenever it is asked which `blob` channels were written
// to, which the network asks at every step it takes. The host that is started after it does not break.

import { existsSync } from 'node:fs';
import { basename } from 'node:path';

import { startHost } from '../../src/host.ts';
import { main } from '../../src/main.ts';
import { createTransport } from '../../src/transport.ts';

let broken = false;
const status = await main(process.argv.slice(2), {
  startHost: (options) =>
    startHost(options, async (rtc) => {
      const transport = await createTransport(rtc);
      if (basename(options.folder) !== process.env.SERVE_BREAKS || broken) return transport;
      const looking = setInterval(() => {
        if (!existsSync(process.env.SERVE_BREAKS_ON)) return;
        clearInterval(looking);
        broken = true;
        transport.takeBlobQueues = () => {
          throw new Error('the transport broke, as the test asked');
        };
      }, 100);
      looking.unref();
      return transport;
    }),
});
process.exit(status);
