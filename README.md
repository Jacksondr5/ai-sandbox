# AI Sandbox

Can an agent release its compute while it waits for a model, then pick up the next tool call in a fresh environment? These experiments explore that question using workerd, WebAssembly and Firecracker.

## Start with the reviewer

The [reviewer probe](probe/reviewer/) creates a small Git repository with a regression and a fix. Each file or diff query runs in a fresh Worker with access to one pair of revisions. The tests trace the regression to an unchanged caller and check the fix in a second review round.

On x86-64 Linux with Git, Python 3.10+ and Node.js 24 with npm, run

```sh
cd probe/reviewer
npm ci --ignore-scripts --no-fund --no-audit
npm test
```

## Other experiments

- [Runtime lifecycle](probe/) measures memory retained across simulated model waits and compares starting and restoring a minimal microVM.
- [TypeScript in WebAssembly](probe/compiler/) checks synthetic projects and compiles two published packages. It measures the cost of reusing a compiler or starting fresh.

The recorded measurements come from local experiments. See each probe's README for its assumptions and reproduction steps. These prototypes are for controlled fixtures only. They have no production security hardening for untrusted workloads.
