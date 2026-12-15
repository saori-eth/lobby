# The plate

A room with a lamp and a plate in the floor. Whoever steps onto the plate switches the lamp, on or
off, for everybody in the room. It is the example to copy for a block whose visitors change
something for each other, and the smallest one there is: one file, `main.js`.

A block's program runs at every visitor, where it draws, and once more at the block's host, where
it draws nothing: its host half. `main.js` is one text for both, and branches on `world.isHost`:

- **At the host** (`hostHalf`): it sets the shared state, `app.state = { on, toggles, by }`, and
  listens for the event `toggle`. An event is only what a visitor's copy claims, so the host half
  looks for the sender in its own `frame.others` first: a `toggle` from somebody who is not seen at
  the plate within half a second does nothing. Any other flips `on`, counts, and remembers the
  number of the visitor it came from. The host half is the one place that sees every visitor's events in one
  order, so it decides, and the state it writes reaches every copy.
- **At a visitor** (`init`, `frame`): it builds the room, sends `toggle` once for each step its own
  visitor takes onto the plate while the host answers (it reads its visitor's feet from `frame`), and lights the lamp from
  `app.state` whenever a `state` event says it changed. The visitor who stepped on the plate waits
  for the host's word like everyone else. A ring on the plate shows once the host has welcomed
  this copy (`world.me` is no longer 0), a small light hangs over everybody else in the room
  (`frame.others`), and the sign says how often the lamp was switched and by whom.
- **For everybody outside** (`outside`): the floor, three walls, the plate and the lamp as one
  mesh, with the fourth side open.

What to expect of it:

- The state belongs to one run of the host half. Edit `main.js` while the host runs, or ask
  `mv-host reload dev/blocks/plate`, and the lamp is off and the count 0 again: the host half
  started anew, and every copy was welcomed again.
- With no host half (`mv-host run --no-host-half`, or a host half that failed) nobody is welcomed:
  the ring stays hidden, the sign says "no word from the host yet", and stepping on the plate
  does nothing anybody sees. The room still stands.
- A visitor whose browser draws no inside (WebGL 2) sees the outside only and runs no copy.

    node apps/host/bin/mv-host.mjs validate dev/blocks/plate
    node apps/host/bin/mv-host.mjs status dev/blocks/plate     # program    running, epoch 1, 2 welcomed, 1 inside
    node apps/host/bin/mv-host.mjs logs dev/blocks/plate       # program-log ... "the plate is ready"

`apps/web/tests/page.mjs` (its case `plate`) walks three pages through this room against a real
host, and `apps/host/tests/load.mjs` sends its host half sixteen visitors' toggles at full rate.
The contract, `engine/program.d.ts`, says everything `world` and `app` do at both ends.
