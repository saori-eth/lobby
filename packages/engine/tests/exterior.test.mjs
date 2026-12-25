import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as T from 'three/webgpu';
import './resolve-ts.mjs';

const { ClientStage } = await import('../systems/ClientStage.ts');
const { ClientOutsides } = await import('../systems/ClientOutsides.ts');
const { StageGeometry } = await import('../extras/block/ClientStageGeometry.ts');
const { ShapeGeometry } = await import('../extras/block/ClientShapeGeometry.ts');
const { MIRRORED } = await import('../extras/block/ClientShapeGeometry.ts');
const { fogNear } = await import('../extras/world/fog.ts');
const { Exterior } = await import('../entities/Exterior.ts');
const point = (x,y,z) => new T.Vector3(x,y,z);
const box = (x = 0, y = 1, z = 0, side = 2) => ({kind:0,finish:0,colour:0x123456,values:[x,y,z,side,side,side]});
const ray = (x=0,y=1) => new T.Ray(point(x,y,0),point(0,0,-1));
const site = (x=0,z=-6) => ({min:{x:x-2,z:z-2},size:{x:4,y:4,z:4}});
const coverage = {start:0,end:1};

function page() {
  const view = new T.PerspectiveCamera(60,1,.05,2000);
  view.position.y = 1;
  const world = {graphics:{view,rig:new T.Group()},entities:{blocks:new Map()}};
  const stage = world.stage = new ClientStage(world);
  stage.geometry = new StageGeometry(stage,new T.MeshBasicMaterial());
  const outsides = world.outsides = new ClientOutsides(world);
  return {world,stage,geometry:stage.geometry,outsides,view};
}

test('a batch has individual bounds and picks follow the host after movement, reuse and removal', () => {
  const {stage,geometry,view} = page();
  const clip = new T.Box3(point(-20,0,-20),point(20,4,0));
  const a = geometry.instance('one',9,box(),point(0,0,-5),clip,true,coverage);
  const b = geometry.instance('two',12,box(),point(0,0,-8),clip,true,coverage);
  view.updateMatrixWorld();
  geometry.update(view,false);
  assert.equal(stage.scene.children.length,1);
  assert.equal(stage.scene.children[0].geometry.instanceCount,2);
  assert.deepEqual(stage.raycast(ray()),{host:'one',instance:9,distance:4,point:point(0,1,-4)});
  assert.equal(stage.raycast(ray(),5).host,'two');
  assert.equal(stage.raycast(ray(),0,3.99),undefined);
  a.move(point(10,0,-5),clip);
  geometry.update(view,false);
  assert.equal(stage.scene.children[0].geometry.instanceCount,1);
  assert.equal(stage.raycast(ray()).instance,12);
  assert.equal(stage.raycast(ray(10)).instance,9);
  a.remove();
  a.remove();
  b.remove();
  geometry.update(view,false);
  assert.equal(geometry.size,0);
  assert.equal(stage.scene.children.length,0);
  assert.equal(geometry.stats.allocated,0);
  assert.equal(stage.raycast(ray()),undefined);
});

test('the same box clips instance pixels and exact hits, including rays inside the broad phase', () => {
  const {stage,geometry,view} = page();
  const clip = new T.Box3(point(-.5,0,-8),point(.5,4,-5));
  const handle = geometry.instance('clipped',7,box(),point(0,0,-5),clip,true,coverage);
  view.updateMatrixWorld();
  geometry.update(view,false);
  const attrs = stage.scene.children[0].geometry.attributes;
  assert.deepEqual(['getX','getY','getZ','getW'].map((of) => attrs.blockHigh[of](0)),[.5,4,-5,1]);
  // The nearest front face is at -4, nearer than the box permits.
  assert.equal(stage.raycast(ray()),undefined);
  const wider = clip.clone();
  wider.max.z = -4;
  handle.move(point(0,0,-5),wider);
  assert.equal(stage.raycast(ray()).distance,4);
  assert.equal(stage.raycast(ray(.6)),undefined);
  handle.move(point(30,0,-5),wider);
  assert.equal(geometry.size,0);
  handle.move(point(0,0,-5),wider);
  assert.equal(geometry.size,1);
  geometry.instance('round',8,{...box(),kind:3,values:[0,1,0,1,1,1]},point(3,0,-5),
    new T.Box3(point(2,0,-6),point(4,2,-4)),true,coverage);
  assert.equal(stage.raycast(ray(3.95,1.95)),undefined);
});

