// What somebody's coding agent is told of mounts: the guide in the folder mount (../tab/UserFolder), and what the tablet has them paste.
import { AXES, DRIVERS } from './MountDesign';
import { MESH_TRIANGLES } from './MountBuild';
import { JOINTS } from './AvatarSkeleton';
import { LIMITS, MADE, RECIPE_BYTES, REPEATS } from './MountRecipe';
import { LETTERS } from '../paint/Strokes';
import { FASTEST, HIGHEST, LOWEST } from '../world/Riding';

/** The files of a mount are no longer than this, in bytes. */
export const MOUNT_FILE_LIMIT = 64 * 1024;

/** What the guide shows. It is one that works. */
export const mountExample = `{
 "wheels": {"front":["body",0,200,-620,200,90],"right":["body",190,200,520,200,90],"left":["body",-190,200,520,200,90]},
 "parts": [
  {"name":"tub","color":"#2f6f8f","section":[[0,100],[70,96],[100,40],[80,-60],[45,-100],[0,-100]],
   "loft":[[0,520,-900,120,90],[0,505,-760,330,230],[0,480,-400,430,330],[0,470,0,440,320],[0,500,420,420,350],[0,560,760,330,260],[0,600,860,200,120]]},
  {"name":"seat","color":"#3a2c26","finish":"leather","loft":[[0,655,-120,240,80],[0,665,200,320,100],[0,740,420,300,170],[0,900,500,240,90]]},
  {"name":"arch","color":"#2f6f8f","mirror":true,"open":true,"section":[[-100,-100],[-60,60],[0,100],[60,60],[100,-100]],
   "tube":[[190,230,270,120,40],[190,400,350,130,46],[190,455,520,130,46],[190,400,690,130,46],[190,250,760,120,40]]},
  {"name":"bar","color":"#d3d8e1","finish":"chrome","mirror":true,"tube":[[0,600,-560,40],[60,860,-420,34],[300,930,-300,30]]},
  {"name":"step","color":"#17191f","finish":"rubber","mirror":true,"box":[260,320,-150,160,24,340]},
  {"name":"lamp","color":"#d3d8e1","finish":"chrome","at":[0,640,-700],"axis":[0,0,-1],"turned":[[0,0],[60,20],[80,90],[70,104],[0,104]]},
  {"name":"tyre","color":"#17191f","finish":"rubber","joint":"front","mirror":true,"repeat":6,"at":[0,200,-620],"axis":[1,0,0],"turned":[[200,0],[188,34],[150,44],[0,40]]},
  {"name":"tyre","color":"#17191f","finish":"rubber","joint":"right","repeat":6,"at":[190,200,520],"axis":[1,0,0],"turned":[[200,0],[188,34],[150,44],[0,40]]},
  {"name":"tyre","color":"#17191f","finish":"rubber","joint":"left","repeat":6,"at":[-190,200,520],"axis":[-1,0,0],"turned":[[200,0],[188,34],[150,44],[0,40]]}
 ],
 "paint": [
  {"on":"tub","line":[[-880,520],[-400,560],[100,560],[840,610]],"width":40,"smooth":true,"color":"#f0e6d0"},
  {"on":"tub","line":[[-820,420],[-300,390],[300,390],[800,480]],"width":4,"smooth":true,"color":"#0c1418","raise":-4},
  {"on":"tub","from":"top","area":[[-90,-660],[90,-660],[120,-340],[-120,-340]],"color":"#17191f","finish":"rubber","raise":4},
  {"on":"tub","from":"back","disc":[0,580,46],"color":"#ff3020","finish":"glow"},
  {"on":"seat","from":"top","ribs":[46,40,90],"raise":6,"soft":8,"between":[640,900]},
  {"on":"seat","from":"around","line":[[0,4],[0,96]],"marks":[10,4],"every":16,"color":"#e0b070","raise":2},
  {"on":"lamp","from":"front","disc":[0,640,62],"color":"#fff0c8","finish":"glow"},
  {"on":"tyre","from":"around","line":[[0,9],[100,9]],"width":44,"ribs":[35,10,50],"color":"#0c0d10","raise":-5},
  {"on":"tyre","from":"around","line":[[0,72],[100,72]],"width":128,"color":"#d3d8e1","finish":"metal"},
  {"on":"tyre","from":"around","line":[[0,64],[100,64]],"marks":[60,34],"times":1,"round":true,"color":"#0c0d10","raise":-6}
 ],
 "lamps": [["body",0,640,-810,"#fff0c8",140]],
 "moves": [["body","roll","turn",12],["body","pitch","push",5]],
 "rider": {"seat":[0,690,180],"hands":["body",290,945,-290],"feet":["body",270,412,-170]}
}`;

