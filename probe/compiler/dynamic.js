import binary from './tsrs.wasm';
import core from './core.js';
import browser from './browser.js';

// Counter is a synthetic observation of module reuse. It contains no customer state.
const script = `
  import module from './tsrs.wasm';
  import { tsc } from './browser.js';
  let calls = 0;
  export default {
    async fetch(req) {
      const ordinal = ++calls;
      const files = await req.json();
      const result = await tsc(['-p', '.'], {module, files, cwd:'/project', diagnostics:'json'});
      return Response.json({ordinal, status:result.exitCode, diagnostics:result.diagnostics,
                            linearBytes:result.memoryBytes, outputs:result.files});
    }
  };
`;
const code = {
  mainModule: 'check.js', compatibilityDate: '2026-10-01', globalOutbound: null, env: {},
  modules: {'check.js': script, 'core.js': core, 'browser.js': browser, 'tsrs.wasm': {wasm: binary}}
};
export default {
  async fetch(req, env) {
    const {reuse, files} = await req.json();
    const tool = reuse ? env.LOADER.get('compiler-v1', () => code) : env.LOADER.load(code);
    return tool.getEntrypoint().fetch('https://fixture.invalid/', {
      method: 'POST', body: JSON.stringify(files)
    });
  }
};
