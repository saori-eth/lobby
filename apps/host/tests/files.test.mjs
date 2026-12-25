// The block's files and visitors' links over HTTPS (../src/files.ts, ../src/sockets.ts) and the certificate a host gets itself (../src/acme.ts), against an authority
// that is this process (./fixtures/authority.mjs). Everything is on the loopback, which is said to be public.

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { connect as connectHttp2 } from 'node:http2';
import https from 'node:https';
import { connect as connectTcp, createServer as createTcpServer } from 'node:net';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { connect as connectTls } from 'node:tls';
import { WebSocket } from 'ws';

import { freePort } from '../../../packages/engine/tests/node.mjs';
import { certificateFor } from '../src/acme.ts';
import { Refusal } from '../src/errors.ts';
import { defaultCertificates, serveFiles, shareFiles } from '../src/files.ts';
import { authority, newKey } from './fixtures/authority.mjs';
import { tempDir, until } from './helpers.mjs';

const HOUR = 60 * 60 * 1000;
const ADDRESS = '127.0.0.1';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** A host's files, by a name each; the host gives a new copy of them each time, as the client's module does. */
function block(...sizes) {
  const files = new Map(sizes.map((size) => randomBytes(size)).map((bytes) => [digest(bytes), bytes]));
  return { names: [...files.keys()], files, blob: (name) => (files.has(name) ? new Uint8Array(files.get(name)) : undefined) };
}

/** Serves `blob` as `options` say. `said` is what the host was told, and `now` the last of it once there is one. */
async function serving(t, options, { blob = () => undefined, admits = () => undefined, bind = ADDRESS, port, announce, limited = false } = {}) {
  const said = [];
  const files = await serveFiles({ how: 'auto', isPublic: () => true, ...options }, { rtc: { bind, port, announce }, limited, blob, admits, said: (now) => void said.push(now) });
  t.after(() => files.stop());
  return { files, said, now: async () => (await until(() => said.length > 0), said.at(-1)) };
}

/** Asks for `path` over HTTP/2, or over HTTP/1.1. */
async function get(address, path, { method = 'GET', plain = false, headers: sent = {} } = {}) {
  if (plain) {
    const { get: ask } = address.startsWith('https') ? https : http;
    return new Promise((done, failed) => {
      ask(address + path, { method, headers: sent, rejectUnauthorized: false, agent: false }, async (response) => {
        const parts = [];
        for await (const part of response) parts.push(part);
        done({ status: response.statusCode, headers: response.headers, body: Buffer.concat(parts) });
      }).on('error', failed);
    });
  }
  const session = connectHttp2(address, { rejectUnauthorized: false });
  try {
    return await new Promise((done, failed) => {
      session.on('error', failed);
      const request = session.request({ ':path': path, ':method': method });
      const parts = [];
      let headers;
      request.on('response', (given) => (headers = given));
      request.on('data', (part) => parts.push(part));
      request.on('error', failed);
      request.on('end', () => done({ status: headers[':status'], headers, body: Buffer.concat(parts) }));
    });
  } finally {
    session.destroy();
  }
}

/** The digest of the certificate that is shown at a port. */
const shown = (port) =>
  new Promise((done, failed) => {
    const socket = connectTls({ host: ADDRESS, port, rejectUnauthorized: false, ALPNProtocols: ['h2'] }, () => {
      done(socket.getPeerCertificate().fingerprint256);
      socket.destroy();
    });
    socket.on('error', failed);
  });

/** Puts a certificate into `folder` that ends in `left` milliseconds of the `life` it had. */
async function put(folder, left, life = 160 * HOUR) {
  const key = newKey();
  const file = join(folder, ADDRESS, 'certificate.pem');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, key.export({ type: 'pkcs8', format: 'pem' }) + certificateFor(ADDRESS, key, key, Date.now() + left - life, Date.now() + left), { mode: 0o600 });
  return file;
}

