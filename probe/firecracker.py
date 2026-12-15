"""Local KVM control, Linux x86-64. Only executes the enclosed arithmetic tool."""
from contextlib import ExitStack, chdir, contextmanager
import http.client
import json
import math
import os
from pathlib import Path
import socket
import struct
import subprocess
import tempfile
import time

fc = Path(os.getenv("FIRECRACKER", "firecracker")).resolve(strict=True)
kernel = Path(os.getenv("VMLINUX", "vmlinux")).resolve(strict=True)
guest = Path(__file__).with_name("guest.c").resolve()
now = time.perf_counter


def connect(path):
    sock = socket.socket(socket.AF_UNIX)
    sock.settimeout(2)
    try:
        sock.connect(path)
        return sock
    except OSError:
        sock.close()
        raise


def api(path, body, method="PUT"):
    client = http.client.HTTPConnection("localhost")
    client.sock = connect("api.sock")
    try:
        client.request(method, path, json.dumps(body), {"Content-Type": "application/json"})
        response = client.getresponse()
        if response.status != 204:
            raise RuntimeError(path, response.status, response.read())
    finally:
        client.close()


def tool(n):
    with connect("vm.sock") as sock:
        sock.sendall(b"CONNECT 5050\n")
        with sock.makefile("rb") as reader:
            if not reader.readline().startswith(b"OK "):
                raise ConnectionError("guest isn't ready")
            sock.sendall(struct.pack("<I", n))
            result, = struct.unpack("<I", reader.read(4))
            assert result == n + 32 * (n + n % 2 + 31)


@contextmanager
def running_guest(resume, n, prefix="."):
    for name in ["api.sock", "vm.sock"]:
        Path(name).unlink(missing_ok=True)
    begin = now()
    proc = subprocess.Popen([fc, "--api-sock", "api.sock", "--level", "Error"],
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    try:
        while not Path("api.sock").exists():
            if proc.poll() is not None or now() - begin > 3:
                raise RuntimeError("Firecracker startup failed")
            time.sleep(0.0001)
        if resume:
            api("/snapshot/load", {"snapshot_path": prefix + "/vm.state",
                "mem_backend": {"backend_type": "File", "backend_path": prefix + "/vm.mem"},
                "resume_vm": True})
        else:
            api("/machine-config", {"vcpu_count": 1, "mem_size_mib": 128})
            api("/boot-source", {"kernel_image_path": str(kernel), "initrd_path": "initrd",
                "boot_args": "console=ttyS0 quiet reboot=k panic=1 pci=off rdinit=/init"})
            api("/vsock", {"guest_cid": 3, "uds_path": "vm.sock"})
            api("/actions", {"action_type": "InstanceStart"})
        while True:
            try:
                tool(n)
                break
            except (OSError, struct.error):
                if proc.poll() is not None or now() - begin > 5:
                    raise
                time.sleep(0.0005)
        yield proc.pid, (now() - begin) * 1000
    finally:
        proc.kill()
        proc.wait()


def measure(resume, n, create_snapshot=False):
    with running_guest(resume, n) as (_, elapsed):
        if create_snapshot:
            for i in range(500):
                start = now()
                tool(i)
                warm.append((now() - start) * 1000)
            time.sleep(0.05)
            start = now()
            api("/vm", {"state": "Paused"}, "PATCH")
            api("/snapshot/create", {"snapshot_type": "Full", "snapshot_path": "vm.state",
                                     "mem_file_path": "vm.mem"})
            print(json.dumps(dict(snapshotMs=(now()-start)*1000,
                                  allocatedMiB=Path("vm.mem").stat().st_blocks/2048)))
        return elapsed


def pool(size):
    # Only the blank, local snapshot is shared. Each clone gets its own socket directory.
    with ExitStack() as stack:
        pids = []
        for i in range(size):
            directory = Path(str(i))
            directory.mkdir()
            with chdir(directory):
                pid, _ = stack.enter_context(running_guest(True, i, ".."))
                pids.append(pid)
        time.sleep(1)
        totals = {"Rss": 0, "Pss": 0, "Private_Clean": 0, "Private_Dirty": 0}
        for pid in pids:
            for line in Path(f"/proc/{pid}/smaps_rollup").read_text().splitlines():
                key, _, value = line.partition(":")
                if key in totals:
                    totals[key] += int(value.split()[0])
        print(json.dumps(dict(clones=size, totalKiB=totals)))


def report(mode, times):
    values = sorted(times)
    print(json.dumps(dict(mode=mode, n=len(values),
          p50ms=values[math.ceil(.5*len(values))-1], p95ms=values[math.ceil(.95*len(values))-1])))


warm = []
with tempfile.TemporaryDirectory(prefix="vm-probe-") as tmp:
    os.chdir(tmp)
    subprocess.run(["gcc", "-static", "-O2", "-s", str(guest), "-o", "init"], check=True)
    with open("initrd", "wb") as archive:
        subprocess.run(["cpio", "-o", "-H", "newc", "--quiet"], input=b"init\n",
                       stdout=archive, check=True)
    measure(False, 0, create_snapshot=True)
    size = int(os.getenv("CLONES", 0))
    if size:
        assert 1 <= size <= 64
        pool(size)
    else:
        report("warm", warm)
        report("boot", [measure(False, i) for i in range(30)])
        report("restore", [measure(True, i) for i in range(100)])
