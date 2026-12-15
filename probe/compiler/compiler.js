import module from './tsrs.wasm';
import { tsc } from './browser.js';

// Use tsrs's in-memory host. Each call instantiates the compiled module afresh.
async function compile(files) {
  const result = await tsc(['-p', '.'], {
    module, files, cwd: '/project', diagnostics: 'json'
  });
  if (result.stderr || result.exitCode === 5) throw Error(result.stderr || 'compiler trap');
  return {
    status: result.exitCode,
    diagnostics: result.diagnostics.map(d => [d.code, d.fileName, d.text]),
    linearBytes: result.memoryBytes,
    outputs: result.files
  };
}

// Only our fixed pair of source files can reach the loader. No incoming code is executed.
async function fixture(loader) {
  const files = {
    '/project/tsconfig.json': JSON.stringify({ compilerOptions: {
      strict: true, module: 'esnext', target: 'es2022', lib: ['ES2022'], types: [],
      skipLibCheck: true, declaration: true, noEmitOnError: true
    }}),
    '/project/tool.ts': 'export function square(x: number) { return x*x; }',
    '/project/check.ts': 'import {square} from "./tool.js"; export const result = square("7");'
  };
  const broken = await compile(files);
  files['/project/check.ts'] = files['/project/check.ts'].replace('"7"', '7');
  const fixed = await compile(files);
  if (fixed.status) throw Error(JSON.stringify(fixed.diagnostics));
  const run = loader.load({
    compatibilityDate: '2026-10-01', mainModule: 'test.js', globalOutbound: null, env: {},
    modules: {
      'check.js': fixed.outputs['/project/check.js'],
      'tool.js': fixed.outputs['/project/tool.js'],
      'test.js': `import {result} from "./check.js";
        export default {fetch(req, env) {return Response.json({result,bindings:Object.keys(env)})}};`
    }
  });
  const test = await (await run.getEntrypoint().fetch('https://fixture.invalid/')).json();
  return {broken, fixed, test};
}

export default {
  async fetch(req, env) {
    try {
      const path = new URL(req.url).pathname;
      if (path === '/fixture') return Response.json(await fixture(env.LOADER));
      if (path === '/compile' && req.method === 'POST') {
        return Response.json(await compile(await req.json()));
      }
      return new Response(null, {status: 404});
    } catch (error) {
      return new Response(error.stack || String(error), {status: 500});
    }
  }
};
