import * as THREE from 'three/webgpu';
import { screenUV, texture, vec4 } from 'three/tsl';
import { CSS3DObject, CSS3DRenderer } from 'three/addons/renderers/CSS3DRenderer.js';
import type { World } from '../World';
import { DISTRICT_SIZE } from '../extras/world/grid';
import { land } from '../extras/world/relief';
import { identityTint } from '../extras/world/tint';
import { ControlPriorities } from '../extras/world/ControlPriorities';
import type { ControlBinding } from '../systems/ClientControls';
import { TabletHinge } from './TabletHinge';

const BLACK = new THREE.Color(0);

// The face and the hand share a physical pose. Project native controls onto the face so
// focus, text scaling, tap targets and range inputs keep their browser behaviour.
export class HeldTablet {
  readonly claim: ControlBinding;
  readonly wrist = { position: new THREE.Vector3(), rotation: new THREE.Quaternion() };
  readonly #project = new CSS3DRenderer();
  readonly #scene = new THREE.Scene();
  readonly #face: CSS3DObject;
  readonly #grip = new THREE.Group();
  readonly #angles = new THREE.Euler(0, 0, 0, 'YXZ');
  readonly #dust = particles();
  readonly #lid: HTMLElement;
  readonly #hinge = new TabletHinge();
  readonly #photo = new THREE.RenderTarget(512, 384);
  readonly #skyline = new THREE.PerspectiveCamera(60, this.#photo.width / this.#photo.height, .45, 2000);
  readonly #date = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  readonly #timeOfDay = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  #opening = 0;
  #clock?: number;
  // A block's inside ends in a pass of its own straight to the canvas, and the street in a multisampled
  // buffer that keeps the last street. Drawn into that buffer, the hand would bring the old street back
  // over the inside. There it is drawn by itself first and then added to the canvas by a pass like the inside's.
  readonly #apart = new THREE.RenderTarget(1, 1, { depthBuffer: false, samples: 4 });
  readonly #over = new THREE.QuadMesh(new THREE.NodeMaterial());
  readonly #still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  readonly #size = new THREE.Vector2();
  #raised = 0;

