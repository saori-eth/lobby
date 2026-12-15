// The key file: made when it is absent, read when it is there, refused when it is not in order, and
// never a seed in anything that is printed or thrown.

import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { Refusal } from '../src/errors.ts';
import { defaultKeyPath, loadKey, readKey } from '../src/key.ts';
import { BIN, FAKE_HOST, run, tempDir } from './helpers.mjs';

const ROOT = '0123456789abcdef'.repeat(4);
const DEVICE = 'fedcba9876543210'.repeat(4);
const GOOD = `root ${ROOT}\ndevice ${DEVICE}\n`;
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const mode = async (path) => ((await stat(path)).mode & 0o777).toString(8);

/** A key file at mode 0600 that holds `text`. */
async function keyFile(dir, text, name = 'host.key') {
  const path = join(dir, name);
  await writeFile(path, text, { mode: 0o600 });
  await chmod(path, 0o600);
  return path;
}

/** Reading the key file is refused with status 2, with a message that passes `says` and holds no seed. */
async function refused(path, says) {
  await assert.rejects(readKey(path), (error) => {
    assert.ok(error instanceof Refusal, String(error));
    assert.equal(error.status, 2);
    assert.match(error.message, says);
    assert.ok(!error.message.includes(ROOT) && !error.message.includes(DEVICE), 'the refusal holds a seed');
    assert.ok(!/[0-9a-fA-F]{32}/.test(error.message), 'the refusal quotes the file');
    return true;
  });
}

test('the default key file is in XDG_CONFIG_HOME, or else in ~/.config', () => {
  assert.equal(defaultKeyPath({ XDG_CONFIG_HOME: '/cfg', HOME: '/home/a' }), '/cfg/metaverse/host.key');
  assert.equal(defaultKeyPath({ HOME: '/home/a' }), '/home/a/.config/metaverse/host.key');
  // A relative XDG_CONFIG_HOME is not one, as the XDG rules say.
  assert.equal(defaultKeyPath({ XDG_CONFIG_HOME: 'cfg', HOME: '/home/a' }), '/home/a/.config/metaverse/host.key');
});

test('a key file that is absent is made: two fresh seeds, mode 0600, in a folder at 0700', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'config', 'metaverse', 'host.key');
  const made = await loadKey(path);
  assert.equal(made.made, true);
  assert.equal(made.path, path);
  assert.equal(await mode(path), '600');
  assert.equal(await mode(join(dir, 'config', 'metaverse')), '700');
  assert.equal(await mode(join(dir, 'config')), '700');
  assert.equal(made.seeds.rootSeed.length, 32);
  assert.equal(made.seeds.deviceSeed.length, 32);
  assert.notDeepEqual(made.seeds.rootSeed, made.seeds.deviceSeed);
  assert.equal(await readFile(path, 'utf8'), `root ${hex(made.seeds.rootSeed)}\ndevice ${hex(made.seeds.deviceSeed)}\n`);

  // Read again it is the same key, and it is not made anew.
  const read = await loadKey(path);
  assert.equal(read.made, false);
  assert.deepEqual(read.seeds, made.seeds);

  // Another file gets other seeds.
  const other = await loadKey(join(dir, 'other.key'));
  assert.notDeepEqual(other.seeds.rootSeed, made.seeds.rootSeed);
  assert.notDeepEqual(other.seeds.deviceSeed, made.seeds.deviceSeed);
});

test('a key file is made at 0600 whatever the umask, and a folder that is there keeps its mode', async (t) => {
  const dir = await tempDir(t);
  await mkdir(join(dir, 'shared'), { mode: 0o755 });
  await chmod(join(dir, 'shared'), 0o755);
  const umask = process.umask(0);
  try {
    await loadKey(join(dir, 'shared', 'host.key'));
  } finally {
    process.umask(umask);
  }
  assert.equal(await mode(join(dir, 'shared', 'host.key')), '600');
  assert.equal(await mode(join(dir, 'shared')), '755');
});

