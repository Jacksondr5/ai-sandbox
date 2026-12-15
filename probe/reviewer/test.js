import source from './reviewer.js';
import sample from './sample.json';

const [first, second] = JSON.parse(sample);
const path = 'src/price.js';

function check(ok, label) {
  if (!ok) throw new Error(label);
}

function client(env, pair) {
  return async (query, status = 200) => {
    const worker = env.LOADER.load({
      compatibilityDate: '2026-10-01', mainModule: 'reviewer.js',
      globalOutbound: null, env: {},
      modules: {
        'reviewer.js': { js: source },
        'snapshot.json': { text: JSON.stringify(pair) }
      }
    });
    const response = await worker.getEntrypoint().fetch('https://fixture.invalid/', {
      method: 'POST', body: JSON.stringify(query)
    });
    check(response.status === status, 'unexpected status for ' + query.op + ': ' + response.status);
    const body = await response.arrayBuffer();
    check(body.byteLength <= 16384, 'response too large');
    if (status !== 200) return;
    const result = JSON.parse(new TextDecoder().decode(body));
    check(result.refs.base === pair.refs.base && result.refs.head === pair.refs.head, 'wrong range');
    return result;
  };
}

export const firstReview = {
  async test(ctrl, env) {
    const ask = client(env, first);
    const files = await ask({ op: 'list', dir: 'src' });
    check(files.rows.map(f => f.path).join() === 'src/caller.js,src/price.js', 'directory listing');
    const rules = await ask({ op: 'read', path: 'review rules.md' });
    check(rules.rows[0].text.includes('zero is valid'), 'review policy');
    const changed = (await ask({ op: 'changes' })).rows;
    for (const [file, status] of [['old.md','D'], ['new.md','A'], [path,'M']])
      check(changed.some(f => f.path === file && f.status === status), 'missing change ' + file);
    check(!changed.some(f => f.path === 'src/caller.js'), 'caller should be unchanged');
    const stats = changed.find(f => f.path === path);
    check(stats.added === 1 && stats.removed === 1, 'per-file Git statistics');
    const diff = await ask({ op: 'diff', path });
    check(diff.rows.some(r => r.text === '+  return n || 5;' && r.headLine === 2 &&
      r.baseLine === null), 'introduced line');
    check(diff.rows.some(r => r.text.startsWith('-  return') && r.baseLine === 2 &&
      r.headLine === null), 'removed line');
    check(diff.rows.some(r => r.text === ' }' && r.baseLine === 3 &&
      r.headLine === 3), 'context line');
    const deletion = await ask({ op: 'diff', path: 'old.md' });
    check(deletion.rows.at(-1).baseLine === 1 && deletion.rows.at(-1).headLine === null, 'deletion');
    const notes = { op: 'diff', path: 'notes.txt' };
    const page1 = await ask({ ...notes, limit: 10 });
    check(page1.next === 11, 'patch continuation');
    const page2 = await ask({ ...notes, start: page1.next });
    check(page2.rows.some(r => r.text === '-last' && r.baseLine === 17), 'old position in second hunk');
    check(page2.rows.some(r => r.text === '+updated' && r.headLine === 18), 'shifted position in second hunk');
    check(page2.rows.at(-1).baseLine === null && page2.rows.at(-1).headLine === null,
      'missing newline marker is metadata');
    const before = await ask({ op: 'read', ref: 'base', path, start: 2, limit: 1 });
    check(before.rows[0].text.includes('n == null') && before.next === 3, 'base version');
    const after = await ask({ op: 'read', path, start: 2, limit: 1 });
    check(after.rows[0].text === '  return n || 5;' && after.rows[0].line === 2, 'cite head line');
    const callers = await ask({ op: 'search', text: 'price(0)', dir: 'src' });
    check(callers.rows.length === 1 && callers.rows[0].path === 'src/caller.js' &&
      callers.rows[0].line === 2, 'trace the unchanged caller');
    check((await ask({ op: 'read', path: 'old.md', ref: 'base' })).rows.length === 1, 'deleted file');
    await ask({ op: 'read', path: 'old.md' }, 400);
  }
};

export const fixReview = {
  async test(ctrl, env) {
    const ask = client(env, second);
    const changes = await ask({ op: 'changes' });
    check(changes.refs.base === first.refs.head, 'review continuity');
    check(changes.rows.length === 1 && changes.rows[0].path === path, 'fix only');
    const patch = (await ask({ op: 'diff', path })).rows.map(r => r.text);
    check(patch.includes('-  return n || 5;') && patch.includes('+  return n ?? 5;'), 'fix diff');
    await ask({ op: 'read', path, ref: first.refs.base }, 400);
    await ask({ op: 'diff', path: 'new.md' }, 400);
    const old = await client(env, first)({ op: 'read', path, start: 2, limit: 1 });
    check(old.rows[0].text === '  return n || 5;', 'prior review stays pinned');
  }
};

export const limits = {
  async test(ctrl, env) {
    const ask = client(env, first);
    for (const file of ['../outside.txt', '/outside.txt', '.git/config', 'link', 'sample.bin',
      'invalid.txt', 'src/../new.md', 'untracked.txt', 'constructor']) {
      await ask({ op: 'read', path: file }, 400);
    }
    for (const file of ['link', 'sample.bin', 'invalid.txt']) await ask({ op: 'diff', path: file }, 400);
    for (const op of ['write', 'run', 'push', '__proto__']) await ask({ op, path }, 400);
    for (const opts of [{ref:'main'}, {limit:101}, {start:0}, {start:1.5}, {cmd:'unsupported'}])
      await ask({ op: 'read', path, ...opts }, 400);
    const search = await ask({ op: 'search', text: 'Outside the tree' });
    check(!search.rows.length && search.unreadableInTree === 3, 'no symlink or binary traversal');
    await ask({ op: 'search', text: 's'.repeat(4200) }, 413);
    await ask({ op: 'read', path: 'long.txt' }, 400);
    let start = 1;
    let count = 0;
    do {
      const page = await ask({ op: 'search', text: 'zzz', start, limit: 100 });
      check(page.rows.length > 0 && page.rows.length < 60, 'byte cap');
      for (const row of page.rows) check(++count === row.line, 'no skipped or duplicated hits');
      start = page.next;
    } while (start !== null);
    check(count === 60, 'all pages across fresh isolates');
  }
};
