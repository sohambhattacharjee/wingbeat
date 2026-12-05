import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const artifact = new URL('../target/wasm32-unknown-unknown/release/wingbeat.wasm', import.meta.url);
const cliName = process.platform === 'win32' ? 'wingbeat-cli.exe' : 'wingbeat-cli';
const cli = fileURLToPath(new URL('../target/release/' + cliName, import.meta.url));
const { instance } = await WebAssembly.instantiate(await readFile(artifact));
const wasm = instance.exports;
const hash = branch => BigInt.asUintN(64, wasm.wing_hash(branch)).toString(16).padStart(16, '0');

for (const scenario of ['procedural', 'earth']) {
  const isEarth = scenario === 'earth';
  const start = isEarth ? 12 : 183;
  const options = isEarth ? ['--earth'] : [];
  const ticks = isEarth ? [12, 13, 25, 42, 43, 90, 499, 1000] : [183, 184, 239, 342, 343, 344, 499, 1000];
  for (const seed of [42, 123456789, 4294967295]) {
    wasm.wing_reset(seed, Number(isEarth));
    wasm.wing_seek(start);
    const forkState = hash(0);
    wasm.wing_fork(-9);
    assert.equal(hash(1), forkState);
    wasm.wing_seek(1000);
    for (const tick of ticks) {
      const result = spawnSync(cli, [...options, seed, tick, start, -9].map(String), { encoding: 'utf8' });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stderr);
      wasm.wing_seek(tick);
      const nativeHashes = result.stdout.trim().split('\n').map(line => line.split(' ')[2]);
      assert.deepEqual([hash(0), hash(1)], nativeHashes, scenario + ', seed ' + seed + ', tick ' + tick);
      const baseline = spawnSync(cli, [...options, seed, tick].map(String), { encoding: 'utf8' });
      assert.equal(baseline.status, 0, baseline.stderr);
      assert.equal(hash(0), baseline.stdout.trim().split(' ')[2]);
    }
  }
  console.log('Native and WebAssembly match for 48 ' + scenario + ' branch states across 3 seeds.');
}

const atlas = JSON.parse(await readFile(new URL('../data/drought/map-v1.json', import.meta.url), 'utf8'));
const archive = await readFile(new URL('../data/drought/monitor-v1.bin', import.meta.url));
assert.equal(archive.length, atlas.width * atlas.height * atlas.monitorDates.length);
assert.equal(atlas.days, 214);
assert.equal(atlas.monitorDates[0], 2);
assert.equal(atlas.monitorDates.at(-1), 212);
assert.ok(atlas.cities.some(city => city[0] === 'Wichita'));
assert.ok(atlas.states.length > 10 && atlas.rivers.length > 10);
wasm.wing_drought_reset();
assert.equal(wasm.wing_drought_fork(129, 14), 1);
const droughtHash = (day, alternate) => BigInt.asUintN(64, wasm.wing_drought_hash(day, alternate))
  .toString(16).padStart(16, '0');
for (const day of [0, 129, 130, 138, 142, 143, 144, 157, 158, 213]) {
  const result = spawnSync(cli, ['--drought', String(day), '129', '14'], {encoding: 'utf8'});
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const nativeHashes = result.stdout.trim().split('\n').map(line => line.split(' ')[2]);
  assert.deepEqual([droughtHash(day, 0), droughtHash(day, 1)], nativeHashes, 'drought day ' + day);
}
const frameStart = wasm.wing_drought_frame(142);
const droughtFrame = new DataView(wasm.memory.buffer, frameStart, wasm.wing_frame_len());
assert.equal(droughtFrame.byteLength, 6 + atlas.width * atlas.height * 14 + atlas.days * 12);
assert.equal(droughtFrame.getUint16(0, true), 142);
assert.equal(droughtFrame.getUint16(2, true), 129);
console.log('Native and WebAssembly match for 20 drought branch states across the 2012 fork.');

wasm.wing_reset(42, 0);
wasm.wing_seek(183);
wasm.wing_fork(-9);
wasm.wing_seek(5000);
const timings = [];
for (let sample = 0; sample < 120; sample++) {
  const tick = (sample * 137 + 181) % 5001;
  const start = performance.now();
  wasm.wing_seek(tick);
  wasm.wing_frame();
  timings.push(performance.now() - start);
}
timings.sort((a, b) => a - b);
console.log('WebAssembly seek + frame p95: ' + timings[Math.ceil(timings.length * .95) - 1].toFixed(2) + ' ms (excludes browser rendering).');
