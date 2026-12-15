"""Compare reloading a compiler isolate with reusing a fixed one in a live parent."""
from measure import check, encode, json, memory, milliseconds, proc_cpu, project, runtime, time


def batch(size, reuse):
    data = [encode(dict(files=project(size, edit=changed), reuse=reuse)) for changed in (False, True)]
    times, counts = [], []
    with runtime(config="dynamic.capnp") as (pid, call):
        for i in range(12):
            if i == 3:
                time.sleep(0.25)
                cpu_before = proc_cpu(pid)
            start = milliseconds()
            response = call(data[i % 2])
            times.append(milliseconds()-start)
            check(response)
            counts.append(response["ordinal"])
        cpu_ms = (proc_cpu(pid) - cpu_before) / 9
        time.sleep(1)
        mem = memory(pid)
    if not reuse:
        assert counts == [1]*12
    return dict(reuse=reuse, ordinals=counts, warmupMs=times[:3], wallMs=times[3:],
                cpuMs=cpu_ms, **mem)


if __name__ == "__main__":
    for size in (2, 256, 4096):
        print(json.dumps(dict(files=size, modes=[batch(size, flag) for flag in (False, True)])), flush=True)
