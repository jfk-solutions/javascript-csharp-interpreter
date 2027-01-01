Measure the time to the first result separately from the cost of the next call. The first run may download modules, parse C# and construct a script object. A repeated call on that object can reuse all three.

## Choose what to load

For syntax inspection, import `parse` from `@jfk-solutions/javascript-csharp-interpreter/parser`. An editor can load the interpreter when the user chooses **Run**.

```js
import { parse } from '@jfk-solutions/javascript-csharp-interpreter/parser';

export function listTypes(source) {
  return parse(source).classes.map(type => type.name);
}

export async function run(source) {
  const { CSharpInterpreter } = await import('@jfk-solutions/javascript-csharp-interpreter');
  const app = await new CSharpInterpreter().createAsync(source, 'Report');
  try {
    return await app.invoke('Run');
  } finally {
    app.dispose();
  }
}
```

For scripts that only use core types, `create()` and `createSession()` avoid loading optional namespaces. The asynchronous variants select modules from recognized `using` directives and qualified references across the supplied project. An unused `using System.Linq;` can therefore load LINQ before any method runs. Remove unused imports and check which files the entry type actually needs. See [projects](../projects/) and [library coverage](../clr/).

Enable ES module code splitting for both the page and its workers. Deploy every generated chunk with the entry files. Keep older chunks available while cached pages still reference them. A missing chunk can surface only when a user first runs a script that needs it.

## Read the download sizes

The [homepage size report](../../#size) measures minified ES2022 browser modules. The first table shows what each entry point downloads from an empty cache. Expand **Optional modules** to see how much each module adds after the interpreter has loaded. For instance, the managed DLL loader shares code with the interpreter. Its incremental size is smaller than its standalone size.

The virtual file storage row covers the shared file tree, which can also load for XML and ZIP operations. The file provider session row covers the bridge that tracks edits for `flush()`. Some namespaces share a module. Adding all rows would count shared files more than once. The full browser build counts each file once.

Run `npm run site:sizes` with Node.js 24 from the repository root to reproduce the measurements. The build excludes the website, Node.js adapters, source maps, fonts and Monaco editor.

The report compresses each output file separately with gzip level 9, Brotli quality 11 and Zstandard level 19, then sums the file sizes for each encoding. Compare one encoding at a time. Your server may choose a different encoding or compression level. Smaller transfers can still require substantial JavaScript parsing and initialization.

Check the production build in the browser's Network panel. Start with an empty cache, open the editor, then run a core script and a script with an optional namespace. Record which requests appear at each step. Repeat with caching enabled. Compare transferred bytes, decoded resource sizes and the time until a usable result. Include the worker's requests in the trace.

## Reuse a session

For repeated calls on the same state, keep one script instance. For fresh instance fields with shared static state, create entries from a session. The following example measures session setup, entry construction and invocation separately.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter();
const source = `
  using System.Linq;
  class Report {
    public int Run(int n) => Enumerable.Range(1, n).Sum();
  }`;

const start = performance.now();
const session = await engine.createSessionAsync(source);
const ready = performance.now();
try {
  const entry = session.create('Report');
  const created = performance.now();
  const result = await entry.invoke('Run', 100);
  const done = performance.now();
  console.log({ result, setupMs: ready - start,
    entryMs: created - ready, invokeMs: done - created });
} finally {
  session.dispose();
}
```

This timer starts after the main JavaScript import. Measure navigation or worker startup separately. If a script uses [providers](../providers/), include file loading in setup, time external calls separately where possible and measure `await session.flush()` if persistence matters. Start a new session when static fields, pending work or the working file tree must be isolated.

## Keep the page responsive

Run CPU-intensive scripts in a module worker. Create the interpreter inside the worker and send source, arguments and plain results through messages. Reuse a worker for related runs to preserve its module cache. Batch frequent console output and bound the output queue. For large binary inputs, transfer an `ArrayBuffer` when the sender can give up ownership.

Measure round-trip time in the page and execution time inside the worker. A large gap can come from startup, message copying or queueing. Set an external deadline in the page and terminate a stuck worker. Worker termination skips cleanup, so arrange any required commits before normal shutdown. See [execution limits](../limits/).

## Compare two revisions

Run the benchmark from the repository root on an idle machine with the same Node.js version for both revisions. Replace `../baseline` with the path to another checkout.

```sh
npm run benchmark
npm run benchmark -- --compare ../baseline --rounds 21
npm run --silent benchmark -- --json > benchmark.json
```

The harness warms up each workload, checks the result of each batch and alternates the order of comparable revisions. Compare median microseconds per operation for the same workload. Batch sizes vary. A speedup above one means the current checkout completed the workload faster. Inspect the raw samples in the JSON report when the difference is small.

Use the parsing and creation cases for startup changes, the session entry case for repeated construction and the invocation cases for execution changes. These local measurements exclude browser downloads. Confirm improvements in the target application with representative scripts and data.
