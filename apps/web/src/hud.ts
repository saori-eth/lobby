// The text panel in the corner.

const element = document.getElementById('hud')!;
const lines = new Map<string, string>();

/** Sets one named line of the panel. Lines keep the order they were first set in. */
export function hud(name: string, text: string): void {
  if (lines.get(name) === text) return;
  lines.set(name, text);
  element.textContent = [...lines].map(([key, value]) => `${key.padEnd(9)}${value}`).join('\n');
}