test('a key file is read as its two seeds', async (t) => {
  const dir = await tempDir(t);
  const seeds = await readKey(await keyFile(dir, GOOD));
  assert.ok(seeds.rootSeed instanceof Uint8Array && seeds.deviceSeed instanceof Uint8Array);
  assert.equal(hex(seeds.rootSeed), ROOT);
  assert.equal(hex(seeds.deviceSeed), DEVICE);
  // Capitals, a missing last line break, line breaks of another system and empty lines at the end are taken.
  for (const text of [GOOD.toUpperCase().replace('ROOT', 'root').replace('DEVICE', 'device'), GOOD.trimEnd(), GOOD.replaceAll('\n', '\r\n'), `${GOOD}\n\n`]) {
    const read = await readKey(await keyFile(dir, text, 'variant.key'));
    assert.equal(hex(read.rootSeed), ROOT);
    assert.equal(hex(read.deviceSeed), DEVICE);
  }
  // A file only its owner can read, and not write, is in order too.
  const path = await keyFile(dir, GOOD, 'readonly.key');
  await chmod(path, 0o400);
  assert.equal(hex((await readKey(path)).rootSeed), ROOT);
});

test('a key file that group or others can read or write is refused', async (t) => {
  const dir = await tempDir(t);
  const path = await keyFile(dir, GOOD);
  for (const bits of [0o644, 0o640, 0o604, 0o620, 0o602, 0o660, 0o666, 0o610, 0o601]) {
    await chmod(path, bits);
    const written = bits.toString(8).padStart(4, '0');
    await refused(path, new RegExp(`can be read or written by others \\(mode ${written}\\): keep it at mode 0600`));
    await assert.rejects(loadKey(path), Refusal);
  }
  await chmod(path, 0o600);
  assert.equal(hex((await readKey(path)).rootSeed), ROOT);
});

test('a key file that is a link is refused, wherever it points, and so is what is not a file', async (t) => {
  const dir = await tempDir(t);
  const real = await keyFile(dir, GOOD, 'real.key');
  await symlink(real, join(dir, 'link.key'));
  await refused(join(dir, 'link.key'), /is a symbolic link, and a key file is not read through a link/);
  await symlink(join(dir, 'nowhere'), join(dir, 'dangling.key'));
  await refused(join(dir, 'dangling.key'), /is a symbolic link/);
  // A dangling link is not taken for an absent file and written through.
  await assert.rejects(loadKey(join(dir, 'dangling.key')), /is a symbolic link/);
  await assert.rejects(stat(join(dir, 'nowhere')), { code: 'ENOENT' });

  await mkdir(join(dir, 'folder.key'));
  await refused(join(dir, 'folder.key'), /is not a file/);
  await refused(join(dir, 'absent.key'), /cannot be looked at \(ENOENT\)/);
});

test('a key file that does not hold the two lines is refused, and the refusal quotes nothing of it', async (t) => {
  const dir = await tempDir(t);
  const cases = [
    ['', /it has 0 lines/],
    [`root ${ROOT}\n`, /it has 1 lines/],
    [`${GOOD}extra ${ROOT}\n`, /it has 3 lines/],
    [`device ${DEVICE}\nroot ${ROOT}\n`, /its first line is not "root <64 hex digits>"/],
    [`root ${ROOT.slice(1)}\ndevice ${DEVICE}\n`, /its first line is not/],
    [`root ${ROOT}0\ndevice ${DEVICE}\n`, /its first line is not/],
    [`root  ${ROOT}\ndevice ${DEVICE}\n`, /its first line is not/],
    [`root ${ROOT} \ndevice ${DEVICE}\n`, /its first line is not/],
    [`${ROOT}\n${DEVICE}\n`, /its first line is not/],
    [`root ${ROOT}\ndevice ${DEVICE.replace('f', 'g')}\n`, /its second line is not "device <64 hex digits>"/],
    [`root ${ROOT}\nroot ${DEVICE}\n`, /its second line is not/],
    [`root ${ROOT}\ndevice\n`, /its second line is not/],
    [`root ${ROOT}\ndevice ${DEVICE}\n${'\n'.repeat(2000)}`, /it is too long/],
    [`{"root":"${ROOT}","device":"${DEVICE}"}`, /its first line is not|it has 1 lines/],
  ];
  for (const [text, says] of cases) {
    await refused(await keyFile(dir, text), says);
  }
});

/** Everything a run of the command wrote, to both of its outputs. */
const said = (ended) => `${ended.out}\n${ended.err}`;

