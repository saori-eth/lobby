// Home hosts need every node for cell ownership. Reach only the node in this
// machine at its internal address, leaving the page and the public list alone.
import { readFileSync } from 'node:fs';

const [path, id, bind] = process.argv.slice(2);
const world = JSON.parse(readFileSync(path, 'utf8'));
const local = world.nodes.find((node) => node.id === id);
if (!local) throw new Error('MV_NODE_ID is missing from the world file');
local.url = `ws://${bind}`;
console.log(JSON.stringify(world));
