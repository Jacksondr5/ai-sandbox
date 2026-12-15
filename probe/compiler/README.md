# TypeScript compilation in a Worker

This probe runs the published Rust compiler [@tsrs/wasm](https://github.com/oxc-project/tsrs/blob/main/npm/tsrs-wasm/README.md) inside local workerd. It uses the package's browser entry point, a precompiled WebAssembly.Module, a new instance per call and a project held entirely in memory. The host provides the compiler's filesystem and limited WASI imports. It passes no host environment variables to the compiler.

## Reproduce

Use x86-64 Linux with glibc, Python 3.11+ (assertions enabled), Node 24 and npm. The lockfile pins the prebuilt executables, Wasm and libraries. Run these commands in this directory or a copy. The redirects replace the saved measurements in that copy.

```bash
set -eu
npm ci --ignore-scripts --no-fund --no-audit
python3 packages.py > packages.jsonl
python3 measure.py > runs.jsonl
python3 pool.py > pool.jsonl
python3 dynamic.py > dynamic.jsonl
python3 summarize.py
```

To read the saved results without installing packages, run only the last command. Run the measurements serially so another instance does not change the proportional memory figures. This is a local research harness with loopback listeners and an experimental loader. Use only the pinned fixtures. It has no authentication or production hardening.

## What each probe does

- **packages.py** compiles the TypeScript sources published in Immer and TanStack Table Core plus one original behavior test each. The custom compiler settings enable strict checking and skip declaration-file checking. Immer gets ES2022 libraries. Table Core gets the standard ES2022 defaults including DOM declarations. A small shim provides the type and value of a production-mode flag. A second workerd process loads the emitted JavaScript in a fresh Dynamic Worker without outbound access or bindings. The adapter maps extensionless imports and resolves the Table Core package index. The assertions cover immutable updates, structural sharing, row lookup and column visibility. They do not cover either upstream test suite, package installation inside a Worker or bundling for distribution.
- **measure.py** first checks that a broken two-file program reports TS2345 and emits nothing. It fixes the type error, checks JavaScript and declaration output and runs the result in a second isolate. The size sweep uses generated ES2022 projects with many small generic modules imported by one entry point, strict checking, skipLibCheck and no emit. It changes the entry point. The incremental path passes the previous unedited build info to each check. A separate process must still catch TS2322 on a bad edit and accept the fix.
- **pool.py** warms two processes, measures their combined proportional set size (PSS) after one idle second and measures the remaining process 250 ms after stopping one. The drop estimates the mapped memory released by retiring a pool member, accounting for shared pages. It excludes kernel resources, unmapped cache and the driver. The before and after difference can include allocator fluctuations. Three trials per size.
- **dynamic.py** gives the same compiler bytes and bridge to a Dynamic Worker. It compares a fresh load on each request with a stable cached ID. The JavaScript module increments a harmless call counter to observe reuse. The runtime can evict cached entries, so a sequence of increasing values is an observation only. The parent reserializes the request for both paths. The parent stays alive in both.
- **summarize.py** checks output shapes and computes medians. File counts exclude configuration. Wall and CPU measurements use milliseconds, memory uses MiB and the estimated crossover uses seconds.

## Measurement boundaries

The main sweep has nine cold checks and 27 warm checks in three batches per size. Warm calls use one process and a fixed compiler module with fresh Wasm memory. Cold checks include process creation and run to the first decoded result. Wall time includes local HTTP, project transfer and response decoding. The host file cache remains warm. The native comparison runs the same version of tsrs as a single-threaded CLI in a new process against prewritten local files, nine times. It has different transport and isolation costs. Dynamic paths each use nine calls following three warmups. They measure a separate wrapper and cannot be subtracted from the main sweep to infer pure isolate creation time.

Cold CPU includes all threads through process termination, including a 250 ms window for background compilation after the first result. Warm CPU uses the change in Linux process CPU ticks over a batch divided by the number of checks. CPU is summed across threads and can exceed elapsed time. Neither measure includes the Python driver. This convention models starting a new host and letting it settle. Immediate termination or a different JIT policy can change the estimate. Wasm linear memory includes reserved stack space. It differs from RSS, PSS and any provider's billable memory.

The estimate assumes one later restart, a CPU-hour valued at four GiB-hours, fully reusable freed memory and no extra state transfers, fees or delay penalty. For a known idle gap, the crossover in seconds is (cold CPU seconds − warm CPU seconds) × 4 ÷ freed GiB. This is a sensitivity calculation for dropping one whole process. It says nothing about the right timeout for an individual session sharing a process. The results do not establish multi-tenant isolation, cloud deployability or compatibility with arbitrary TypeScript projects.

A second install and full run is saved under `repeat/`. To compare with the initial run, use `python3 summarize.py repeat` from this directory. The two sets use the same fixtures and package versions. The paths measure full service calls, which vary with concurrent host load.