/** What the guide shows of a ride. It is one that works. */
export const rideExample = `function ride(me, keys, dt) {
  if (keys.up && me.grounded) me.velocity.y = 6; // a hop, 0.9 m high
  me.pitch = damp(me.pitch, me.grounded ? 0 : 0.2, 6, dt); // its front comes up in the air
  if (!me.grounded) return;
  steer(rad(110) * smooth(me.speed, 0, 4) * Math.min(1, 12 / me.speed));
  drive({ speed: 14, boost: 21, push: 11, coast: 3, brake: 18 });
  grip(keys.down ? 1.5 : 6); // C has it slide
}
// To fly: me.fly = true; me.velocity.y = damp(me.velocity.y, (keys.up - keys.down) * 6, 4, dt);`;

/** The way to a good one, in stages. Its commands are in tools/mount. */
export const mountStages = `## How to make a good one

Written straight into mount.json a mount comes out as a toy. So make it twice: as a sculpt with all of its detail, then as the few shapes and strokes that show the same.
Begin no stage before you have what the one before it ends with.

The commands are in a clone of Lobby and need Node 26 and pnpm. --help tells all they can do:

    git clone --depth 1 --branch stable https://github.com/saori-eth/lobby.git lobby && cd lobby
    pnpm install --frozen-lockfile --filter 'mv-web...'
    pnpm --dir apps/web exec playwright-core install chromium

Give them full paths. Pictures go to "pictures" beside the file.

### 1. Settle what it is

Write down its real length, height and width, its wheels and where they stand, and how its rider sits. Then the five to eight things by which anybody knows it, as shapes:
"a mast higher than the roof, with two chains in it", not "it can lift". Make what is much longer than 3 metres smaller, all of it by as much, but leave the rider room.
Wings may span 4.

### 2. Sculpt it

Build it in code the way it is really built, with everything on it: walls with a thickness, gaps between panels, bolts, hoses, vents, stitches, tread. It is never sent:
100,000 triangles or more. Call each part by a name, and what is on it after it: "mast", "mast/bolts".

    node tools/mount/look.mjs sculpt.mjs  from eight sides, with the size of every part
    node tools/mount/look.mjs sculpt.mjs --from 1.2,1,-1 --to 0,0.7,-0.3  close by, in metres: shows the most
    node tools/mount/look.mjs sculpt.mjs --rider  with somebody on it, by its: export const rider = {"seat": ...}

Write down what is wrong, mend it and look again, three times at the least. Is all on your list there, as large as it should be? Is every part held by something? Does the
rider reach what they hold? Is anything still a bare box?

**You have:** pictures that pass for the real thing. If they are poor stay here, for nothing later makes up for it. Show them to the person.

### 3. Reduce it to shapes

Each large part of the sculpt becomes one shape that has its outline:

    node tools/mount/reduce.mjs sculpt.mjs  an entry for every part, its bytes and how far it is off. With a part's name after it: that as each shape
    node tools/mount/look.mjs mount.json --list  what each part and stroke costs, how much is seen, and how far it is "off" for want of triangles: smaller notches are gone

An open cockpit comes out closed, and the wing of an aeroplane is better as two sections along its span. Then, by hand:

- Spend sections where the outline bends: 2 for a straight pipe, 4 to 6 for a limb, 7 to 12 for the main body.
- Make one part of what touches, has one colour and moves together. A row of fins, bolts or links is one shape with paint on it, unless one sees through between them.
- Leave out what is inside, below, turned to another part, or smaller than 20 mm, unless it stands against the sky.
- With more than about 50 parts the round ones turn into boxes: join or leave out what is hardly seen.
- Let parts run into each other, for ends that only meet gape. Keep the gaps of the real thing, with something dark behind them.
- Leave nothing on your list out, and half of all bytes for paint.

**You have:** a mount.json without paint, all on your list in it, less than 10 mm off on average (--check in stage 5).

### 4. Turn the rest into paint

Go through all that the sculpt has and the shapes have not, one by one.

| In the sculpt | As a stroke |
| --- | --- |
| Seam, gap, edge of a door | "line", or the border of an "area", 4 to 6 wide, nearly black, "raise" -5 |
| Panel, cover, pad | "area" of another finish, "raise" 3 to 6, with a dark border under it |
| Hole, opening, dish of a wheel | dark "disc" or "area", "raise" -10 to -30, and a lighter rim |
| Bolts, rivets, stitches, links | "marks", 14 or more for a bolt, clearly lighter or darker than their ground |
| Fins, vents, grilles, slats, tread | a dark and sunk "area", then the same with lighter "ribs" that come out again, 30 or more apart and half as wide |
| Hoses, cables | a dark "soft" line, then a narrower one over it, "smooth", "raise" 5 |
| Heat, dirt, wear | "soft", with "fade" or "patchy" |
| Scales | dark "ribs" "around" it, [38,19,45] and again at -45, "soft" 9, "raise" -10, "strength" 50 |
| Lamps, displays | dark, then a bright ring, then smaller and "glow": it looks round, however few corners its shape has |

- A pixel of its textures is about 5 mm close by and 10 further off. Nothing under 4 wide is seen, marks and ribs closer than 20 run together, and a line that slants or
  bends breaks up into dots under 12 wide, unless it goes along the part, "around". What is to be known from across the street is 20 wide or more.
- Letters are 90 high or more, and 130 on what slants. 40 will do on a small flat plate of their own.
- Give each large part a seam, a second colour or finish, and something small and sharp: a row of bolts, a label, a grille.
- Three or four colours in all, and unlike finishes beside each other: metal by rubber, gloss by satin.
- A wheel is one turned tyre with all else painted on it: a dark disc, a ring for the rim, "marks" on a ring as spokes, a hub, bolts. From the "side", or "around" and with
  "repeat" for all wheels at once and sharper.
- Where a surface leans away from the side that a stroke comes from it is drawn out long: take another side or "around".

**You have:** for each detail of the sculpt a stroke, or a reason why not.

**If it lives:**

- Legs, a neck and a tail are lofts that end well inside the body.
- The skin of a wing is one "open", "straight" loft between every two fingers, four places across with a little sag, and the fingers are tubes over its seams.
- It beats by two joints, both on the body: one at the shoulder, "roll" by "time" 21, and one 0.44 W in from the wrist and 0.66 H below it, "roll" 32 and "lift" 0.12 W, if
  the wrist is W out from the shoulder and H above it. The left wing has parts and joints of its own, with "roll" -21 and -32 and the same "lift": what is only "mirror"
  moves as the right does.
- An eye is a shallow "turned" dome, [[38,0],[32,14],[18,24],[0,27]], in the colour of the skin, with a smaller "glow" area that leaves the lids, and a dark slit.

### 5. Compare and mend

    node tools/mount/look.mjs mount.json --sculpt sculpt.mjs  pairs of pictures, and the two outlines over each other. Closer: --views nose,seat,wheel,tail
    node tools/mount/look.mjs mount.json --sculpt sculpt.mjs --check  only words: "48 mm too little at the back, near z 1101"
    node tools/mount/look.mjs mount.json --rider --turn 1 --push 1  with somebody on it, in a turn. Also --brake, --speed, --slide

**The pairs decide, not the numbers**, which do not tell of paint, joints and depth. Three rounds at the least, and each time what differs most: the outline, then how deep
its surfaces lie, then paint. Go over each pair, the close ones too, and say what the one has and the other has not. See that the rider sits on the seat, reaches what they
hold and sticks in nothing.

**It is done** when somebody who sees the recipe alone would name all on your list, no pair differs in anything larger than a hand, and the check says OK and names no hole, and
nothing that is not seen or does nothing. Show the person the pairs.`;

