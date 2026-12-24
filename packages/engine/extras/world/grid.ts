/**
 * The side of a cell of the world's grid in metres (`mv_proto::CELL_SIZE_M`): what a peer is told about goes by
 * the cells it can see. A block is listed in every cell it reaches into.
 */
export const CELL_SIZE = 64;

/** The side of a district of the world's grid in metres (`mv_proto::DISTRICT_SIZE_M`). A block lies inside one district, and avenues run between them. */
export const DISTRICT_SIZE = 256;

/** How far the ground goes on around the player, from one end to the other, in metres. */
export const GROUND_SIZE = 18000;
