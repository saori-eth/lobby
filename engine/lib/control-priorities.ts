/** Who has the person's keys and their view first (`Controls.bind` in ../systems/Controls): the highest. */
export const ControlPriorities = {
  /** The person at the page, and what the page itself does with a key. */
  PLAYER: 0,
  /** The program of the block they are in, while it holds them. */
  PROGRAM: 1,
} as const;
