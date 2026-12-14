// scene.js -- the street corner, modelled from scratch with kernel.js. Pure geometry + canvas atlas.
// Returns { buffers, audit, lights, atlas, mists }. No three.js in here.
import { Part, Builder, rng, rect, rrect, circle, catmull, sag, fillet, loft, hull, bbox, prism, revolve, sweep, tube, torus, frame, wall, grid, quad, subdivide, solidify, displace, noise3, merge, V } from './kernel.js';

const FONT = '"Noto Sans CJK JP","Noto Sans JP","Noto Serif CJK JP",sans-serif';
function makeAtlas(size = 2048) {
  const c = new OffscreenCanvas(size, size); const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, size, size);
  let x = 0, y = 0, rowH = 0;
  const cell = (w, h, draw) => { if (x + w > size) { x = 0; y += rowH; rowH = 0; } const r = { x, y }; g.save(); g.translate(x, y); g.beginPath(); g.rect(0, 0, w, h); g.clip(); draw(g, w, h); g.restore(); x += w; rowH = Math.max(rowH, h); return { u0: (r.x + 1) / size, u1: (r.x + w - 1) / size, v0: 1 - (r.y + h - 1) / size, v1: 1 - (r.y + 1) / size }; };
  return { canvas: c, cell };
}
const uvQuad = (w, h, c) => { const p = new Part([[-w / 2, -h / 2, 0], [w / 2, -h / 2, 0], [w / 2, h / 2, 0], [-w / 2, h / 2, 0]], [[0, 1, 2, 3]]); p.uv = [[c.u0, c.v0], [c.u1, c.v0], [c.u1, c.v1], [c.u0, c.v1]]; return p; };
const hex = (h) => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255].map((v) => Math.pow(v, 2.2));

