import { BODIES, JOINTS, measure } from './AvatarSkeleton';
import { DESIGN_BYTES, MAX_BANDS, MAX_SIDES, TRIANGLES } from './AvatarDesign';
import { lookBytes, palette, styles } from './AvatarLook';
import { sculptGuide } from './AvatarSteps';

export const AVATAR_FILE_LIMIT = 32 * 1024;

// A few joint markers give a new folder a valid preview without a preset.
const starter = {
  body: 'humanoid',
  parts: [
    ['head', '#16b6a6', 'gem', 0, 100, 0, 280, 320, 280],
    ['chest', '#c3e0e6', 'gem', 0, -20, 0, 370, 520, 250],
    ['leftHand', '#16b6a6', 'gem', 0, 0, 0, 110, 150, 110],
    ['rightHand', '#16b6a6', 'gem', 0, 0, 0, 110, 150, 110],
  ],
};
export const starterAvatar = JSON.stringify(starter, null, 2) + '\n';

// Sent as source to the owner's folder. Only Node runs it, never the page.
export const avatarBuilder = `// Edit the example below. Run node build.mjs to check costs.
// Run node build.mjs --write to replace avatar.json beside this file.
import { writeFileSync } from 'node:fs';

const parts = [];
const snap = n => Math.sign(n) * Math.round(Math.abs(n) / 5) * 5;
const point = p => p.map(snap);
function triangle(joint, color, a, b, c) {
  parts.push([joint, color, 'triangle', ...point(a), ...point(b), ...point(c)]);
}
function oval(joint, color, center, size, sides = 12, bands = 6) {
  parts.push([joint, color, 'oval', ...point(center), ...point(size), sides, bands]);
}
function tube(joint, color, a, b, r, end, sides = 6) {
  parts.push([joint, color, 'tube', ...point(a), ...point(b), snap(r), snap(end), sides]);
}

// A section is [height, halfWidth, halfDepth]. Reuse each ring at both
// adjoining bands and close only the two ends.
function loft(joint, color, sections) {
  const rings = sections.map(([y, w, d]) => [[w, y, 0], [0, y, d], [-w, y, 0], [0, y, -d]]);
  const face = (a, b, c) => triangle(joint, color, a, b, c);
  for (let i = 1; i < rings.length; i++) {
    const a = rings[i - 1], b = rings[i];
    for (let j = 0; j < 4; j++) {
      const k = (j + 1) % 4;
      face(a[j], b[k], a[k]);
      face(a[j], b[j], b[k]);
    }
  }
  for (const [a, b, c, d] of [rings[0], rings.at(-1).slice().reverse()]) {
    face(a, b, c);
    face(a, c, d);
  }
}

// Example geometry in joint-local millimetres. Replace freely.
const avatar = { body: 'humanoid', parts };
oval('head', '#16b6a6', [0, 110, 0], [290, 350, 305], 16, 8);
loft('chest', '#c3e0e6', [[-200, 115, 85], [100, 180, 110], [225, 145, 95]]);
for (const [side, sign] of [['left', -1], ['right', 1]]) {
  tube(side + 'UpperArm', '#16b6a6', [-55 * sign, 0, 0], [295 * sign, 0, 0], 70, 55);
  tube(side + 'LowerArm', '#c3e0e6', [-25 * sign, 0, 0], [250 * sign, 0, 0], 55, 40);
}

// Count custom parts. Lobby checks the complete drawing, including any preset.
const standard = avatar.body === 'humanoid' && (avatar.scale ?? []).every(n => n === 100);
let bytes = avatar.look ? ${lookBytes + 5} : standard ? 1 : 5;
let triangles = 0;
for (const [, , shape, ...args] of parts) {
  bytes += shape === 'box' || shape === 'gem' ? 11 : shape === 'oval' ? 13 : 14;
  if (shape === 'tube') triangles += (args[7] === 0 ? 2 : 4) * (args[8] - 1);
  else if (shape === 'oval') triangles += 2 * args[6] * (args[7] - 1);
  else if (shape === 'box') triangles += 12;
  else if (shape === 'gem') triangles += 8;
  else if (shape === 'triangle') triangles++;
  else throw new Error('Unknown part shape ' + shape);
}
const json = JSON.stringify(avatar) + '\\n';
console.log(triangles, 'custom triangles,', bytes, 'packed bytes');
if (triangles > ${TRIANGLES} || bytes > ${DESIGN_BYTES} || Buffer.byteLength(json) > ${AVATAR_FILE_LIMIT}) {
  throw new Error('Over budget. Check the limits in AGENTS.md.');
}
if (process.argv.includes('--write')) writeFileSync(new URL('avatar.json', import.meta.url), json);
`;

const positions = BODIES.map(body => {
  const joints = measure(body).joints.map((p, i) => '- ' + JOINTS[i] + ' ' + p.toArray().map(n => Math.round(n * 1000)).join(', '));
  return '### ' + body + '\n\n' + joints.join('\n');
}).join('\n\n');

