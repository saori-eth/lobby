// How the motorbike and the small aircraft go, as anybody would write their own `ride.js`: one of them is what somebody begins with and changes. What `ride`
// is given, and the functions it may call, are in ../../sandbox/inside/ride.js and in the tablet.

export const motorbike = `// A motorbike. Space is for all of its tricks:
//   in a turn    it drifts. Steer to tighten or widen it, and let go for a kick (C does this too)
//   straight on  it pulls the front wheel up, for as long as you hold it. So does S with W still down
//   on the brake it stands on its front wheel
const CRUISE = 15, TOP = 21.6, UP = rad(42), UPPER = rad(52), OVER = rad(-32);
let way = 0, charge = 0, rise = 0;

function mount(me) {
  way = charge = rise = 0;
}

// Brings the front to an angle, or with none lets it fall back by its own weight.
function rear(me, to, fall, dt) {
  const was = me.pitch;
  if (to) rise += ((to - was) * 40 - rise * 9) * dt;
  else rise -= Math.sign(was) * fall * dt;
  me.pitch += rise * dt;
  if (!to && me.pitch * was <= 0) me.pitch = rise = 0;
}

function ride(me, keys, dt) {
  // Pulled back with the throttle open.
  const pull = (keys.held('KeyS') || keys.held('ArrowDown')) && (keys.held('KeyW') || keys.held('ArrowUp'));
  const gas = pull ? 1 : keys.y;

  const held = (keys.up || keys.down) && gas >= 0 && me.speed > 4 && me.pitch < rad(12);
  // The side it drifts to is the one it turns to first.
  if (!held) way = 0;
  else if (!way && Math.abs(keys.x) > 0.2) way = Math.sign(keys.x);

  const lift = !way && gas > 0 && (pull || keys.up) && me.speed > 1;
  const stand = gas < 0 && keys.up && Math.abs(me.side) < 2;
  rear(me, lift ? lerp(UP, UPPER, keys.boost) : stand ? OVER * smooth(me.speed, 3, 9) : 0, gas < 0 ? 20 : 9, dt);
  if (!me.grounded) return;

  if (way) {
    drift(rad(48), way + keys.x * 0.45);
    charge = Math.min(1.5, charge + dt);
  } else {
    if (charge > 0.6) me.ahead += charge * 4;
    charge = 0;
    // It cannot turn while it stands, and turns wider the faster it goes, and on one wheel.
    steer(rad(100) * smooth(me.speed, 0, 5) * Math.min(1, 13 / me.speed) * (1 - 0.6 * smooth(Math.abs(me.pitch), 0, UP)));
  }

  drive({ speed: CRUISE, boost: TOP, push: 13, coast: 4, brake: stand ? 13 : 20, gas });
  grip(way ? 1.8 : 7);
}
`;

