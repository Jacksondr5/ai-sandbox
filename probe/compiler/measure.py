"""Run synthetic TypeScript projects under workerd on x86-64 Linux."""
from contextlib import contextmanager
from pathlib import Path
import http.client
import json
import os
import resource
import select
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parent
WORKERD = ROOT / "node_modules/@cloudflare/workerd-linux-64/bin/workerd"
NATIVE = ROOT / "node_modules/@tsrs/linux-x64-gnu/tsrs"
BUILD = "/project/cache.tsbuildinfo"


def project(count, bad=False, incremental=False, edit=False):
    options = dict(strict=True, module="esnext", target="es2022", lib=["ES2022"],
                   types=[], skipLibCheck=True, noEmit=True)
    if incremental:
        options.update(incremental=True, tsBuildInfoFile="cache.tsbuildinfo")
    files = {"tsconfig.json": json.dumps(dict(compilerOptions=options))}
    imports, calls = [], []
    for i in range(count-1):
        files[f"part{i}.ts"] = (
            f"export type Item{i}<T> = Readonly<{{id: number, value: T}}>;\n"
            f"export function cost{i}(item: Item{i}<number>): number {{\n"
            f"  return item.id + item.value * {i+1};\n}}\n")
        imports.append(f'import {{cost{i}}} from "./part{i}.js";')
        value = '"bad"' if bad and i == 0 else i + int(edit and i == 0)
        calls.append(f"cost{i}({{id: {i}, value: {value}}})")
    files["entry.ts"] = "\n".join(imports) + "\nexport const totals: number[] = [\n" + ",\n".join(calls) + "];"
    return {"/project/" + name: text for name, text in files.items()}


def memory(pid):
    stats = {}
    for line in Path(f"/proc/{pid}/smaps_rollup").read_text().splitlines():
        key, _, val = line.partition(":")
        if key in {"Private_Clean", "Private_Dirty", "Rss", "Pss"}:
            stats[key] = int(val.split()[0]) / 1024
    return dict(rssMiB=stats["Rss"], pssMiB=stats["Pss"], privateDirtyMiB=stats["Private_Dirty"])


@contextmanager
def runtime(directory=ROOT, config="runtime.capnp"):
    proc = subprocess.Popen([WORKERD, "serve", config, "--experimental", "--control-fd=1"],
                            cwd=directory, stdout=subprocess.PIPE, stdin=subprocess.DEVNULL)
    try:
        if not select.select([proc.stdout], [], [], 10)[0]:
            raise TimeoutError("workerd did not start")
        port = json.loads(proc.stdout.readline())["port"]
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)

        def call(body=None):
            if body is None:
                conn.request("GET", "/fixture")
            else:
                conn.request("POST", "/compile", body, {"Content-Type": "application/json"})
            response = conn.getresponse()
            data = response.read()
            if response.status != 200:
                raise RuntimeError(data.decode()[:1000])
            return json.loads(data)
        try:
            yield proc.pid, call
        finally:
            conn.close()
    finally:
        proc.kill()
        proc.wait()
        proc.stdout.close()


def encode(files):
    return json.dumps(files, separators=(",", ":")).encode()


def check(res):
    assert res["status"] == 0 and res["diagnostics"] == [], str(res)[:400]


def cpu():
    t = resource.getrusage(resource.RUSAGE_CHILDREN)
    return (t.ru_utime + t.ru_stime) * 1000


def milliseconds():
    return time.perf_counter_ns() / 1e6


def proc_cpu(pid):
    stat = Path(f"/proc/{pid}/stat").read_text().split()
    return (int(stat[13]) + int(stat[14])) * 1000 / os.sysconf("SC_CLK_TCK")


def timed(call, payload):
    begin = milliseconds()
    res = call(payload)
    elapsed = milliseconds() - begin
    check(res)
    return elapsed, res["linearBytes"] / 1048576


def cold(payload):
    start_cpu = cpu()
    start = milliseconds()
    with runtime() as (pid, call):
        ready = milliseconds()
        _, linear = timed(call, payload)
        elapsed = milliseconds() - start
        # Give background compilation the same short settling window on each boot.
        time.sleep(0.25)
        mem = memory(pid)
    return dict(readyMs=ready-start, wallMs=elapsed, linearMiB=linear,
                cpuMs=cpu()-start_cpu, **mem)


def warm(payload, edited, incremental, repeats):
    with runtime() as (pid, call):
        # Warm up the module, not the project. Every invocation gets a new instance and VFS.
        for _ in range(4):
            timed(call, payload)
        time.sleep(0.25)
        before = proc_cpu(pid)
        samples = [timed(call, edited if i % 2 == 0 else payload) for i in range(repeats)]
        after = proc_cpu(pid)
        time.sleep(1)
        mem = memory(pid)
        inc = [timed(call, incremental) for _ in range(repeats)]
        assert len({pair[1] for pair in samples}) <= 2
    return dict(wallMs=[v[0] for v in samples], linearMiB=[v[1] for v in samples],
                cpuMs=(after-before)/repeats, incrementalMs=[v[0] for v in inc],
                incrementalLinearMiB=inc[0][1], **mem)


def native(files, repeats):
    with tempfile.TemporaryDirectory() as tmp:
        for key, value in files.items():
            (Path(tmp) / Path(key).name).write_text(value)
        times = []
        for _ in range(repeats):
            begin = milliseconds()
            proc = subprocess.run([NATIVE, "-p", ".", "--singleThreaded", "--pretty", "false"],
                                  cwd=tmp, capture_output=True)
            if proc.returncode:
                raise RuntimeError(proc.stdout[:500], proc.stderr[:500])
            times.append(milliseconds() - begin)
        return times


def exercise():
    with runtime() as (_, call):
        res = call()
        assert res["broken"]["status"] and res["broken"]["diagnostics"][0][0] == 2345
        assert not res["broken"]["outputs"]
        check(res["fixed"])
        assert len(res["fixed"]["outputs"]) == 4
        assert "number" in res["fixed"]["outputs"]["/project/check.d.ts"]
        assert res["test"] == dict(result=49, bindings=[])
        print(json.dumps(dict(fixture=res)), flush=True)


def measure(n, repeats=9):
    plain = project(n)
    changed = project(n, edit=True)
    payload, edited = encode(plain), encode(changed)
    with runtime() as (_, call):
        initial = call(encode(project(n, incremental=True)))
        check(initial)
        cache = initial["outputs"][BUILD]
    # Send only files and saved build info into a different process. A bad edit must be noticed.
    incremental = encode({**project(n, edit=True, incremental=True), BUILD: cache})
    with runtime() as (_, call):
        broken = call(encode({**project(n, bad=True, incremental=True), BUILD: cache}))
        assert broken["status"] and broken["diagnostics"][0][0] == 2322, broken["diagnostics"][:1]
        check(call(incremental))
    boots, batches, baseline = [], [], []
    for _ in range(3):
        boots += [cold(edited) for _ in range(3)]
        batches.append(warm(payload, edited, incremental, repeats))
        baseline += native(changed, 3)
    print(json.dumps(dict(files=n, payloadBytes=len(edited), buildInfoBytes=len(cache.encode()),
                          incrementalDiagnostic=2322, cold=boots, warm=batches,
                          nativeMs=baseline)), flush=True)


if __name__ == "__main__":
    exercise()
    for size in (2, 256, 4096):
        measure(size)