test('mv-host key makes the file and prints the identity and the device key, and never a seed', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'cfg', 'host.key');
  const made = await run(t, FAKE_HOST, ['key', '--key', path]);
  assert.equal(made.status, 0, said(made));
  assert.equal(made.out, `identity ${'22'.repeat(32)}\ndevice ${'11'.repeat(32)}`);
  assert.equal(made.err, `mv-host: made the key file ${path}`);
  const text = await readFile(path, 'utf8');
  const [, root, device] = /^root ([0-9a-f]{64})\ndevice ([0-9a-f]{64})\n$/.exec(text);
  assert.equal(await mode(path), '600');

  // The second time the file is read, not made, and says the same.
  const read = await run(t, FAKE_HOST, ['key', '--key', path]);
  assert.equal(read.status, 0);
  assert.equal(read.out, made.out);
  assert.equal(read.err, '');
  assert.equal(await readFile(path, 'utf8'), text);

  // Without --key it is the default file, under XDG_CONFIG_HOME.
  const byDefault = await run(t, FAKE_HOST, ['key'], { XDG_CONFIG_HOME: join(dir, 'xdg'), HOME: dir });
  assert.equal(byDefault.status, 0, said(byDefault));
  assert.equal(byDefault.err, `mv-host: made the key file ${join(dir, 'xdg', 'metaverse', 'host.key')}`);
  const other = await readFile(join(dir, 'xdg', 'metaverse', 'host.key'), 'utf8');

  for (const ended of [made, read, byDefault]) {
    for (const seed of [root, device, ...other.match(/[0-9a-f]{64}/g)]) {
      assert.ok(!said(ended).includes(seed), 'a seed was printed');
    }
  }
});

test('mv-host key refuses a key file that is not in order with status 2, and prints no seed', async (t) => {
  const dir = await tempDir(t);
  const open = await keyFile(dir, GOOD, 'open.key');
  await chmod(open, 0o644);
  const link = join(dir, 'link.key');
  await symlink(await keyFile(dir, GOOD, 'real.key'), link);
  const malformed = await keyFile(dir, `root ${ROOT}\ndevice ${DEVICE}x\n`, 'bad.key');
  for (const [path, says] of [[open, /can be read or written by others/], [link, /is a symbolic link/], [malformed, /its second line is not/]]) {
    for (const script of [BIN, FAKE_HOST]) {
      const ended = await run(t, script, ['key', '--key', path]);
      assert.equal(ended.status, 2, said(ended));
      assert.equal(ended.out, '');
      assert.match(ended.err, says);
      assert.ok(!said(ended).includes(ROOT) && !said(ended).includes(DEVICE), 'a seed was printed');
      assert.ok(!/[0-9a-fA-F]{32}/.test(said(ended)), 'the file was quoted');
    }
  }
});

test('mv-host key makes the file at 0600 and prints the two public names its seeds give, and never a seed', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'host.key');
  const made = await run(t, BIN, ['key', '--key', path]);
  assert.equal(made.status, 0, said(made));
  assert.equal(made.err, `mv-host: made the key file ${path}`);
  assert.match(made.out, /^identity [0-9a-f]{64}\ndevice [0-9a-f]{64}$/);
  assert.equal(await mode(path), '600');
  const seeds = (await readFile(path, 'utf8')).match(/[0-9a-f]{64}/g);
  assert.equal(seeds.length, 2);
  const [identity, device] = made.out.match(/[0-9a-f]{64}/g);
  assert.notEqual(identity, device);
  for (const seed of seeds) {
    assert.ok(!said(made).includes(seed), 'a seed was printed');
    assert.ok(seed !== identity && seed !== device, 'a public name is a seed');
  }

  // Asked again, it reads the file it made, says nothing of making one, and names the same two.
  const again = await run(t, BIN, ['key', '--key', path]);
  assert.deepEqual([again.status, again.out, again.err], [0, made.out, '']);
  assert.deepEqual((await readFile(path, 'utf8')).match(/[0-9a-f]{64}/g), seeds);

  // The names follow from the seeds alone: a file with the same root seed and another device seed is
  // the same identity with another device key, and another root seed is another identity.
  const names = async (text, name) => {
    const ended = await run(t, BIN, ['key', '--key', await keyFile(dir, text, name)]);
    assert.equal(ended.status, 0, said(ended));
    assert.ok(!said(ended).includes(ROOT) && !said(ended).includes(DEVICE), 'a seed was printed');
    return ended.out.match(/[0-9a-f]{64}/g);
  };
  const [ownIdentity, ownDevice] = await names(GOOD, 'own.key');
  const [sameIdentity, otherDevice] = await names(`root ${ROOT}\ndevice ${ROOT}\n`, 'device.key');
  const [otherIdentity] = await names(`root ${DEVICE}\ndevice ${DEVICE}\n`, 'root.key');
  assert.equal(sameIdentity, ownIdentity);
  assert.notEqual(otherDevice, ownDevice);
  assert.notEqual(otherIdentity, ownIdentity);
});