export const aircraft = `// A small aircraft on four pairs of propellers. It holds its height by itself:
//   Space climbs and C comes down, softly the last few metres, onto its skids
//   W tips the nose and goes, and up or down too if you look well up or down. S brakes, and backs up slowly
//   A and D turn it, and so does the look
const CRUISE = 13, TOP = 21.6, BACK = 5, CLIMB = 6, SINK = 4.5;
// How hard it is pulled the way it is tipped, how much the air holds it back, and how high it goes by itself.
const PULL = 20, AIR = 0.25, HOVER = 1.4;
let up = false, tipping = 0, lift = 0, fell = 0, off = 0, to = 0, bump = 0, on = 0, fresh = false, free = false, settles = false;

function mount(me) {
  up = !me.grounded && me.over > 0.05;
  tipping = off = to = bump = on = 0;
  lift = fell = me.velocity.y;
  // Whoever runs as they get on goes on, but the tap that got them on is no climb unless they hold it.
  fresh = true;
  free = false;
  // Got on in a jump, it comes down with them.
  settles = up && me.over < 2.5;
}

// Brings the nose to an angle, without a swing past it.
function tip(me, angle, rate, dt) {
  tipping += ((angle - me.pitch) * rate * rate - tipping * 2 * rate) * dt;
  me.pitch += tipping * dt;
}

function ride(me, keys, dt) {
  const { velocity, position, look } = me;
  // A thumb on a stick is never quite straight.
  keys.x = Math.sign(keys.x) * (Math.max(0, Math.abs(keys.x) - 0.12) / 0.88) ** 1.3;
  const push = Math.abs(keys.y) > 0.15 || Math.abs(keys.x) > 0.15;
  if (!push) fresh = true;
  on += dt;
  if (!keys.up || on > 0.4) free = true;
  const rise = keys.up && free;
  if (rise || (push && fresh)) settles = false;

  if (up && fell < -0.05 && velocity.y > fell + 0.05) {
    // Something is under its skids: it is down, and whoever still pushes has to push anew to go.
    up = fresh = settles = false;
    lift = off = 0;
  }
  if (!up) {
    off = me.grounded ? 0 : off + dt;
    if (rise || (push && fresh)) { up = true; to = position.y + HOVER; lift = 0; }
    // Nothing is there after all.
    else if (off > 0.15) { up = true; to = 0; lift = velocity.y; }
  }
  me.fly = up;
  if (!up) {
    const slower = Math.max(0, 1 - (0.7 + 5 / Math.max(me.speed, 0.3)) * dt);
    velocity.x *= slower;
    velocity.z *= slower;
    tip(me, 0, 12, dt);
    fell = 0;
    return;
  }

  // Up and down.
  const steep = keys.y > 0 ? keys.y * (smooth(look.pitch, rad(10), rad(45)) - smooth(-look.pitch, rad(16), rad(50))) : 0;
  let climb = steep * CLIMB + (rise ? lerp(CLIMB, CLIMB * 1.5, keys.boost) : 0) - (keys.down || settles ? SINK : 0);
  if (keys.down) to = 0;
  if (to && position.y > to - 0.05) to = 0;
  if (to) climb = Math.max(climb, 0.3 + 2.4 * (to - position.y));
  // It slows down for the street or a roof, by where it will be in a moment.
  climb = clamp(climb, -lerp(0.5, 6.5, clamp((me.over + 0.25 * velocity.y) / 5, 0, 1)), Math.max(0, 2 * (79 - position.y)));
  if (!climb) climb = 0.07 * Math.sin(me.time * 1.3);
  lift = damp(lift, climb, 9, dt);
  velocity.y = damp(velocity.y, lift, 6, dt);

  // Along the ground: tipped first, and pulled by that.
  steer(rad(95) * Math.min(1, 15 / Math.max(me.speed, 1)));
  const sin = -Math.sin(me.heading), cos = -Math.cos(me.heading);
  let ahead = sin * velocity.x + cos * velocity.z, side = -cos * velocity.x + sin * velocity.z;
  // Against a wall it leans on no more than a little, the less the straighter it meets it, and slides along.
  bump = Math.max(bump - 3 * dt, me.wall ? smooth(-me.wall.x * sin - me.wall.z * cos, 0.55, 1) : 0, 0);
  const flat = 1 - 0.8 * smooth(Math.abs(look.pitch), rad(35), rad(80));
  const goal = keys.y > 0 ? keys.y * flat * lerp(CRUISE, TOP, keys.boost) : keys.y * BACK;
  const most = rad(26) * lerp(0.4, 1, smooth(me.over, 0.2, 1.4));
  let angle = rad(0.6) * Math.sin(me.time * 0.9);
  if (Math.abs(keys.y) > 0.05) angle = clamp(-Math.atan((1.8 * (goal - ahead) + AIR * ahead) / PULL), -most, keys.y > 0 ? 0 : most * 0.75);
  tip(me, lerp(angle, clamp(angle, rad(-2), rad(2)), bump), 7, dt);
  ahead += (-PULL * Math.tan(me.pitch) - AIR * ahead) * dt;
  // Let go of, it glides to a halt.
  if (Math.abs(keys.y) <= 0.05) ahead -= clamp(Math.sign(ahead) * 0.7 + 0.65 * ahead, -Math.abs(ahead) / dt, Math.abs(ahead) / dt) * dt;
  else if (keys.y > 0 && ahead > goal) ahead -= 0.7 * (ahead - goal) * dt;
  // It swings out in a turn, and most of that goes on ahead.
  const kept = side * Math.exp(-3.6 * dt);
  if (ahead > 0) ahead = Math.hypot(ahead, Math.sqrt(side * side - kept * kept) * 0.9);
  side = kept;
  velocity.x = sin * ahead - cos * side;
  velocity.z = cos * ahead + sin * side;
  fell = velocity.y;
}
`;