test('a preview needs neither a visit nor a block and yields to local claim bounds', () => {
  const {world,stage,outsides,view} = page();
  globalThis.window = {innerHeight:720,matchMedia:()=>({matches:false})};
  stage.init();
  outsides.preview('host',site(),[box()],[box(1),box(-1)]);
  assert.equal(stage.geometry.size,0);
  stage.postLateUpdate(1/60);
  assert.equal(stage.geometry.size,2);
  assert.equal(stage.raycast(ray(-1)).instance,1);
  world.entities.blocks.set('host',{...site(12),owner:'owner'});
  outsides.placed('host');
  stage.postLateUpdate(1/60);
  assert.equal(stage.raycast(ray(-1)),undefined);
  assert.equal(stage.geometry.stats.drawn,0);
  assert.equal(stage.raycast(ray(11)).host,'host');
  view.position.x = 12;
  stage.postLateUpdate(1/60);
  assert.equal(stage.geometry.stats.drawn,1);
  world.entities.blocks.delete('host');
  outsides.placed('host');
  stage.postLateUpdate(1/60);
  assert.equal(stage.raycast(ray(-1)).instance,1);
  outsides.withdraw('host');
  stage.postLateUpdate(1/60);
  assert.equal(stage.geometry.size,0);
  assert.equal(stage.geometry.stats.allocated,0);
  assert.equal(outsides.list().length,0);
});

test('a fade has complementary coverage, reverses in flight and releases inactive instances', () => {
  const {world,geometry,stage,view} = page();
  const exterior = new Exterior(world,'tower');
  exterior.place(site());
  for (const level of [0,1,2]) exterior.shapes(level,[box()]);
  const choose = (pixels,delta) => {
    view.updateMatrixWorld();
    geometry.update(view,exterior.choose(pixels,delta,true));
  };
  choose(36,.016);
  assert.equal(geometry.size,1);
  choose(290,.095);
  assert.equal(geometry.size,2);
  // What stood whole so far is cut from here on, by the material for that.
  const [attrs, ...others] = stage.scene.children.filter(({visible}) => visible).map(({geometry}) => geometry.attributes);
  assert.equal(others.length,0);
  assert.deepEqual([attrs.blockLow.getW(0),attrs.blockHigh.getW(0),attrs.blockLow.getW(1),attrs.blockHigh.getW(1)],[0,.5,.5,1]);
  choose(100,.048);
  assert.equal(geometry.size,3);
  choose(72,.19);
  assert.equal(exterior.level,1);
  assert.equal(geometry.size,1);
  choose(68,.19);
  choose(80,.19);
  assert.equal(exterior.level,0);
  assert.equal(geometry.size,1);
  exterior.destroy();
  geometry.update(view,false);
  assert.equal(stage.scene.children.length,0);
});