// `pause(stage)` is awaited between the stages of the modelling, so that whoever runs this can draw a
// frame of its own and say what is being made. Nothing else differs from the standalone page's file.
export async function buildScene(pause = async () => {}) {
  const B = new Builder(), R = rng(7), atlas = makeAtlas(), lights = [], mists = [];
  const light = (p, c, i, d = 9) => lights.push({ p, c, i, d });

  // ---------- atlas cells ----------
  const vsign = (text, bg, fg, w = 128, h = 512) => atlas.cell(w, h, (g) => {
    const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, bg[1]); gr.addColorStop(0.5, bg[0]); gr.addColorStop(1, bg[1]); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    g.strokeStyle = fg; g.lineWidth = 5; g.strokeRect(8, 8, w - 16, h - 16);
    const n = text.length, px = Math.min(w * 0.72, (h - 50) / n * 0.92); g.font = `900 ${px}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = fg;
    for (let i = 0; i < n; i++) g.fillText(text[i], w / 2, 25 + (h - 50) * (i + 0.5) / n);
  });
  const hsign = (text, bg, fg, w = 512, h = 96, stripes = null) => atlas.cell(w, h, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    if (stripes) stripes.forEach((s, i) => { g.fillStyle = s; g.fillRect(0, h * (0.08 + i * 0.1), w, h * 0.07); g.fillRect(0, h * (0.92 - (i + 1) * 0.1), w, h * 0.07); });
    g.font = `900 ${h * (stripes ? 0.42 : 0.62)}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = fg; g.fillText(text, w / 2, h * 0.53, w * 0.9);
  });
  const winCells = [];
  for (let k = 0; k < 12; k++) winCells.push(atlas.cell(96, 128, (g, w, h) => {
    const warm = k % 3 !== 2, base = warm ? [255, 190 + R() * 40, 110 + R() * 50] : [150, 200, 255];
    const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, `rgb(${base})`); gr.addColorStop(1, `rgb(${base.map((v) => v * 0.45 | 0)})`); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    if (k % 4 === 0) { for (let y = 0; y < h; y += 7) { g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(0, y, w, 3); } }             // blinds
    else if (k % 4 === 1) { for (let x = 0; x < w; x += 6) { g.fillStyle = `rgba(0,0,0,${0.15 + 0.3 * Math.abs(Math.sin(x * 0.7))})`; g.fillRect(x, 0, 3, h); } g.fillStyle = 'rgba(0,0,0,0.85)'; g.fillRect(w * 0.42, 0, w * 0.2 * R(), h); } // curtains, gap
    else if (k % 4 === 2) { g.fillStyle = 'rgba(0,0,0,0.75)'; g.fillRect(0, h * 0.55, w, h); g.fillStyle = 'rgba(0,0,0,0.6)'; g.beginPath(); g.arc(w * (0.3 + R() * 0.4), h * 0.5, 14, 0, 7); g.fill(); g.fillRect(w * 0.1, h * 0.3, 8, h); } // silhouette + furniture
    else { g.strokeStyle = 'rgba(40,20,0,0.7)'; g.lineWidth = 2; for (let x = 0; x < w; x += 16) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); } for (let y = 0; y < h; y += 22) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); } } // shoji
  }));
  const darkCell = atlas.cell(32, 32, (g) => { g.fillStyle = '#04060a'; g.fillRect(0, 0, 32, 32); });
  const whiteCell = atlas.cell(32, 32, (g) => { g.fillStyle = '#fff'; g.fillRect(0, 0, 32, 32); });
  const towerCell = atlas.cell(256, 512, (g, w, h) => { g.fillStyle = '#020306'; g.fillRect(0, 0, w, h); for (let y = 8; y < h; y += 14) for (let x = 6; x < w; x += 11) if (R() < 0.22) { g.fillStyle = R() < 0.7 ? `rgba(255,${190 + R() * 50 | 0},120,${0.3 + R() * 0.7})` : 'rgba(160,210,255,0.8)'; g.fillRect(x, y, 6, 7); } });
  const vendCell = atlas.cell(256, 320, (g, w, h) => {
    g.fillStyle = '#eef6ff'; g.fillRect(0, 0, w, h); const cols = ['#d22', '#1a5fd0', '#2a9d3a', '#f2b90f', '#111', '#e86a1c', '#7a2fb0', '#0aa', '#b5651d'];
    for (let r = 0; r < 3; r++) { g.fillStyle = '#c9d6e4'; g.fillRect(0, 96 * r + 84, w, 12); for (let i = 0; i < 9; i++) { const x = 10 + i * 27; g.fillStyle = cols[(i * 5 + r * 3 + (R() * 3 | 0)) % cols.length]; g.fillRect(x, 96 * r + 22, 18, 60); g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(x + 2, 96 * r + 40, 14, 12); g.fillStyle = R() < 0.3 ? '#e22' : '#26f'; g.fillRect(x + 3, 96 * r + 87, 12, 6); } }
  });
  const shopGlow = atlas.cell(64, 64, (g) => { const gr = g.createLinearGradient(0, 0, 0, 64); gr.addColorStop(0, '#fff4cf'); gr.addColorStop(1, '#ffb45e'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); });
  const menuCell = atlas.cell(128, 192, (g, w, h) => { g.fillStyle = '#fff1d0'; g.fillRect(0, 0, w, h); g.fillStyle = '#b01010'; g.font = `900 30px ${FONT}`; g.textAlign = 'center'; g.fillText('本日', w / 2, 36); g.fillStyle = '#222'; g.font = `700 17px ${FONT}`; ['生ビール 480', '焼き鳥 150', '枝豆 300', 'おでん 400', '日本酒 550', 'ハイボール'].forEach((t, i) => g.fillText(t, w / 2, 66 + i * 22)); });

  // ---------- reusable parts ----------
  const acUnit = (add, x, y, z, yaw = 0) => {
    const T = (p) => p.rotY(yaw).translate(x, y, z);
    add(T(bbox(0.82, 0.56, 0.3, 0.025)), 'metal', hex(0xb9bcb6), 'ac body');
    add(T(torus(0.2, 0.012, 20, 5).rotX(Math.PI / 2).translate(-0.12, 0.28, 0.152)), 'dark');
    for (const r of [0.05, 0.1, 0.15]) add(T(torus(r, 0.006, 16, 4).rotX(Math.PI / 2).translate(-0.12, 0.28, 0.156)), 'dark');
    for (let i = 0; i < 4; i++) add(T(sweep([[-0.2, 0, 0], [0.2, 0, 0]], 0.006, { sides: 4 }).rotZ(i * Math.PI / 4).translate(-0.12, 0.28, 0.16)), 'dark');
    add(T(revolve([[0, 0], [0.19, 0], [0.19, 0.01], [0, 0.012]], 16).rotX(Math.PI / 2).translate(-0.12, 0.28, 0.135)), 'dark', hex(0x101214));
    for (let i = 0; i < 6; i++) add(T(bbox(0.2, 0.012, 0.012, 0.003).translate(0.27, 0.12 + i * 0.06, 0.15)), 'dark');
    add(T(tube([[0.38, 0.4, -0.05], [0.46, 0.4, -0.05], [0.5, 0.3, -0.1], [0.5, -0.2 - R() * 0.8, -0.13]], 0.022, { sides: 6 })), 'plastic', hex(0xcfc9b8));
    for (const s of [-0.3, 0.3]) add(T(bbox(0.04, 0.04, 0.4, 0.005).translate(s, -0.04, -0.03)), 'steel', hex(0x8a8d90));
  };
  const lantern = (add, x, y, z, s = 1, col = 0xff3a18) => {
    const prof = []; for (let i = 0; i <= 14; i++) { const t = i / 14, a = t * Math.PI; prof.push([(0.06 + 0.16 * Math.pow(Math.sin(a), 0.7) + (i % 2 ? 0.006 : 0)) * s, (t * 0.42) * s]); }
    add(revolve(prof, 18).translate(x, y, z), 'lantern', hex(col), 'lantern');
    for (const yy of [0, 0.42 * s]) add(revolve([[0, -0.03 * s], [0.075 * s, -0.03 * s], [0.075 * s, 0.03 * s], [0, 0.03 * s]], 14).translate(x, y + yy, z), 'dark', hex(0x0b0b0b));
    add(sweep([[x, y + 0.45 * s, z], [x, y + 0.7 * s, z]], 0.004, { sides: 4 }), 'dark');
  };
  const downpipe = (add, x, h, off = 0.12) => {
    add(sweep(fillet([[x, h, off], [x, 0.5, off], [x, 0.25, off + 0.12], [x, 0.16, off + 0.25]], 0.1, 4), 0.045, { sides: 8 }), 'plastic', hex(0x8c8a80), 'downpipe');
    for (let y = 1.2; y < h; y += 1.9) { add(torus(0.052, 0.01, 10, 4).translate(x, y, off), 'steel', hex(0x6f7377)); add(bbox(0.03, 0.02, off, 0.004).translate(x, y - 0.01, off / 2), 'steel', hex(0x6f7377)); }
  };
  const signBox = (add, wl, x, y, z, w, h, cell, col, inten, face = 'x') => { // lightbox on two brackets, sticking out along local z
    const out = 0.15 + w / 2;
    const T = (p) => face === 'x' ? p.rotY(Math.PI / 2).translate(x, y, z + out) : p.translate(x, y, z + 0.12);
    add(T(bbox(w + 0.08, h + 0.08, 0.16, 0.02).translate(0, -h / 2 - 0.04, 0)), 'metal', hex(0x2a2d31), 'signbox');
    add(T(uvQuad(w, h, cell).translate(0, 0, 0.082)), 'emitTex', [1, 1, 1]); add(T(uvQuad(w, h, cell).rotY(Math.PI).translate(0, 0, -0.082)), 'emitTex', [1, 1, 1]);
    if (face === 'x') for (const yy of [h * 0.38, -h * 0.38]) { add(bbox(0.04, 0.04, 0.2, 0.006).translate(x, y + yy, z + 0.08), 'steel', hex(0x55585c)); add(sweep([[x, y + yy + 0.25, z], [x, y + yy + 0.04, z + 0.14]], 0.008, { sides: 4 }), 'steel', hex(0x55585c)); }
    const lp = wl(x, y, z + (face === 'x' ? out : 0.5)); light(lp, col, inten, 8); mists.push({ p: lp, c: col, s: Math.max(w, h) * 1.6, a: 0.16 });
  };

  // ---------- facade ----------
  function facade({ ox, oz, yaw = 0, W, floors, tint, finish = 'tile', shop, balcony = false, signs = [], seed = 1 }) {
    const r = rng(seed), cy = Math.cos(yaw), sy = Math.sin(yaw), GH = 3.5, FH = 2.9, H = GH + floors * FH;
    const add = (p, f, t, l) => B.add(p.rotY(yaw).translate(ox, 0, oz), f, t, l);
    const wl = (x, y, z) => [ox + x * cy + z * sy, y, oz - x * sy + z * cy];
    const nb = Math.max(2, Math.round(W / 2.6)), bw = W / nb, ops = [], frameCol = hex(r.pick([0x2b2e33, 0x8f949a, 0x3a3027]));
    for (let f = 0; f < floors; f++) for (let b = 0; b < nb; b++) {
      const door = balcony && b % 2 === 0, ww = door ? 1.5 : r.pick([1.2, 1.5, 1.5]), wh = door ? 2.05 : 1.25, x = b * bw + (bw - ww) / 2, y = f * FH + (door ? 0.12 : 0.95);
      ops.push({ x, y, w: ww, h: wh, door, f, b });
    }
    add(wall(W, floors * FH + 0.5, ops, 0.2).translate(0, GH, 0), finish, tint, 'upper wall');
    for (const o of ops) {
      const cx = o.x + o.w / 2, cyy = GH + o.y + o.h / 2, lit = r.chance(0.42);
      add(frame(o.w, o.h, 0.05, 0.05).translate(cx, cyy, -0.16), 'steel', frameCol, 'window frame');
      add(bbox(0.035, o.h - 0.08, 0.035, 0.004).translate(cx + (o.door ? 0 : r.range(-0.2, 0.2)), cyy - o.h / 2 + 0.04, -0.135), 'steel', frameCol);
      if (!o.door) add(bbox(o.w - 0.08, 0.03, 0.03, 0.004).translate(cx, cyy + o.h * 0.18, -0.135), 'steel', frameCol);
      add(uvQuad(o.w, o.h, lit ? r.pick(winCells) : darkCell).translate(cx, cyy, -0.19), 'emitTex', lit ? [1, 1, 1].map((v) => v * r.range(0.5, 1.4)) : [1, 1, 1]);
      add(quad([cx - o.w / 2, cyy - o.h / 2, -0.15], [cx + o.w / 2, cyy - o.h / 2, -0.15], [cx + o.w / 2, cyy + o.h / 2, -0.15], [cx - o.w / 2, cyy + o.h / 2, -0.15]), 'glass');
      if (!o.door) { add(bbox(o.w + 0.12, 0.05, 0.16, 0.012).translate(cx, GH + o.y - 0.05, 0.03), 'concrete', hex(0x9a9a94), 'sill'); if (r.chance(0.45)) acUnit(add, cx + r.range(-0.2, 0.2), GH + o.y - 0.75, 0.2); }
      else { // balcony
        const bwid = bw - 0.25, by = GH + o.f * FH;
        add(bbox(bwid, 0.14, 1.0, 0.02).translate(o.b * bw + bw / 2, by - 0.1, 0.5), 'concrete', hex(0x8d8d88), 'balcony slab');
        const x0 = o.b * bw + 0.14, x1 = x0 + bwid - 0.03, rail = fillet([[x0, by + 1.05, 0], [x0, by + 1.05, 0.96], [x1, by + 1.05, 0.96], [x1, by + 1.05, 0]], 0.08, 3);
        add(sweep(rail, 0.022, { sides: 6 }), 'steel', frameCol, 'rail');
        if ((o.f + seed) % 2) { for (let k = 0; k <= 12; k++) { const bx = x0 + (x1 - x0) * k / 12; add(sweep([[bx, by, 0.95], [bx, by + 1.05, 0.95]], 0.008, { sides: 4 }), 'steel', frameCol); } for (const sx of [x0, x1]) for (let k = 1; k < 6; k++) add(sweep([[sx, by, k * 0.16], [sx, by + 1.05, k * 0.16]], 0.008, { sides: 4 }), 'steel', frameCol); }
        else { add(bbox(bwid - 0.06, 0.85, 0.03, 0.01).translate(o.b * bw + bw / 2, by + 0.1, 0.95), 'plastic', hex(0x6d7f86), 'balcony panel'); }
        if (r.chance(0.7)) acUnit(add, o.b * bw + bw / 2 + r.range(-0.3, 0.3), by + 0.04, 0.55, r.pick([0, Math.PI / 2]));
        if (r.chance(0.5)) { const lx = o.b * bw + bw * 0.5; add(sweep(sag([x0 + 0.1, by + 1.9, 0.7], [x1 - 0.1, by + 1.9, 0.7], 0.04, 6), 0.006, { sides: 4 }), 'steel', frameCol); for (let k = 0; k < 3; k++) { const cx2 = lx - 0.5 + k * 0.45, cw = 0.3 + r() * 0.1; add(grid(3, 4, (u, v) => [cx2 + (u - 0.5) * cw, by + 1.88 - v * (0.5 + r() * 0.03), 0.7 + Math.sin(u * 5 + k) * 0.03 * v]), 'cloth', hex(r.pick([0xb8b8b0, 0x6f8fb0, 0xc0a890, 0x9aa7a0]))); } }
      }
    }
    for (let f = 0; f <= floors; f++) add(bbox(W, 0.1, 0.07, 0.015).translate(W / 2, GH + f * FH - 0.05, 0.02), 'concrete', hex(0x7b7b76), 'floor band');
    add(bbox(W + 0.1, 0.3, 0.4, 0.03).translate(W / 2, H + 0.4, -0.12), 'concrete', hex(0x6b6b66), 'parapet');
    for (const px of [0.18, W - 0.18]) downpipe(add, px, H);
    // conduit runs and a meter box
    add(sweep(fillet([[W * 0.37, GH + 0.3, 0.03], [W * 0.37, H - 0.4, 0.03], [W * 0.6, H - 0.4, 0.03]], 0.06, 3), 0.014, { sides: 5 }), 'steel', hex(0x7c8084), 'conduit');
    // ----- ground floor -----
    const pier = (x, w) => add(bbox(w, GH, 0.34, 0.02).translate(x, 0, -0.1), finish, tint.map((v) => v * 0.8), 'pier');
    pier(0.2, 0.4); pier(W - 0.2, 0.4);
    add(bbox(W, 0.28, 0.12, 0.02).translate(W / 2, 0, 0.0), 'concrete', hex(0x55554f), 'plinth');
    if (shop === 'konbini') {
      const D = 5.2, x0 = 0.4, x1 = W - 0.4, bandH = 0.75;
      add(bbox(W - 0.2, bandH, 0.3, 0.03).translate(W / 2, GH - bandH, 0.1), 'metal', hex(0xe8e8e2), 'sign band');
      const band = hsign('ファミリーストア 24', '#f4f7f2', '#0a7a44', 1024, 96, ['#12a35a', '#f08a1c']);
      add(uvQuad(W - 0.4, bandH - 0.12, band).translate(W / 2, GH - bandH / 2, 0.255), 'emitTex', [0.4, 0.4, 0.4]);
      // room (inward faces)
      { const room = bbox(x1 - x0, GH - 0.1, D, 0.01).flip().translate((x0 + x1) / 2, 0.05, -D / 2 - 0.02); room.solid = false; add(room, 'room', hex(0x9a9b90)); }
      const nm = Math.round((x1 - x0) / 1.5);
      for (let i = 0; i <= nm; i++) add(bbox(0.06, GH - bandH - 0.28, 0.08, 0.008).translate(x0 + (x1 - x0) * i / nm, 0.28, -0.04), 'steel', hex(0xc9ccd0), 'mullion');
      add(bbox(x1 - x0, 0.06, 0.08, 0.008).translate((x0 + x1) / 2, 2.2, -0.04), 'steel', hex(0xc9ccd0));
      add(quad([x0, 0.28, -0.04], [x1, 0.28, -0.04], [x1, GH - bandH, -0.04], [x0, GH - bandH, -0.04]), 'glass');
      // posters on the glass
      for (let i = 0; i < nm; i++) if (r.chance(0.6)) add(uvQuad(0.5, 0.7, vsign(r.pick(['新発売', 'おでん', '中華まん', 'コーヒー']), [r.pick(['#ffe14a', '#ff6a3a', '#fff']), '#f2c84a'], '#b01010', 96, 128)).translate(x0 + (x1 - x0) * (i + 0.5) / nm, 1.0 + r() * 0.5, -0.03), 'emitTex', [0.45, 0.45, 0.45]);
      // ceiling light strips, shelves, products, counter
      for (let i = 0; i < 4; i++) for (const zz of [-1.2, -2.8, -4.3]) add(bbox(1.2, 0.04, 0.16, 0.01).translate(x0 + (x1 - x0) * (i + 0.5) / 4, GH - 0.14, zz), 'emit', [2.2, 2.4, 2.1]);
      const pc = [0xd22a2a, 0x1a5fd0, 0x2a9d3a, 0xf2b90f, 0xf5f5f0, 0xe86a1c, 0x7a2fb0, 0x12a3a3, 0xff7aa8];
      for (let g = 0; g < 3; g++) { const gx = x0 + 1.6 + g * 2.4, gz = -2.7; if (gx > x1 - 2.6) break;
        add(bbox(0.5, 1.45, 3.0, 0.02).translate(gx, 0.06, gz), 'metal', hex(0xd8d8d2), 'gondola');
        for (let s = 0; s < 4; s++) { for (const side of [-1, 1]) { add(bbox(0.34, 0.025, 3.0, 0.005).translate(gx + side * 0.36, 0.25 + s * 0.34, gz), 'metal', hex(0xe6e6e0));
          for (let k = 0; k < 16; k++) { const ph = 0.12 + r() * 0.16; add(bbox(0.14 + r() * 0.06, ph, 0.13 + r() * 0.03, 0.012).translate(gx + side * 0.38, 0.275 + s * 0.34, gz - 1.4 + k * 0.185), 'plastic', hex(r.pick(pc))); } } } }
      // back wall fridge with glowing doors, counter by the door
      for (let i = 0; i < 5; i++) { add(uvQuad(1.0, 2.0, vendCell).translate(x0 + 0.9 + i * 1.08, 1.25, -D + 0.06), 'emitTex', [0.8, 0.85, 0.9]); add(frame(1.04, 2.04, 0.05, 0.06).translate(x0 + 0.9 + i * 1.08, 1.25, -D + 0.05), 'steel', hex(0x9da0a4)); }
      add(bbox(1.0, 1.0, 2.6, 0.03).translate(x1 - 0.9, 0.06, -2.2), 'plastic', hex(0xe9e4d6), 'counter'); add(bbox(0.4, 0.32, 0.36, 0.03).translate(x1 - 0.9, 1.06, -1.6), 'dark', hex(0x202225), 'till');
      light(wl(W * 0.3, 2.9, -2.4), 0xe6fff0, 14, 12); light(wl(W * 0.72, 2.9, -2.4), 0xe6fff0, 14, 12); light(wl(W * 0.5, 2.6, 0.9), 0xdfffe9, 10, 9);
      mists.push({ p: wl(W * 0.5, 1.9, 0.4), c: 0xcfffe0, s: 7, a: 0.1 });
      // door mat, umbrella stand, ashtray bin
      add(bbox(1.2, 0.02, 0.7, 0.008).translate(W * 0.5, 0.15, 0.5), 'dark', hex(0x1b2a22));
      add(hull([{ at: 0, w: 0.34, h: 0.34, r: 0.05 }, { at: 0.7, w: 0.38, h: 0.38, r: 0.05 }, { at: 0.74, w: 0.3, h: 0.3, r: 0.05 }]).translate(x0 + 0.5, 0.15, 0.35), 'metal', hex(0x3c7a55), 'bin');
    } else if (shop === 'izakaya') {
      const x0 = 0.4, x1 = W - 0.4, mid = W * 0.42;
      add(bbox(x1 - x0, GH, 0.12, 0.01).translate((x0 + x1) / 2, 0, -0.16), 'wood', hex(0x2a1b10), 'izakaya wall');
      for (let x = x0 + 0.06; x < x1; x += 0.11) if (Math.abs(x - mid) > 1.0) add(bbox(0.045, 2.3, 0.05, 0.008).translate(x, 0.3, -0.07), 'wood', hex(r.pick([0x4a2f1a, 0x3d2614, 0x553820])), 'slat');
      // paper door lattice glowing
      add(uvQuad(1.9, 2.05, shopGlow).translate(mid, 1.3, -0.085), 'emitTex', [0.75, 0.6, 0.42]);
      add(frame(2.0, 2.15, 0.07, 0.08).translate(mid, 1.3, -0.09), 'wood', hex(0x1d120a), 'door frame');
      for (let i = 1; i < 12; i++) add(bbox(0.022, 2.0, 0.03, 0.004).translate(mid - 0.95 + i * 0.158, 0.3, -0.06), 'wood', hex(0x1d120a));
      for (let i = 1; i < 6; i++) add(bbox(1.9, 0.022, 0.03, 0.004).translate(mid, 0.3 + i * 0.34, -0.06), 'wood', hex(0x1d120a));
      add(bbox(0.07, 2.0, 0.05, 0.006).translate(mid, 0.3, -0.05), 'wood', hex(0x140c06));
      // tiled eave: loft of a curved section
      const eave = []; for (let i = 0; i <= 6; i++) { const t = i / 6; eave.push([0.02 + t * 1.15, 2.95 - t * 0.42 - Math.sin(t * Math.PI) * 0.05]); }
      const ev = grid(Math.round((x1 - x0) / 0.14), 6, (u, v) => { const e = eave[Math.round(v * 6)]; return [x0 - 0.1 + u * (x1 - x0 + 0.2), e[1] + Math.abs(Math.sin(u * (x1 - x0) / 0.14 * Math.PI)) * 0.035, e[0]]; }).flip();
      add(solidify(ev, 0.05).smooth(50), 'rooftile', hex(0x23282c), 'eave');
      for (let x = x0 + 0.3; x < x1; x += 1.3) add(sweep([[x, 2.5, -0.05], [x, 2.52, 1.1]], 0.03, { sides: 4 }), 'wood', hex(0x2c1c10));
      // noren
      for (let k = 0; k < 4; k++) add(grid(6, 6, (u, v) => [mid - 0.92 + k * 0.47 + u * 0.44, 2.42 - v * 0.62, 0.07 + Math.sin(u * 9 + k * 2) * 0.025 * (0.3 + v) + v * 0.03 * Math.sin(k * 1.7)]), 'cloth', hex(0x1c2f5e), 'noren');
      add(sweep([[mid - 1.0, 2.44, 0.07], [mid + 1.0, 2.44, 0.07]], 0.015, { sides: 6 }), 'wood', hex(0x5a3c22));
      const nc = hsign('酒', '#1c2f5e', '#f2efe6', 64, 64); add(uvQuad(0.3, 0.3, nc).translate(mid - 0.23, 2.1, 0.11), 'emitTex', [0.12, 0.12, 0.12]);
      lantern(add, mid - 1.45, 1.75, 0.5, 1.25); lantern(add, mid + 1.45, 1.75, 0.5, 1.25);
      for (let i = 0; i < 7; i++) lantern(add, x0 + 0.5 + mid + 1.6 + i * 0.52, 2.15, 0.75, 0.6, i % 2 ? 0xffb347 : 0xff3a18);
      add(sweep(sag([mid + 1.9, 2.62, 0.75], [mid + 2.1 + 7 * 0.52, 2.62, 0.75], 0.05, 8), 0.006, { sides: 4 }), 'dark');
      light(wl(mid - 1.45, 2.0, 0.5), 0xff5a22, 9, 7); light(wl(mid + 1.45, 2.0, 0.5), 0xff5a22, 9, 7); light(wl(mid + 4, 2.3, 0.75), 0xff8a3a, 6, 7); light(wl(mid, 1.5, 0.9), 0xffb060, 7, 6);
      mists.push({ p: wl(mid, 1.8, 0.6), c: 0xff7a3a, s: 5, a: 0.06 });
      // small side window with bars, menu A-board, beer crates, potted plants
      add(uvQuad(1.2, 0.6, shopGlow).translate(x1 - 1.6, 1.7, -0.08), 'emitTex', [1.2, 0.9, 0.6]);
      for (let i = 0; i < 9; i++) add(bbox(0.03, 0.66, 0.03, 0.005).translate(x1 - 2.2 + i * 0.15, 1.37, -0.05), 'wood', hex(0x1d120a));
      const ab = (s) => bbox(0.5, 0.85, 0.03, 0.008).rotX(s * 0.2).translate(x0 + 0.9, 0.15, 0.75 + s * 0.09);
      add(ab(1), 'wood', hex(0x3a2516), 'a-board'); add(ab(-1), 'wood', hex(0x3a2516)); add(uvQuad(0.42, 0.66, menuCell).rotX(0.2).translate(x0 + 0.9, 0.6, 0.955), 'emitTex', [0.5, 0.5, 0.5]);
      for (let c = 0; c < 3; c++) { const cxp = x1 - 0.9 + (c === 2 ? 0.05 : 0), cyp = 0.15 + (c === 2 ? 0.32 : 0), czp = 0.45 + (c === 1 ? 0.45 : 0.02); add(wall(0.44, 0.3, [{ x: 0.05, y: 0.16, w: 0.34, h: 0.09 }], 0.02).translate(cxp - 0.22, cyp, czp + 0.16), 'plastic', hex(r.pick([0xc9a227, 0xb5302a, 0x2a4fa0])), 'crate'); add(bbox(0.44, 0.3, 0.32, 0.015).translate(cxp, cyp, czp - 0.005).scale(1, 1, 1), 'plastic', hex(0x8a6a1a)); for (let b = 0; b < 6; b++) add(revolve([[0, 0], [0.035, 0], [0.035, 0.16], [0.014, 0.22], [0.014, 0.27], [0, 0.27]], 8).translate(cxp - 0.14 + (b % 3) * 0.14, cyp + 0.08, czp - 0.07 + (b / 3 | 0) * 0.14), 'bottle', hex(0x3a2208)); }
    } else if (shop === 'bar') {
      const x0 = 0.4, x1 = W - 0.4;
      add(wall(x1 - x0, GH, [{ x: 1.0, y: 0.16, w: 1.0, h: 2.15, depth: 0.35, back: true }, { x: 2.7, y: 1.2, w: 1.6, h: 0.9, depth: 0.15 }], 0.3).translate(x0, 0, -0.02), 'concrete', hex(0x1d1f24), 'bar wall');
      add(bbox(0.9, 2.05, 0.06, 0.02).translate(x0 + 1.5, 0.16, -0.33), 'wood', hex(0x3a0f14), 'bar door'); add(tube([[x0 + 1.85, 1.0, -0.29], [x0 + 1.85, 1.0, -0.24], [x0 + 1.85, 1.3, -0.24], [x0 + 1.85, 1.3, -0.29]], 0.012, { sides: 6 }), 'steel', hex(0xb08d3a));
      add(uvQuad(1.6, 0.9, winCells[2]).translate(x0 + 3.5, 1.65, -0.16), 'emitTex', [0.5, 0.2, 0.6]); add(quad([x0 + 2.7, 1.2, -0.1], [x0 + 4.3, 1.2, -0.1], [x0 + 4.3, 2.1, -0.1], [x0 + 2.7, 2.1, -0.1]), 'glass');
      // neon tubes: cocktail glass + BAR + arrow
      const neon = (pts, col, rad = 0.018) => add(tube(pts.map(([x, y]) => [x0 + x, y, 0.06]), rad, { sides: 6, per: 4 }), 'neon', hex(col).map((v) => v * 1.0), 'neon');
      neon([[1.05, 3.1], [1.35, 2.75], [1.65, 3.1], [1.05, 3.1]], 0xff2bd6); neon([[1.35, 2.75], [1.35, 2.5]], 0xff2bd6); neon([[1.2, 2.5], [1.5, 2.5]], 0xff2bd6); neon([[1.45, 3.0], [1.6, 3.22]], 0x35f0ff, 0.012);
      neon([[2.1, 2.55], [2.1, 3.1], [2.35, 3.05], [2.38, 2.9], [2.1, 2.82], [2.42, 2.72], [2.4, 2.58], [2.1, 2.55]], 0x35f0ff);
      neon([[2.65, 2.55], [2.85, 3.1], [3.05, 2.55]], 0x35f0ff); neon([[2.73, 2.75], [2.97, 2.75]], 0x35f0ff);
      neon([[3.3, 2.55], [3.3, 3.1], [3.58, 3.05], [3.6, 2.88], [3.3, 2.8], [3.62, 2.55]], 0x35f0ff);
      neon([[0.9, 2.38], [3.8, 2.38]], 0xff2bd6, 0.012);
      add(bbox(3.3, 0.95, 0.03, 0.01).translate(x0 + 2.3, 2.3, 0.01), 'metal', hex(0x0c0d10), 'neon backing');
      light(wl(x0 + 2.3, 2.8, 0.7), 0xff2bd6, 10, 8); light(wl(x0 + 2.6, 2.6, 1.0), 0x35f0ff, 9, 8); mists.push({ p: wl(x0 + 2.3, 2.8, 0.4), c: 0xc040ff, s: 5, a: 0.16 });
      for (let x = x0 + 5.2; x < x1 - 0.6; x += 2.9) shutter(add, x, Math.min(2.6, x1 - x - 0.2), r);
    } else { for (let x = 0.55; x < W - 1.5; x += 3.1) shutter(add, x, Math.min(2.8, W - 0.55 - x), r); }
    for (const s of signs) signBox(add, wl, s.x, GH + s.y, 0, s.w || 0.62, s.h || 2.6, vsign(s.text, s.bg, s.fg), s.col, s.i || 7);
    return { add, wl, H, GH };
  }
  function shutter(add, x, w, r) {
    const n = 36, open = r.chance(0.25) ? 0 : 0;
    add(grid(1, n * 2, (u, v) => [x + u * w, 0.16 + v * 2.55, -0.08 + ((Math.round(v * n * 2) % 2) ? 0.018 : 0)]).smooth(25), 'metal', hex(r.pick([0x7d868c, 0x8c8676, 0x6c7a80])), 'shutter');
    add(bbox(w + 0.1, 0.34, 0.3, 0.02).translate(x + w / 2, 2.7, -0.02), 'metal', hex(0x5c6266), 'shutter box');
    for (const sx of [x - 0.03, x + w + 0.03]) add(bbox(0.07, 2.56, 0.07, 0.008).translate(sx, 0.16, -0.05), 'steel', hex(0x6f7377));
    add(bbox(w, 0.06, 0.05, 0.01).translate(x + w / 2, 0.16, -0.05), 'steel', hex(0x8a8d90));
  }

  await pause('the corner buildings');
  // ---------- buildings ----------
  const fA = facade({ ox: -14, oz: -4.5, yaw: 0, W: 11.8, floors: 5, tint: hex(0x8f8a80), finish: 'tile', shop: 'konbini', seed: 11, signs: [{ x: 0.5, y: 4.2, text: 'カラオケ', bg: ['#ff2a2a', '#a00000'], fg: '#fff6c0', col: 0xff3030 }] });
  await pause('the bar building');
  facade({ ox: -2.2, oz: -4.5, yaw: Math.PI / 2, W: 9.5, floors: 5, tint: hex(0x8f8a80), finish: 'tile', shop: 'bar', seed: 12, balcony: true, signs: [{ x: 3.2, y: 3.4, text: '麻雀', bg: ['#19c36b', '#065c2c'], fg: '#fff', col: 0x22e080, h: 1.6 }, { x: 7.5, y: 2.6, text: 'ホテル', bg: ['#7a3cff', '#2c0f80'], fg: '#ffd9ff', col: 0x8a50ff, h: 2.2 }] });
  B.add(bbox(11.6, 18, 4.2, 0.01).translate(-8.2, 0, -11.9), 'concrete', hex(0x2a2a2a), 'body A');
  B.add(bbox(11.8, 0.3, 9.5, 0.02).translate(-8.1, 18, -9.25), 'concrete', hex(0x3a3a3a), 'roof A');
  await pause('the izakaya building');
  facade({ ox: 2.2, oz: -4.5, yaw: 0, W: 11.8, floors: 3, tint: hex(0x9a8e7a), finish: 'concrete', shop: 'izakaya', seed: 21, balcony: true, signs: [{ x: 11.2, y: 2.2, text: '居酒屋', bg: ['#fff0c8', '#f0b050'], fg: '#8a1010', col: 0xffb050, h: 2.0 }] });
  facade({ ox: 2.2, oz: -14, yaw: -Math.PI / 2, W: 9.5, floors: 3, tint: hex(0x9a8e7a), finish: 'concrete', shop: 'shutter', seed: 22, signs: [{ x: 6.4, y: 1.8, text: 'ラーメン', bg: ['#ffd21a', '#c07a00'], fg: '#c01010', col: 0xffc030, h: 2.4 }, { x: 2.0, y: 3.0, text: '焼肉', bg: ['#ff5a1a', '#801a00'], fg: '#fff', col: 0xff5020, h: 1.5 }] });
  B.add(bbox(11.6, 12, 9.3, 0.01).translate(8.2, 0, -9.35).scale(1, 1, 1), 'concrete', hex(0x2c2a28), 'body B');
  await pause('the south side');
  facade({ ox: 0, oz: 4.5, yaw: Math.PI, W: 14, floors: 4, tint: hex(0x7c8790), finish: 'tile', shop: 'shutter', seed: 31, balcony: true, signs: [{ x: 4.0, y: 2.4, text: '薬', bg: ['#e8fff0', '#70d090'], fg: '#0a7a3a', col: 0x60ffa0, h: 1.0, w: 0.8 }] });
  facade({ ox: 14, oz: 4.5, yaw: Math.PI, W: 14, floors: 6, tint: hex(0x8d7f78), finish: 'concrete', shop: 'bar', seed: 32, signs: [{ x: 9.0, y: 3.0, text: 'コインランドリー', bg: ['#e6f6ff', '#7ac0f0'], fg: '#0a4a9a', col: 0x80c8ff, h: 3.4 }] });
  B.add(bbox(28, 15, 9, 0.01).translate(0, 0, 9.3), 'concrete', hex(0x2a2b2e), 'body CD');
  await pause('the far buildings');
  facade({ ox: -27, oz: -4.5, yaw: 0, W: 12.6, floors: 4, tint: hex(0x7d7468), finish: 'concrete', shop: 'shutter', seed: 41, signs: [{ x: 9, y: 2.5, text: '歯科', bg: ['#e8f4ff', '#8ab8e0'], fg: '#103a7a', col: 0x90c0ff, h: 1.4, i: 4 }] });
  await pause('the far buildings');
  facade({ ox: 14.4, oz: -4.5, yaw: 0, W: 12.6, floors: 6, tint: hex(0x6f7880), finish: 'tile', shop: 'shutter', seed: 42, balcony: true, signs: [{ x: 3, y: 3.5, text: 'サウナ', bg: ['#ff8a2a', '#a03000'], fg: '#fff', col: 0xff8030, h: 2.2, i: 5 }] });
  await pause('the far buildings');
  facade({ ox: -14.4, oz: 4.5, yaw: Math.PI, W: 12.6, floors: 5, tint: hex(0x86807a), finish: 'concrete', shop: 'shutter', seed: 43, signs: [{ x: 6, y: 3.0, text: '質', bg: ['#fff', '#d0d0d0'], fg: '#c01010', col: 0xfff0e0, h: 1.0, w: 0.8, i: 4 }] });
  facade({ ox: 27, oz: 4.5, yaw: Math.PI, W: 12.6, floors: 3, tint: hex(0x8a8478), finish: 'tile', shop: 'shutter', seed: 44 });
  await pause('the far buildings');
  for (const [x, z, w, h, d] of [[-20.7, -9.5, 12.6, 14.6, 9.6], [20.7, -9.5, 12.6, 20.4, 9.6], [-20.7, 9.5, 12.6, 17.5, 9.6], [20.7, 9.5, 12.6, 11.7, 9.6], [-8, -19, 12, 16, 9.8], [8, -19, 12, 19, 9.8]]) B.add(bbox(w, h, d, 0.01).translate(x, 0, z), 'concrete', hex(0x26272a), 'far body');
  // rooftop: water tank, antenna on B
  B.add(revolve([[0, 0], [0.9, 0], [0.9, 1.5], [0.8, 1.7], [0.3, 1.9], [0, 1.92]], 20).translate(6, 12.6, -8), 'metal', hex(0x6a7074), 'tank');
  for (let i = 0; i < 4; i++) B.add(sweep([[6 + Math.cos(i * 1.57) * 0.8, 12, -8 + Math.sin(i * 1.57) * 0.8], [6 + Math.cos(i * 1.57) * 0.8, 12.7, -8 + Math.sin(i * 1.57) * 0.8]], 0.04, { sides: 5 }), 'steel', hex(0x55585c));
  // backdrop towers
  for (const [x, z, w, h, ry] of [[-34, -6, 14, 30, Math.PI / 2], [34, 5, 14, 36, -Math.PI / 2], [-34, 9, 12, 44, Math.PI / 2], [34, -8, 12, 28, -Math.PI / 2], [-5, -26, 10, 34, 0], [9, -25, 8, 26, 0], [0, -24.5, 4.6, 22, 0], [-30, -1, 9, 18, Math.PI / 2], [30, 0, 9, 20, -Math.PI / 2]]) { B.add(uvQuad(w, h, towerCell).translate(0, h / 2, 0).rotY(ry).translate(x, 0, z), 'emitTex', [0.035, 0.035, 0.05]); }

  await pause('poles and cables');
  // ---------- street furniture ----------
  const pole = (x, z, lampYaw = null) => {
    B.add(revolve([[0, 0], [0.17, 0], [0.11, 9.2], [0, 9.2]], 12).translate(x, 0, z), 'concrete', hex(0x6c6a64), 'pole');
    for (const y of [1.2, 3.1, 6.8, 8.4]) B.add(torus(0.16 - y * 0.006, 0.012, 12, 4).translate(x, y, z), 'steel', hex(0x8a8d90));
    for (const [y, l] of [[8.7, 1.6], [7.9, 1.2]]) { B.add(bbox(l, 0.09, 0.09, 0.01).translate(x, y, z + 0.14), 'steel', hex(0x74787c), 'crossarm'); for (const s of [-0.45, 0, 0.45]) B.add(revolve([[0, 0], [0.03, 0], [0.05, 0.03], [0.03, 0.06], [0.055, 0.09], [0.03, 0.12], [0, 0.14]], 8).translate(x + s * l, y + 0.09, z + 0.14), 'plastic', hex(0xd8d4c8)); }
    B.add(revolve([[0, 0], [0.24, 0], [0.27, 0.05], [0.27, 0.7], [0.2, 0.8], [0, 0.82]], 16).translate(x + 0.38, 6.9, z), 'metal', hex(0x70767a), 'transformer');
    for (let i = 0; i < 8; i++) B.add(bbox(0.02, 0.5, 0.08, 0.004).translate(0.3, 0.12, 0).rotY(i * Math.PI / 4).translate(x + 0.38, 6.9, z), 'metal', hex(0x666c70));
    B.add(tube([[x + 0.38, 7.72, z], [x + 0.3, 8.1, z + 0.05], [x + 0.1, 8.7, z + 0.14]], 0.012, { sides: 5 }), 'dark');
    // yellow/black guard at the base
    B.add(revolve([[0.18, 0.3], [0.19, 0.3], [0.185, 1.5], [0.17, 1.5]], 12).translate(x, 0, z), 'plastic', hex(0xd4a40c));
    if (lampYaw !== null) {
      const dx = Math.cos(lampYaw), dz = Math.sin(lampYaw);
      B.add(tube([[x, 5.6, z], [x + dx * 0.5, 6.1, z + dz * 0.5], [x + dx * 1.3, 6.25, z + dz * 1.3], [x + dx * 1.7, 6.2, z + dz * 1.7]], 0.03, { sides: 6 }), 'steel', hex(0x7c8084), 'lamp arm');
      B.add(hull([{ at: -0.35, w: 0.12, h: 0.05, r: 0.02 }, { at: -0.2, w: 0.24, h: 0.1, r: 0.04 }, { at: 0.2, w: 0.26, h: 0.1, r: 0.04 }, { at: 0.35, w: 0.14, h: 0.05, r: 0.02 }], { axis: 'x' }).rotY(-lampYaw).translate(x + dx * 1.9, 6.18, z + dz * 1.9), 'metal', hex(0x8a8f94), 'lamp head');
      B.add(bbox(0.5, 0.02, 0.16, 0.008).rotY(-lampYaw).translate(x + dx * 1.9, 6.105, z + dz * 1.9), 'emit', [5, 5.6, 6.4]);
      mists.push({ p: [x + dx * 1.9, 5.9, z + dz * 1.9], c: 0xbfd8ff, s: 4.5, a: 0.22 });
      return [x + dx * 1.9, 6.05, z + dz * 1.9];
    }
  };
  const poles = [[-2.9, -3.75], [9.5, 3.75], [-11.5, 3.75], [2.9, -12.5], [13.5, -3.75]];
  const lampA = pole(...poles[0], 0.9), lampB = pole(...poles[1], Math.PI + 0.6); pole(...poles[2], -0.8); pole(...poles[3], Math.PI); pole(...poles[4], null);
  const cab = (a, b, ya, yb, drop, off = 0, rad = 0.014) => B.add(sweep(sag([poles[a][0] + off, ya, poles[a][1] + 0.14], [poles[b][0] + off, yb, poles[b][1] + 0.14], drop, 16), rad, { sides: 5 }), 'dark', hex(0x050505), 'cable');
  for (const [a, b] of [[0, 1], [0, 2], [0, 3], [1, 4], [0, 4]]) { for (const o of [-0.7, 0, 0.7]) cab(a, b, 8.8, 8.8, 0.5 + R() * 0.3, o); cab(a, b, 8.0, 8.0, 0.8, -0.5); cab(a, b, 7.0, 7.0, 1.1, 0.1, 0.022); cab(a, b, 6.6, 6.7, 1.3, 0.05, 0.03); }
  // service drops to buildings
  for (const [p, t] of [[0, [-6, 9.5, -4.5]], [0, [2.2, 7.5, -7]], [1, [6, 9, 4.5]], [1, [12, 11, 4.5]], [3, [-2.2, 9, -10]], [0, [-2.2, 11, -6.5]]]) B.add(sweep(sag([poles[p][0], 7.6, poles[p][1]], t, 0.7, 12), 0.01, { sides: 4 }), 'dark', hex(0x050505));

  await pause('vending machines');
  // vending machines (south sidewalk + alley)
  const vending = (x, z, yaw, col, glow) => {
    const T = (p) => p.rotY(yaw).translate(x, 0.15, z), w = 1.0, h = 1.83, d = 0.72;
    B.add(T(hull([{ at: 0, w: w - 0.04, h: d - 0.04, r: 0.02 }, { at: 0.06, w, h: d, r: 0.035 }, { at: h - 0.05, w, h: d, r: 0.035 }, { at: h, w: w - 0.06, h: d - 0.06, r: 0.03 }]).translate(0, 0, 0)), 'paint', hex(col), 'vending body');
    B.add(T(wall(w - 0.12, h - 0.2, [{ x: 0.06, y: 0.72, w: w - 0.24, h: 0.88, depth: 0.05, back: false }, { x: 0.1, y: 0.1, w: 0.55, h: 0.2, depth: 0.08, back: true }], 0.05).translate(-(w - 0.12) / 2, 0.1, d / 2 + 0.012)), 'paint', hex(col).map((v) => v * 0.85), 'vending front');
    B.add(T(frame(w - 0.1, h - 0.16, 0.03, 0.03).translate(0, h / 2 + 0.01, d / 2)), 'steel', hex(0xb0b4b8));
    B.add(T(uvQuad(w - 0.24, 0.88, vendCell).translate(0, 1.26, d / 2 + 0.003)), 'emitTex', [0.55, 0.6, 0.66]);
    B.add(T(quad([-0.38, 0.82, d / 2 + 0.01], [0.38, 0.82, d / 2 + 0.01], [0.38, 1.7, d / 2 + 0.01], [-0.38, 1.7, d / 2 + 0.01])), 'glass');
    B.add(T(bbox(0.16, 0.32, 0.02, 0.006).translate(0.33, 0.32, d / 2 + 0.014)), 'dark', hex(0x15171a)); B.add(T(bbox(0.05, 0.012, 0.012, 0.003).translate(0.33, 0.55, d / 2 + 0.026)), 'steel');
    B.add(T(revolve([[0, 0], [0.02, 0], [0.02, 0.008], [0, 0.01]], 8).rotX(Math.PI / 2).translate(0.33, 0.48, d / 2 + 0.025)), 'emit', [0.2, 3, 0.4]);
    B.add(T(bbox(0.5, 0.16, 0.012, 0.004).translate(-0.12, 0.22, d / 2 - 0.05)), 'dark', hex(0x0c0c0c));
    const c = Math.cos(yaw), s = Math.sin(yaw), lp = [x + s * 1.7, 1.2, z + c * 1.7]; light(lp, glow, 4, 7); mists.push({ p: [x + s * 0.6, 1.3, z + c * 0.6], c: glow, s: 3.2, a: 0.035 });
  };
  vending(-4.6, 4.05, Math.PI, 0xd8dde2, 0xcfe6ff); vending(-5.7, 4.05, Math.PI, 0xb81c1c, 0xdfeaff); vending(1.75, -9.2, -Math.PI / 2, 0x1c4fa8, 0xbfe0ff);

  await pause('bicycles');
  // bicycles
  const bicycle = (x, z, yaw, col, lean = 0.1) => {
    const T = (p) => p.rotZ(lean).rotY(yaw).translate(x, 0.15, z), wr = 0.33, c = hex(col), st = hex(0xb8bcc0);
    for (const wx of [-0.53, 0.53]) {
      B.add(T(torus(wr, 0.021, 28, 6).rotX(Math.PI / 2).translate(wx, wr + 0.02, 0)), 'dark', hex(0x0a0a0a), 'tyre'); B.add(T(torus(wr - 0.028, 0.009, 24, 4).rotX(Math.PI / 2).translate(wx, wr + 0.02, 0)), 'steel', st);
      for (let i = 0; i < 14; i++) { const a = i / 14 * Math.PI * 2; B.add(T(sweep([[wx, wr + 0.02, (i % 2 ? 0.025 : -0.025)], [wx + Math.cos(a) * (wr - 0.03), wr + 0.02 + Math.sin(a) * (wr - 0.03), 0]], 0.0025, { sides: 3, cap: false })), 'steel', st); }
      B.add(T(revolve([[0, -0.04], [0.02, -0.04], [0.028, 0], [0.02, 0.04], [0, 0.04]], 8).rotX(Math.PI / 2).translate(wx, wr + 0.02, 0)), 'steel', st);
      const fp = []; for (let i = 0; i <= 10; i++) { const a = (wx < 0 ? 0.15 : 0.05) * Math.PI + i / 10 * Math.PI * 0.75; fp.push([wx - Math.cos(a) * (wr + 0.035) * (wx < 0 ? 1 : -1), wr + 0.02 + Math.sin(a) * (wr + 0.035), 0]); }
      B.add(T(sweep(fp, 1, { profile: [[-0.003, -0.03], [0.012, -0.022], [0.012, 0.022], [-0.003, 0.03]] })), 'paint', c, 'fender');
    }
    const bb = [-0.08, 0.3, 0], seat = [-0.22, 0.78, 0], head = [0.36, 0.8, 0], rear = [-0.53, 0.35, 0], frontAx = [0.53, 0.35, 0];
    B.add(T(tube([bb, [-0.14, 0.52, 0], [-0.24, 0.86, 0]], 0.017, { sides: 6 })), 'paint', c, 'frame'); B.add(T(tube([bb, [0.1, 0.42, 0], [0.3, 0.66, 0], head], 0.018, { sides: 6 })), 'paint', c); B.add(T(tube([[-0.16, 0.6, 0], [0.08, 0.6, 0], [0.34, 0.72, 0]], 0.016, { sides: 6 })), 'paint', c);
    for (const s of [-0.04, 0.04]) { B.add(T(sweep([[bb[0], bb[1], s * 0.6], [rear[0], rear[1], s]], 0.01, { sides: 5 })), 'paint', c); B.add(T(sweep([[seat[0] + 0.02, seat[1] - 0.1, s * 0.5], [rear[0], rear[1], s]], 0.009, { sides: 5 })), 'paint', c); B.add(T(tube([[head[0], head[1] - 0.06, s * 0.6], [0.42, 0.55, s], [frontAx[0], frontAx[1], s]], 0.011, { sides: 5 })), 'steel', st); }
    B.add(T(tube([[0.34, 0.74, 0], [0.37, 0.98, 0]], 0.014, { sides: 6 })), 'steel', st); B.add(T(tube([[0.25, 1.02, -0.27], [0.33, 1.0, -0.2], [0.38, 0.98, 0], [0.33, 1.0, 0.2], [0.25, 1.02, 0.27]], 0.011, { sides: 6 })), 'steel', st, 'handlebar');
    for (const s of [-1, 1]) B.add(T(sweep([[0.25, 1.02, s * 0.27], [0.17, 1.03, s * 0.28]], 0.016, { sides: 6 })), 'dark', hex(0x111));
    // saddle: subdivided cage
    const cage = hull([{ at: -0.13, w: 0.2, h: 0.03, r: 0.01, seg: 1 }, { at: 0, w: 0.17, h: 0.07, r: 0.02, seg: 1 }, { at: 0.14, w: 0.05, h: 0.035, r: 0.01, seg: 1 }], { axis: 'x' });
    B.add(T(subdivide(cage, 2).rotY(Math.PI / 2).rotY(-Math.PI / 2).translate(-0.24, 0.9, 0)), 'dark', hex(0x15120f), 'saddle');
    // basket (wire) + chain guard + stand
    const bx = 0.52, by = 0.86; for (let i = 0; i <= 6; i++) { const t = i / 6; B.add(T(sweep([[bx - 0.14 + t * 0.3, by, -0.17], [bx - 0.12 + t * 0.26, by - 0.22, -0.14], [bx - 0.12 + t * 0.26, by - 0.22, 0.14], [bx - 0.14 + t * 0.3, by, 0.17]], 0.004, { sides: 3 })), 'steel', st); B.add(T(sweep([[bx - 0.14, by, -0.17 + t * 0.34], [bx - 0.12, by - 0.22, -0.14 + t * 0.28], [bx + 0.14, by - 0.22, -0.14 + t * 0.28], [bx + 0.16, by, -0.17 + t * 0.34]], 0.004, { sides: 3 })), 'steel', st); }
    B.add(T(sweep(fillet([[bx - 0.14, by, -0.17], [bx + 0.16, by, -0.17], [bx + 0.16, by, 0.17], [bx - 0.14, by, 0.17], [bx - 0.14, by, -0.17]], 0.03, 3), 0.007, { sides: 5 })), 'steel', st, 'basket');
    B.add(T(hull([{ at: -0.5, w: 0.02, h: 0.06, r: 0.008 }, { at: -0.1, w: 0.025, h: 0.16, r: 0.01 }, { at: 0.0, w: 0.025, h: 0.2, r: 0.01 }], { axis: 'x' }).translate(0, 0.33, 0.05)), 'paint', c, 'chain guard');
    B.add(T(sweep([[-0.45, 0.33, -0.06], [-0.4, 0.0, -0.2]], 0.008, { sides: 4 })), 'steel', st);
    B.add(T(revolve([[0, -0.004], [0.085, -0.004], [0.09, 0], [0.085, 0.004], [0, 0.004]], 16).rotX(Math.PI / 2).translate(-0.08, 0.3, 0.045)), 'steel', st, 'chainring');
    for (const s of [-1, 1]) { B.add(T(sweep([[-0.08, 0.3, s * 0.06], [-0.08 + s * 0.12, 0.3 - s * 0.11, s * 0.075]], 0.009, { sides: 5 })), 'steel', st, 'crank'); B.add(T(bbox(0.09, 0.02, 0.07, 0.006, { centre: true }).translate(-0.08 + s * 0.12, 0.3 - s * 0.11, s * 0.115)), 'dark', hex(0x111111), 'pedal'); }
  };
  bicycle(-3.4, 3.95, 0.25, 0x2a6fb0, 0.12); bicycle(-2.9, 4.05, 0.32, 0xc8c8c0, 0.14); bicycle(3.3, -5.2, Math.PI / 2 + 0.1, 0x8a1c1c, -0.1); bicycle(7.0, 4.0, 2.9, 0x2a7a4a, 0.1);

  await pause('street clutter');
  // curb mirror, cones, bollards, plants, trash bags, manholes
  B.add(tube([[2.7, 0.15, -3.9], [2.7, 2.6, -3.9], [2.62, 2.9, -3.8]], 0.035, { sides: 8 }), 'paint', hex(0xe8641a), 'mirror pole');
  B.add(revolve([[0, -0.03], [0.37, -0.03], [0.36, 0], [0.2, 0.035], [0, 0.05]], 24).rotX(Math.PI / 2 - 0.25).rotY(-2.2).translate(2.55, 3.0, -3.7), 'mirror', [1, 1, 1], 'mirror');
  B.add(torus(0.38, 0.025, 24, 6).rotX(Math.PI / 2 - 0.25).rotY(-2.2).translate(2.55, 3.0, -3.7), 'paint', hex(0xe8641a));
  for (const [x, z] of [[1.2, 3.3], [0.4, 3.2], [-2.4, -6.2]]) { B.add(revolve([[0, 0.03], [0.17, 0.03], [0.045, 0.68], [0.03, 0.7], [0, 0.7]], 14).translate(x, 0.0 + (z > 0 ? 0 : 0), z), 'paint', hex(0xe8501a), 'cone'); B.add(bbox(0.38, 0.03, 0.38, 0.01).translate(x, 0, z), 'dark', hex(0x111)); B.add(revolve([[0.118, 0.3], [0.122, 0.3], [0.098, 0.42], [0.094, 0.42]], 14).translate(x, 0, z), 'emit', [0.5, 0.5, 0.5]); }
  for (let x = -13; x <= 13; x += 2.2) for (const z of [3.2, -3.2]) { if (Math.abs(x) < 2.4 && z < 0) continue; B.add(revolve([[0, 0], [0.055, 0], [0.055, 0.78], [0.04, 0.82], [0, 0.83]], 10).translate(x + 0.3, 0.15, z), 'paint', hex(0xd8d8d0), 'bollard'); B.add(revolve([[0.057, 0.6], [0.058, 0.6], [0.058, 0.7], [0.057, 0.7]], 10).translate(x + 0.3, 0.15, z), 'emit', [0.9, 0.25, 0.05]); }
  const plant = (x, z, s = 1) => { B.add(revolve([[0, 0], [0.14 * s, 0], [0.19 * s, 0.3 * s], [0.2 * s, 0.32 * s], [0.17 * s, 0.32 * s], [0.16 * s, 0.28 * s], [0, 0.28 * s]], 12).translate(x, 0.15, z), 'pot', hex(R.pick([0x8a4a2a, 0x3a4a6a, 0x777])), 'pot');
    for (let i = 0; i < 16; i++) { const a = R() * 6.28, l = (0.35 + R() * 0.45) * s, up = 0.5 + R() * 0.9, w = 0.05 * s + R() * 0.03; B.add(grid(1, 5, (u, v) => { const d = v * l * 0.6, h = Math.sin(v * 1.9) * l * up; const wv = w * Math.sin(Math.PI * (0.15 + v * 0.85)); return [x + Math.cos(a) * d + Math.sin(a) * (u - 0.5) * wv, 0.15 + 0.3 * s + h, z + Math.sin(a) * d - Math.cos(a) * (u - 0.5) * wv]; }), 'leaf', hex(R.pick([0x1f5a2a, 0x2a6a30, 0x174a22]))); } };
  plant(3.0, -3.9, 1.1); plant(13.2, -4.1, 0.9); plant(12.7, -3.95, 1.3); plant(-1.75, -7.2, 1); plant(-1.8, -7.8, 0.8); plant(9.0, 4.1, 1.2); plant(-9.2, 4.15, 1);
  for (const [x, z, s] of [[1.75, -6.6, 1], [1.6, -7.1, 0.8], [1.8, -7.5, 1.1], [-12.2, 4.0, 1], [-12.8, 4.1, 0.85]]) { const bag = subdivide(displace(bbox(0.5 * s, 0.42 * s, 0.46 * s, 0.1, { seg: 1 }), (q) => { const n = noise3(q[0] * 9 + x, q[1] * 9, q[2] * 9 + z) - 0.5; return [q[0] * (1 + n * 0.5), q[1] * (1 + n * 0.4), q[2] * (1 + n * 0.5)]; }), 1); B.add(bag.translate(x, 0.15, z), 'bag', hex(0xb8bcc0), 'trash bag'); B.add(revolve([[0.01, 0], [0.05 * s, 0.03], [0.02, 0.05], [0.06 * s, 0.1], [0, 0.1]], 7).translate(x, 0.15 + 0.4 * s, z), 'bag', hex(0xb8bcc0)); }
  for (const [x, z] of [[-0.3, 0.6], [5.5, -1.2], [-8, 1.4], [0.5, -9]]) { const prof = [[0, 0.004], [0.06, 0.004]]; for (let i = 0; i < 5; i++) { prof.push([0.08 + i * 0.05, 0.004], [0.085 + i * 0.05, 0.009], [0.115 + i * 0.05, 0.009], [0.12 + i * 0.05, 0.004]); } prof.push([0.34, 0.004], [0.345, 0.0]); B.add(revolve(prof.reverse(), 28).translate(x, 0.001, z), 'manhole', hex(0x3a3a38), 'manhole'); }
  await pause('kerbs');
  // sidewalks and kerbs (bevelled slabs), with a gutter line
  const slab = (x0, x1, z0, z1) => { B.add(bbox(x1 - x0, 0.15, z1 - z0, 0.02).translate((x0 + x1) / 2, 0, (z0 + z1) / 2), 'paver', hex(0x77756f), 'sidewalk'); };
  slab(-15, 15, 3.0, 4.5); slab(-15, -2.0, -4.5, -3.0); slab(2.0, 15, -4.5, -3.0); slab(-2.2, -1.6, -15, -4.5); slab(1.6, 2.2, -15, -4.5);
  for (let x = -14.7; x < 15; x += 0.6) { B.add(bbox(0.58, 0.17, 0.16, 0.025).translate(x, 0, 3.02), 'concrete', hex(0x8a8882), 'kerb'); if (x < -2.3 || x > 1.9) B.add(bbox(0.58, 0.17, 0.16, 0.025).translate(x, 0, -3.02), 'concrete', hex(0x8a8882)); }

  await pause('joining the meshes');
  // lamp shadows casters come from lampA / lampB
  return { buffers: B.finish(), audit: B.audit, lights, mists, atlas: atlas.canvas, lamps: [lampA, lampB] };
}
