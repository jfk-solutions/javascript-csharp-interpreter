Measure the time to the first result separately from the cost of the next call. The first run may download modules, parse C# and construct a script object. A repeated call on that object can reuse all three.

## Choose what to load

Use `@jfk-solutions/javascript-csharp-interpreter/runtime` to run scripts without shipping the project analysis tools. It has the same constructor, sessions, multi-file execution and host bindings as the main entry. Use the main package if you call `analyzeProject()`. Choose one entry for the application.

For syntax inspection, import `parse` from `@jfk-solutions/javascript-csharp-interpreter/parser`. An editor can load the interpreter when the user chooses **Run**.

```js
import { parse } from '@jfk-solutions/javascript-csharp-interpreter/parser';

export function listTypes(source) {
  return parse(source).classes.map(type => type.name);
}

export async function run(source) {
  const { CSharpInterpreter } = await import('@jfk-solutions/javascript-csharp-interpreter/runtime');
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

The [homepage size report](../../#size) measures a minified ES2022 build with several entry points. The first table counts each entry's static dependencies from an empty cache. A bundler targeting only one entry can combine files differently and compress them more efficiently. Expand **Optional modules** to see how much each module adds after the interpreter has loaded. For instance, the managed DLL loader shares code with the interpreter. Cooperative call analysis loads only for sessions that need it.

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
npm run benchmark -- --generic --rounds 21
npm run --silent benchmark -- --json > benchmark.json
```

The harness warms up each workload, checks the result of each batch and alternates the order of comparable revisions. Compare median microseconds per operation for the same workload. Batch sizes vary. A speedup above one means the current checkout completed the workload faster. Inspect the raw samples in the JSON report when the difference is small.

Use the parsing and creation cases for startup changes, the session entry case for repeated construction and the invocation cases for execution changes. These local measurements exclude browser downloads. Confirm improvements in the target application with representative scripts and data.

## Compare source and bytecode

C# source runs through a syntax tree evaluator. Simple integer loops can bind directly to local variables. On Node.js 24, `--generic` disables this optimization in the benchmark process so you can measure the same source with the general evaluator.

The [managed assembly loader](../managed/) and `DynamicMethod` share a stack VM for Common Intermediate Language (CIL) bytecode. The verifier checks operands and stack types before the VM selects fast instructions for common operations. Every executed instruction consumes a step. Ordinary source does not automatically compile to CIL.

Compare `source-sum-100` and `managed-sum-100` for repeated sums of 1 through 100. Source calls go through `invoke`; the VM uses an already bound method. The `managed-load-bind` case includes reading the assembly from memory, binding, one small call and disposal. A faster loop may still cost more for one-off use.
