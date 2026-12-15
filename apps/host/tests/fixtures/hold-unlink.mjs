// Holds the process it is loaded into (`node --import <this file> ...`) at the moment it is about to
// remove a file with `unlink` of `node:fs/promises`: it prints `holding`, and goes on once there is a
// file where `HOLD_UNLINK` says. For control.test.mjs, which has two processes meet in that moment.

import { existsSync } from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

const unlink = promises.unlink;
promises.unlink = async (path) => {
  console.log('holding');
  while (!existsSync(process.env.HOLD_UNLINK)) await new Promise((resolve) => setTimeout(resolve, 10));
  return unlink(path);
};
syncBuiltinESMExports();