test('a host with a public address gets itself a certificate, keeps it, and serves its files by their names', async (t) => {
  const [folder, port] = [await tempDir(t), await freePort()];
  const { directory, asked } = await authority(t, { port });
  const { names, files: held, blob } = block(5_000_000, 40, 0);
  const first = await serving(t, { folder, port, directory }, { blob });
  assert.match(first.files.status().reason, /^a certificate for 127\.0\.0\.1 is being asked for$/);

  const now = await first.now();
  assert.equal(now.reason, null, now.reason);
  assert.equal(now.address, `https://${ADDRESS}:${port}`);
  assert.ok(Math.abs(now.until - Date.now() - 160 * HOUR) < 60_000);
  assert.deepEqual(asked.map(({ identifiers, profile }) => ({ identifiers, profile })), [{ identifiers: [{ type: 'ip', value: ADDRESS }], profile: 'shortlived' }]);

  for (const plain of [false, true]) {
    for (const name of names) {
      const { status, headers, body } = await get(now.address, `/${name}`, { plain });
      assert.deepEqual([status, digest(body)], [200, name]);
      assert.equal(headers['access-control-allow-origin'], '*');
      assert.equal(headers['content-length'], String(held.get(name).length));
      assert.match(headers['cache-control'], /immutable/);
      assert.equal(headers['x-content-type-options'], 'nosniff');
    }
    for (const path of ['/', `/${'ab'.repeat(32)}`, `/${names[0].toUpperCase()}`, `/${names[0]}/`, `/${names[0]}?x`, '/../../etc/passwd']) {
      const { status, headers, body } = await get(now.address, path, { plain });
      assert.deepEqual([path, status, body.length, headers['cache-control']], [path, 404, 0, 'no-store']);
    }
    const head = await get(now.address, `/${names[0]}`, { plain, method: 'HEAD' });
    assert.deepEqual([head.status, head.headers['content-length'], head.body.length], [200, '5000000', 0]);
    assert.equal((await get(now.address, `/${names[0]}`, { plain, method: 'POST' })).status, 405);
  }
  assert.deepEqual([first.files.status().files, first.files.status().bytes], [6, 2 * 5_000_040]);

  // What is kept is for the host's owner alone, and there is nothing half written beside it.
  const kept = join(folder, ADDRESS);
  assert.deepEqual((await readdir(kept)).sort(), ['account.pem', 'asked', 'certificate.pem', 'holder']);
  if (process.platform !== 'win32') for (const file of await readdir(kept)) assert.equal((await stat(join(kept, file))).mode & 0o777, 0o600, file);

  // A host that is started again has all it needs.
  await first.files.stop();
  await assert.rejects(get(now.address, `/${names[0]}`));
  const again = await serving(t, { folder, port, directory }, { blob });
  assert.deepEqual(await again.now(), now);
  assert.equal(asked.length, 1);
});

test('a certificate is renewed when half of it is over, and the old one is served until the new one is there', async (t) => {
  const [folder, port] = [await tempDir(t), await freePort()];
  await put(folder, 70 * HOUR);
  const { directory, asked } = await authority(t, { port });
  const { said } = await serving(t, { folder, port, directory });
  await until(() => said.length === 2);
  assert.deepEqual(said.map(({ address, until: end }) => [address, Math.round((end - Date.now()) / HOUR)]), [[`https://${ADDRESS}:${port}`, 70], [`https://${ADDRESS}:${port}`, 160]]);
  assert.equal(asked.length, 1);
  const { raw } = await new Promise((done) => {
    const socket = connectTls({ host: ADDRESS, port, rejectUnauthorized: false }, () => (done(socket.getPeerCertificate()), socket.destroy()));
  });
  assert.ok((await readFile(join(folder, ADDRESS, 'certificate.pem'), 'utf8')).replace(/\s/g, '').includes(raw.toString('base64')));
});

test('a certificate that has run out is not served, and one for something else is not taken', async (t) => {
  for (const spoil of [async (folder) => put(folder, -HOUR), async (folder) => writeFile(await put(folder, 90 * HOUR), 'no certificate')]) {
    const [folder, port] = [await tempDir(t), await freePort()];
    await spoil(folder);
    const { directory, answers } = await authority(t, { port });
    answers.refuse = { kind: 'rateLimited', detail: 'too many for today\u001b[2J' };
    const { now, files } = await serving(t, { folder, port, directory });
    const { address, reason } = await now();
    assert.equal(address, null);
    // The authority's words are written so that they do nothing to a terminal.
    assert.match(reason, /gave no certificate for 127\.0\.0\.1: too many for today/);
    assert.ok(!reason.includes('\u001b'));
    await files.stop();
  }
});

