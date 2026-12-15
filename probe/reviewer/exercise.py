"""Export an invented Git history into two narrow review snapshots for workerd."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
WORKERD = HERE / "node_modules/@cloudflare/workerd-linux-64/bin/workerd"


def prepare(repo):
    # Only this trusted fixture builder invokes Git. No agent inputs enter argv.
    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(repo.parent),
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_LITERAL_PATHSPECS": "1",
        "GIT_AUTHOR_DATE": "2026-01-15T10:00:00-05:00",
        "GIT_COMMITTER_DATE": "2026-01-15T10:00:00-05:00",
        "LC_ALL": "C",
    }

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=repo, env=env)

    def commit(message):
        git("add", "-A")
        git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
            "commit", "-qm", message)
        return git("rev-parse", "HEAD").decode().strip()

    def export_tree(sha):
        files = {}
        for entry in git("ls-tree", "-rz", sha).split(b"\0"):
            if not entry:
                continue
            info, name = entry.split(b"\t", 1)
            mode, _, oid = info.decode().split()
            text = None
            if mode in ("100644", "100755"):
                blob = git("cat-file", "blob", oid)
                if b"\0" not in blob and len(blob) <= 65536:
                    try:
                        text = blob.decode("utf-8")
                    except UnicodeDecodeError:
                        pass
            files[name.decode()] = text
        return files

    def pair(base, head):
        old, new = export_tree(base), export_tree(head)
        changes = []
        counts = {}
        for entry in git("diff", "--no-renames", "--numstat", "-z", base, head, "--").split(b"\0"):
            if entry:
                added, removed, name = entry.split(b"\t", 2)
                if added.isdigit() and removed.isdigit():
                    counts[name] = (int(added), int(removed))
        parts = git("diff", "--no-renames", "--name-status", "-z", base, head, "--").split(b"\0")
        for status, path in zip(parts[:-1:2], parts[1::2], strict=True):
            name = path.decode()
            patch = None
            if all(name not in files or files[name] is not None for files in (old, new)):
                patch = git("diff", "--no-color", "--no-renames", "--no-ext-diff",
                            "--no-textconv", "--unified=3", base, head, "--", name).decode()
            added, removed = counts.get(path, (None, None)) if patch is not None else (None, None)
            changes.append(dict(path=name, status=status.decode(), patch=patch,
                                added=added, removed=removed))
        return {
            "refs": {"base": base, "head": head},
            "trees": {key: [dict(path=p, text=s) for p, s in files.items()]
                      for key, files in (("base", old), ("head", new))},
            "changes": changes,
        }

    git("init", "-q", "-b", "main")
    (repo / "src").mkdir()
    (repo / "src/caller.js").write_text("import { price } from './price.js';\nexport const free = price(0);\n")
    (repo / "review rules.md").write_text("A price of zero is valid. Only missing prices default to 5.\n")
    (repo / "old.md").write_text("Retired text\n")
    (repo / "large.txt").write_text(("z" * 700 + "\n") * 60)
    (repo / "long.txt").write_text("あ" * 6000)
    price = repo / "src/price.js"
    notes = repo / "notes.txt"
    middle = "".join(f"line {i}\n" for i in range(1, 16))
    notes.write_text("first\n" + middle + "last")
    price.write_text("export function price(n) {\n  return n == null ? 5 : n;\n}\n")
    base = commit("Baseline")
    notes.write_text("new\nfirst\n" + middle + "updated")
    price.write_text("export function price(n) {\n  return n || 5;\n}\n")
    (repo / "old.md").unlink()
    (repo / "new.md").write_text("Pricing change\n")
    (repo / "sample.bin").write_bytes(b"x\x00y")
    (repo / "invalid.txt").write_bytes(b"\xff")
    (repo / "link").symlink_to("../outside.txt")
    head = commit("Simplify price handling")
    price.write_text("export function price(n) {\n  return n ?? 5;\n}\n")
    fix = commit("Preserve zero")
    price.write_text("Dirty workspace data\n")
    (repo / "untracked.txt").write_text("Temporary data\n")
    (repo.parent / "outside.txt").write_text("Outside the tree\n")
    return [pair(base, head), pair(head, fix)]


def main():
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        repo = root / "repo"
        repo.mkdir()
        snapshots = prepare(repo)
        # The test host gets both pairs. Each new child receives just its own.
        for name in ("test.js", "reviewer.js", "runtime.capnp"):
            shutil.copyfile(HERE / name, root / name)
        (root / "sample.json").write_text(json.dumps(snapshots))
        subprocess.run([WORKERD, "test", "--experimental", "runtime.capnp"], cwd=root,
                       env={"PATH": os.environ["PATH"], "PWD": str(root)}, check=True, timeout=30)


if __name__ == "__main__":
    main()
