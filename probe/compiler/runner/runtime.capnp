using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "runner", worker = (
      modules = [
        (name = "runner.js", esModule = embed "runner.js"),
        (name = "modules.json", text = embed "modules.json")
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
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "runner")]
);
