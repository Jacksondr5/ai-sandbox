// This Worker receives just one immutable, authorized pair of trees.
import snapshot from './snapshot.json';

const { refs, trees, changes } = JSON.parse(snapshot);
const MAX_ROWS = 100;
const MAX_BYTES = 16384;
const encoding = new TextEncoder();

function requireValid(ok, reason = 'invalid query') {
  if (!ok) throw new Error(reason);
}

function checkPath(path) {
  requireValid(typeof path === 'string' && path.length <= 512 &&
    !/[\\\x00-\x1f]/.test(path) &&
    path.split('/').every(part => part && !['.', '..', '.git'].includes(part)));
  return path;
}

function lines(text) {
  if (!text) return [];
  return text.replace(/\n$/, '').split('\n');
}

// Line positions in a patch are not source positions. Only hunk bodies
// consume source lines. A missing-final-newline marker consumes neither.
function* patchRows(patch) {
  let base, head;
  for (const text of lines(patch)) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      base = Number(hunk[1]);
      head = Number(hunk[2]);
    }
    const row = { baseLine: null, headLine: null, text };
    if (base !== undefined) {
      if (text[0] === ' ' || text[0] === '-') row.baseLine = base++;
      if (text[0] === ' ' || text[0] === '+') row.headLine = head++;
    }
    yield row;
  }
}

function* rows(query, tree) {
  const { op, path, dir, text } = query;
  switch (op) {
    case 'changes':
      for (const { path, status, patch, added, removed } of changes)
        yield { path, status, added, removed, patchAvailable: patch !== null };
      return;
    case 'diff':
    case 'read': {
      checkPath(path);
      const content = op === 'read' ? tree.find(file => file.path === path)?.text
        : changes.find(change => change.path === path)?.patch;
      requireValid(content !== undefined, 'no such file or change');
      requireValid(content !== null, 'content unavailable');
      if (op === 'diff') yield* patchRows(content);
      else for (const [i, line] of lines(content).entries()) yield { line: i + 1, text: line };
      return;
    }
    case 'list':
    case 'search': {
      const prefix = dir === undefined ? '' : checkPath(dir) + '/';
      if (op === 'search') requireValid(typeof text === 'string' && text.length > 0 &&
        text.length <= 256 && !text.includes('\n'));
      for (const file of tree) {
        if (!file.path.startsWith(prefix)) continue;
        if (op === 'list') yield { path: file.path, readable: file.text !== null };
        else if (file.text !== null) {
          for (const [i, line] of lines(file.text).entries()) {
            if (line.includes(text)) yield { path: file.path, line: i + 1, text: line };
          }
        }
      }
      return;
    }
    default: throw new Error('unsupported operation');
  }
}

function queryPage(query) {
  requireValid(query && typeof query === 'object' && !Array.isArray(query));
  const { op, ref = 'head', start = 1, limit = 30 } = query;
  const fields = { list: ['ref','dir'], search: ['ref','dir','text'], read: ['ref','path'],
    changes: [], diff: ['path'] };
  requireValid(typeof op === 'string' && Object.hasOwn(fields, op), 'unsupported operation');
  const allowed = ['op','start','limit', ...fields[op]];
  requireValid(Object.keys(query).every(k => allowed.includes(k)));
  requireValid(ref === 'head' || ref === 'base');
  requireValid(Number.isSafeInteger(start) && start > 0 &&
    Number.isInteger(limit) && limit > 0 && limit <= MAX_ROWS);
  const tree = trees[ref];
  const page = { refs, rows: [], next: null };
  if (op === 'search') page.unreadableInTree = tree.filter(f => f.text === null).length;
  let index = 0;
  let bytes = encoding.encode(JSON.stringify(page)).length + 32;
  for (const row of rows(query, tree)) {
    if (++index < start) continue;
    bytes += encoding.encode(JSON.stringify(row)).length + 1;
    if (page.rows.length === limit || bytes > MAX_BYTES) {
      requireValid(page.rows.length > 0, 'row too large');
      page.next = index;
      break;
    }
    page.rows.push(row);
  }
  return page;
}

export default {
  async fetch(req) {
    if (req.method !== 'POST') return new Response(null, { status: 405 });
    const reader = req.body?.getReader();
    if (!reader) return new Response(null, { status: 400 });
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let json = '', size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 4096) {
          await reader.cancel();
          return new Response(null, { status: 413 });
        }
        json += decoder.decode(value, { stream: true });
      }
      const query = JSON.parse(json + decoder.decode());
      return Response.json(queryPage(query));
    } catch (err) {
      return Response.json({ error: err.message }, { status: 400 });
    }
  }
};
