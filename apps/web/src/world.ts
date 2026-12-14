// The empty world: a renderer, a camera and the Tron-style ground.

import * as THREE from 'three';

/** How far the ground is drawn, in metres. */
const GROUND_SIZE = 4000;

/** The side of a cell of the world's grid in metres (`mv_proto::CELL_SIZE_M`). A bubble lies inside one cell. */
export const CELL_SIZE = 64;

export interface World {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** The rig the camera rides on: moving it moves the person. */
  rig: THREE.Group;
  /** Call once a frame, after the rig has moved. */
  update(): void;
}

/**
 * The camera's vertical field of view in degrees. An upright screen gets a taller one, or its narrow
 * width would show only a slit of the world to either side.
 */
function fieldOfView(): number {
  return window.innerWidth < window.innerHeight ? 88 : 70;
}

export function createWorld(): World {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(0x000205);
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x000205, 60, 420);

  const camera = new THREE.PerspectiveCamera(fieldOfView(), window.innerWidth / window.innerHeight, 0.05, 2000);
  const rig = new THREE.Group();
  rig.add(camera);
  scene.add(rig);

  const ground = createGround();
  scene.add(ground);
  scene.add(createSky());

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.fov = fieldOfView();
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  return {
    renderer,
    scene,
    camera,
    rig,
    update() {
      // The ground follows the person so it never runs out. Its lines are drawn from world
      // coordinates, so it does not appear to move.
      ground.position.set(rig.position.x, 0, rig.position.z);
    },
  };
}

/** A flat plane with three weights of line: every metre, every 8 m, and every cell of the world's grid. */
function createGround(): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    uniforms: { cell: { value: CELL_SIZE }, fade: { value: 420 } },
    vertexShader: /* glsl */ `
      varying vec3 worldPosition;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        worldPosition = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float cell;
      uniform float fade;
      varying vec3 worldPosition;

      // How strongly a line of the grid with this spacing covers the pixel, from 0 to 1.
      float grid(vec2 p, float spacing, float width) {
        vec2 q = p / spacing;
        vec2 d = abs(fract(q - 0.5) - 0.5) / fwidth(q);
        return 1.0 - min(min(d.x, d.y) / width, 1.0);
      }

      void main() {
        vec2 p = worldPosition.xz;
        float distance = length(worldPosition - cameraPosition);
        float near = 1.0 - smoothstep(0.0, 45.0, distance);
        float far = 1.0 - smoothstep(fade * 0.35, fade, distance);

        float fine = grid(p, 1.0, 1.0) * 0.22 * near;
        float medium = grid(p, 8.0, 1.2) * 0.55;
        float cells = grid(p, cell, 2.2);

        vec3 cyan = vec3(0.0, 0.85, 1.0);
        vec3 orange = vec3(1.0, 0.55, 0.1);
        vec3 color = cyan * max(fine, medium);
        color = mix(color, orange, cells);
        float alpha = max(max(fine, medium), cells) * far;
        gl_FragColor = vec4(color * far + vec3(0.0, 0.012, 0.02), 1.0);
        gl_FragColor.rgb *= 0.35 + 0.65 * step(0.0, alpha);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.frustumCulled = false;
  return mesh;
}

/** A dark dome with a faint glow at the horizon. */
function createSky(): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 direction;
      void main() {
        direction = normalize(position);
        vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
        gl_Position = p.xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 direction;
      void main() {
        float h = clamp(direction.y, 0.0, 1.0);
        float glow = pow(1.0 - h, 10.0);
        gl_FragColor = vec4(vec3(0.0, 0.16, 0.24) * glow + vec3(0.0, 0.008, 0.02), 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}
