# Does an agent need to stay in memory?

Two local probes examine what stays resident during a simulated model wait and how much time it takes to get a tiny tool result. Both run a fixed arithmetic operation on invented integers. Neither contacts an LLM or reads a transcript. These programs are research probes and have no production security boundary.

## Reproduce the Worker experiment

Use Linux with Node 24 (tested with 24.14.0), npm and access to the child process's /proc files. Run from this directory. The version of workerd tested requires its experimental loader flag. The runner sets that flag and binds both listeners to ephemeral loopback ports.

```bash
set -eu
scratch=$(mktemp -d)
npm install --prefix "$scratch" --no-fund --no-audit workerd@1.20261211.1
export WORKERD="$scratch/node_modules/.bin/workerd"
CACHE_CONTROL=1 node run.mjs
SESSIONS=64 REPEATS=1 CACHE_CONTROL=1 node run.mjs
WAIT_MS=12000 REPEATS=1 CACHE_CONTROL=1 node run.mjs
```

Each mode gets a new workerd process. After 32 serial warmups, we sample its baseline. We admit 8 sessions at a time until all 256 have finished tool one. The mock provider holds the response until all sessions are waiting and the measurement has completed. In the returned case, no request is left outstanding. A separate Node driver stores one integer per session in SQLite in every mode. It verifies every first and second result against a closed-form calculation.

| Output mode | What happens between the two operations |
| --- | --- |
| inside | One fresh Dynamic Worker per session makes the mock model call and waits inside it. |
| parent | The shared parent reads the fresh tool's entire result and waits for the model in the same parent request. |
| split | The first tool request finishes. An independent request to a shared Worker waits for the model. Another request runs the next tool. |
| returned | All requests finish. After measuring the idle process, the driver kills it, reopens SQLite and starts a different process to run tool two from the saved result. |
| reuse | Like parent, with one stable loader ID and fixed, stateless code instead of a fresh instance each time. Enabled by CACHE_CONTROL=1. |

**Reading the numbers.** extraMiB is the change in process resident set size (RSS) 250 ms after the last admission. endMiB is sampled again after WAIT_MS, by default 1,000 ms. waitCpuMs uses the Linux process CPU counter during this interval. Zero means no observed tick at the reported frequency. Memory includes the runtime allocator and caches. It excludes the Node driver, SQLite, OS socket buffers and external services. The long-wait run was collected before adding the PSS field. Its RSS method is unchanged.

The separate latency loop interleaves three paths over loopback HTTP with keep-alive. Direct runs in the existing trusted Worker, cached uses loader.get with a fixed ID, and fresh calls loader.load every time. It discards 50 warmups per path and reports nearest-rank p50 and p95 over 500 sequential calls per path per round. It excludes workerd startup, the mock wait and persistence. The same code is supplied on every load.

## Reproduce the microVM control

Use an x86-64 Linux host with user access to KVM, Python 3.11+, GCC with static libc, GNU cpio, curl, tar and sha256sum. These commands fetch the official Firecracker release and a [Firecracker CI kernel](https://github.com/firecracker-microvm/firecracker/blob/main/docs/getting-started.md). They check both against the digests used here. Only the supplied C program runs as guest init. The guest has no network interface, host mount or disk image. Each run builds its own initramfs and snapshot in a temporary directory.

```bash
set -eu
scratch=$(mktemp -d)
(
  cd "$scratch"
  curl -fsSL https://github.com/firecracker-microvm/firecracker/releases/download/v1.18.0/firecracker-v1.18.0-x86_64.tgz -o fc.tgz
  curl -fsSL https://s3.amazonaws.com/spec.ccfc.min/firecracker-ci/20261209-90f750c9a2cf-0/x86_64/vmlinux-6.1.188 -o vmlinux
  echo '1ac8eec866dd5eea14efecf6323e22b23eea24054545338a5b34bc5bca6623cd  fc.tgz' | sha256sum -c -
  echo '0ed783f139dd83c27807d35bf5c3817f96cbd9724c2aa3feee998975fb8a9910  vmlinux' | sha256sum -c -
  tar -xzf fc.tgz release-v1.18.0-x86_64/firecracker-v1.18.0-x86_64
)
export FIRECRACKER="$scratch/release-v1.18.0-x86_64/firecracker-v1.18.0-x86_64"
export VMLINUX="$scratch/vmlinux"
python3 firecracker.py
CLONES=64 python3 firecracker.py
```

The guest has one vCPU and 128 MiB of configured memory. It returns the same arithmetic result as the Worker through a new vsock connection. Boot and restore timings start before creating the Firecracker process and end when the first correct response arrives. Warm measures a request to a running guest. Each restore uses the same local template with a warm host file cache. The separate snapshotMs field measures pausing and writing one full memory image, excluding replication. A template can be reused. Saving a different session's live state each time has a different cost.

The CLONES run creates up to 64 concurrent guests, confirms one result from each, waits one second and sums proportional set size (PSS) from smaps_rollup. PSS splits mapped pages among all processes using them. It excludes kernel resources, unmapped file cache and snapshot storage. Compare with total waiting.pssKiB for a Worker process at the same session count. The guest has no interpreter, language libraries, live model connections or growing workspace. Its nearly identical pages favor sharing. Never extrapolate these results to per-agent RAM guarantees. Run the probes serially so other copies of a binary do not distort PSS.

## Recorded runs

The results directory contains JSON Lines output. workerd.jsonl holds three complete rounds. The third was rerun independently after the combined command was interrupted. long-wait.jsonl tests a longer wait, and worker-memory-64.jsonl is the small concurrency control. firecracker-first.jsonl and firecracker.jsonl are independent latency runs. clone-memory.jsonl has three pool measurements. The initial Firecracker run preceded the addition of the optional clone mode.

The two probes use different languages, transports and existing infrastructure. Use the timings to compare lifecycle choices within a runtime. Cross-runtime figures indicate orders of magnitude only. These tests do not measure cloud billing, security, peak throughput, model quality or the working set of real software.