test('what is neither faded, nor out of its box, nor in the fog or at the end of the mirror stands whole', () => {
  const view = new T.PerspectiveCamera(60,1,.05,2000);
  view.position.y = 1;
  view.updateMatrixWorld();
  const whole = new T.MeshBasicMaterial(), cut = new T.MeshBasicMaterial(), scene = new T.Group();
  const geometry = new StageGeometry(scene,whole,cut);
  const drawn = () => scene.children.filter(({visible}) => visible).map(({material,geometry}) => [material === whole ? 'whole' : 'cut',geometry.instanceCount]).sort();
  const put = (z,{high = 4,coverage = {start:0,end:1}} = {}) => geometry.instance(`${z} ${high}`,0,box(),point(0,0,z),new T.Box3(point(-2,0,z-2),point(2,high,z+2)),true,coverage);
  const seen = () => { geometry.update(view,false); return drawn(); };
  const near = put(-10);
  assert.deepEqual(seen(),[['whole',1]]);
  const handles = [put(-20,{high:1.5})];
  assert.deepEqual(seen(),[['cut',1],['whole',1]],'the box cuts its top off');
  const fading = {start:0,end:.5};
  handles.push(put(-30,{coverage:fading}));
  assert.deepEqual(seen(),[['cut',2],['whole',1]]);
  fading.end = 1;
  geometry.update(view,true);
  assert.deepEqual(drawn(),[['cut',1],['whole',2]]);
  handles.push(put(-fogNear.value));
  assert.deepEqual(seen(),[['cut',2],['whole',2]],'the fog begins within it');
  handles.push(put(-MIRRORED));
  assert.deepEqual(seen(),[['cut',3],['whole',2]],'the mirror ends within it');
  geometry.mirrors = false;
  assert.deepEqual(seen(),[['cut',2],['whole',3]]);
  // Of anything but boxes all is drawn as if it were cut as soon as one of it is.
  const ball = (z,high) => geometry.instance(`ball ${z}`,0,{...box(),kind:3,values:[0,1,0,1,1,1]},point(3,0,z),new T.Box3(point(1,0,z-2),point(5,high,z+2)),true,coverage);
  const balls = [ball(-12,4)];
  assert.deepEqual(seen(),[['cut',2],['whole',1],['whole',3]]);
  balls.push(ball(-16,1.5));
  assert.deepEqual(seen(),[['cut',2],['cut',2],['whole',3]]);
  for (const handle of balls) handle.remove();
  assert.deepEqual(seen(),[['cut',2],['whole',3]]);
  // The fog comes nearer without the camera going anywhere.
  const before = fogNear.value;
  fogNear.value = 9;
  assert.deepEqual(seen(),[['cut',5]]);
  fogNear.value = before;
  for (const handle of [near,...handles]) handle.remove();
  geometry.update(view,false);
  assert.equal(scene.children.length,0);
});

test('drums of every taper are one draw, whose corners and normals come out as those that picking goes by', () => {
  const {stage,geometry,view} = page();
  const clip = new T.Box3(point(-50,0,-50),point(50,40,50)), templates = new ShapeGeometry();
  const drums = [[1,1],[2,.5],[.3,1.7],[1,.99]].map(([low,high],i) => ({...box(),kind:2,values:[i*2-3,0,0,i*2-3,3,.5,low,high]}));
  for (const drum of drums) geometry.instance('one',0,drum,point(0,0,-20),clip,true,coverage);
  view.updateMatrixWorld();
  geometry.update(view,false);
  const [mesh, ...others] = stage.scene.children;
  assert.equal(others.length,0);
  assert.equal(mesh.geometry.instanceCount,drums.length);
  for (const drum of drums) {
    const { geometry:exact, drawn, taper:[base,top] } = templates.place(drum,point(0,0,0),true);
    const at = new T.Vector3(), to = new T.Vector3();
    for (let i = 0; i < exact.attributes.position.count; i++) {
      at.fromBufferAttribute(drawn.attributes.position,i);
      const wide = base+(top-base)*(at.y+.5);
      assert.ok(at.set(at.x*wide,at.y,at.z*wide).distanceTo(to.fromBufferAttribute(exact.attributes.position,i)) < 1e-6);
      at.fromBufferAttribute(drawn.attributes.normal,i);
      at.y += (at.x*at.x+at.z*at.z)*(base-top);
      assert.ok(at.normalize().distanceTo(to.fromBufferAttribute(exact.attributes.normal,i)) < 1e-6);
    }
  }
  // One that ends in a point has fewer triangles, and a template of its own.
  geometry.instance('one',0,{...drums[0],values:[0,0,0,0,3,0,1,0]},point(0,0,-20),clip,true,coverage);
  geometry.update(view,false);
  assert.equal(stage.scene.children.length,2);
});

