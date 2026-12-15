using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "compiler", worker = (
      modules = [
        (name = "compiler.js", esModule = embed "compiler.js"),
        (name = "browser.js", esModule = embed "node_modules/@tsrs/wasm/browser.js"),
        (name = "core.js", esModule = embed "node_modules/@tsrs/wasm/core.js"),
        (name = "tsrs.wasm", wasm = embed "node_modules/@tsrs/wasm/tsrs.wasm")
      ],
      compatibilityDate = "2026-10-01",
      globalOutbound = "deny",
      bindings = [(name = "LOADER", workerLoader = ())]
    )),
    (name = "deny", worker = (
      compatibilityDate = "2026-10-01",
      modules = [(name = "deny.js", esModule = "export default { fetch() { return new Response(null, {status: 403}); } }")]
    ))
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "compiler")]
);