test('a port nobody reaches from outside is said to be what is wrong, and a host that is started over and over does not ask each time', async (t) => {
  const [folder, port, closed] = [await tempDir(t), await freePort(), await freePort()];
  // The authority looks at another port than the host has, which is what a firewall comes to.
  const { directory, asked } = await authority(t, { port: closed });
  const first = await serving(t, { folder, port, directory });
  assert.match((await first.now()).reason, new RegExp(`does not reach this host at TCP port ${port} of 127\\.0\\.0\\.1: open that port in the server's firewall and its provider's`));
  await first.files.stop();
  const again = await serving(t, { folder, port, directory });
  assert.match((await again.now()).reason, /was asked for a certificate a moment ago/);
  await again.files.stop();
  assert.equal(asked.length, 1);
  // Two minutes later it does, with the account it has.
  await utimes(join(folder, ADDRESS, 'asked'), new Date(), new Date(Date.now() - 121_000));
  const later = await serving(t, { folder, port, directory });
  assert.match((await later.now()).reason, /does not reach this host/);
  assert.equal(asked.length, 2);
  assert.equal(asked[0].account, asked[1].account);
});

test('a second host of the machine serves at the port of its links, with the certificate that is kept', async (t) => {
  const [folder, port, links] = [await tempDir(t), await freePort(), await freePort()];
  const { directory } = await authority(t, { port });
  const one = await serving(t, { folder, port, directory });
  await one.now();
  const { names, blob } = block(100);
  const other = await serving(t, { folder, port, directory }, { port: links, blob });
  assert.equal((await other.now()).address, `https://${ADDRESS}:${links}`);
  assert.equal(digest((await get(`https://${ADDRESS}:${links}`, `/${names[0]}`)).body), names[0]);
  assert.equal(await shown(links), await shown(port));

  // Without a port of its own it says what is in the way, and also where the port is not another host's.
  const third = await serving(t, { folder, port, directory });
  const { reason } = await third.now();
  await writeFile(join(folder, ADDRESS, 'holder'), '1');
  const fourth = await serving(t, { folder, port, directory });
  assert.match((await fourth.now()).reason, new RegExp(`^port ${port} is for another mv-host of this machine\\. .*--rtc-bind`));
  assert.match(reason, new RegExp(`^port ${port} is another program's\\. If it is a web server, .*--files <port>@<https url>\\. If it is another mv-host, .*--rtc-bind`));
});

test('the host that had the port last has it again when the hosts of a machine start in another order, and another once it stays away', async (t) => {
  const [folder, port, first, second] = [await tempDir(t), await freePort(), await freePort(), await freePort()];
  await put(folder, 150 * HOUR);
  const { names, blob } = block(100);
  const one = await serving(t, { folder, port }, { port: first, blob });
  assert.equal((await one.now()).address, `https://${ADDRESS}:${port}`);
  await one.files.stop();

  // The other one comes first now, and leaves the port alone.
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  const other = await serving(t, { folder, port }, { port: second, blob });
  assert.equal((await other.now()).address, `https://${ADDRESS}:${second}`);
  const again = await serving(t, { folder, port }, { port: first, blob });
  assert.equal((await again.now()).address, `https://${ADDRESS}:${port}`);
  assert.equal((await get(`https://${ADDRESS}:${port}`, `/${names[0]}`)).status, 200);

  // It is gone for good.
  await again.files.stop();
  t.mock.timers.tick(2 * 60_000);
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(other.said.length, 1);
  t.mock.timers.tick(2 * 60_000);
  await until(() => other.said.at(-1).address === `https://${ADDRESS}:${port}`);
  assert.equal(await readFile(join(folder, ADDRESS, 'holder'), 'utf8'), String(second));
});

test('behind a web server the files are served by plain HTTP on the loopback, under any path', async (t) => {
  const port = await freePort();
  const { names, blob } = block(20_000_000);
  const { now, files } = await serving(t, { how: { port, url: 'https://example.com/lamp' }, folder: '/nowhere' }, { blob });
  assert.deepEqual(await now(), { address: 'https://example.com/lamp', until: null, reason: null });
  // Everybody comes from the web server here, so nobody it says nothing of is held to what one address may take.
  for (let i = 0; i < 5; i += 1) {
    const { status, body } = await get(`http://${ADDRESS}:${port}`, `/lamp/${names[0]}`, { plain: true });
    assert.deepEqual([status, digest(body)], [200, names[0]]);
  }
  // Whom it names is, by the last address there: the ones before it are the visitor's own words.
  const takes = async (told) => (await get(`http://${ADDRESS}:${port}`, `/lamp/${names[0]}`, { plain: true, headers: { 'x-forwarded-for': told } })).status;
  // Thirteen of these are what one address may take at once.
  const statuses = [await takes('203.0.113.7')];
  for (let i = 0; i < 13; i += 1) statuses.push(await takes(`${i}.1.1.1,${i % 2 ? ' ' : ''}203.0.113.7`));
  assert.deepEqual(statuses, [...Array(13).fill(200), 429]);
  assert.deepEqual([await takes('203.0.113.8'), await takes('nobody')], [200, 200]);
  await assert.rejects(serveFiles({ how: { port, url: 'https://example.com/lamp' }, folder: '/nowhere' }, { rtc: { bind: ADDRESS }, limited: false, blob, admits() {}, said() {} }), (error) => {
    assert.ok(error instanceof Refusal);
    assert.equal(error.message, `--files: port ${port} of 127.0.0.1 cannot be had (EADDRINUSE)`);
    return true;
  });
  await files.stop();
});