test('on a walk nothing in view is missing, though it is looked for now and then alone, and at rest nothing else is drawn', () => {
  const {stage,geometry,view} = page();
  view.aspect = 16/9; view.updateProjectionMatrix();
  geometry.mirrors = true;
  const whole = new T.Box3(point(-1e4,-1e4,-1e4),point(1e4,1e4,1e4)), boxes = [];
  const put = (x,y,z) => {
    const there = new T.Box3(point(x-1,y-1,z-1),point(x+1,y+1,z+1));
    there.handle = geometry.instance('one',boxes.length,box(x,y,z),point(0,0,0),whole,true,{start:0,end:1});
    boxes.push(there);
  };
  for (let x=-150;x<=150;x+=12) for (let z=-150;z<=150;z+=12) for (const y of [1,9]) put(x,y,z);
  /** What is drawn of them, by where it stands. */
  const drawn = () => new Set(stage.scene.children.filter((mesh) => mesh.visible).flatMap((mesh) => {
    const {rowX,rowY,rowZ} = mesh.geometry.attributes;
    return Array.from({length:mesh.geometry.instanceCount},(_,i) => [rowX.getW(i),rowY.getW(i),rowZ.getW(i)].join());
  }));
  const frustum = new T.Frustum(), turned = new T.Frustum(), clip = new T.Matrix4(), sizes = [];
  const wanted = () => {
    clip.multiplyMatrices(view.projectionMatrix,view.matrixWorldInverse);
    frustum.setFromProjectionMatrix(clip,view.coordinateSystem,view.reversedDepth);
    turned.copy(frustum);
    for (const plane of turned.planes) plane.normal.y *= -1;
    const near = (b) => Math.hypot(b.distanceToPoint(point(view.position.x,b.min.y,view.position.z)),view.position.y) < MIRRORED;
    const down = view.matrixWorld.elements[9] > 0.02;
    return boxes.filter((b) => frustum.intersectsBox(b) || (down && near(b) && turned.intersectsBox(b))).map((b) => b.getCenter(point()).toArray().join());
  };
  let [heading,pitch] = [0,0], seed = 7;
  const random = () => (seed = (Math.imul(seed,1664525)+1013904223)>>>0)/2**32;
  view.rotation.order = 'YXZ';
  let [turn,nod,speed] = [0,0,0];
  const frames = 1500;
  for (let i=0;i<frames;i++) {
    // A walk, a run or standing, turning slowly or fast, for a second at a time.
    if (i%60===0) [turn,nod,speed] = [(random()-.5)*(random()<.3?.12:.02),(random()-.5)*.01,[0,.1,.2,1][Math.floor(random()*4)]];
    heading += turn;
    pitch = T.MathUtils.clamp(pitch+nod,-1.2,1.2);
    view.rotation.set(pitch,heading,0);
    view.position.x = T.MathUtils.clamp(view.position.x-Math.sin(heading)*speed,-140,140);
    view.position.z = T.MathUtils.clamp(view.position.z-Math.cos(heading)*speed,-140,140);
    view.position.y = 1.7+Math.abs(Math.sin(i/200))*20;
    view.updateMatrixWorld();
    // All the while some come and others go, and a few do both at once.
    if (i%2) {
      const [gone] = boxes.splice(Math.floor(random()*boxes.length),1), {x,y,z} = gone.getCenter(point());
      gone.handle.remove();
      put(x+(random()<.5?0:3),y,z);
      if (i%6===1) boxes.pop().handle.remove();
    }
    geometry.update(view,false);
    const there = drawn(), missing = wanted().filter((at) => !there.has(at));
    assert.deepEqual(missing,[],`picture ${i}`);
    const all = new Set(boxes.map((b) => b.getCenter(point()).toArray().join()));
    assert.ok([...there].every((at) => all.has(at)),`picture ${i} has what is gone`);
    sizes.push(there.size);
  }
  assert.ok(geometry.stats.searches < frames/3,`${geometry.stats.searches} of ${frames}`);
  // At rest it is what the camera sees and no more, and is not looked for again.
  geometry.update(view,false);
  const {searches} = geometry.stats, rest = drawn(), exact = new Set(wanted());
  assert.ok([...rest].every((at) => exact.has(at)) || rest.size <= exact.size*1.05,`${rest.size} and ${exact.size}`);
  geometry.update(view,false);
  assert.equal(geometry.stats.searches,searches);
});

