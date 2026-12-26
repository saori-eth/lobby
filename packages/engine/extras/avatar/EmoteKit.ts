import type { Emote } from './EmoteDesign';
import { JOINTS, SIDES, upperArm, lowerArm, hand, upperLeg, lowerLeg, foot } from './AvatarSkeleton';

// Saved choices use the order here. Wire IDs 9 through 16 belong to custom slots.
export const stock: readonly Emote[] = [
  {
    id: 1, name: 'Wave', duration: 1.85,
    animate(pose, t) {
      const sway = Math.sin(t * 12);
      pose.set('rightUpperArm', 0, 0.25, 0.51 + 0.08 * sway);
      pose.set('rightLowerArm', 0, 0, 1.02 + 0.45 * sway);
      pose.set('rightHand', 0, 0, 0.16 * Math.sin(t * 12 + 1));
    },
  },
  {
    id: 2, name: 'Clap', duration: 2.5,
    animate(pose, t) {
      const apart = Math.abs(Math.sin(10 * t));
      for (const s of SIDES) {
        pose.set(upperArm(s), -0.2, s * 1.24, -s * 0.5);
        pose.set(lowerArm(s), 0, s * (1.32 - 0.68 * apart), s * 0.7);
      }
      pose.set('chest', 0.05 * apart);
    },
  },
  {
    id: 3, name: 'Point', duration: 2,
    animate(pose) {
      pose.set('chest', 0, 0.2);
      pose.set('rightUpperArm', 0, 1.37, -0.08);
      pose.set('rightLowerArm', 0);
      pose.set('rightHand', 0);
    },
  },
  {
    id: 4, name: 'Salute', duration: 1.8,
    animate(pose) {
      pose.set('rightUpperArm', 0, 0.24, 0.08);
      pose.set('rightLowerArm', 0, 0.35, 2.38);
      pose.set('rightHand', 0, 0, 0.52);
      pose.set('chest', -0.09);
    },
  },
  {
    id: 5, name: 'Dance', duration: 2, fullBody: true, loop: true,
    animate(pose, t) {
      const beat = t * Math.PI * 2, sway = Math.sin(beat), bounce = Math.cos(2 * beat);
      pose.moveHips(0.085 * sway, -0.065 + 0.05 * bounce, 0.04 * bounce);
      pose.set('hips', 0, 0.24 * sway, 0.09 * sway);
      pose.set('chest', -0.08, -0.52 * sway, -0.26 * sway);
      for (const s of SIDES) {
        pose.set(upperArm(s), 0, s * 0.58, -s * 0.36 + 0.88 * sway);
        pose.set(lowerArm(s), 0, s * 0.5, s * (1.2 - 0.4 * bounce));
        const knee = 0.35 - 0.25 * bounce;
        pose.set(s > 0 ? 'rightUpperLeg' : 'leftUpperLeg', knee, 0, 0.18 * s - 0.18 * sway);
        pose.set(s > 0 ? 'rightLowerLeg' : 'leftLowerLeg', -2 * knee);
        pose.set(s > 0 ? 'rightFoot' : 'leftFoot', knee);
      }
    },
  },
  {
    id: 6, name: 'Shrug', duration: 1.8,
    animate(pose, t) {
      const lift = 0.12 * Math.sin(t * 5);
      pose.set('neck', 0, 0, -0.22);
      for (const s of SIDES) {
        pose.set(upperArm(s), 0, s * 0.4, -s * (1.23 - lift));
        pose.set(lowerArm(s), 0, s * 0.45, s * 1.8);
        pose.set(s > 0 ? 'rightHand' : 'leftHand', 0, 0, -s * 0.6);
      }
    },
  },
  {
    id: 7, name: 'Laugh', duration: 2.6,
    animate(pose, t) {
      const shake = Math.sin(18 * t);
      pose.set('spine', 0.16 - 0.21 * Math.cos(4 * t));
      pose.set('chest', 0.08 * shake);
      pose.set('rightUpperArm', 0, 1.25, -0.95);
      pose.set('rightLowerArm', 0, 1.95, 0.08);
      pose.set('leftUpperArm', 0, -1.37, -0.06);
      pose.set('leftLowerArm', 0, -1.9, -0.62 - 0.1 * shake);
    },
  },
  {
    id: 8, name: 'Cheer', duration: 2.4,
    animate(pose, t) {
      const pump = Math.sin(10 * t);
      for (const s of SIDES) {
        pose.set(upperArm(s), 0, s * 0.4, s * (0.78 + 0.32 * pump));
        pose.set(lowerArm(s), 0, 0, s * (0.95 - 0.48 * pump));
      }
      pose.set('chest', -0.15, 0, 0.16 * Math.cos(5 * t));
    },
  },
  {
    id: 17, name: 'Sit', duration: 4, fullBody: true, loop: true, profile: true,
    animate(pose, t) {
      // Lean back onto both hands with the knees up and the heels planted.
      const breath = 0.015 * Math.sin(t * Math.PI / 2);
      pose.moveHips(0, -0.795, 0.12);
      pose.set('hips', 0).set('spine', 0.2).set('chest', breath);
      pose.set('neck', -0.17 - breath).set('head', -0.08);
      for (const s of SIDES) {
        pose.set(upperLeg(s), 2.3, 0, s * 0.32);
        pose.set(lowerLeg(s), -1.51);
        pose.set(foot(s), -0.36);
        pose.set(upperArm(s), -0.56 - breath, 0, -s * 1.32);
        pose.set(lowerArm(s), 0, s * 0.1);
        pose.set(hand(s), 0, -s * 1.1);
      }
    },
  },
  {
    id: 18, name: 'Lay', duration: 4, fullBody: true, loop: true, profile: true,
    animate(pose, t) {
      // On the back, arms resting at the sides, heels down and toes turned out.
      const breath = 0.018 * Math.sin(t * Math.PI / 2);
      pose.moveHips(0, -0.82, 0);
      pose.set('hips', Math.PI / 2).set('spine', 0).set('chest', -breath);
      pose.set('neck', -0.12 + breath).set('head', 0.08, 0.18);
      for (const s of SIDES) {
        pose.set(upperLeg(s), -0.035, 0, s * 0.12);
        pose.set(lowerLeg(s), -0.075);
        pose.set(foot(s), 0.24, -s * 0.34);
        pose.set(upperArm(s), -0.17 + breath, 0, -s * 1.19);
        pose.set(lowerArm(s), 0, s * 0.08, -s * 0.15);
        pose.set(hand(s), 0, 0, -s * 0.1);
      }
    },
  },
];

