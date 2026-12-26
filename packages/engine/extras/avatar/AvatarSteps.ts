// How somebody makes a sculpted avatar (../sculpt) with their coding agent: five prompts, one after the other, that the tablet has them copy, with what they
// should have after each and what to say if they do not. The same is in the guide of the folder avatar (../tab/UserFolder). The tools it speaks of are in tools/avatar.
import { SCULPT_BYTES, TRIANGLES } from '../sculpt/SculptCode';
import { LIMITS } from '../paint/Strokes';

export interface AvatarStep {
  title: string;
  /** What the agent is told. */
  prompt: string;
  /** What the person should have after it. */
  see: string;
  /** What they send if they do not, with a gap for their own words. */
  fix: string;
}

const count = (n: number) => n.toLocaleString('en');

export const avatarSteps: readonly AvatarStep[] = [
  {
    title: 'Settle who it is',
    prompt: `Do not build anything yet. Read HELP.md, starter.mjs and starter-paint.json of the tools once, so you know what can be made. Then write character.md with:
- how tall they are and their proportions in millimetres: head height, shoulder width, hips, how thick arms and legs are with their clothes on, and how high from the ground the eyes, the chin, the belt and each hem are. Then the eight joints of \`--help joints\`. Cartoon characters have large heads and simple shapes.
- the six to eight things anybody would know them by, each as a shape and not as a word: "a hat whose brim is twice as wide as the head", not "a cool hat".
- each layer they wear, from the inside out, with a colour as #rrggbb. Six to ten colours. Any two that touch differ clearly in how light they are, not only in colour.
- the hair, and a beard if there is one, as five to fifteen large clumps: where each begins, where it ends, which way it falls.
- the face: the shape and colour of the eyes, brows and mouth, and anything special.
Pick what I left open so that it fits, and tell me what you picked. Ask me only if I have described nobody.`,
    see: 'A short list that you can picture. Change now what you do not like: it is the cheapest moment.',
    fix: 'Change this in character.md, and keep the rest: …',
  },
  {
    title: 'Sculpt it in full detail',
    prompt: `Sculpt the character of character.md in full detail. Copy starter.mjs of the tools to sculpt.mjs and rework it until nothing of the plain starter is left to see. Nothing here is ever sent, so detail costs nothing: 2 to 4 million triangles is right. What you sculpt now decides how good everything after it looks.

Go in this order, and do not go on until each is right:
1. Proportions and joints: the body, head and limbs as large as character.md says.
2. The head and hair. Hair and beards are five to fifteen large locks that follow the skull and end in points, and no scalp shows from any side. Many thin ones are torn when they are cut down.
3. Each layer of clothing as its own part, 10 mm or more over the one below it, with real openings, collars, cuffs and hems. What \`--help joints\` says of long clothes and armpits decides how they move: mind it now.
4. What they carry or wear on top.
5. Folds where cloth bends or hangs, pockets, flaps, soles. Seams, laces, small buttons and whatever else stands out less than 6 mm are painted in step 4.

After every change run the step sculpt, with --part for only what you changed, open pictures/sculpt.png and look at every view. Write down the three worst things you see, compared with character.md, and mend those next. Do at least eight rounds. Look close too, with the step look: --of sculpt --view face,hair,hand,feet.

Leave the eyes and the mouth out, lips too: they are painted in step 4. Thick brows may be sculpted as hair, thin ones are painted. Do not cut anything down yet. When you would show it to somebody as finished, run the step sculpt once more without --part, show me pictures/sculpt.png and tell me what you are least happy with.`,
    see: 'A smooth clay figure in flat colours that you recognise from every side. It has no eyes yet. Stay on this step until you like it: nothing later makes up for a poor sculpt.',
    fix: 'Look at pictures/sculpt.png again. This is not right yet: … Mend that, look from every side, and do three more rounds on what is worst.',
  },
  {
    title: 'Cut it down',
    prompt: `Bring the sculpt down to the ${count(TRIANGLES)} triangles that an avatar may have. Run the step cut and open pictures/cut.png. It has the sculpt, what is left of it, and its triangles beside each other.

Compare them pair by pair. The outline should be the same, from every side. Folds, seams and buttons that are gone are fine: they come back as paint in the next step. Not fine are holes, fingers or locks of hair that melted together, one layer that shows through another as a dark splinter, a lumpy face.

Mend those in sculpt.mjs, never in the mesh: give a part a higher keep if it lost too much, such as 2 for hair, and a lower one if it has triangles to spare, for all parts share them; make thin things thicker; put more room between two layers; make few large pieces of many small ones; leave out what nobody sees, and what is easier to paint. Then run sculpt and cut again. Do this until you find nothing more, and show me pictures/cut.png.`,
    see: 'The same figure with slightly angular edges. Flat areas without detail are fine.',
    fix: 'In pictures/cut.png this got lost: … Give it more triangles or a simpler shape in sculpt.mjs, then cut it again.',
  },
  {
    title: 'Paint it',
    prompt: `Paint it. The paint is a list of strokes that takes a few hundred bytes, and everybody's own device paints it.

Run the step creases first. It finds the folds that were lost, writes them as strokes to creases.json, and shows each with its number in pictures/creases.png. Take out what does not follow a fold of the sculpt, such as hooks and loops on a plain coat. Then copy starter-paint.json of the tools to paint.json, read \`--help paint\`, and work through the character from head to foot. All places are the same millimetres as in sculpt.mjs, so take them from there and do not guess.
1. The eyes first, for they are what people look at. The ones that are there are a set: move, widen, tilt and recolour it until they are this character's, then brows, mouth and cheeks. What is soft, cheeks and shadows, comes before the eyes in the list.
2. Large areas of a second colour: stripes, panels, soles, linings, hair that changes colour towards its ends.
3. Edges: a darker line under a collar, a flap, a hem, a belt. This is what makes clothes look made and not printed.
4. Small things last: buttons, stitches, buckles, laces, a badge.
5. One soft lighter band across the hair, or darker ends if it is white, and soft darker colour under the chin and hat.

Run the step paint after every few strokes, and compare pictures/paint.png with the sculpt and with character.md. Look close with the step look: --of paint --view face,chest,hair,feet. Take out strokes of creases.json that look like dirt. Do at least six rounds, and write down the worst thing each time. There are at most ${LIMITS.paint} strokes, those of creases.json too.

Then show me pictures/paint.png.`,
    see: 'The finished character, with a face that looks back at you. It is in the preview here too, and you can wear it.',
    fix: 'In pictures/paint.png this is not right: … Mend it in paint.json, and look close at it before you show me.',
  },
  {
    title: 'Let it move',
    prompt: `See it move. Run the step move and open pictures/move.png: standing, walking, running, waving, dancing and sitting. Look for cloth that tears or goes through a leg, a hat or hair that stays behind, elbows and knees that bend in the wrong place, and hands that are twisted. Look close at what you doubt: --pose sit --view front,back or --pose wave --view hand,chest.

Mend them in sculpt.mjs. Joints belong in the middle of the limb where it bends, and with says what each part moves with. If a hand sinks into a coat, make the coat narrower there. If a web of cloth goes up with an arm, raise the armpit. If cloth crumples at the hip, make it smooth there and paint what was on it. Move the paint along with what you moved. Then run sculpt, cut and paint again, and move once more.

Last give me pictures/paint.png, pictures/move.png, how many bytes avatar.sculpt has, and one honest sentence on what is still its weakest point.`,
    see: 'The same character in ten poses, without a tear.',
    fix: 'When it does this, that breaks: … Mend the joints or what the part moves with, and show me pictures/move.png again.',
  },
];

