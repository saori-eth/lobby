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
//   +<process id>     a child is there
//   -<process id>     that child is gone
//
// each on a line of its own. When its input closes, the host's process is no more, however it went:
// every child it was told of and not told gone is killed with SIGKILL, and this process ends.
// Nothing else ends it: it does not listen to the signals that ask a process to stop.
//
// It runs no stranger's code and reads nothing but these lines. It is started under Node's
// permission model with no allowance but to read this file, so it can send signals and do nothing else.

/** The children that are there, by process id. */
const children = new Set();
let held = '';

function reap() {
  for (const pid of children) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* it is gone already */ }
  }
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { /* only the host's end ends this process */ });

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  held += chunk;
  for (let end = held.indexOf('\n'); end >= 0; end = held.indexOf('\n')) {
    const line = held.slice(0, end);
    held = held.slice(end + 1);
    const pid = Number(line.slice(1));
    if (!Number.isInteger(pid) || pid <= 1) continue;
    if (line[0] === '+') children.add(pid);
    else if (line[0] === '-') children.delete(pid);
  }
});
process.stdin.on('end', reap);
process.stdin.on('error', reap);