test('the renderer is told to let go of every mesh that is taken away, when a building goes and when its buffer changes', () => {
  const {stage,geometry,view} = page();
  const clip = new T.Box3(point(-20,0,-40),point(20,4,0)), met = new Set(), gone = [];
  const look = () => {
    view.updateMatrixWorld();
    geometry.update(view,false);
    for (const mesh of stage.scene.children) if (!met.has(mesh)) {
      met.add(mesh);
      mesh.addEventListener('dispose', () => gone.push(mesh));
    }
  };
  const handles = [];
  for (let i=0;i<9;i++) {
    handles.push(geometry.instance('one',i,box(i-4),point(0,0,-10),clip,true,coverage));
    look();
  }
  for (const handle of handles) handle.remove();
  look();
  assert.equal(stage.scene.children.length,0);
  assert.ok(met.size>2);
  assert.deepEqual(new Set(gone),met);
});

test('what is nearer is drawn first, from whichever end the street is seen', () => {
  const view = new T.PerspectiveCamera(60,1,.05,2000);
  view.position.y = 1;
  const scene = new T.Group(), geometry = new StageGeometry(scene,new T.MeshBasicMaterial());
  const clip = new T.Box3(point(-400,0,-400),point(400,40,400));
  const put = (z,shape) => geometry.instance('one',0,shape,point(0,0,z),clip,true,{start:0,end:1});
  const ball = {...box(),kind:3,values:[0,1,0,1,1,1]};
  for (let i = 0; i < 20; i++) { put(-200-i,ball); put(200+i,box()); }
  const look = (z,turn) => {
    view.position.z = z;
    view.rotation.y = turn;
    view.updateMatrixWorld();
    geometry.update(view,false);
    return scene.children.filter(({visible}) => visible).sort((a,b) => a.renderOrder-b.renderOrder).map((mesh) => mesh.geometry.attributes.rowZ.getW(0) < 0 ? 'balls' : 'boxes');
  };
  assert.deepEqual(look(-300,Math.PI),['balls','boxes']);
  assert.deepEqual(look(300,0),['boxes','balls']);
  assert.ok(scene.children.every(({renderOrder}) => renderOrder < 0),'before everything else that is solid');
});

function placed() {
  const buffer = new ArrayBuffer(18);
  new Int16Array(buffer,6).set([0,256,0,512,512,512]);
  return {vertices:24,triangles:12,buffer};
}

test('a checked visit survives departure but not reassignment, resizing or delisting', () => {
  const {stage,world,view,outsides} = page();
  for (const reason of ['owner','size','unlist']) {
    const block = {...site(),owner:'first'};
    world.entities.blocks.set('host',block);
    outsides.set('host',placed());
    outsides.release('host');
    outsides.prepare(view,720,1);
    assert.equal(outsides.level('host'),2);
    assert.equal(stage.raycast(ray()).distance,5);
    if (reason === 'owner') block.owner = 'other';
    if (reason === 'size') block.size = {...block.size,x:3};
    if (reason === 'unlist') world.entities.blocks.delete('host');
    outsides.placed('host');
    assert.equal(outsides.of('host'),undefined);
    assert.equal(stage.raycast(ray()),undefined);
  }
});

test('ended visits evict farthest first regardless of insertion order, leaving live visits alone', () => {
  const {world,view,outsides} = page();
  for (let i=129; i>=0; i--) {
    const host = String(i);
    world.entities.blocks.set(host,{...site(0,-6-i*5),owner:host});
    outsides.set(host,placed());
    if (i !== 129) outsides.release(host);
  }
  outsides.prepare(view,720,1);
  assert.equal(outsides.list().length,129);
  assert.equal(outsides.of('128'),undefined);
  assert.ok(outsides.of('129') && outsides.of('0'));
});

