"""Read the saved JSON Lines from this directory. Emit JSON for the estimates."""
import json
import sys
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parent


def read(name):
    return [json.loads(line) for line in (ROOT / (name + ".jsonl")).read_text().splitlines()]


def summary():
    fixture, *runs = read("runs")
    assert fixture['fixture']['test']['result'] == 49
    assert [p['test']['result'] for p in read("packages")] == [[2, 7, True, True], [2, 8, False]]
    assert [r["files"] for r in runs] == [2, 256, 4096]
    for run, pool, dynamic in zip(runs, read("pool"), read("dynamic"), strict=True):
        size = run["files"]
        assert size == pool["files"] == dynamic["files"]
        cold, warm = run["cold"], run["warm"]
        assert len(cold) == len(run["nativeMs"]) == 9
        assert len(warm) == len(pool["trials"]) == 3
        assert all(len(b["wallMs"]) == len(b["incrementalMs"]) == 9 for b in warm)
        fresh, reused = dynamic["modes"]
        assert not fresh["reuse"] and reused["reuse"] and fresh["ordinals"] == [1]*12
        cold_cpu = median(sample["cpuMs"] for sample in cold)
        warm_cpu = median(sample["cpuMs"] for sample in warm)
        freed = median(sample["freedMiB"] for sample in pool["trials"])
        assert freed > 0 and cold_cpu > warm_cpu
        yield dict(files=size, native=median(run["nativeMs"]),
                   warm=median(t for batch in warm for t in batch["wallMs"]),
                   incremental=median(t for batch in warm for t in batch["incrementalMs"]),
                   cold=median(sample["wallMs"] for sample in cold),
                   fresh=median(fresh["wallMs"]), reuse=median(reused["wallMs"]),
                   linear=median(sample["linearMiB"] for sample in cold),
                   coldCPU=cold_cpu, warmCPU=warm_cpu, freed=freed,
                   breakEvenSeconds=(cold_cpu - warm_cpu)/1000 * 4 * 1024 / freed)


if __name__ == "__main__":
    if len(sys.argv) == 2:
        ROOT = Path(sys.argv[1])
    print(json.dumps(list(summary()), indent=2))
