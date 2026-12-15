// Fixed synthetic tool. No arbitrary source, files or internet access.
function tool(seed) {
  const rows = Array.from({ length: 64 }, (_, i) => ({ id: seed + i }));
  return rows.filter(r => r.id % 2 === 0).reduce((sum, r) => sum + r.id, seed);
}

async function waitForModel(gate, id, value) {
  const response = await gate.fetch('http://gate/' + id + '/' + value);
  if (!response.ok) throw new Error('gate failed');
  return Number(await response.text());
}

async function run(request, env) {
  const [, mode, id, input] = new URL(request.url).pathname.split('/');
  let value = tool(Number(input));
  if (mode === 'inside') {
    value = tool(await waitForModel(env.GATE, id, value));
  }
  return new Response(String(value));
}

const moduleText = [tool, waitForModel, run].map(fn => fn.toString()).join('\n') +
  '\nexport default {fetch:run};';

export default {
  async fetch(request, env) {
    const [, mode, id, input] = new URL(request.url).pathname.split('/');
    const code = {
      compatibilityDate: '2026-10-01',
      mainModule: 'tool.js',
      modules: { 'tool.js': moduleText },
      globalOutbound: null,
      env: mode === 'inside' ? { GATE: env.GATE } : {}
    };
    const fresh = req => env.LOADER.load(code).getEntrypoint().fetch(req);
    const cached = req => env.LOADER.get('fixed-v1', () => code).getEntrypoint().fetch(req);
    switch (mode) {
      case 'direct': return run(request, env);
      case 'cached': return cached(request);
      case 'inside':
      case 'fresh': return fresh(request);
      case 'gate': return new Response(String(await waitForModel(env.GATE, id, Number(input))));
      case 'reuse':
      case 'parent': {
        const execute = mode === 'reuse' ? cached : fresh;
        const first = Number(await (await execute(request)).text());
        const second = await waitForModel(env.GATE, id, first);
        return execute(new Request('http://tool/fresh/' + id + '/' + second));
      }
      default: return new Response('unknown mode', { status: 404 });
    }
  }
};
