"""Compile pinned library sources in memory and test emitted modules in a fresh Worker."""
from measure import ROOT, Path, check, encode, json, runtime, tempfile

IMMER = """
import { produce } from "./immer"
const base = {items: [{quantity: 2}], owner: {name: "sample"}}
const changed = produce(base, draft => { draft.items[0]!.quantity += 5 })
export const result = [base.items[0]!.quantity, changed.items[0]!.quantity,
                       base.owner === changed.owner, base.items !== changed.items]
"""
TABLE = """
import { createTable, getCoreRowModel } from "./index"
const table = createTable<{id: string, cost: number}>({
  data: [{id: "a", cost: 4}, {id: "b", cost: 8}],
  columns: [{accessorKey: "id"}, {accessorKey: "cost"}],
  state: {columnVisibility: {cost: false}},
  onStateChange: () => {}, renderFallbackValue: null,
  getCoreRowModel: getCoreRowModel()
})
export const result = [table.getRowModel().rows.length, table.getRow("1").getValue("cost"),
                       table.getColumn("cost")!.getIsVisible()]
"""


def compile_package(name, test, expected):
    root = ROOT / "node_modules" / name / "src"
    files = {"/project/src/" + p.relative_to(root).as_posix(): p.read_text()
             for p in sorted(root.rglob("*.ts"))}
    count = len(files)
    files["/project/src/spec.ts"] = test
    # Only a type declaration here. The runtime supplies the matching fixed value.
    files["/project/env.d.ts"] = "declare const process: {env: {NODE_ENV: string}}"
    opts = dict(strict=True, module="esnext", target="es2022", types=[], skipLibCheck=True,
                rootDir="src", outDir="dist", moduleResolution="bundler",
                declaration=True, noEmitOnError=True)
    if name == "immer":
        opts["lib"] = ["ES2022"]
    files["/project/tsconfig.json"] = json.dumps(dict(compilerOptions=opts))
    with runtime() as (_, call):
        compiled = call(encode(files))
        check(compiled)
    # The loader uses exact module names. Map extensionless imports to emitted .js.
    output = compiled["outputs"]
    modules = {p.removeprefix("/project/dist/").removesuffix(".js"): {"js": src}
               for p, src in output.items() if p.endswith(".js")}
    assert len(modules) == sum(p.endswith(".d.ts") for p in output)
    with tempfile.TemporaryDirectory() as directory:
        for file in ("runtime.capnp", "runner.js"):
            (Path(directory) / file).write_bytes((ROOT / "runner" / file).read_bytes())
        (Path(directory) / "modules.json").write_text(json.dumps(modules))
        with runtime(directory) as (_, call):
            ran = call()
        assert ran == dict(result=expected, bindings=[]), ran
    return dict(package=name, inputTsFiles=count, testFiles=1, jsOutputs=len(modules),
                declarations=len(output)-len(modules), linearMiB=compiled["linearBytes"]/1048576,
                test=ran)


if __name__ == "__main__":
    print(json.dumps(compile_package("immer", IMMER, [2, 7, True, True])))
    print(json.dumps(compile_package("@tanstack/table-core", TABLE, [2, 8, False])))
