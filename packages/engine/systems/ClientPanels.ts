// Everything that is written in the world: the panels among the nodes of whoever and whatever is nearby (../nodes/UI).
// All that are in the picture are drawn in one draw call (../extras/panels/PanelMesh), with two atlases of letters
// (../extras/panels/GlyphAtlas): the page's, and the programs', which what blocks write may fill without taking room
// from the names the page writes.
//
// There are two pictures, that of the street and that of a block's inside, and only one is drawn in a tick. A panel is
// in the one its entity is in (`Root.picture`). Each has a mesh and a material of its own, since an inside is drawn in
// linear light, and ./ClientStage calls `draw` once it is known which one it is to be and everything stands where it
// stands in this tick. The inside's mesh is drawn a second time for the depth of its solid parts, so
// that a person or anything else seen through is hidden behind a panel and seen in front of it.
//
// A panel a block's program put on the screen is drawn over the inside's finished picture, by a third mesh with a
// camera of its own in CSS pixels, into a picture of their own that the inside lays over its finished picture as its
// last step: ./ClientInteriors has it drawn with `drawScreen` right before the inside's picture. It is never on the street.

import * as THREE from 'three/webgpu';
import { GlyphAtlas } from '../extras/panels/GlyphAtlas';
import { PanelMesh, panelMaterial } from '../extras/panels/PanelMesh';
import { Nametag } from '../nodes/Nametag';
import type { UI } from '../nodes/UI';
import { System } from './System';
import { placeOf } from '../extras/panels/panelHit';
import { land } from '../extras/world/relief';

/** The names that are seen: those of so many people, the nearest of those no farther than this, in metres. */
const NAMES = 20;
const NAMES_WITHIN = 50;
/** A name is not seen at all this near the camera, in metres, and whole from the second on: it is never in one's face. */
const NAME_NEAR = [2, 5.5] as const;

/** How long a full atlas is left as it is, in seconds. Text that cannot all have its letters at once is not to be laid out in every tick. */
const CLEAR_SECONDS = 5;

/** How far from their outline the programs' letters keep distances, in pixels of their atlas: room for wider outlines and shadows than names have. */
const PROGRAM_REACH = 12;

export class ClientPanels extends System {
  atlas!: GlyphAtlas;
  /** The letters of panels that blocks' programs made (`UI.program`). */
  programAtlas!: GlyphAtlas;
  #street!: PanelMesh;
  #inside!: PanelMesh;
  #screen!: PanelMesh;
  readonly #panels = new Set<UI>();
  #cleared = -Infinity;
  #programCleared = -Infinity;

  /** Whether what was last written is no longer right, and what it was written for. */
  #changed = true;
  #within: THREE.Object3D | null = null;
  readonly #seen = new THREE.Matrix4();

  /** What the screen's panels are drawn in and with, the panels on it now, and whether they are to be written again. */
  readonly #screenScene = new THREE.Scene();
  readonly #screenCamera = new THREE.OrthographicCamera(0, 1, 0, -1, -1, 1);
  #onScreen: UI[] = [];
  #screenChanged = true;

  // Scratch of `draw` and `drawScreen`.
  readonly #eye = new THREE.Vector3();
  readonly #turn = new THREE.Quaternion();
  readonly #scale = new THREE.Vector3();
  readonly #away = new Map<UI, number>();
  readonly #size = new THREE.Vector2();
  readonly #clear = new THREE.Color();
  /** The screen's panels as a picture, for the inside to lay over its own (`drawScreen`). */
  #screenTarget: THREE.RenderTarget | null = null;

