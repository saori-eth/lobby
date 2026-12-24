# Sculpt

sculpt.mjs exports `joints` and one function, which is handed what is below and calls `part` for each thing there is. Lengths are millimetres: +X is the
character's right, +Y up from the ground, and they look towards -Z.

part(name, '#rrggbb', finish, { with, fine, keep }, ...solids or locks)
    name    small letters: 'coat', 'left-boot'. One part for each thing with one colour and one material, and at most 40 of them
    finish  cloth, skin, leather, satin (silk, oilskin, plastic), rubber, paint, metal, chrome, glass, carbon, or glow for what gives light
    with    what it moves with, one or several of 'head' (hair, hats, glasses), 'body' (a vest, a belt), 'arms' (gloves), 'legs' (trousers, boots).
            A shirt is ['body','arms'], a long coat ['body','arms','legs'], a head with its neck ['head','body']
    fine    how small a detail can be: 1.6 millimetres if you say nothing. 1.2 for a face, 2.5 for what is large and smooth. Half of it makes four times the
            triangles and takes eight times as long. That is how you steer how many there are
    keep    how much of its shape it keeps when it is cut down: 1, or 2 for skin, if you say nothing. All parts share the 5,000 triangles, so what one is given
            the others lose. 1.5 to 2.5 for hair, a hat and what else is looked at or seen against the sky, 0.6 for what is large and smooth

SOLIDS. They are rounded and melt into each other:
ball([x,y,z], r) or ball([x,y,z], [rx,ry,rz])
limb([x,y,z], [x,y,z], r0, r1, { flat, way })      thick as r0 and then r1. flat 0.5 is half as thick along way
box([x,y,z], [width,height,depth], { round })
hoop([x,y,z], out, thick, high)                    a ring that lies flat: a collar, a brim, a belt
own((x,y,z) => mm, [low corner], [high corner])    how far away your own surface is, below 0 inside
join(soft, ...solids)      one solid. They melt together over so many millimetres: 0 not at all, 20 for limbs, 50 for a body
cut(soft, a, ...others)    a without the others
keep(soft, a, ...others)   what is in all of them. With above(y), below(y), ahead(z), behind(z), right(x), left(x) it cuts something off. It cuts off all of what you
                           hand it: open a sleeve at the wrist before you join it to the body, or the hem of the body goes through the arms too
grow(a, mm, ...functions)  its surface moved out, or in below 0. Clothes are the body grown by 6 to 25, each layer 10 or more above the one below
shell(a, thick)            only a skin of it: an open collar, a wide sleeve, a skirt. Then keep() what you want of it
mirror(a, soft)            it and its twin on the other side of the middle
turn(a, [x,y,z] degrees, about)      move(a, [x,y,z])

FUNCTIONS FOR grow, which say how much further out it is where:
wrinkles(from, to, [[along, wide, high, middle, reach, lean], ...])
                           wrinkles that go around a limb or a body and follow it, from one joint to another: how far along it, 6 to 14 wide, 4 to 11 high, or below 0 for
                           a crease. middle is where it is the highest in degrees, 0 ahead, 90 on the outside, 180 behind; reach how far it goes to each side of that
                           (180 is all the way around), and lean how much further along its one end lies than the other. For elbows, knees, cuffs and waists
folds([[from, to, wide, high], ...])               the same as straight lines through space: for cloth that is pulled from a shoulder, a button or a belt
patch(from, [x,y], [width,height], high, { round, lean })      a pocket or a badge, seen from 'front', 'back', 'side' ([z,y]) or 'top' ([x,z])
panel(from, [[x,y], ...], high)                    the same with an outline of its own: a lapel, a collar, a flap, a yoke
line(from, [[x,y], ...], wide, high)               a seam (high -2), a welt or a strap
band(low, high, out)                               all the way around between two heights: a hem, a cuff, a belt
(x, y, z) => mm                                    anything else. step(a, b, n) goes softly from 0 to 1 while n goes from a to b
    All but band are on both sides of the middle at once: draw the right one. { even: false } as the last thing they are handed leaves the other out. What meets
    in the middle reaches past it, to x -5, or there is a gap. { soft } is over how many millimetres the edge of a patch, a panel or a line goes down: 2

What stands out less than 6 millimetres is gone when the sculpt has been cut down. Paint it instead: seams, belt holes, the bars of a lantern, lips. What is
small and round, such as buttons, buckles and beads, costs much for what one sees of it. Paint it, or make it plain: a ball or a box, and no smaller than 20.
Where one part ends on another, such as a hairline, a hem or a cuff, it ends in a real edge some 8 above the other: what runs out flat into it is ragged once it is cut down.
Hair, beards and fur are few large locks. Many thin ones that lie over each other take the triangles of a whole coat, and look torn.

onto(solid, from, [x,y], out)                      where the surface of a solid is, as seen from 'front', 'back', 'right', 'left' or 'top': [x,y,z] for a button that
                                                   lies on it, or out so many millimetres above
lock([[x,y,z, wide, thick], ...], [x,y,z])         flat and pointed, along a line: hair, feathers, ribbons, leaves. The second place is what its flat side turns
                                                   away from: the middle of the head. wide is HALF its width, to each side of the line. End it with 1, 1 for a point
twin(a lock)                                       the same on the other side of the middle

A cape, a scarf's end or a lantern moves with what it hangs from, and does not swing. The face does not move yet: no blinking, no talking.

