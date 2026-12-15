using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "compiler", worker = (
      modules = [
        (name = "dynamic.js", esModule = embed "dynamic.js"),
        (name = "browser.js", text = embed "node_modules/@tsrs/wasm/browser.js"),
        (name = "core.js", text = embed "node_modules/@tsrs/wasm/core.js"),
        (name = "tsrs.wasm", data = embed "node_modules/@tsrs/wasm/tsrs.wasm")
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
