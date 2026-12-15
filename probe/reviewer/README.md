# Reviewer tools in disposable Workers

The probe builds a temporary Git repository from invented files. The first change makes a price of zero fall back to the default. A second commit fixes it. Tests follow the evidence a reviewer needs, including an unchanged caller and a file with the review rules. No LLM or coordinator is involved.

## Run

Use Linux x86-64, Node with npm, Git, and Python 3.10 or later. Tested with Node 24 and Python 3.12. The lockfile pins the workerd executable. From this directory run

```sh
npm ci --ignore-scripts --no-fund --no-audit
npm test
```

The test harness uses the experimental Worker Loader through workerd test. It opens no listening socket. The temporary directory is removed after the run. The three test handlers cover initial review, a follow-up fix, and scope and result limits.

## Query contract

A trusted Python fixture builder resolves commits and exports Git blobs, change statistics and patches. The parent hands a **single pair** of immutable trees to a new child Worker on each call. The child has no system shell, host filesystem, credential bindings or outbound network binding. It receives queries as JSON POST bodies. The following are separate requests.

```json
{"op":"list","dir":"src"}
{"op":"changes"}
{"op":"diff","path":"src/price.js"}
{"op":"read","ref":"base","path":"src/price.js","start":2,"limit":1}
{"op":"search","dir":"src","text":"price(0)"}
```

- Every page includes the full base and head commit IDs. Use the returned `next` as the one-based `start` with the same query and pair. Null ends the sequence. The default limit is 30 rows, maximum 100. Requests are capped at 4 KiB and pages at 16 KiB. A single row that cannot fit is an error.
- List and search operate recursively under an optional literal directory. Read, list and search use the head unless the caller selects the base. Search matches a case-sensitive literal once per matching line. It reports the number of unreadable entries across the selected tree. Read uses one-based source lines.
- Changes lists paths, Git status letters, line counts and patch availability. Rename detection is off. Diff is per changed path, with separate source positions on each side of a hunk. The follow-up review compares the first head with the fix.
- Only regular, UTF-8 blobs up to 64 KiB with no NUL bytes have readable content. Links and unsupported blobs stay visible as metadata. A patch involving unavailable content is also withheld.

## Limits

This tests a tool interface and isolation of the supplied data in a fixture. Native Git runs in the trusted fixture builder. There is no Git process in the isolate. The example assumes that the whole pair is authorized. It neither authenticates principals nor filters secrets or restricted paths inside those trees. Use only the invented fixture. A real exporter must check access on both sides of every change before exposing content, patches, paths, counts or history.

Serializing complete trees per request and rescanning for each page are intentionally simple. Measure the next version with shared, immutable blob storage and bounded on-demand reads. There is no production tenant boundary, resource accounting, arbitrary repository support, full Git history, PR service, executable test capability, or quality evaluation of model-generated findings here.