test('where files cannot or may not go over HTTPS nobody is asked for anything, and the reason is said', async (t) => {
  const folder = await tempDir(t);
  const { directory, asked } = await authority(t, { port: 1 });
  const reasonOf = async (options, host) => (await (await serving(t, { folder, directory, ...options }, host)).now()).reason;
  assert.equal(await reasonOf({ how: 'off' }), '--files off');
  // By the rule a host goes by when nobody says otherwise.
  assert.match(await reasonOf({ isPublic: undefined }, { bind: '192.168.1.20' }), /^this machine's address, 192\.168\.1\.20, is not a public one/);
  assert.match(await reasonOf({ isPublic: undefined }, { bind: '172.26.4.18', announce: '100.64.0.1' }), /^this machine's address, 100\.64\.0\.1, /);
  assert.match(await reasonOf({}, { bind: '2001:db8::1' }), /not a public one of IPv4/);
  // A service's user may have no home (systemd's DynamicUser). Behind a web server the host needs none.
  const homeless = defaultCertificates({}, () => undefined);
  assert.equal(homeless, undefined);
  assert.match(await reasonOf({ folder: homeless }), /^this user has no home folder .* Set XDG_DATA_HOME/);
  assert.equal(await reasonOf({ how: { port: await freePort(), url: 'https://example.com/garden' }, folder: homeless }), null);
  assert.deepEqual([asked, await readdir(folder)], [[], []]);
  assert.equal(defaultCertificates({ HOME: '/home/me' }), join('/home/me', '.local', 'share', 'metaverse', 'https'));
  assert.equal(defaultCertificates({ HOME: '/home/me', XDG_DATA_HOME: '/data' }), join('/data', 'metaverse', 'https'));
});

test('one address may take the largest block four times over at once and no more, and what is taken in part is no fault', async (t) => {
  const [folder, port] = [await tempDir(t), await freePort()];
  await put(folder, 150 * HOUR);
  const { names, blob } = block(16 * 1024 * 1024);
  const { now, files } = await serving(t, { folder, port }, { blob });
  const { address } = await now();

  // Somebody asks, reads a little and leaves.
  await new Promise((done) => {
    const request = https.get(`${address}/${names[0]}`, { rejectUnauthorized: false, agent: false }, (response) => response.once('data', () => (request.destroy(), done())));
    request.on('error', () => {});
  });
  // The largest block is four of the largest file.
  const taken = [];
  for (let i = 0; i < 16; i += 1) taken.push((await get(address, `/${names[0]}`)).status);
  assert.deepEqual(taken, [...Array(15).fill(200), 429]);
  const refused = await get(address, `/${names[0]}`);
  assert.deepEqual([refused.status, refused.headers['access-control-allow-origin'], refused.headers['retry-after']], [429, '*', '60']);

  // What is no request ends its own connection.
  await new Promise((done) => {
    const socket = connectTls({ host: ADDRESS, port, rejectUnauthorized: false }, () => socket.write('\0\0nothing\r\n\r\n'));
    socket.on('error', () => {}).on('close', done);
    socket.resume();
  });
  assert.equal((await get(address, '/')).status, 404);

  // A connection that stands open does not hold the host up, and the port is free after it.
  const open = connectTls({ host: ADDRESS, port, rejectUnauthorized: false }).on('error', () => {});
  await new Promise((done) => open.once('secureConnect', done));
  await files.stop();
  const next = createTcpServer();
  await new Promise((done, failed) => next.on('error', failed).listen(port, ADDRESS, done));
  next.close();
});

test('one address takes no more than its share of the connections, and no file is read for one that may not take it', async (t) => {
  const [folder, port] = [await tempDir(t), await freePort()];
  await put(folder, 150 * HOUR);
  const { names, blob } = block(16 * 1024 * 1024);
  let read = 0;
  const { now } = await serving(t, { folder, port }, { blob: (name) => (blob(name) === undefined ? undefined : ((read += 1), blob(name))) });
  const { address } = await now();

  // Another address of the loopback is another visitor.
  const silent = Array.from({ length: 40 }, () => connectTcp({ host: ADDRESS, port, localAddress: '127.0.0.2' }).on('error', () => {}));
  t.after(() => silent.forEach((socket) => socket.destroy()));
  const open = () => silent.filter((socket) => socket.readyState === 'open').length;
  for (const socket of silent) socket.resume();
  await until(() => open() === 32);
  assert.equal((await get(address, '/')).status, 404, 'somebody else is not kept out');
  silent.splice(0).forEach((socket) => socket.destroy());

  const statuses = [];
  for (let i = 0; i < 16; i += 1) statuses.push((await get(address, `/${names[0]}`)).status);
  assert.deepEqual(statuses, Array(16).fill(200));
  read = 0;
  for (const method of ['GET', 'HEAD']) assert.equal((await get(address, `/${names[0]}`, { method })).status, 429);
  assert.equal(read, 0);
});

/** Asks for a WebSocket at `url` as a visitor's frame does. It gives the socket once it is open, or the status that came instead. */
const visit = (url, protocols) =>
  new Promise((done, failed) => {
    const socket = new WebSocket(url.replace(/^http/, 'ws'), protocols, { rejectUnauthorized: false, localAddress: '127.0.0.3' });
    socket.on('open', () => done(socket)).on('unexpected-response', (_, { statusCode }) => done(statusCode)).on('error', failed);
  });

test('a visitor who is waited for gets a WebSocket for its link, and nobody else', async (t) => {
  const [folder, port, own] = [await tempDir(t), await freePort(), await freePort()];
  await put(folder, 150 * HOUR);
  const heard = [];
  let link;
  const asked = [];
  const admits = (secret) => {
    asked.push(secret);
    if (secret !== 'known') return undefined;
    return { opened: (socket) => (link = socket), message: (bytes) => heard.push([...bytes]), closed: () => heard.push('closed') };
  };
  const { names, blob } = block(1000);
  const { now, files } = await serving(t, { folder, port }, { blob, admits });
  const web = await serving(t, { how: { port: own, url: 'https://example.com/lamp' }, folder }, { blob, admits });
  await now();

  for (const [url, stop] of [[`https://${ADDRESS}:${port}/link`, () => files.stop()], [`http://${ADDRESS}:${own}/lamp/link`, () => web.files.stop()]]) {
    asked.length = 0;
    assert.equal(await visit(url, ['mv-link', 'stranger']), 403);
    assert.deepEqual(asked, ['stranger']);
    for (const [other, protocols] of [[url, []], [url, ['known']], [url, ['known', 'mv-link']], [`${url}s`, ['mv-link', 'known']], [url.replace(/link$/, names[0]), ['mv-link', 'known']]]) {
      assert.equal(await visit(other, protocols), 403, `${other} ${protocols}`);
    }

    const visitor = await visit(url, ['mv-link', 'known']);
    assert.equal(visitor.protocol, 'mv-link');
    visitor.send(Uint8Array.of(0, 1, 2));
    await until(() => heard.length === 1);
    assert.deepEqual(heard.splice(0), [[0, 1, 2]]);
    const came = [];
    visitor.on('message', (data, binary) => came.push([...data, binary]));
    let gone = 0;
    link.send(Uint8Array.of(2, 3), () => (gone += 1));
    await until(() => came.length === 1 && gone === 1);
    assert.deepEqual([came, link.queued()], [[[2, 3, true]], 0]);
    assert.equal((await get(url.replace(/\/link$/, ''), `/${names[0]}`, { plain: true })).status, 200, 'the files are there beside it');

    // One that is longer than any peer sends ends the link, and so does the end of the host.
    visitor.send(new Uint8Array(64 * 1024 + 2));
    await until(() => heard.length === 1);
    assert.deepEqual(heard.splice(0), ['closed']);
    const next = await visit(url, ['mv-link', 'known']);
    const closed = new Promise((done) => next.on('close', done));
    await stop();
    await closed;
    await until(() => heard.length === 1);
    heard.length = 0;
  }
});

test('open links do not count against what one address may have, and a host that limits what it sends has links there and no files', async (t) => {
  const [folder, port] = [await tempDir(t), await freePort()];
  await put(folder, 150 * HOUR);
  const { names, blob } = block(1000);
  const { now } = await serving(t, { folder, port }, { blob, limited: true, admits: () => ({ opened() {}, message() {}, closed() {} }) });
  const { address, reason } = await now();
  assert.equal(address, `https://${ADDRESS}:${port}`);
  assert.match(reason, /^files go over the links/);
  assert.equal((await get(address, `/${names[0]}`)).status, 404);
  const visitors = [];
  for (let i = 0; i < 40; i += 1) visitors.push(await visit(`${address}/link`, ['mv-link', 'known']));
  assert.ok(visitors.every((visitor) => visitor instanceof WebSocket));
  for (const visitor of visitors) visitor.terminate();
});

test('several hosts share one address, each under its name, and one that stops or may send no more leaves the others alone', async (t) => {
  const [folder, port, own] = [await tempDir(t), await freePort(), await freePort()];
  await put(folder, 150 * HOUR);
  const rtc = { bind: ADDRESS, port: undefined, announce: undefined };
  /** One host at a shared address, and what it was told. */
  const joining = async (shared, name, more = {}) => {
    const [said, heard, links] = [[], [], []];
    const { names, blob } = block(20_000_000);
    const hears = { opened: (socket) => links.push(socket), message: (bytes) => heard.push([...bytes]), closed: () => heard.push('closed') };
    const files = await shared.serves(name)({ rtc, limited: false, blob, admits: (secret) => (secret === name ? hears : undefined), said: (now) => void said.push(now), ...more });
    return { name, files, said, heard, file: names[0] };
  };
  for (const [options, at, under] of [
    [{ how: 'auto', isPublic: () => true, folder, port }, `https://${ADDRESS}:${port}`, `https://${ADDRESS}:${port}`],
    [{ how: { port: own, url: 'https://example.com/blocks' }, folder }, `http://${ADDRESS}:${own}/blocks`, 'https://example.com/blocks'],
  ]) {
    const shared = await shareFiles(options, rtc);
    t.after(() => shared.stop());
    let closed = false;
    const lamp = await joining(shared, 'lamp', { closed: () => closed });
    const garden = await joining(shared, 'garden');
    const slow = await joining(shared, 'slow', { limited: true });
    for (const each of [lamp, garden, slow]) {
      await until(() => each.said.at(-1)?.address === `${under}/${each.name}`);
      assert.equal(each.files.status().address, `${under}/${each.name}`);
    }
    assert.match(slow.said.at(-1).reason, /^files go over the links/);
    assert.equal(shared.status().address, under);

    const status = async ({ name }, { file }) => (await get(at, `${at.startsWith('https') ? '' : '/blocks'}/${name}/${file}`, { plain: true })).status;
    assert.deepEqual([await status(lamp, lamp), await status(garden, garden)], [200, 200]);
    assert.deepEqual([await status(lamp, garden), await status(slow, slow), await status({ name: 'absent' }, lamp), await status({ name: '' }, lamp)], [404, 404, 404, 404]);
    // Each counts what it sent, and only that.
    assert.deepEqual([lamp, garden, slow].map(({ files }) => files.status().bytes), [20_000_000, 20_000_000, 0]);

    const links = await Promise.all([lamp, garden].map(({ name }) => visit(`${at}/${name}/link`, ['mv-link', name])));
    assert.ok(links.every((link) => link instanceof WebSocket));
    assert.equal(await visit(`${at}/lamp/link`, ['mv-link', 'garden']), 403);
    assert.equal(await visit(`${at}/absent/link`, ['mv-link', 'lamp']), 403);

    closed = true;
    assert.deepEqual([await status(lamp, lamp), await status(garden, garden)], [503, 200]);
    closed = false;
    const gone = new Promise((done) => links[0].on('close', done));
    await lamp.files.stop();
    await gone;
    await until(() => lamp.heard.length === 1);
    assert.deepEqual([lamp.heard, garden.heard], [['closed'], []]);
    assert.deepEqual([await status(lamp, lamp), await status(garden, garden)], [404, 200]);
    // The name is free again.
    const next = await joining(shared, 'lamp');
    assert.equal(await status(next, next), 200);
    links[1].terminate();
    await shared.stop();
  }
});