test('a wide low exterior resolves up close, including under a moving camera rig', () => {
  const {world,geometry,view,outsides} = page();
  const rig = new T.Group();
  rig.add(view);
  const plot = { min:{x:-12,z:-12}, size:{x:24,y:3,z:24} };
  world.entities.blocks.set('pavilion',plot);
  outsides.preview('pavilion',plot,[box()],[box(),box(1)]);
  outsides.shapes('pavilion',[box(),box(1),box(-1)]);
  const move = (z,delta=1) => {
    rig.position.z = z;
    outsides.prepare(view,720,delta);
    return geometry.size;
  };
  assert.equal(move(300),1);
  assert.equal(move(132),2);
  assert.equal(move(42,.095),5);
  assert.equal(move(42,.095),3);
  assert.equal(move(300),1);
});

test('the preview fades into the checked drawing even if it arrives after the camera', () => {
  const {world,geometry,view,outsides} = page();
  const plot = site();
  outsides.preview('late',plot,[box()],[box()]);
  outsides.prepare(view,720,1);
  assert.equal(geometry.size,1);
  world.entities.blocks.set('late',plot);
  outsides.set('late',placed());
  outsides.prepare(view,720,.095);
  assert.equal(geometry.size,2);
  outsides.prepare(view,720,.1);
  assert.equal(geometry.size,1);
  outsides.gone('late');
  outsides.prepare(view,720,.01);
  assert.equal(geometry.size,1);
  outsides.withdraw('late');
  assert.equal(geometry.size,0);
});

test('the skyline follows local claims, clips range, and takes away only what is gone', async () => {
  const { EventEmitter } = await import('node:events');
  const { world, outsides, view, geometry } = page();
  const network = world.network = new EventEmitter();
  const subscriptions = [];
  network.watchSkyline = cells => subscriptions.push(cells);
  world.graphics = Object.assign(new EventEmitter(), world.graphics, { viewDistance: 2000 });
  world.entities = Object.assign(new EventEmitter(), world.entities);
  outsides.init({});
  outsides.start();
  network.emit('ready');
  const bounds = Int32Array.of(2, -1020, 4, 4, 4);
  const bytes = Uint8Array.of(0, 128, 255, 63, 0, 255);
  network.emit('facade', bounds, bytes);
  const other = Int32Array.of(2, -8, 4, 4, 4);
  network.emit('facade', other, bytes);
  outsides.prepare(view, 600, .25);
  assert.equal(geometry.size, 2);
  world.graphics.viewDistance = 768;
  world.graphics.emit('horizon');
  // A distance on its way somewhere is never asked for: the node hears of where it comes to rest.
  world.graphics.viewDistance = 1024;
  world.graphics.emit('horizon');
  world.graphics.viewDistance = 768;
  world.graphics.emit('horizon');
  outsides.prepare(view, 600, .25);
  assert.deepEqual(subscriptions, [32]);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.deepEqual(subscriptions, [32, 12]);
  assert.equal(geometry.size, 1);
  world.entities.blocks.set('near', {...site(4), owner:'owner'});
  world.entities.emit('placed', 'near');
  assert.equal(outsides.list().length, 2);
  assert.ok(outsides.of('near'));
  network.emit('facade', bounds, new Uint8Array());
  assert.equal(outsides.list().length, 1);
  assert.ok(outsides.of('near'));
  world.entities.blocks.delete('near');
  world.entities.emit('placed', 'near');
  assert.equal(outsides.list().length, 1);
  assert.equal(outsides.of('near'), undefined);
  network.emit('facade', other, new Uint8Array());
  assert.equal(outsides.list().length, 0);
  assert.equal(geometry.size, 0);
});