/** Where the tools are, and how one runs a step of them. */
const tools = `The tools are in tools/avatar of Lobby's repository. If you do not have it yet, fetch it once, to somewhere outside of my Lobby folder:

    git clone --depth 1 --branch stable https://github.com/saori-eth/lobby.git lobby && cd lobby/apps/web && pnpm install

Run their steps in the avatar's folder: \`node <lobby>/tools/avatar/avatar.mjs sculpt\`, and in the same way cut, creases, paint, move and look. Without a step it says what each does and takes, \`--help sculpt\`, \`--help joints\` and \`--help paint\` say what the files are written with. All that we make is in that folder. The step paint writes avatar.sculpt, which is what Lobby takes.`;

/** What somebody copies for a step. `folder` is what the Lobby folder is called that they chose, and `who` how they described themselves. */
export function stepPrompt(step: number, folder?: string, who = ''): string {
  const { title, prompt } = avatarSteps[step], where = `in the folder "avatar" of ${folder ? `my Lobby folder ${JSON.stringify(folder)}` : 'a new folder "user"'}`;
  return `We are making my Lobby avatar together in ${avatarSteps.length} steps, ${where}. This is step ${step + 1}: ${title[0].toLowerCase()}${title.slice(1)}. Do this step alone, and then show me what there is.

${step === 0 ? `My character: ${who.trim() || '(nothing yet: ask me who it is)'}\n\n` : ''}${tools}

${prompt}`;
}

export const sculptGuide = `A sculpted avatar is made in five steps: it is sculpted in full detail, millions of triangles that are never sent, then cut down to ${count(TRIANGLES)}, and
painted with strokes that everybody's own device paints. What others get is avatar.sculpt, some fifteen thousand bytes and at most ${count(SCULPT_BYTES)}.

The person may hand you one step at a time. Then do that one alone. If they only ask for an avatar, go through all of them, and after each show them the picture and what you are least happy with.

${tools}

${avatarSteps.map(({ title, prompt, see }, i) => `### ${i + 1}. ${title}\n\n${prompt}\n\n**You have:** ${see[0].toLowerCase()}${see.slice(1)}`).join('\n\n')}`;
