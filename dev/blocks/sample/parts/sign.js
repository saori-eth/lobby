// A sign: a board on a short post, in a box of `size`, with `word` written on the board.
//
// main.js turns the sign an eighth of a turn and draws it at half size, with mesh.push() and
// mesh.pushScale() around its call. A drawing function is told neither: whatever it writes is moved,
// turned and scaled by the pushes that are open. So the sign is made to fit its box at any turn: a
// little narrower than the box's shorter side, which is the widest a thing can be and still turn
// inside the box.
//
// There are no textures, so the word is made of small lit squares.

// Letters three squares wide and five high. A digit is one row, from the top: 4 is the left
// square, 2 the middle one, 1 the right one. Tables like this belong at the top level of a file,
// which runs once when the program is loaded.
const FONT = {
  A: '25755', B: '65656', C: '34443', D: '65556', E: '74647', F: '74644', G: '34553', H: '55755', I: '72227',
  J: '11152', K: '55655', L: '44447', M: '57755', N: '75555', O: '25552', P: '65644', Q: '25573', R: '65655',
  S: '34216', T: '72222', U: '55557', V: '55552', W: '55775', X: '55255', Y: '55222', Z: '71247',
  0: '75557', 1: '26227', 2: '61247', 3: '61216', 4: '55711', 5: '74616', 6: '34757', 7: '71222', 8: '75757', 9: '75716',
};

export function sign(mesh, size, word) {
  word = String(word ?? '').toUpperCase();
  const [w, h, d] = size;
  const width = Math.min(w, d) * 0.95;
  const height = Math.min(width * 0.3, h / 2);
  const post = h - height - 0.02;
  const thick = 0.06;
  const wood = 0x6b4a2f;
  const lit = { colour: 0xfff2c4, kind: 'glow' };

  mesh.box(0, post / 2, 0, 0.08, post, 0.08, { colour: wood, shade: 0.8 });
  mesh.box(0, post + height / 2, 0, width, height, thick, wood);

  // The front of a thing is -Z. Turn half round and stand just in front of the board, so that
  // from here on +X runs to the reader's right and the squares face the reader.
  const columns = Math.max(1, word.length * 4 - 1);
  const square = Math.min((width * 0.9) / columns, (height * 0.7) / 5);
  mesh.push(0, post + height / 2, -thick / 2 - 0.004, Math.PI);
  [...word].forEach((letter, n) => {
    const rows = FONT[letter];
    if (!rows) return; // a space, or a letter the table does not have
    for (let row = 0; row < 5; row++) {
      for (let column = 0; column < 3; column++) {
        if (!((Number(rows[row]) >> (2 - column)) & 1)) continue;
        const x = (n * 4 + column - columns / 2) * square;
        const y = (1.5 - row) * square;
        // Four corners, anticlockwise as the reader sees them.
        mesh.quad([x, y, 0], [x + square, y, 0], [x + square, y + square, 0], [x, y + square, 0], lit);
      }
    }
  });
  mesh.pop();
}
