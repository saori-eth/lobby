// The outside status strip and the optional detailed diagnostics panel.

const element = document.getElementById('hud')!;
const lines = new Map<string, string>();

/** How wide the column of names is, in characters. */
const NAMES = 9;

/**
 * Sets one named line of the panel. Lines keep the order they were first set in. A text of several lines
 * is set under its name with every line after the first indented to line up with the first.
 */
export function hud(name: string, text: string): void {
  if (lines.get(name) === text) return;
  lines.set(name, text);
  summarize(name, text);
  const indent = `\n${' '.repeat(NAMES)}`;
  element.textContent = [...lines].map(([key, value]) => `${key.padEnd(NAMES)}${value.replaceAll('\n', indent)}`).join('\n');
}

const diagnostics = document.getElementById('stats')!;
const notice = document.getElementById('notice')!;
const status = document.getElementById('status')!;
const population = document.getElementById('population')!;
const cell = document.getElementById('cell')!;
const coords = document.getElementById('coords')!;

function toggleDiagnostics() {
  element.hidden = !element.hidden;
  diagnostics.setAttribute('aria-expanded', String(!element.hidden));
}
diagnostics.addEventListener('click', toggleDiagnostics);
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyI' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) toggleDiagnostics();
});

/** Keep connection failures and interior loading visible with diagnostics folded away. */
function summarize(name: string, text: string): void {
  if (name === 'cell') cell.textContent = 'Cell ' + text;
  if (name === 'position') coords.textContent = 'X ' + text.replace(', ', ' · Z ');
  if (name === 'node' || name === 'peers') {
    const node = lines.get('node') ?? '';
    const online = node === 'signed in';
    const count = parseInt(lines.get('peers') ?? '0', 10);
    status.classList.toggle('online', online);
    population.textContent = online ? count + ' nearby' : /lost|failed|not found|disconnected/.test(node) ? 'Offline' : 'Connecting';
    population.title = node;
  }
  if (name === 'interior') {
    // Progress details, owner keys and rendering backend belong in diagnostics.
    if (text.includes('getting ready')) notice.textContent = 'Loading interior…';
    else if (text.includes('failed')) notice.textContent = 'Interior unavailable · Open diagnostics for details';
    else notice.textContent = '';
  }
  if (name === 'gpu' && text.startsWith('failed')) notice.textContent = text;
}
