// The text panel in the corner.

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
  const indent = `\n${' '.repeat(NAMES)}`;
  element.textContent = [...lines].map(([key, value]) => `${key.padEnd(NAMES)}${value.replaceAll('\n', indent)}`).join('\n');
}
