// The reaper: what ends the children of a host's process that died without a word.
//
// A host's process that exits kills the children its programs run in (./HostProgram.ts). One that is
// killed outright, or crashes below JavaScript, runs no handler. A child that still reads its input
// then ends itself, because its input closes. A child that is caught in a stranger's endless loop
// reads nothing, and nobody is left to kill it: that is what this process is for.
//
// It is started once by the host's process, apart from it (a signal meant for the host and its
// children does not reach it), and is told on its input of every child that starts and ends:
//
//   +<process id> <directory>     a child is there, and stands in this directory (a JSON string)
//   -<process id>                 that child is gone
//
// each on a line of its own. When its input closes, the host's process is no more, however it went:
// every child it was told of and not told gone is killed with SIGKILL, its directory is removed once
// the child is no more, and this process ends. Nothing else ends it: it does not listen to the signals
// that ask a process to stop.
//
// A directory is removed with `rmdir`, which removes an empty one and nothing else, and never while its
// child is there. One whose child is not gone within GONE_MS stays, for the next host (./directories.ts).
//
// It runs no stranger's code and reads nothing but these lines. It is started under Node's permission
// model, and all it is allowed is to read this file and to write to what is named as a child's
// directory is (DIRECTORY_PREFIX in ./directories.ts) in the folder for temporary files. So it can send
// signals and remove those directories, and do nothing else.

import { rmdirSync } from 'node:fs';

/** How long a child that was killed has to be gone, and how often that is looked at, in milliseconds. */
const GONE_MS = 5000;
const LOOK_MS = 20;

/** The children that are there: the directory of each, by process id. */
const children = new Map();
let held = '';
let reaping = false;

/** Whether there is a process with this id. */
function there(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code !== 'ESRCH'; }
}

function reap() {
  if (reaping) return;
  reaping = true;
  for (const pid of children.keys()) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* it is gone already */ }
  }
  const until = performance.now() + GONE_MS;
  const look = () => {
    for (const [pid, directory] of children) {
      if (there(pid)) continue;
      children.delete(pid);
      try { rmdirSync(directory); } catch { /* it is gone already, or not empty */ }
    }
    if (children.size === 0 || performance.now() > until) process.exit(0);
    setTimeout(look, LOOK_MS);
  };
  look();
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { /* only the host's end ends this process */ });

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  held += chunk;
  for (let end = held.indexOf('\n'); end >= 0; end = held.indexOf('\n')) {
    const line = held.slice(0, end);
    held = held.slice(end + 1);
    const gap = line.indexOf(' ');
    const pid = Number(line.slice(1, gap < 0 ? undefined : gap));
    if (!Number.isInteger(pid) || pid <= 1) continue;
    if (line[0] === '+') children.set(pid, JSON.parse(line.slice(gap + 1)));
    else if (line[0] === '-') children.delete(pid);
  }
});
process.stdin.on('end', reap);
process.stdin.on('error', reap);
