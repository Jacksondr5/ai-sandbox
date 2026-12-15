"""Estimate marginal process memory while another compiler stays warm."""
from measure import encode, json, memory, project, runtime, time, timed


def sample(n):
    data = encode(project(n, edit=True))
    with runtime() as (first, call):
        for _ in range(6):
            timed(call, data)
        with runtime() as (second, other):
            for _ in range(6):
                timed(other, data)
            time.sleep(1)
            a, b = memory(first), memory(second)
        time.sleep(0.25)
        remaining = memory(first)
    return dict(first=a, second=b, remaining=remaining,
                freedMiB=a["pssMiB"] + b["pssMiB"] - remaining["pssMiB"])


if __name__ == "__main__":
    for size in (2, 256, 4096):
        print(json.dumps(dict(files=size, trials=[sample(size) for _ in range(3)])), flush=True)