They stand with their arms halfway out, as in starter.mjs, and with their feet on y 0. Heads of cartoon characters are large: 230 to 280 high on somebody 1700 tall.
From 1100 to 2100 tall with everything on their head, at most 1200 to each side with the arms as they are, and 600 ahead and behind. In the world everybody is as large as the
bones they share, so somebody short with short legs is drawn larger. The arms hang down close to the sides there, about 60 away from the hips, and swing 400 ahead and behind
while running. Sitting, the thighs come up to the belt. So keep what hangs at the hip in front, or behind the arm.

Long clothes: hands hang beside the thighs, so from the hip down to 200 below it a coat or a skirt is no wider to each side than the shoulder joint is, or they are in the
cloth. It follows the legs from a little above the hip to a little below it: no folds, pockets or hems stand out there, or they crumple when somebody sits. Paint them. The
armpit of a sleeve is no more than 130 below the shoulder joint, and sleeve and body melt together over 20 at the most. Lower or softer, and a web of cloth goes up with the arm.

# Joints

export const joints = { neck, head, shoulder, elbow, wrist, hip, knee, ankle }, each [x,y,z] on the character's right.
neck      the bottom of the neck                    head     where the head nods, just below the ears
shoulder, elbow, wrist, hip, knee, ankle            in the middle of the limb, where it bends
The mesh bends there, so sculpt the elbow of a sleeve where the elbow is. Change them with the body: somebody short has a lower hip and a shorter arm.

# Paint

paint.json is a list of strokes. Each covers what lies under it, so begin with what is large. Lengths are millimetres, in quarters of one at the finest, and places
are the same as in the sculpt. What creases.json has comes before all of them. At most 160 together, those of creases.json too. A place in creases.json has the
number that pictures/creases.png shows, and look --of creases takes that picture once more.

{"on":"coat", "from":"front", "line":[[-60,1300],[-50,1100],[-55,900]], "width":6, "color":"#2a1c14", "smooth":true, "mirror":true}

on        a part or a list of them, by name. The sleeves of 'shirt' are 'shirt-arms', if shirt moves with body and arms
from      front or back [x,y], side, right or left [z,y], top or bottom [x,z]: it is painted as you see it from there, on what faces that way.
          around: [percent, y] with [[0,y],[100,y]] for a stripe all the way around a leg or a body. On arms y is how far it is from the shoulder along the arm
and one of these, or none for all of the part:
  line    places it goes along, with a width               area    places around it, filled. With a width it is only the edge
  ring    [x, y, how far out], with a width                disc    [x, y, how far out], filled
  text    ["AB", x, y, high, degrees]                      up to 8 letters
color     what it is painted with                          finish  what it becomes there, such as metal
width, soft (how far its edge fades), strength (percent), raise (how high it lies: 1 for a patch, -1 for a seam)
smooth    true for a line or an area that bends evenly     round   true for round ends
mirror    true: on both sides of the middle                between [low, high]: only that deep along the way you look, such as [-200,0] for the front half
marks     [long, wide] with every: dashes along a line or an edge, such as stitches: "marks":[5.5,1.2], "every":9.5. With round, and as long as wide, they are a row of
          buttons or rivets in one stroke: "marks":[26,26], "every":85, "round":true. Short ones across a wide line are knitted ribs: "marks":[2,40], "every":6
ribs      [apart, wide, degrees]: bars instead of an even colour
fade      "none" or ["#rrggbb", degrees]: it goes over into nothing or into that colour, along its line or that way

A stroke goes through everything that faces that way, like light through a slide: a nose is painted on the ear behind it too, and a seam of the crown on the brim. Say with
on which part is meant, and with between how deep: "from":"front", "between":[-400,-60] is only what lies ahead of z -60.

With mirror a line that reaches the middle lies there twice and is darker. For what goes across, leave mirror out, and give it places on both sides. All the way around a
hat or a skirt an area seen from the top, with a width, is one closed line. around goes around the body, an arm or a leg, and is no use on a lantern at the hip.

What costs are the places of lines and areas that lie on top of each other. Where it is too much, the last strokes are left out, and the step paint says where. Six to nine
places are enough for an eye or a lapel with smooth, and discs and rings cost next to nothing.

A SET is several strokes that are moved, sized and turned as one, around a place that stays:
{"about":[36,1558], "move":[3,-4], "size":[1.25,0.8], "turn":12, "set":[ ... ]}
move      so many millimetres. Say it as for their right side: the left one follows by itself, with mirror and for what is painted on the left alone
size      how many times as large, or as wide and as high. What is round stays round, and becomes as large as the smaller of the two says
turn      in degrees. Above 0 the outer ends of eyes and brows go up, below 0 down

What is thinner than 1.5 millimetres on the face, or 3 on clothes, is hardly seen. Light parts need a darker edge to be seen on light parts, and dark ones a lighter one.

An eye, from the largest to the smallest: the white, the iris, a dark edge around it, a dark shadow under the lid, the pupil, a lighter patch below it, two white
glints, and last the thick upper lash as a filled area that ends in a point beyond the eye. starter-paint.json has one as a set: change its move, size and turn and the colours
of its strokes first, and its places only for a shape of your own. Its brows are a set too. Without the glints they look dead, and without the shadow under the lid they stare.
Low brows and a heavy upper lid look old or tired, high round ones young or surprised. Red cheeks and soft shadows come before the eyes in the list, or they lie over them.
