// The one shader that paints every avatar surface, from what the mesh writer stored per vertex:
// a colour, a kind of surface and a baked shade. It needs no textures and no lights in the scene.
//
// Three kinds of surface (writer.ts): matte, lit by a fixed key light from above and in front, a
// little from the sky, and a rim in the world's cyan; glow, unlit; and spirit, a shadow with a lit
// edge, which is what the base humanoid is made of.

import * as THREE from 'three';

export const avatarMaterial = new THREE.ShaderMaterial({
  // Ribbons and patches are single sheets, seen from both sides.
  side: THREE.DoubleSide,
  fog: true,
  uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
  vertexShader: /* glsl */ `
    #include <common>
    #include <skinning_pars_vertex>
    #include <fog_pars_vertex>
    attribute vec3 dye;
    attribute vec2 surface;
    varying vec3 vDye;
    varying vec2 vSurface;
    varying vec3 vNormal;
    varying vec3 vView;
    void main() {
      #include <skinbase_vertex>
      #include <beginnormal_vertex>
      #include <skinnormal_vertex>
      #include <defaultnormal_vertex>
      #include <begin_vertex>
      #include <skinning_vertex>
      #include <project_vertex>
      #include <fog_vertex>
      vDye = dye;
      vSurface = surface;
      vNormal = inverseTransformDirection(transformedNormal, viewMatrix);
      vView = cameraPosition - (modelMatrix * vec4(transformed, 1.0)).xyz;
    }
  `,
  fragmentShader: /* glsl */ `
    #include <common>
    #include <fog_pars_fragment>
    varying vec3 vDye;
    varying vec2 vSurface;
    varying vec3 vNormal;
    varying vec3 vView;
    void main() {
      vec3 normal = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
      vec3 view = normalize(vView);
      float key = max(dot(normal, normalize(vec3(0.35, 0.8, -0.45))), 0.0);
      float sky = normal.y * 0.5 + 0.5;
      float rim = pow(1.0 - max(dot(normal, view), 0.0), 3.0);
      vec3 color = vDye * vSurface.y * (0.34 + 0.26 * sky + 0.5 * key);
      color += vec3(0.0, 0.5, 0.7) * rim * 0.22;
      if (vSurface.x > 1.5) {
        // A spirit: nearly black where it faces you, lit in its own colour where it turns away.
        float edge = pow(1.0 - max(dot(normal, view), 0.0), 3.2);
        color = vDye * 0.012 + vec3(0.002, 0.004, 0.007) + vDye * edge * vSurface.y * 1.3;
      } else if (vSurface.x > 0.5) {
        color = vDye * 1.25;
      }
      gl_FragColor = vec4(color, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      #include <fog_fragment>
    }
  `,
});
