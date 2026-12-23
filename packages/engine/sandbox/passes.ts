import * as THREE from 'three/webgpu';
import type { ReportKind } from './wire';

interface Pass {
  slot: number; key: string; camera: THREE.Camera; target: THREE.RenderTarget;
  depth: boolean; fit: boolean; include: boolean; once: boolean; drawn: boolean;
  /** The materials whose thing was left out of it, and the author told so. */
  told: WeakSet<THREE.Material>;
}

/** The two formats a pass is drawn into. The GPU's pipelines are made for them, whatever the size. */
function targetOf(side: number): THREE.RenderTarget {
  return new THREE.RenderTarget(side, side, { depthTexture: new THREE.DepthTexture(side, side, THREE.FloatType) });
}

// Two visit-local targets. Only the checked surface operations can allocate one.
// A target holds RGBA8 and depth32, at most 32 MiB per slot.
export function createPasses(
  renderer: THREE.WebGPURenderer, scene: THREE.Scene, eye: THREE.PerspectiveCamera,
  report: (kind: ReportKind, about: number, message: string) => void,
) {
  const size = new THREE.Vector2();
  const depthOnly = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, colorWrite: false });
  const slots = new Map<number, Pass>();
  /** What the warm pass draws every slot into (./scene). */
  let small: THREE.RenderTarget | null = null;
  /** The pass whose picture is being drawn. */
  let drawing: Pass | null = null;
  function texture(depth: boolean, settings: readonly number[]) {
    const [slot, side, span, x, y, z, near, far, include, once] = settings;
    const key = JSON.stringify([depth, settings]);
    let pass = slots.get(slot);
    if (!pass) {
      const target = targetOf(side || 1);
      const camera = span ? new THREE.OrthographicCamera(-span/2, span/2, span/2, -span/2, near, far) : eye;
      if (span) {
        camera.position.set(x, y, z);
        camera.lookAt(0, 0, 0);
      }
      pass = { slot, key, camera, target, depth, fit: !side, include: include === 1, once: once === 1, drawn: false, told: new WeakSet() };
      slots.set(slot, pass);
    }
    if (key !== pass.key) throw new Error(`conflicting settings for pass ${slot}`);
    return depth ? pass.target.depthTexture! : pass.target.texture;
  }

  /**
   * The slots whose pictures a thing is in by its layer, as bits: 1 << slot. One that is left out of a
   * pass because it reads it (`picture`) is counted with the rest.
   */
  function slotsOf(o: THREE.Object3D): number {
    let bits = 0;
    for (const { slot, include } of slots.values()) if (o.layers.isEnabled(slot) || (include && o.layers.isEnabled(0))) bits |= 1 << slot;
    return bits;
  }

  /** Draws one pass into `target`: its own, or the small one of the warm pass. */
  function picture(pass: Pass, target: THREE.RenderTarget): void {
    const { slot, camera, depth, include, told } = pass;
    const mask = camera.layers.mask;
    const lights: [THREE.Object3D, number][] = [];
    const hidden: THREE.Object3D[] = [];
    try {
      drawing = pass;
      camera.layers.set(slot);
      if (include) camera.layers.enable(0);
      scene.overrideMaterial = depth ? depthOnly : null;
      scene.traverseVisible(o => {
        // Keep the main lights for colour without also drawing the main meshes.
        if (!depth && (o as THREE.Light).isLight && o.layers.isEnabled(0) && !include) {
          lights.push([o, o.layers.mask]);
          o.layers.enable(slot);
          return;
        }
        if (!camera.layers.test(o.layers)) return;
        const material = (o as THREE.Mesh).material;
        if (!material || Array.isArray(material)) return;
        // What reads the target that is drawn into would have the GPU refuse the whole picture. A colour
        // pass draws with all of a material. A depth pass draws with depthOnly, onto which three puts the
        // material's positionNode and none of its other nodes: what those read is not read here.
        if (!((depth ? material.userData.lastReadByPosition : material.userData.lastRead) >= slot)) return;
        hidden.push(o);
        o.visible = false;
        if (told.has(material)) return;
        told.add(material);
        report('not-mirrored', 0, `a thing${o.name ? ` '${o.name}'` : ''} is left out of pass ${slot}: its ${depth ? 'positionNode' : 'material'} reads that pass or a later one, and a pass may read earlier slots only`);
      });
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, camera);
    } finally {
      drawing = null;
      camera.layers.mask = mask;
      for (const [light, original] of lights) light.layers.mask = original;
      for (const o of hidden) o.visible = true;
    }
  }

  /** Calls `each` for the passes in the order of their slots, with the renderer and the scene as a pass needs them, and puts both back. */
  function every(each: (pass: Pass) => void): void {
    if (!slots.size) return;
    const previous = renderer.getRenderTarget(), override = scene.overrideMaterial;
    const background = scene.background, bgNode = scene.backgroundNode;
    const shadows = renderer.shadowMap.enabled;
    try {
      renderer.shadowMap.enabled = false;
      scene.background = null;
      scene.backgroundNode = null;
      for (const slot of [1, 2]) {
        const pass = slots.get(slot);
        if (pass) each(pass);
      }
    } finally {
      renderer.setRenderTarget(previous);
      renderer.shadowMap.enabled = shadows;
      scene.overrideMaterial = override;
      scene.background = background;
      scene.backgroundNode = bgNode;
    }
  }

  /**
   * Draws the passes for the picture that follows. `whole` says that nothing waits to join them any more
   * (a material not admitted yet, a pipeline still with the driver): until then a pass that is drawn once
   * is drawn again, or what came late would never be in it.
   */
  function draw(whole = true): void {
    every((pass) => {
      if (pass.once && pass.drawn) return;
      if (pass.fit) {
        renderer.getDrawingBufferSize(size);
        const scale = Math.min(1, 2048 / Math.max(size.x, size.y));
        pass.target.setSize(Math.max(1, Math.round(size.x * scale)), Math.max(1, Math.round(size.y * scale)));
      }
      picture(pass, pass.target);
      pass.drawn = whole;
    });
  }

  /**
   * Draws every pass into a target of 8 x 8, for the warm pass (./scene): with the cameras, the lights and
   * the formats of the real ones, so that three builds the shaders and pipelines they are drawn with. The
   * passes' own targets are not touched, and none counts as drawn.
   */
  function warm(): void {
    every((pass) => picture(pass, small ??= targetOf(8)));
  }

  return {
    texture, draw, warm, slotsOf,
    /** Whether there is a pass at all. */
    get any(): boolean { return slots.size > 0; },
    /** The slot and the camera of the pass whose picture is being drawn, or null. */
    get drawing(): { readonly slot: number; readonly camera: THREE.Camera } | null { return drawing; },
    /** The slots that show what is in the main view as well. */
    includes: () => [...slots.values()].filter((pass) => pass.include).map((pass) => pass.slot),
    dispose() {
      for (const {target} of slots.values()) target.dispose();
      slots.clear();
      small?.dispose();
      small = null;
      depthOnly.dispose();
    },
  };
}
