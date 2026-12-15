// Node 24+, Linux. Run with workerd on PATH, or set WORKERD to its executable.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, get, Agent } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

const bin = process.env.WORKERD || 'workerd';
const count = Number(process.env.SESSIONS || 256);
const group = 8;
const waitMs = Number(process.env.WAIT_MS || 1000);
const repeats = Number(process.env.REPEATS || 3);
assert(Number.isInteger(waitMs) && waitMs > 0 && waitMs <= 60000);
assert(Number.isInteger(repeats) && repeats > 0);
assert(Number.isInteger(count) && count > 0 && count <= 1024 && count % group === 0);
const host = '127.0.0.1';
const version = execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim();
const ticks = Number(execFileSync('getconf', ['CLK_TCK']));
console.log(JSON.stringify({ version, node: process.version, count, group, ticks, waitMs }));

async function start(gatePort) {
  const child = spawn(bin, ['serve', 'runtime.capnp', '--experimental', '--control-fd=3',
    '-e', 'gate=' + host + ':' + gatePort], {
    cwd: import.meta.dirname, stdio: ['ignore', 'ignore', 'inherit', 'pipe']
  });
  const cleanup = () => child.kill('SIGKILL');
  process.once('exit', cleanup);
  child.once('exit', () => process.off('exit', cleanup));
  const agent = new Agent({ keepAlive: true, maxFreeSockets: group });
  const lines = createInterface({ input: child.stdio[3] });
  const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(5000) });
  const { port } = JSON.parse(line);
  function call(mode, id, value) {
    return new Promise((resolve, reject) => {
      get({ host, port, path: '/' + [mode, id, value].join('/'), agent,
        signal: AbortSignal.timeout(waitMs + 120000) }, res => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('error', reject);
        res.on('end', () => res.statusCode === 200 ? resolve(Number(data)) : reject(Error(data)));
      }).on('error', reject);
    });
  }
  function stats() {
    const proc = '/proc/' + child.pid;
    const mem = readFileSync(proc + '/smaps_rollup', 'utf8');
    const cpu = readFileSync(proc + '/stat', 'utf8').split(' ');
    const kb = field => Number(mem.match(new RegExp('^' + field + ':\\s+(\\d+)', 'm'))[1]);
    return { rssKiB: kb('Rss'), pssKiB: kb('Pss'), privateKiB: kb('Private_Clean') + kb('Private_Dirty'),
      cpuTicks: Number(cpu[13]) + Number(cpu[14]) };
  }
  async function stop() {
    agent.destroy();
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit');
      child.kill('SIGKILL');
      await done;
    }
  }
  return { call, stats, stop };
}

// Independent check for the sum of the 32 even numbers in [n, n+63].
const expected = n => n + 32 * (n + n % 2 + 31);

async function latency() {
  const worker = await start(1);
  try {
    const modes = ['direct', 'cached', 'fresh'];
    const samples = Object.fromEntries(modes.map(mode => [mode, []]));
    for (let i = 0; i < 550; ++i) {
      for (let j = 0; j < modes.length; ++j) {
        const mode = modes[(i + j) % modes.length];
        const begin = performance.now();
        const answer = await worker.call(mode, i, i);
        const elapsed = performance.now() - begin;
        assert.equal(answer, expected(i));
        if (i >= 50) samples[mode].push(elapsed);
      }
    }
    for (const [mode, times] of Object.entries(samples)) {
      times.sort((a, b) => a - b);
      console.log(JSON.stringify({ mode, n: times.length, p50ms: times[249], p95ms: times[474] }));
    }
  } finally { await worker.stop(); }
}

async function trial(mode) {
  const dir = mkdtempSync(join(tmpdir(), 'workerd-probe-'));
  const path = join(dir, 'sessions.db');
  let db = new DatabaseSync(path);
  db.exec('CREATE TABLE sessions(id INTEGER PRIMARY KEY, value INTEGER NOT NULL)');
  const record = db.prepare('INSERT INTO sessions VALUES (?,?)');
  const pending = [];
  let arrived;
  const gate = createServer((req, res) => {
    const [, id, value] = req.url.split('/').map(Number);
    assert.equal(value, expected(id));
    record.run(id, value);
    pending.push([res, value]);
    if (pending.length % group === 0) arrived();
  });
  gate.listen(0, host);
  await once(gate, 'listening');
  let worker = await start(gate.address().port);
  try {
    for (let i = 0; i < 32; ++i) assert.equal(await worker.call('fresh', i, i), expected(i));
    await sleep(100);
    const base = worker.stats();
    const calls = [];
    for (let i = 0; i < count; i += group) {
      const barrier = new Promise(resolve => { arrived = resolve; });
      const batch = Array.from({ length: group }, (_, j) => {
        const id = i + j;
        if (mode === 'returned') return worker.call('fresh', id, id).then(value => {
          assert.equal(value, expected(id));
          record.run(id, value);
        });
        if (mode === 'split') return worker.call('fresh', id, id)
          .then(first => worker.call('gate', id, first))
          .then(second => worker.call('fresh', id, second))
          .then(value => assert.equal(value, expected(expected(id))));
        return worker.call(mode, id, id).then(value => assert.equal(value, expected(expected(id))));
      });
      calls.push(...batch);
      if (mode === 'returned') await Promise.all(batch);
      else await Promise.race([barrier, Promise.all(batch).then(() => assert.fail('early return'))]);
    }
    assert.equal(db.prepare('SELECT COUNT(*) FROM sessions').get()['COUNT(*)'], count);
    await sleep(250);
    const waiting = worker.stats();
    await sleep(waitMs);
    const end = worker.stats();
    if (mode === 'returned') {
      await worker.stop();
      db.close();
      db = new DatabaseSync(path);
      worker = await start(gate.address().port);
      const saved = db.prepare('SELECT id,value FROM sessions ORDER BY id').all();
      assert.equal(saved.length, count);
      for (let i = 0; i < count; i += group) {
        await Promise.all(saved.slice(i, i + group).map(async ({ id, value }) => {
          assert.equal(await worker.call('fresh', id, value), expected(expected(id)));
        }));
      }
    } else {
      for (const [res, value] of pending) res.end(String(value));
      await Promise.all(calls);
    }
    console.log(JSON.stringify({ mode, base, waiting, extraMiB: (waiting.rssKiB - base.rssKiB) / 1024,
      endMiB: (end.rssKiB - base.rssKiB) / 1024, waitCpuMs: (end.cpuTicks - waiting.cpuTicks) * 1000 / ticks, verified: count }));
  } finally {
    await worker.stop();
    gate.closeAllConnections();
    gate.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const modes = ['inside', 'parent', 'split', 'returned'];
if (process.env.CACHE_CONTROL === '1') modes.push('reuse');
for (let r = 0; r < repeats; ++r) {
  await latency();
  for (let j = 0; j < modes.length; ++j) await trial(modes[(r + j) % modes.length]);
}