test('a block that takes the place of another before the other is said to be gone leaves no building behind', async () => {
  const { EventEmitter } = await import('node:events');
  const { world, outsides } = page();
  const network = world.network = Object.assign(new EventEmitter(), { watchSkyline() {} });
  world.graphics = Object.assign(new EventEmitter(), world.graphics, { viewDistance: 2000 });
  world.entities = Object.assign(new EventEmitter(), world.entities);
  outsides.init({});
  outsides.start();
  const bounds = Int32Array.of(2, 2, 4, 4, 4);
  const place = (host, there) => {
    if (there) world.entities.blocks.set(host, { ...site(4, 4), owner: 'owner' });
    else world.entities.blocks.delete(host);
    world.entities.emit('placed', host);
  };
  place('one', true);
  network.emit('facade', bounds, Uint8Array.of(0, 128, 255, 63, 0, 255));
  assert.equal(outsides.list().length, 1);
  place('two', true);
  place('one', false);
  assert.equal(outsides.list().length, 1);
  assert.ok(outsides.of('two'));
  network.emit('facade', bounds, new Uint8Array());
  place('two', false);
  assert.equal(outsides.list().length, 0);
});

test('a block that moves while one of another size takes its place keeps its building', async () => {
  const { EventEmitter } = await import('node:events');
  const { world, outsides } = page();
  const network = world.network = Object.assign(new EventEmitter(), { watchSkyline() {} });
  world.graphics = Object.assign(new EventEmitter(), world.graphics, { viewDistance: 2000 });
  world.entities = Object.assign(new EventEmitter(), world.entities);
  outsides.init({});
  outsides.start();
  const bytes = Uint8Array.of(0, 128, 255, 63, 0, 255);
  const place = (host, block) => {
    world.entities.blocks.set(host, { ...block, owner: 'owner' });
    world.entities.emit('placed', host);
  };
  place('one', site(42, 4));
  network.emit('facade', Int32Array.of(40, 2, 4, 4, 4), bytes);
  place('two', { min: { x: 40, z: 2 }, size: { x: 8, y: 4, z: 8 } });
  place('one', site(12, 4));
  network.emit('facade', Int32Array.of(10, 2, 4, 4, 4), bytes);
  assert.ok(outsides.of('one'));
  network.emit('facade', Int32Array.of(40, 2, 8, 8, 4), bytes);
  assert.equal(outsides.list().length, 2);
  assert.ok(outsides.of('one') && outsides.of('two'));
});

test('a whole exterior that comes after its wait is over is drawn without asking for it again', async (t) => {
  const { EventEmitter } = await import('node:events');
  const { readFileSync } = await import('node:fs');
  const { compressExterior } = await import('../extras/block/ExteriorDetail.ts');
  const mesh = await import('../wasm/mv_mesh_web.js');
  mesh.initSync({ module: readFileSync(new URL('../wasm/mv_mesh_web_bg.wasm', import.meta.url)) });
  const { world, outsides, view, geometry } = page();
  const events = new EventEmitter();
  const on = (name, listener) => { events.on(name, listener); return () => events.off(name, listener); };
  const network = world.network = { identity: 'viewer', watchSkyline() {}, on, emit: events.emit.bind(events) };
  const asked = [];
  network.requestExterior = (x, z, hash, retry) => asked.push([x, z, hash, retry]);
  world.graphics = Object.assign(new EventEmitter(), world.graphics, { viewDistance: 350 });
  world.entities = Object.assign(new EventEmitter(), world.entities);
  outsides.init({});
  outsides.start();
  network.emit('ready');
  // The timers stand still but for `tick`. The page's own turns go by the clock, which goes on.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const turns = async (until) => {
    for (const end = performance.now() + 2000; !until() && performance.now() < end;) {
      view.updateMatrixWorld();
      outsides.prepare(view, 600, .25);
      await new Promise(setImmediate);
    }
    assert.ok(until());
  };
  const still = (ms) => { const end = performance.now() + ms; return () => performance.now() > end; };

  const [bounds, hash] = [Int32Array.of(-2, -8, 4, 4, 4), 'ab'.repeat(32)];
  // The preview has one solid and the whole exterior two: the middle of each, then its sides, in 1/256 m.
  const raw = new Uint8Array(36);
  for (const [i, solid] of [[-256, 256, 0, 256, 512, 512], [256, 256, 0, 256, 512, 512]].entries()) {
    solid.forEach((value, k) => new DataView(raw.buffer).setInt16(18 * i + 6 + 2 * k, value, true));
  }
  const { exterior: bytes } = await compressExterior(raw);
  network.emit('facade', bounds, Uint8Array.of(0, 128, 255, 63, 0, 255), hash);
  const drawn = () => geometry.size === 2;
  await turns(() => asked.length === 1);
  t.mock.timers.tick(12_000);
  // What comes for another drawing, or for another corner, is not it.
  await turns(still(20));
  network.emit('exterior', bounds, 'cd'.repeat(32), bytes);
  network.emit('exterior', Int32Array.of(-3, -8, 4, 4, 4), hash, bytes);
  await turns(still(200));
  assert.ok(!drawn() && asked.length === 1);
  network.emit('exterior', bounds, hash, bytes);
  await turns(drawn);
  assert.deepEqual(asked, [[-2, -8, hash, false]]);
});

