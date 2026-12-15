// The outside status strip and the optional detailed diagnostics panel.
//
// The panel is a list of named lines. Any system sets one with `say`, and this one sets the lines about
// the world as a whole itself, twice a second: how fast it is drawn, where the person is, how the
// network stands, what is known of the blocks nearby and of what is in them, and how the program of the
// block the person stands in gets on with its host. The strip above the
// world is a summary of some of those lines, which stays in view while the panel is folded away.

import { System } from '../core/System';
import { CELL_SIZE } from '../lib/grid';
import type { BlockInfo } from './Blocks';
import type { VisitStatus } from './Network';

/** How many bytes of how many, both in the unit that suits the larger. */
function sizes(bytes: number, total: number): string {
  if (total < 1024) return `${bytes} of ${total} B`;
  const [unit, name] = total < 1024 * 1024 ? [1024, 'KiB'] : [1024 * 1024, 'MiB'];
  return `${(bytes / unit).toFixed(1)} of ${(total / unit).toFixed(1)} ${name}`;
}

/** How wide the column of names is, in characters. */
const NAMES = 9;

/** How long the page says that the person has the controls again, in milliseconds. */
const BACK_MS = 4000;

/** How long the panel's lines about the world stand before they are set again, in seconds. */
const REFRESH_SECONDS = 0.5;

/** What the panel says of a block whose node refused this client's visit, by the reason. */
const REFUSED: Partial<Record<VisitStatus, string>> = {
  full: 'is full',
  'too-many': 'is one too many',
  'no-block': 'is not there',
};

/**
 * The panel and the strip as a system. `say` sets a line of the panel at any time, and in every tick's
 * `postTick`, when the tick has been drawn, this counts it and twice a second sets the lines about the
 * world. It also says when the program of a block holds the person, beside how they get themselves back,
 * which the page says in its own words alone: nothing of a program's is ever written there. It emits nothing.
 */
export class Hud extends System {
  readonly #element = document.getElementById('hud')!;
  readonly #diagnostics = document.getElementById('stats')!;
  readonly #notice = document.getElementById('notice')!;
  readonly #status = document.getElementById('status')!;
  readonly #population = document.getElementById('population')!;
  readonly #cell = document.getElementById('cell')!;
  readonly #coords = document.getElementById('coords')!;
  readonly #control = document.getElementById('control') as HTMLButtonElement;

  /** What takes away the word that the person has the controls again. */
  #backTimer: ReturnType<typeof setTimeout> | undefined;

  /** The panel's lines by name, in the order they were first set. */
  readonly #lines = new Map<string, string>();

  /** The ticks and the seconds since the lines about the world were last set. */
  #frames = 0;
  #since = 0;

