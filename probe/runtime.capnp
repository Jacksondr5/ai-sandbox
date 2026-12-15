using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "harness", worker = (
      modules = [(name = "harness.js", esModule = embed "harness.js")],
      compatibilityDate = "2026-10-01",
      globalOutbound = "gate",
      bindings = [
        (name = "LOADER", workerLoader = ()),
        (name = "GATE", service = "gate")
      ]
    )),
    (name = "gate", external = (http = ()))
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "harness")]
);