test('the close drawing survives mixed record lengths and stays within both size limits', async () => {
  const { compressExterior, expandExterior } = await import('../extras/block/ExteriorDetail.ts');
  const { exteriorReport } = await import('../extras/block/ExteriorReport.ts');
  const { deflateSync } = await import('node:zlib');
  const raw = Uint8Array.from([18,22,22,18,74].flatMap((size, kind) => {
    const record = Array.from({ length: size }, (_, i) => kind + i);
    record[5] = kind === 4 ? 16 : 0;
    return record;
  }));
  const { exterior: packed, compressedBytes } = await compressExterior(raw);
  assert.equal(compressedBytes, packed.length);
  assert.equal(exteriorReport(16384).refused, false);
  assert.equal(exteriorReport(16385).refused, true);
  assert.equal(exteriorReport(undefined), undefined);
  assert.equal(exteriorReport(0), undefined);
  assert.match(exteriorReport(16385).text, /at least 1 byte\./);
  assert.equal(exteriorReport(null).refused, true);
  assert.match(exteriorReport(null).text, /unavailable/);
  assert.deepEqual(await expandExterior(packed), { shapes: raw, sheets: [] });
  assert.deepEqual(await compressExterior(raw.slice(0, -1)), { compressedBytes: null });
  assert.deepEqual(await compressExterior(new Uint8Array(4097 * 18)), { compressedBytes: null });
  // Boxes that have nothing in common fit, and outlines of 16 points that have nothing in common do not.
  const noise = (kind, points, size) => {
    const noisy = new Uint8Array(512 * size);
    for (let i = 0; i < noisy.length; i += size) {
      noisy.set([kind, 0, 0, 0, 0, points], i);
      crypto.getRandomValues(noisy.subarray(i + 6, i + size));
    }
    return noisy;
  };
  const boxes = await compressExterior(noise(0, 0, 18));
  assert.ok(boxes.compressedBytes > 2048 && boxes.exterior.length === boxes.compressedBytes);
  const over = await compressExterior(noise(4, 16, 74));
  assert.ok(over.compressedBytes > 16384);
  assert.equal(over.exterior, undefined);
  await assert.rejects(expandExterior(new Uint8Array(16385)), /length/);
  await assert.rejects(expandExterior(deflateSync(new Uint8Array(4096 * 74 + 4096 + 3))), /Oversized/);
  await assert.rejects(expandExterior(deflateSync(Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0))), /length/);
  await assert.rejects(expandExterior(deflateSync(Uint8Array.of(1, 0, 4, 0, 0, 0, 0, 17))), /shape/);
});

test('a passive drawing fades back to the preview and releases its full layer', () => {
  const { world, geometry } = page();
  const exterior = new Exterior(world, 'passive');
  exterior.place(site());
  exterior.shapes(0, [box()]);
  exterior.shapes(2, [box(), box(1)]);
  exterior.closeDetail = true;
  exterior.choose(20, 1, true);
  assert.equal(geometry.size, 2);
  assert.equal(exterior.inCloseRange(54), true);
  exterior.closeDetail = false;
  exterior.choose(300, .095, true);
  assert.equal(geometry.size, 3);
  exterior.choose(300, .1, true);
  assert.equal(geometry.size, 1);
  assert.equal(exterior.hasFull, false);
  assert.equal(exterior.inCloseRange(51), false);
  assert.equal(exterior.inCloseRange(50), true);
});