  /**
   * Says that the node and the renderer are starting, and listens for how that goes. It is the first
   * system to be initialised and listens here, not in `start`, so that it hears the renderer fail to
   * start, after which nothing is started.
   */
  init(): void {
    const toggle = () => {
      this.#element.hidden = !this.#element.hidden;
      this.#diagnostics.setAttribute('aria-expanded', String(!this.#element.hidden));
    };
    this.#diagnostics.addEventListener('click', toggle);
    window.addEventListener('keydown', (event) => {
      if (event.code === 'KeyI' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && !this.world.controls.carried) toggle();
    });

    this.say('node', 'starting');
    this.say('gpu', 'starting');
    const { graphics, network, interiors } = this.world;
    graphics.on('ready', (backend) => this.say('gpu', backend));
    graphics.on('failed', (error) => this.say('gpu', `failed to start: ${error}`));
    network.on('ready', (identity, key) => this.say('me', `${identity.slice(0, 8)} / ${key.slice(0, 8)}`));
    network.on('failed', (error) => this.say('node', `failed to start: ${error}`));
    interiors.on('said', (text) => this.say('interior', text));
    interiors.on('steered', (on) => this.#steered(on));
  }

  /** Shows the button by which the person takes themselves back from a program that holds them, and for a while after that they have the controls again. */
  #steered(on: boolean): void {
    const control = this.#control;
    clearTimeout(this.#backTimer);
    control.hidden = false;
    // `index.html` has the words for both.
    control.disabled = !on;
    if (!on) this.#backTimer = setTimeout(() => (control.hidden = true), BACK_MS);
  }

  /**
   * Sets one named line of the panel. Lines keep the order they were first set in. A text of several lines
   * is set under its name with every line after the first indented to line up with the first.
   */
  say(name: string, text: string): void {
    if (this.#lines.get(name) === text) return;
    this.#lines.set(name, text);
    this.#summarize(name, text);
    const indent = `\n${' '.repeat(NAMES)}`;
    this.#element.textContent = [...this.#lines]
      .map(([key, value]) => `${key.padEnd(NAMES)}${value.replaceAll('\n', indent)}`)
      .join('\n');
  }

  /**
   * Counts the tick, and twice a second sets the lines about the world: how many ticks a second there
   * were, where the rig stands and in which cell, and, once the network is ready, how it stands with
   * the node, its links and its peers, with the blocks nearby, with what is in them and with the host
   * half of the block the person stands in. For the line
   * about blocks it has them take where every visit stands from the network first, since a visit
   * comes to be asked for, and to wait, without the network saying so.
   */
  postTick(): void {
    this.#frames += 1;
    this.#since += this.world.delta;
    if (this.#since < REFRESH_SECONDS) return;
    const { graphics, network, avatars, blocks } = this.world;
    const { x, z } = graphics.rig.position;
    this.say('fps', (this.#frames / this.#since).toFixed(0));
    this.say('position', `${x.toFixed(1)}, ${z.toFixed(1)}`);
    this.say('cell', `${Math.floor(x / CELL_SIZE)}, ${Math.floor(z / CELL_SIZE)}`);
    if (network.identity !== undefined) {
      const stats = network.stats();
      this.say('node', stats.node);
      this.say('links', `${stats.links} open${stats.opening ? `, ${stats.opening} opening` : ''}`);
      this.say('peers', `${avatars.count()} joined`);
      this.say('poses/s', (avatars.takePoseCount() / this.#since).toFixed(0));
      blocks.visits(network.visits());
      this.say('blocks', this.#blocksLine());
      this.say('content', this.#contentLine());
      this.say('program', this.#programLine());
    }
    this.#frames = 0;
    this.#since = 0;
  }

  /**
   * The panel's line about blocks: how many are near, and how this client stands with them. Each block is
   * named once, also the one the avatar is inside. A visit that is asked for or waits to be is not named:
   * the answer follows in a moment, or the state machine asks again in a few seconds.
   */
  #blocksLine(): string {
    const { blocks, graphics } = this.world;
    const whose = (block: BlockInfo) => `${block.owner.slice(0, 8)}'s`;
    const refused = (block: BlockInfo) => block.visit && REFUSED[block.visit];
    const parts = [`${blocks.count()} near`];
    const inside = blocks.at(graphics.rig.position);
    if (inside) {
      const why = refused(inside);
      const how = inside.visit === 'visiting' ? ', visiting' : why ? `, which ${why}` : '';
      parts.push(`inside ${whose(inside)}${how}`);
    }
    const others = blocks.list().filter((block) => block !== inside);
    const visiting = others.filter((block) => block.visit === 'visiting');
    if (visiting.length) parts.push(`visiting ${visiting.map(whose).join(', ')}`);
    for (const block of others) {
      const why = refused(block);
      if (why) parts.push(`${whose(block)} ${why}`);
    }
    return parts.join(' · ');
  }

  /**
   * The panel's text about what is in the visited blocks: a line for each block whose scene is known or
   * refused, or `none`. A line says whose block it is, how many of its program's files and bytes have
   * arrived, and what came of its outside, as ./Programs words it:
   *
   *     bc945f51's 5 of 5 files, 31.1 of 31.1 KiB, outside 24928 vertices
   *
   * and in place of the last part `no outside`, `outside refused`, `outside failed` or `safe mode`, among
   * others, or nothing while there is nothing to say yet. A scene that is refused has only the reason,
   * which is the state machine's own sentence. Nothing here is a host's text or its program's.
   */
  #contentLine(): string {
    const { content, programs } = this.world;
    const lines = content.list().map((known) => {
      const whose = `${(known.owner ?? known.host).slice(0, 8)}'s`;
      if (known.refused !== undefined) return `${whose} refused: ${known.refused}`;
      const { bytes, bytesTotal } = known.progress;
      const stalled = known.stalled ? ', stalled' : '';
      const note = programs.note(known.host);
      return `${whose} ${known.files} of ${known.filesTotal} files, ${sizes(bytes, bytesTotal)}${stalled}${note ? `, ${note}` : ''}`;
    });
    return lines.length ? lines.join('\n') : 'none';
  }

  /**
   * The panel's line about the program of the block the person stands in, as ./Programs words it:
   * whether the block's host half answers the copy that runs here, its epoch, and how many messages
   * went up to it and came down from it:
   *
   *     bc945f51's host half answers, epoch 2, 14 up, 31 down
   *
   * or `none` while the person stands in no block or no copy of that block's program runs here.
   * Nothing here is a host's text or its program's.
   */
  #programLine(): string {
    const { blocks, graphics, programs } = this.world;
    const inside = blocks.at(graphics.rig.position);
    return (inside && programs.channelNote(inside.host)) || 'none';
  }

  /** Keep connection failures and interior loading visible with diagnostics folded away. */
  #summarize(name: string, text: string): void {
    if (name === 'cell') this.#cell.textContent = 'Cell ' + text;
    if (name === 'position') this.#coords.textContent = 'X ' + text.replace(', ', ' · Z ');
    if (name === 'node' || name === 'peers') {
      const node = this.#lines.get('node') ?? '';
      const online = node === 'signed in';
      const count = parseInt(this.#lines.get('peers') ?? '0', 10);
      this.#status.classList.toggle('online', online);
      this.#population.textContent = online ? count + ' nearby' : /lost|failed|not found|disconnected/.test(node) ? 'Offline' : 'Connecting';
      this.#population.title = node;
    }
    if (name === 'interior') {
      // Progress details, owner keys and rendering backend belong in diagnostics.
      if (text.includes('getting ready')) this.#notice.textContent = 'Loading interior…';
      else if (text.includes('failed')) this.#notice.textContent = 'Interior unavailable · Open diagnostics for details';
      else this.#notice.textContent = '';
    }
    if (name === 'gpu' && text.startsWith('failed')) this.#notice.textContent = text;
  }
}

declare module '../core/World' {
  interface Systems {
    hud: Hud;
  }
}
