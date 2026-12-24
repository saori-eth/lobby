import { Matrix4, Vector3 } from 'three';
import { createRig, measure, JOINTS, type JointName } from './AvatarSkeleton';
import { Pose } from './AvatarPose';
import { paintPortrait } from './AvatarPortrait';
import type { Design } from './AvatarDesign';
import type { Emote } from './EmoteDesign';
import { posed } from '../sculpt/SculptSkeleton';

const rig = createRig(measure()), animal = createRig(measure('quadruped'));
const pose = new Pose(), position = new Vector3();
const matrices = JOINTS.map(() => new Matrix4());

/** The silhouette in a wheel slot and the posed drawing in the tablet use the same joints. */
export function preview(canvas: HTMLCanvasElement, clip: Emote, t: number, design?: Design, ink = '#fff'): void {
  const ctx = canvas.getContext('2d')!, size = canvas.width;
  const model = design?.body === 'quadruped' ? animal : rig;
  pose.reset();
  if (model === animal) pose.set('head', 0.22 * Math.sin(t * 8));
  else {
    pose.set('rightUpperArm', 0, 0, -1.4).set('leftUpperArm', 0, 0, 1.4);
    pose.set('rightUpperLeg', 0, 0, 0.1).set('leftUpperLeg', 0, 0, -0.1);
    clip.animate(pose, t);
  }
  pose.apply(model);
  model.root.updateMatrixWorld();
  const profile = clip.profile && model === rig;
  const height = model.bones.head.matrixWorld.elements[13];
  const centre = profile ? height / 2 + 0.09 : 0.94;
  if (design) {
    model.skeleton.update();
    matrices.forEach((m, i) => m.fromArray(model.skeleton.boneMatrices!, i * 16));
    // A sculpted avatar has joints of its own.
    const bones = design.sculpt ? posed(design.sculpt.frame, (own) => pose.apply(own)) : matrices;
    const image = ctx.createImageData(size, size);
    paintPortrait(design, profile ? -1.18 : -0.35, size, image.data, 0, size, 2.55,
      profile ? 2.55 / 2 + centre * design.scale.y : 2.36, bones);
    ctx.putImageData(image, 0, 0);
    return;
  }
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  const span = profile ? 2.02 - height * 0.72 : 2.12;
  ctx.translate(size / 2, size * (0.5 + centre / span));
  ctx.scale(size / span, -size / span);
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.fillStyle = ctx.strokeStyle = ink;
  function point(joint: JointName, up = 0): [number, number] {
    const { x, y, z } = position.set(0, up, 0).applyMatrix4(model.bones[joint].matrixWorld);
    return profile ? [-0.32 * x + 0.92 * z, y + 0.38 * x + 0.14 * z] : [-x + z * 0.46, y - z * 0.08];
  }
  function line(width: number, ...joints: JointName[]) {
    ctx.beginPath();
    ctx.lineWidth = width;
    for (const j of joints) ctx.lineTo(...point(j));
    ctx.stroke();
  }
  line(0.14, 'leftHand', 'leftLowerArm', 'leftUpperArm', 'rightUpperArm', 'rightLowerArm', 'rightHand');
  line(0.32, 'hips', 'chest');
  line(0.17, 'chest', 'head');
  line(0.16, 'leftFoot', 'leftLowerLeg', 'leftUpperLeg', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot');
  const [x, y] = point('head', 0.14);
  ctx.beginPath();
  ctx.arc(x, y, 0.17, 0, 2 * Math.PI);
  ctx.fill();
  ctx.restore();
}

export function contactSheet(clips: Emote[], design?: Design): HTMLCanvasElement {
  const sheet = document.createElement('canvas'), cell = document.createElement('canvas');
  cell.width = cell.height = 144;
  sheet.width = cell.width * 6;
  sheet.height = cell.height * clips.length;
  const ctx = sheet.getContext('2d')!;
  ctx.fillStyle = '#102131';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  clips.forEach((clip, row) => {
    for (let i = 0; i < 6; i++) {
      preview(cell, clip, clip.duration * i / 6, design);
      ctx.drawImage(cell, i * cell.width, row * cell.height);
    }
  });
  return sheet;
}