  init(): void {
    this.atlas = new GlyphAtlas();
    this.programAtlas = new GlyphAtlas(PROGRAM_REACH);
    const [page, programs] = [this.atlas.texture, this.programAtlas.texture];
    this.#street = new PanelMesh(panelMaterial(page, programs, 'street'));
    this.#inside = new PanelMesh(panelMaterial(page, programs, 'inside'), panelMaterial(page, programs, 'depth'));
    this.#screen = new PanelMesh(panelMaterial(page, programs, 'screen'));
    this.#screen.object.visible = false;
    this.#screenScene.add(this.#screen.object);
    this.world.stage.add(this.#street.object);
    this.world.stage.keep(new PanelMesh(this.#street.object.material as THREE.NodeMaterial).object);
  }

  /** A mesh for an interior to have the renderer build for before anybody steps in (`InteriorHost.spare`). Whoever asks for it disposes of it. */
  spare(): PanelMesh {
    return new PanelMesh(this.#inside.object.material as THREE.NodeMaterial, this.#inside.depth!.material as THREE.NodeMaterial);
  }

  /** Every panel in the world, in any picture or none. */
  get all(): ReadonlySet<UI> {
    return this.#panels;
  }

  /** For the panels: one came into the world, or left it. */
  add(panel: UI): void {
    this.#panels.add(panel);
    this.changed();
  }

  remove(panel: UI): void {
    this.#panels.delete(panel);
    this.changed();
  }

  /** A panel moved, shows something else or is in another picture. */
  changed(): void {
    this.#changed = true;
    this.#screenChanged = true;
  }

  /** Starts an atlas over when it is full: only the letters that are still to be seen are drawn into it again. Each is the page's or the programs' alone. */
  update(): void {
    const { time } = this.world;
    if (this.atlas?.full && time - this.#cleared >= CLEAR_SECONDS) {
      this.#cleared = time;
      this.atlas.clear();
      for (const panel of this.#panels) if (!panel.program) panel.relayout();
    }
    if (this.programAtlas?.full && time - this.#programCleared >= CLEAR_SECONDS) {
      this.#programCleared = time;
      this.programAtlas.clear();
      for (const panel of this.#panels) if (panel.program) panel.relayout();
    }
  }

  /**
   * Writes the panels of this tick's picture: of the inside of a block, whose people hang under `people`, or of the
   * street, if that is null. If neither the eye nor any panel changed since the last time, they are there already.
   * The inside's panels on the screen are gathered for `drawScreen`; the street has none.
   */
  draw(people: THREE.Object3D | null): void {
    const { view } = this.world.graphics;
    if (people !== this.#within) {
      this.#within = people;
      this.#changed = true;
      // What the renderer made for it was for the scene it leaves.
      this.#inside.release();
      if (people) people.add(this.#inside.object);
      else this.world.stage.remove(this.#inside.object);
    }
    // On the street they go up and down with the land, which may still be moving.
    if (!this.#changed && this.#seen.equals(view.matrixWorld) && (people || land.still)) return;
    this.#changed = false;
    this.#seen.copy(view.matrixWorld).decompose(this.#eye, this.#turn, this.#scale);
    const picture = people ? 'inside' : 'street';
    const panels: UI[] = [];
    const onScreen: UI[] = [];
    for (const panel of this.#panels) {
      if (panel.ctx!.root.picture !== picture) continue;
      if (panel.space !== 'screen') panels.push(panel);
      else if (people) onScreen.push(panel);
    }
    for (const panel of panels) {
      panel.face(this.#turn);
      this.#away.set(panel, panel.corner.distanceTo(this.#eye));
    }
    // Nothing of a panel hides what is behind it but by being painted over it.
    panels.sort((a, b) => this.#away.get(b)! - this.#away.get(a)!);
    this.#names(panels);
    (people ? this.#inside : this.#street).write(panels.filter(({ opacity }) => opacity > 0).map((panel) => (people ? panel : { corner: panel.corner, right: panel.right, down: panel.down, quads: panel.quads, opacity: panel.opacity, up: land.rise(...placeOf(panel)) })));
    this.#away.clear();
    if (onScreen.length || this.#onScreen.length) this.#screenChanged = true;
    this.#onScreen = onScreen;
  }

  /** What draws the street's panels. */
  get street(): THREE.Object3D { return this.#street.object; }

  /** The panels on the screen as of the last `draw`, the first of them lowest. */
  get onScreen(): readonly UI[] {
    return this.#onScreen;
  }

  /**
   * Draws the inside's panels on the screen, at their place for a canvas of its size now, into a picture of their
   * own the size of the canvas, and gives it: the inside lays it over its finished picture (`Interior.overlay`), as
   * the last thing it draws. Null while there are none, which costs nothing. It leaves the renderer as it found it.
   * The picture holds colours as the screen shows them, each times how much it covers, over nothing.
   */
  drawScreen(renderer: THREE.WebGPURenderer): THREE.Texture | null {
    if (this.#onScreen.length === 0) {
      this.#screen.object.visible = false;
      return null;
    }
    const { width, height } = renderer.getSize(this.#size);
    const ratio = renderer.getPixelRatio();
    let moved = false;
    for (const panel of this.#onScreen) moved = panel.place(width, height, ratio) || moved;
    if (moved || this.#screenChanged) this.#screen.write(this.#onScreen.filter(({ opacity }) => opacity > 0));
    this.#screenChanged = false;
    if (!this.#screen.object.visible) return null;
    const camera = this.#screenCamera;
    if (camera.right !== width || camera.bottom !== -height) {
      camera.right = width;
      camera.bottom = -height;
      camera.updateProjectionMatrix();
    }
    const [w, h] = [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio))];
    // Kept in the working colour space, so that nothing is done to what the material writes on the way in.
    const target = (this.#screenTarget ??= new THREE.RenderTarget(w, h, { depthBuffer: false, colorSpace: THREE.LinearSRGBColorSpace }));
    if (target.width !== w || target.height !== h) target.setSize(w, h);
    const [autoClear, before, alpha] = [renderer.autoClear, renderer.getRenderTarget(), renderer.getClearAlpha()];
    renderer.getClearColor(this.#clear);
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(target);
    try {
      renderer.render(this.#screenScene, camera);
    } finally {
      renderer.setRenderTarget(before);
      renderer.setClearColor(this.#clear, alpha);
      renderer.autoClear = autoClear;
    }
    return target.texture;
  }

  /** Says how clearly each name is seen. `panels` has the farthest first. */
  #names(panels: readonly UI[]): void {
    const names = panels.filter((panel) => panel instanceof Nametag);
    const tooMany = names.length - NAMES;
    names.forEach((name, i) => {
      const away = this.#away.get(name)!;
      name.opacity = i < tooMany || away > NAMES_WITHIN ? 0 : THREE.MathUtils.smoothstep(away, ...NAME_NEAR);
    });
  }
}

declare module '../World' {
  interface Systems {
    panels: ClientPanels;
  }
}
