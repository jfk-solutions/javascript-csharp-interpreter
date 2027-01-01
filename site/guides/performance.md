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

C# source starts on the syntax tree evaluator. Simple integer loops can bind directly to local variables. On the 24th call to a method the interpreter checks whether the entire body can run as bytecode. Reusing the same session lets calls share that compiled plan. Each call still has its own arguments and locals.

LINQ counts calls to each lambda separately. For example, when you enumerate `Enumerable.Range(1, 1000).Where(x => x % 2 == 0).Select(x => x * 3)`, the predicate runs 1,000 times and the projection runs 500 times. Both can switch to verified bytecode during that enumeration.

The same optimization applies when you store these lambdas in compatible `Func<int, bool>` and `Func<int, int>` variables. You can compare the `linq` and `linq-delegate-sum` benchmarks to measure both forms on the same input.

```cs
Func<int, bool> even = x => x % 2 == 0;
Func<int, int> triple = x => x * 3;
int total = Enumerable.Range(1, 1000).Where(even).Select(triple).Sum();
```

### Indexed queries and captured variables

The VM accepts one or two `int` or `double` inputs and returns an `int`, `double` or `bool`. In an indexed query the second input is the zero-based index. A captured local stays live even after the code warms up.

```cs
int skip = 50;
int factor = 2;
var query = Enumerable.Range(1, 100)
    .Where((value, index) => index >= skip)
    .Select(value => value * factor);
int first = query.Sum();   // 7550
factor = 3;
int second = query.Sum();  // 11325
```

The first enumeration reads values 51 through 100. The second uses the same code and reads the new factor. Each call checks that the names still resolve to ordinary `int` or `double` locals or parameters. Other numeric types, reference aliases and host properties use the evaluator. Direct delegate calls can take the same bytecode path when positional arguments match the declared types exactly.

Run the `linq-array-captured-where-select`, `linq-array-dual-capture`, `linq-array-indexed-select`, `linq-array-indexed-where` and `delegate-direct-captured` benchmarks to compare these cases on your machine.

`Sum()` and `Average()` can read ordinary arrays directly. They visit the elements in order and stop at the first error. For `long` inputs, the runtime uses JavaScript numbers while each addition remains exact. If the result would leave the safe integer range, it repeats the addition with the original operands using `BigInt` and checks the 64-bit bounds. Use the `linq-array-sum`, `linq-long-array-sum` and `linq-array-where-average` benchmarks to compare these paths.

For example, this method takes the bytecode path after warmup when called with two ordinary integers.

```csharp
public int Gcd(int a, int b) {
    while (b != 0) {
        int remainder = a % b;
        a = b;
        b = remainder;
    }
    return a;
}
```

The compiler accepts small methods with by-value `int` and `double` parameters, numeric locals, arithmetic, integer shifts, branches and simple loops. Results can be `int`, `double` or `bool`. It verifies the generated CIL, then maps the stack operations to registers for faster execution. The same source step limits apply. Conditions using `&&` and `||` still skip unnecessary work.

```cs
bool InRange(int x) => x >= 0 && x < 100;
int Score(int n, int d) => n * 2 + (d == 0 ? 5 : n / d) * 3;
```

In `Score`, the VM keeps the result of `n * 2` while it chooses a branch. Both branches place their result in the same register. When `d` is zero, the division never runs. The compiler checks both branches before switching execution modes. If either branch requires an unsupported conversion, the entire method stays on the syntax tree evaluator.

### Mix integer and floating-point operations

The compiler can keep an integer loop counter alongside a floating-point accumulator. It widens each integer operand when the corresponding operation requires a `double`. For example, `(3 / 2) * 1.0` evaluates to `1.0` because division happens first. Moving the decimal point to the divisor in `3 / 2.0` gives `1.5`.

```cs
double Sum(int count, double scale) {
    double total = 0;
    for (int i = 1; i <= count; i++) total += i * scale;
    return total;
}
```

`Sum(1000, 1.25)` returns `625625`. Run `source-double-loop` alongside `source-int-loop-control` to compare the two paths. The benchmark suite also includes `source-double-arithmetic`, `source-double-conditional` and `linq-double-array-projection`. Each checks its expected result. The VM preserves signed zero and handles comparisons with `NaN` even when it reverses a branch.

### Update fields and call helpers

The next example updates an auto-property and calls a small helper. Each call uses the current object's storage. If execution stops partway through the loop, completed writes to `Total` remain visible.

```csharp
class Accumulator {
    public int Total { get; set; }
    int Scale(int value, int factor) => value * factor;

    public int Add(int count) {
        for (int i = 0; i < count; i++) Total += Scale(i, 2);
        return Total;
    }
}
```

The fast path covers ordinary mutable `int` and `double` fields and auto-properties declared on the same class. A helper must have a single nonvirtual signature and use only its own arguments and locals. Calls still consume depth and steps. Custom getters, host calls, reference parameters and checked expressions use the general evaluator. Diagnostics and extension operators also disable source compilation. On Node.js 24, `--generic` disables both source optimizations in the benchmark process.

The [managed assembly loader](../managed/) and `DynamicMethod` use a stack VM for Common Intermediate Language (CIL) bytecode. Both execution paths share the verifier. For managed code, every executed instruction consumes a step.

Compare `source-sum-100` and `managed-sum-100` for repeated sums of 1 through 100. Source calls go through `invoke` and the managed VM uses an already bound method. The `managed-load-bind` case includes reading the assembly from memory, binding, one small call and disposal. A faster loop may still cost more for one-off use.

With Playwright and Chromium installed locally, run `node scripts/benchmark-browser.mjs --compare ../baseline --rounds 41` for an offline comparison of minified builds. Compare `source-helper-loop` with `script-calls` to see how a direct helper differs from calls across several classes. The suite also measures fields, auto-properties, host access, arithmetic and both summation paths. Use `--json` to inspect individual samples.
