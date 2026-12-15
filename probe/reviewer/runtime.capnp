using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "probe", worker = (
      modules = [
        (name = "test.js", esModule = embed "test.js"),
        (name = "reviewer.js", text = embed "reviewer.js"),
        (name = "sample.json", text = embed "sample.json")
      ],
      compatibilityDate = "2026-10-01",
      globalOutbound = "deny",
      bindings = [(name = "LOADER", workerLoader = ())]
    )),
    (name = "deny", worker = (
      compatibilityDate = "2026-10-01",
      modules = [(name = "deny.js", esModule = "export default { fetch() { return new Response(null, {status: 403}); } }")]
    ))
  ]
);