const mountFiles = `A mount is what the player rides on the street. F gets them on and off. It is two files:

- mount.json is how it looks: data that everybody nearby gets.
- ride.js is how it goes: code that runs on the rider's own page alone.`;

const mountFormat = `## mount.json

Shapes and paint, from which everybody's page builds the mesh and the textures. A small cart:

${mountExample}

### Places

All places are **millimetres from the ground under the rider**: +X is right, +Y up and **-Z ahead**. Whole numbers, from -2500 to 2500.

- "joints": {name: [x,y,z]}, up to ${LIMITS.joints}. What turns or rises about a place of its own. "body" is always there and carries the others.
- "wheels": {name: [joint, x,y,z, radius,width]}, up to ${LIMITS.wheels}, each a joint too, which turns as the mount goes and is sprung. It has no looks of its own, so give
  it parts. With two in all it leans on a stand while nobody goes.
- "moves": [[joint, axis, driver, amount]], up to ${LIMITS.moves}. It turns by so many degrees, or rises by so many millimetres with "lift". Axes: ${AXES.join(', ')}.
  Drivers: ${DRIVERS.join(', ')}. "time" goes to and fro in 2.5 seconds, all joints together, "distance" goes on with every metre, and "engine" by itself, ten times a
  second in the air: what turns by a motor turns by 150 or so. The others go to 1: see ride.js.
- "lamps": [[joint, x,y,z, "#rrggbb", size]], up to ${LIMITS.lamps}. **Only the first three shine**: paint the others with "glow".
- "wear" and "dust", 0 to 100: worn edges (30), and dirt low down and in what is deep (20).

### The rider

"rider" is where they sit and what the right hand and foot are on. The left ones mirror that about the middle of the mount. Copy a pose, and move all its places by as much:

    astride: {"seat":[0,800,200],"hands":["body",300,1000,-330],"feet":["body",170,370,150]}
    seated, leaning back: {"seat":[0,300,200],"hands":["body",270,645,-100],"feet":["body",90,285,-550],
      "joints":{"hips":[14,0,0],"spine":[10,0,0],"chest":[4,0,0],"neck":[-10,0,0],"head":[-14,0,0]}}
    seated upright: "feet" 420 below the seat and 530 ahead, "joints":{"spine":[0,0,0],"chest":[0,0,0]}
    standing sideways, on what is 650 below the seat: {"seat":[-140,780,0],"joints":{"hips":[0,-90,0],"spine":[4,0,0],"chest":[4,18,0],
      "leftUpperArm":[0,0,38],"rightUpperArm":[0,0,-24],"leftUpperLeg":[48,0,-20],"rightUpperLeg":[48,0,20],"leftLowerLeg":[-74,0,0],
      "rightLowerLeg":[-74,0,0],"leftFoot":[24,12,20],"rightFoot":[24,-12,-20]}}

- "joints" are degrees, of ${JOINTS.filter((name) => !/^(left|right)/.test(name)).join(', ')}, and left or right
  ${JOINTS.flatMap((name) => /^left(.*)/.exec(name)?.[1] ?? []).join(', ')}. **To name one drops the bend it has astride**: spine -16, chest -11, upper legs 63 and 17 out,
  lower legs -80. At [0,0,0] a leg hangs down and an arm is straight out. Above 0 x leans the body back and lifts a leg ahead, but a knee bends below 0; y turns to the
  left; z leans to the left, lifts the right arm, lowers the left and takes a leg to the right.
- They are 1000 from the seat to the top of the head, with hair to 290 behind it (400 leaning back). Elbows are 600 apart, a coat hangs to 300 below the seat. The place of
  a foot is its ankle: a boot goes 80 down, 190 ahead and 80 back from there, and is 150 wide.

### Parts

"parts": up to ${LIMITS.parts}. Each has one shape and a "color". It may have a "name", by which it is painted (several of one name as one), a "joint" (or wheel) it goes
with, "mirror": true to be there on the left as well, and a "finish": ${MADE.join(', ')}. "chrome", "metal" and "glass" mirror the street: light greys for the first two,
dark colours for glass, which is not seen through. "glow" shines by itself.

- **"loft"**: [[x,y,z, width,height], ...], 2 to ${LIMITS.stations} sections. What changes its size along one axis: hulls, tanks, hoods, seats, limbs. Each entry is the
  middle of a section, square to the axis along which the entries stretch furthest. Along Z width is across and height is up; along X width is along Z; along Y height is
  along Z, with its top ahead. It bends smoothly through its entries, and with "straight": true not.
- **"tube"**: [[x,y,z, width,height], ...], the same for what bends, with sections that turn with it: pipes, frames, bars. Leave height out if it is as wide.
- Both take a "section": "round", "soft" (a box with very round corners, which a loft has by itself), "square", or an outline [[x,y], ...] of 3 to ${LIMITS.stations} places
  in hundredths of half its width and height, from -100 to 100. If all its x are 0 or more it is the right half, from the top down, and the left is made of it. "open": true
  leaves its ends open, to look into a pipe, and with an outline also what is between its last place and its first: a sheet, such as a fender. "cap": "round" has its ends
  round.
- **"turned"**: [[out,along], ...], 2 to ${LIMITS.places} places of a profile that is turned about an axis: wheels, lamps, bottles, nozzles, domes. "at" [x,y,z] is where it
  begins, "axis" [x,y,z] which way "along" goes. It is closed if it begins and ends at out 0. "repeat" (${REPEATS.slice(1, -1).join(', ')} or ${REPEATS.at(-1)}) has what is
  painted on it come so often around, and as much sharper: then "times": 1 is one in each.
- **"plate"**: [[a,b], ...], 3 to ${LIMITS.places} places of an outline with a thickness: panels, brackets, blades, fins. "from" says what it is drawn on: "side" is [z,y],
  "top" [x,z] and "front" [x,y]. "between" [low,high] is how far it goes the third way, and "bevel" how many millimetres its edges are cut off.
- **"box"** and **"ball"**: [x,y,z, width,height,depth], by its middle.

Corners of more than 40 degrees are edges, rounded and shaded for you, and all others smooth.

### Paint

"paint": up to ${LIMITS.paint} strokes, the last on top. "on" is a name or a list of names, and without it goes on everything.

**"from"** says what it is drawn on, and what its two numbers are:
- "side" (both sides), "right", "left": [z,y]. "top", "bottom": [x,z]. "front", "back": [x,y]. It is thrown on from there in millimetres, through all it is "on". "between"
  [low,high] keeps it to what is that far along the third way: x, y or z, and from "side" the distance from the middle.
- "around": [percent around, percent along] on the part itself. Along goes by length from its first entry to its last, without flat ends. Around, 0 is its top, 25 its
  right, 50 its bottom, 75 its left; of what stands up 0 is its front, and of what goes across, such as a wheel, 25 its back. On an open sheet it goes from 0 at its left
  edge to 100 at its right. With an outline of both halves it goes by length from its first place, the way that you wrote it.

**Where**, one of these, or none to cover all that it is "on":
- "line": [[a,b], ...], 2 to ${LIMITS.places} places, with a "width". "smooth": true bends it through them, and "round": true gives it round ends.
- "area": [[a,b], ...], 3 to ${LIMITS.places} places, filled, or with a "width" only its border. "smooth" too.
- "disc": [a,b, radius], filled. "ring": [a,b, radius] with a "width".
- "text": ["AB-12", a,b, height, degrees], up to ${LIMITS.letters} of 0-9, A-Z and ${LETTERS.replace(/[0-9A-Z ]/g, '')} from its lower left corner as it is read: from the
  right that is its greater z, from the front its greater x.

**What**, at least one of the first three:
- "color", "finish" (any of a part's).
- "raise": millimetres that it stands out, or below 0 is sunk in, from -100 to 100. It is light and shade, not shape. Raises add up. Shade and dirt beside them come by
  themselves.
- "soft": how many millimetres wide its edge is. "strength": 0 to 100. "patchy": 0 to 100, how much of it is missing here and there.
- "fade": ["#rrggbb", degrees] goes over into another colour, and ["none", degrees] into nothing: 0 along the first number or the line, 90 along the second.
- "marks": [long,wide] has only marks along a line, a ring or the border of an area, "every" so many millimetres, or so many "times". "round": true makes them dots.
- "ribs": [apart,wide,degrees] has only bars of it: at 0 degrees beside each other along the first number, at 90 one above the other along the second. On a line or a ring 0
  is across it.
- "mirror": true for the same on the other side of what is painted from top, bottom, front, back or around.

### What it may cost

At most ${RECIPE_BYTES} packed bytes, about 45 parts with 100 strokes: a box or a line is 12 to 20, bolts around a panel 25 to 30, a hull 60 to 120. At most
${MESH_TRIANGLES} triangles, which are shared out for you, as the textures are: what is large and round gets most, what is hidden none.

## ride.js

${rideExample}

ride runs 50 times a second, and mount(me), if any, as they get on. What is kept outside the two stays. Metres, seconds, m/s and **radians**, which rad(degrees) makes.

- Yours to change: me.velocity x y z (y is up); me.heading, which grows to the left; me.pitch, its front up (seen from ${LOWEST} to ${HIGHEST}); me.look.yaw and
  me.look.pitch (above 0 up), the camera; me.ahead and me.side, its speed along its front and to its right; me.fly, true for no gravity, which is 20 m/s² else.
- To read: me.position, me.speed (along the ground), me.grounded (**never true while me.fly**), me.over (metres down to the street or a roof, at most 12), me.time,
  me.front, and me.wall, the way out of a wall it just hit, or null. The last two are x y z, 1 long.
- Keys: keys.x (D 1, A -1), keys.y (W 1, S -1), keys.boost (Shift, 0 to 1), and between from a thumb. keys.up (Space), keys.down (C), keys.held('KeyE'),
  keys.pressed('KeyE'). **Many steer by the look alone**, and keys.x stays 0: wrap(me.look.yaw - me.heading) is how far to the left of its front they look.
- steer(most) turns it by keys.x and after the look, at most so much a second: rad(60) is heavy, rad(130) nimble.
- drive({ speed, boost, push, coast, brake, back, gas }) moves it along its front. speed is what W gets to, **boost the speed that Shift gets to** and back that of S. push,
  coast (let go of) and brake are m/s²: 4 is heavy, 12 lively, 20 hard. gas is keys.y if you leave it out. While me.fly its front is raised by me.pitch: to stay level set
  that to 0 before drive and grip, and back after.
- grip(hold) has its speed to the side fade: 1.5 slides as on ice, 7 holds like a tyre. drift(angle, side) turns its front rad(30) to rad(50) off the way it goes, to the
  right, or with a side of -1 to the left.
- damp(from, to, rate, dt) goes there softly, with a rate of 3 in a second and of 10 at once. Also lerp(from, to, part), clamp(value, low, high), smooth(value, low, high)
  from 0 to 1.
- Of the "moves" in mount.json "push" and "brake" are 1 at 15 m/s², "speed" at ${FASTEST} m/s and "turn" at 90 degrees a second at 13 m/s. "turn" is above 0 to the left and
  "slide" to the right. Above 0 "pitch" has the front up, "yaw" turns left and "roll" leans left: ["body","roll","turn",20] leans into its turns.

    node tools/mount/ride.mjs ride.js  holds keys in turn and prints how it goes, what the page cuts off, and the line of what is wrong

Nothing goes faster than ${FASTEST} m/s. Blocks are solid to a mount. There is no network, storage or page in there. A ride that throws or hangs is stopped and says why.
`;

/** How the folder answers what is saved in it. */
const mountFolder = `Both are in the folder mount of the person's Lobby folder, and begin as those of the aircraft, which flies, or the motorbike they rode: replace them. Keep
the sculpt there too. Keep Lobby open: each save of the two is ridden at once, and mount-status.txt answers it with a fresh time. REJECTED says which file is wrong and why, also if ride.js
fails as they ride; of mount.json the last good one stays in use. On OK look at mount-front.png, mount-side.png and mount-back.png.`;

/** All that a coding agent has to know of mounts: for one that works in the person's folder, and for one whose files they import. */
export const mountGuide = `# Make a Lobby mount\n\n${mountFiles}\n\n${mountFolder}\n\n${mountStages}\n\n${mountFormat}`;
export const mountGuideAlone = `# Make a Lobby mount\n\n${mountFiles}\n\n${mountStages}\n\n${mountFormat}`;
