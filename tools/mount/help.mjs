/** What a sculpt is written with: the second half of `look.mjs --help`. */
export const help = `A sculpt is a file that exports one function. It is handed the shapes below, and calls part for each thing there is:

  export default ({ part, loft, turned, ring, carve }) => {
    part('tank', '#c81d2f', 'paint', loft([[0,880,-500,200,140], [0,900,-300,360,250], [0,820,40,220,90]]));
  };

Lengths are in millimetres: +X right, +Y up from the ground, -Z ahead, as in a recipe. For --rider the file also says where somebody sits, as "rider" of a mount.json does:

  export const rider = { seat: [0,690,180], hands: ['body', 290,945,-290], feet: ['body', 150,470,-420] };

part(name, color, finish, ...forms)
    What has one name is one part. A detail of a part is called after it: 'tank/cap', 'tank/bolts'.
    color is '#rrggbb', or a function of a place and the way it faces: ([x,y,z], [nx,ny,nz]) => '#rrggbb'.
    finish is paint, satin, metal, chrome, rubber, leather, carbon, glass or glow.

Shapes, which all give a form:
loft(entries, options)        entries [x,y,z, width,height] or [..., section], along one axis
tube(entries, options)        the same along any way; [x,y,z, width] is round
    options { section, straight, cap, open, thick, sides, fine }
    section is 'round', 'soft', 'square' or places [across,up] from -100 to 100, only the right half from the top down if it is even
    straight: no curve between entries. cap: 'flat' or 'round'. fine: how many steps from entry to entry (10). sides: around it (48)
    open: without lids and with a wall that is thick (4). An open section of places is a sheet: a mudguard, a fairing, a panel
turned(profile, { at, axis, sides, smooth })
    profile [out, along] from one end to the other. For a ring, such as a tyre or a rim, come back to where it began
plate(outline, { from, between: [low,high], bevel, holes })
    from 'side' the outline is [z,y], from 'top' [x,z], from 'front' [x,y]. holes are outlines too
box([x,y,z, width,height,depth], round)     its middle and size, its edges rounded by 3
ball([x,y,z, width,height,depth])

What makes more of forms, of which each can be a list of them:
join(...forms)                            one form
mirror(...forms)                          it and its twin on the other side of x 0
move(form, [x,y,z])
turn(form, degrees, { at, axis })
row(form, times, [x,y,z])                 again and again, each so much further
ring(form, times, { at, axis })           all the way around an axis: spokes, bolts, blades
carve(form, (place, facing) => mm, size)  its surface moved out, or in below 0, where the function says: seams, ribs, dents, tread.
                                          Triangles there become at most size (4): use less for what is narrower than twice that

Outlines, lists of two numbers:
rounded(outline, radius)                  with its corners rounded
arc([a,b], radius, from, to)              a circle, or a part of one in degrees: 0 along the first number, 90 along the second
toLine(line, a, b)                        how far a place is from a line through places
toEdge(outline, a, b)                     how far it is from the edge of an outline: below 0 inside

Where colours meet the triangles are 5 mm large. A colour that changes little by little takes few of them, and a fine pattern all over a large part very many. For a sharper edge carve next to nothing along it: carve(form, ([x,y,z]) => (Math.abs(y - 640) < 5 ? 0.1 : 0), 2)
Parts may go through each other, and nothing has to be closed or joined. A sculpt has at most 3 million triangles.
A seam:     carve(form, ([x,y,z]) => (Math.abs(z - 40) < 2 ? -4 : 0), 2)
A stripe:   part('tank', ([x,y,z]) => (toLine([[-500,840],[40,800]], z, y) < 14 ? '#ff7a1c' : '#c81d2f'), 'paint', form)
Bolts:      ring(turned([[9,0],[9,5],[7,8],[0,8]], { at: [60,320,-600], axis: [1,0,0], sides: 6 }), 5, { at: [60,320,-740], axis: [1,0,0] })`;