// The eight directions clockwise from twelve. Other motions are available in User → Emotes.
export const defaults = [stock[0], stock[1], stock[2], stock[8], stock[4], stock[9], stock[6], stock[7]];

export const starterEmotes = `// Read AGENTS.md beside this file. Uncomment this example to replace slot 3, then save.
/*
emote({
  slot: 3, name: "Wobble", duration: 2, loop: true, fullBody: true,
  animate(pose, t) {
    const sway = Math.sin(t * Math.PI * 2)
    pose.set("spine", 0, 0, 0.4 * sway)
    pose.set("leftUpperArm", 0, 0, -1.2 + 0.5 * sway)
    pose.set("rightUpperArm", 0, 0, 1.2 + 0.5 * sway)
    pose.moveHips(0.12 * sway, 0, 0)
  }
})
*/
`;

export const emoteGuide = `# Make Lobby emotes

Edit emotes.js in the folder emotes (32 KiB maximum). Lobby watches saves. Check the new time in
emotes-status.txt and the eight rows of emotes-preview.png. A rejected save keeps the last working wheel.
Open User → Emotes for playback. Hold G, aim and release to perform. Repeat a loop to stop it.

Call emote once per custom slot, 1 to 8 clockwise from the top. Omitted slots keep their defaults
(${defaults.map(s => s.name).join(', ')}). Use a name of up to 24 characters and a duration of 0.2 to 10 seconds.
loop and fullBody default to false. Full body motions stop on movement. Match the beginning and end of loops.
Use ordinary JavaScript without imports. Lobby samples animate(pose, t) at about 20 Hz from zero through
duration in seconds. Set the same joints each time. Only those joints override the base motion.

- pose.set(joint, x, y = 0, z = 0) rotates from the T-pose in radians, Z then Y then X. Limit ±8π.
  +Y is up, +X right, −Z forward. To lower the right arm use negative Z, for the left use positive Z.
- pose.moveHips(x, y, z) offsets the hips in metres, up to 0.6 per axis. It cannot move the player.
- Joints are ${JOINTS.join(', ')}.

Only the resulting motion is shared when played. Each must fit in 4096 packed bytes.
Keep motion smooth and reduce joints or duration if over budget. Four-legged bodies nod instead.

${starterEmotes}`;