  constructor(readonly world: World, readonly dialog: HTMLDialogElement, face: HTMLElement) {
    this.claim = world.controls.bind({ priority: ControlPriorities.TABLET });
    this.#face = new CSS3DObject(face);
    this.#lid = face.querySelector('.lid')!;
    this.#scene.add(this.#face, this.#grip);
    this.#grip.add(this.#dust);
    const { material } = this.#over;
    Object.assign(material, { transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, fog: false });
    (material as THREE.NodeMaterial).fragmentNode = vec4(texture(this.#apart.texture, screenUV).rgb, 1);
    // Focus and rotation can scroll an overflow:hidden projection away from the hand.
    this.#project.domElement.style.overflow = 'clip';
    dialog.appendChild(this.#project.domElement);
    this.#project.domElement.appendChild(face);
  }

  // Warm the populated street and hand as the arrival screen fades. No
  // controls, timers or pixel readback until the visitor opens the menu.
  preload(): void {
    if (this.dialog.open || this.#opening) return;
    const { graphics } = this.world;
    if (!this.#still) void this.#photograph().catch(() => {});
    void graphics.renderer.compileAsync(this.#scene, graphics.view).catch(() => {});
  }

  // Frame the four corners at the nearest avenue crossing, with sky above
  // the buildings for the clock, from over whatever hill is on the way there.
  // All three crops use the same exposure.
  async #photograph(opening?: number): Promise<void> {
    const { graphics } = this.world;
    if (!graphics.mirrors || graphics.covered || graphics.backend !== 'webgpu') return;
    const { rig } = graphics;
    const camera = this.#skyline;
    // The opened portrait display crops more from the sides than its cover.
    camera.fov = innerHeight >= innerWidth ? 70 : 60;
    camera.far = graphics.view.far;
    const x = Math.round(rig.position.x / DISTRICT_SIZE) * DISTRICT_SIZE;
    const z = Math.round(rig.position.z / DISTRICT_SIZE) * DISTRICT_SIZE;
    const distance = Math.min(108, graphics.viewDistance * .55);
    let over = -Infinity;
    for (let way = 0; way <= 1; way += 1 / 8) over = Math.max(over, land.rise(x - distance * way, z + distance * .14 * way));
    camera.position.set(x - distance, over + distance * .31, z + distance * .14);
    camera.lookAt(x, over + distance * .36, z);
    if (opening !== undefined) this.#face.element.classList.add('skyline');
    const { width, height } = this.#photo;
    const pixels = await graphics.photographStreet(camera, this.#photo, opening === undefined);
    if (!pixels || this.#opening !== opening || !this.#face.element.classList.contains('folding')) return;
    const image = new ImageData(width, height);
    image.data.set(pixels);
    for (const paper of this.#face.element.querySelectorAll('.wallpaper')) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) continue;
      ctx.putImageData(image, 0, 0);
      paper.append(canvas);
    }
  }

  raise(): void {
    const { controls, entities: { player }, network } = this.world;
    controls.setTablet(true);
    player.grip = this.wrist;
    this.claim.camera.write = true;
    if (!this.#still) {
      // The built-in wallpaper stays in place if the shot is unavailable.
      const opening = this.#opening;
      void this.#photograph(opening).catch(() => {
        if (opening === this.#opening) this.#face.element.classList.remove('skyline');
      });
    }
    this.#time();
    this.#hinge.reset();
    this.#raised = performance.now();
    this.#dust.material.color.setHex(identityTint(network.identity ?? '00'), THREE.LinearSRGBColorSpace);
    this.dialog.showModal();
    this.aim();
    this.draw();
  }

  #time(): void {
    const now = new Date();
    const date = this.#date.format(now);
    const time = this.#timeOfDay.format(now);
    for (const clock of this.#face.element.querySelectorAll('.lock, .clock')) {
      clock.querySelector('span')!.textContent = date;
      clock.querySelector('time')!.textContent = time;
    }
    this.#clock = window.setTimeout(() => this.#time(), 60000 - now.getTime() % 60000);
  }

  lower(): void {
    clearTimeout(this.#clock);
    this.claim.camera.write = false;
    this.world.entities.player.grip = undefined;
    this.dialog.close();
    this.#opening++;
    this.#face.element.classList.remove('skyline');
    for (const paper of this.#face.element.querySelectorAll('.wallpaper')) paper.replaceChildren();
    this.world.controls.setTablet(false);
  }

  // The tablet takes the view down to eye level. It never changes the player's
  // pitch or preferred zoom. ClientControls eases back to those when it loses the claim.
  aim(): void {
    const { graphics: { camera, rig }, entities: { player } } = this.world;
    const claim = this.claim.camera;
    claim.position.copy(rig.position);
    claim.position.y += camera.position.y;
    claim.quaternion.setFromEuler(this.#angles.set(-.22, player.body.yaw, 0));
    claim.fov = camera.fov;
    const w = this.#face.element.offsetWidth, h = this.#face.element.offsetHeight;
    const reach = .37;
    const scale = 2 * reach * Math.tan(claim.fov * Math.PI / 360) / innerHeight;
    this.wrist.position.set(w * scale * .48, -h * scale * .49, -reach)
      .applyQuaternion(claim.quaternion).add(claim.position);
    this.wrist.rotation.copy(claim.quaternion);
  }

  draw(): void {
    const { view, renderer, covered } = this.world.graphics;
    const face = this.#face;
    const w = face.element.offsetWidth, h = face.element.offsetHeight;
    const { width, height } = this.#project.getSize();
    if (width !== innerWidth || height !== innerHeight) this.#project.setSize(innerWidth, innerHeight);
    const elapsed = this.#still ? Infinity : performance.now() - this.#raised;
    const lift = Math.max(0, 1 - elapsed / 360) ** 3;
    // Drive the hinge and the hand from the same clock, including on the first frame
    // after a slow render. In portrait the lid opens upwards.
    const portrait = innerHeight >= innerWidth;
    this.#hinge.advance(elapsed, portrait);
    const folded = 1 - this.#hinge.angle / Math.PI;
    const bend = Math.sin(Math.PI * folded);
    if (folded || this.#lid.style.transform) {
      this.#lid.style.transform = folded ? (portrait ? `rotateX(${-180 * folded}deg)` : `rotateY(${180 * folded}deg)`) : '';
      this.#lid.style.setProperty('--shine', `${(1 - folded) * 300 - 64}%`);
      this.#lid.style.setProperty('--bend', String(bend));
      // Cull the hidden surface ourselves. Nested CSS projections can otherwise
      // paint the flat inside rim behind the rounded corners of the cover.
      face.element.classList.toggle('closed', folded >= .5);
      face.element.classList.toggle('folding', folded > 0);
    }
    const reach = .37;
    const scale = 2 * reach * Math.tan(view.fov * Math.PI / 360) / innerHeight;
    // Raise with the right hand as the camera comes in. The grip stays on the
    // lower right corner, including while rotating a phone.
    // Start with the closed device centred, then make room for its lid to swing out.
    const x = portrait ? 0 : -w / 4, y = portrait ? h / 4 : 0;
    face.position.set(.08 * lift + x * scale * folded, -.36 * lift + y * scale * folded, -reach - .065 * folded - .028 * bend)
      .applyQuaternion(view.quaternion).add(view.position);
    face.quaternion.copy(view.quaternion);
    face.rotateX(-.32 * lift + (portrait ? this.#hinge.wrist : 0));
    face.rotateY(-.16 * lift + .085 * folded + (portrait ? 0 : this.#hinge.wrist));
    face.rotateZ(-.07 * folded);
    face.scale.setScalar(scale);
    face.updateMatrixWorld();
    this.#grip.position.set(w / 2 - 7, -h / 2 + 7, 0).applyMatrix4(face.matrixWorld);
    this.#grip.quaternion.copy(face.quaternion);
    this.#grip.scale.setScalar(scale * Math.min(1, w / 560));
    this.#project.render(this.#scene, view);

    // This pass belongs to the visitor, even when an interior drew the world.
    const clear = renderer.autoClear;
    renderer.autoClear = false;
    this.#scene.background = covered ? BLACK : null;
    try {
      if (covered) {
        const { x, y } = renderer.getDrawingBufferSize(this.#size);
        this.#apart.setSize(x, y);
        renderer.setRenderTarget(this.#apart);
      }
      renderer.render(this.#scene, view);
      renderer.setRenderTarget(null);
      if (covered) this.#over.render(renderer);
    } finally {
      renderer.setRenderTarget(null);
      renderer.autoClear = clear;
    }
  }

  destroy(): void {
    clearTimeout(this.#clock);
    this.#opening++;
    this.#photo.dispose();
    this.#dust.geometry.dispose();
    this.#dust.material.dispose();
    this.#apart.dispose();
    (this.#over.material as THREE.NodeMaterial).dispose();
  }
}

// A particle palm wrapping around the corner, tapering back into the wrist.
function particles() {
  const material = new THREE.MeshBasicMaterial({
    transparent: true, opacity: .78, blending: THREE.AdditiveBlending,
    depthTest: false, depthWrite: false, fog: false, toneMapped: false,
  });
  const dust = new THREE.InstancedMesh(new THREE.PlaneGeometry(), material, 1500);
  // The hand is always in view when drawn, but has no pose yet during preload.
  dust.frustumCulled = false;
  const point = new THREE.Matrix4();
  for (let i = 0; i < dust.count; ++i) {
    const t = Math.random(), a = t * 1.95 - .2;
    const r = 43 + (Math.random() + Math.random() - 1) * 32;
    const size = .65 + Math.random() ** 3 * 2.3;
    point.makeScale(size, size, size);
    point.setPosition(-20 + Math.sin(a) * r, 20 - Math.cos(a) * r, -5 - Math.random() * 18);
    dust.setMatrixAt(i, point);
  }
  return dust;
}
