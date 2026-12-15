import source from './modules.json';

export default {
  async fetch(req, env) {
    const compiled = JSON.parse(source);
    const modules = Object.fromEntries(Object.entries(compiled).map(([name, m]) => ['pkg/' + name, m]));
    // workerd resolves exact names. Table Core uses '..' for the package's index.
    if (compiled.index) modules.pkg = {js: 'export * from "./pkg/index"'};
    const worker = env.LOADER.load({
      compatibilityDate: '2026-10-01', mainModule: 'run.js', globalOutbound: null, env: {},
      modules: {
        ...modules,
        'mode.js': `globalThis.process = Object.freeze({env: Object.freeze({NODE_ENV: 'production'})});`,
        'run.js': `import "./mode.js";
          import { result } from "./pkg/spec";
          export default {fetch(req, env) {return Response.json({result,bindings:Object.keys(env)})}};`
      }
    });
    return worker.getEntrypoint().fetch('https://fixture.invalid/');
  }
};