export const avatarFormat = `Draw one character in avatar.json. Follow the player's description and choose
the art style for any details they leave open. The starter shows joint positions
and can be replaced entirely. Preserve requested details when editing an existing avatar.

## Format

Choose humanoid or quadruped for the animation rig. You can design either body
entirely from parts. A parts array alone makes a humanoid. Optional scale gives
width, height and depth as integer percentages from 50 to 150 around ground level.

{"body":"humanoid","scale":[100,100,100],"parts":[["head","#16b6a6","gem",0,100,0,280,320,280]]}

Each part starts with a joint name, a color
"#rrggbb", and a shape. All lengths and offsets are **millimetres in multiples of 5**,
from -635 to 635. The origin of each part is its joint. Axes are the same at every joint.
+Y is up, −Z is forward, +X is the character's right (on the left in the front view).
Humanoid arms extend sideways along X in the rest pose.
A quadruped stands on four legs. Arm joints drive the front legs, hands are front
paws, and feet are rear paws. Unused joints need no parts. Overlap at joints
where pieces should stay together during movement. Each viewer generates the distant sprite locally.

- [joint, color, "box", x,y,z, width,height,depth] centered, full sizes, 12 triangles
- [joint, color, "gem", x,y,z, width,height,depth] octahedron, full sizes, 8 triangles
- [joint, color, "triangle", ax,ay,az, bx,by,bz, cx,cy,cz] two-sided, 1 triangle
- [joint, color, "tube", ax,ay,az, bx,by,bz, startRadius,endRadius,sides] capped
  between points A and B. Use 3–${MAX_SIDES} sides. Costs 4 × sides − 4 triangles. Set endRadius
  to 0 for a spike costing 2 × sides − 2. All other sizes and radii must be positive.
- [joint, color, "oval", x,y,z, width,height,depth,sides,bands] smooth ellipsoid,
  centered, full sizes. Use 3–${MAX_SIDES} sides around Y and 2–${MAX_BANDS} bands from pole to pole.
  Costs 2 × sides × (bands − 1) triangles. A 16-sided oval with 8 bands costs
  224 triangles and 13 bytes. Sides and bands are integer counts, not lengths.

## Modeling and rigging

- A part follows one joint rigidly. Subtract the joint position from a point in
  the unscaled rest pose, then round each offset to the nearest 5 mm.
  For example, the right elbow is 270 mm along X from the humanoid right
  shoulder. On rightUpperArm the elbow is [270,0,0]. On rightLowerArm it
  is [0,0,0]. Split a bending limb there and extend each piece a little
  past the pivot so the joint stays covered as it rotates.
- To mirror a part, swap left and right joint names and negate each X
  coordinate, including both tube ends or all three triangle vertices.
  Keep widths and radii positive. To preserve winding, swap the last two
  vertices of a reflected triangle.
- For a taper, give a tube different end radii. For a changing outline,
  draw successive cross-sections with the same number of corners in the same
  order. Join corresponding edges with two triangles per quad. Reuse the
  same rounded points to avoid cracks. Cap exposed ends. Check for collapsed
  triangles after rounding and avoid overlapping coplanar faces.

## Budgets

Keep avatar.json within ${AVATAR_FILE_LIMIT / 1024} KiB. The packed drawing has two independent limits.
For example, a six-sided tube uses 20 triangles and 14 bytes. A four-sided
tube uses 12 triangles and the same 14 bytes. Reducing sides saves triangles.
Replacing several parts with one tube also saves bytes.

At most ${TRIANGLES} triangles and ${DESIGN_BYTES} packed bytes. Count 5 bytes for the header
(1 for a normal-size humanoid without look), 11 per box or gem, 13 per oval and 14 per triangle or tube.
After scaling, keep the rest pose within X ±1200, Y −60 to 2250 and Z ±1200 mm
(Z ±600 for humanoids). One material, no textures or scripts. Camera and collisions
stay the same for every body. Bounds apply to the outermost vertices, including
tube radii. Tube endpoints must differ and triangles must have nonzero area.

## Optional humanoid preset

Omit "look" for a fully custom drawing. Adding a "look" object generates a
humanoid base and adds your parts to it. Its geometry counts toward the same
limits and its settings use ${lookBytes} packed bytes plus the 5-byte header.
All fields are optional. Color fields take #rrggbb values.

- Colors — ${Object.keys(palette).join(', ')}
${Object.entries(styles).map(([key, values]) => '- ' + key + ' — ' + values.join(', ')).join('\n')}

The preset's "legs" value "none" makes a legless gliding humanoid.

## Joint positions in mm before scaling

${positions}
`;

export const avatarWorkflow = `Edit avatar.json directly or generate it with a local script. Lobby draws
the avatar from avatar.json alone. What the player rides is in the same folder,
in mount.json and ride.js, and MOUNT.md says how to make that. For gestures on the wheel,
edit emotes.js as described in EMOTES.md. New folders include an optional build.mjs example for Node.js with
no dependencies. Inspect the files first. If you use the example, replace its
demo geometry with the intended design. Older builders may enforce the previous
500-triangle limit or lack oval support. In that case update the cost checks to
the limits below or edit avatar.json directly. Run \`node build.mjs\` to estimate costs
and \`node build.mjs --write\` to replace avatar.json. Keep any existing work you
want to preserve in the generator before writing.

Keep Lobby open. After each changed save, wait for a fresh timestamp in
avatar-status.txt. REJECTED leaves the last good previews in place. Fix the
reported error and save again. On OK, check both budgets and inspect
preview-front.png, preview-side.png and preview-back.png for gaps, clipping,
unintended intersections and missing details. These are still poses. Check the
placement of moving parts against their pivots. Revise and repeat as needed.
The owner presses Wear to share the result.`;

export const avatarGuide = `# Make a Lobby avatar

There are two kinds, and the person chooses which:

- **A sculpted one**, avatar.sculpt, is what to make unless they say otherwise. It looks like a character of a game, and takes a while.
- **A drawing** of simple shapes, avatar.json, is there quickly. A new folder has one to begin from. As soon as there is an avatar.sculpt in the folder, that is the one that counts.

Keep Lobby open. It looks at each save, says in avatar-status.txt whether it can take it, and writes preview-front.png, preview-side.png and preview-back.png.
The person presses Wear to share the result.

## A sculpted one

${sculptGuide}

## A drawing

${avatarWorkflow}

${avatarFormat.replace(/^## /gm, '### ')}`;
