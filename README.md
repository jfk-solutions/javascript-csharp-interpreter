# JavaScript C# Interpreter

Run C# scripts in a browser, a Web Worker or Node.js. The interpreter parses source and evaluates the syntax tree in JavaScript. It needs no .NET installation and has no runtime dependencies. The host supplies application objects and decides which methods to call.

[Project homepage](https://jfk-solutions.github.io/javascript-csharp-interpreter/) · [TypeScript declarations](src/index.d.ts) · [Examples and tests](test)

## Install and test

Use Node.js 22 or newer for development. Run `npm ci` and `npm test` in this checkout. From a sibling application, run `npm install ../javascript-csharp-interpreter` to use the local ESM package.

## Choose how to load a script

- **`create(source, className?)`** returns an instance immediately. It includes core `System` types, arrays and the capabilities you register.
- **`await createAsync(source, className?)`** also loads optional library modules for recognized `using` directives and qualified namespace references. Use it for collections, LINQ or tasks. The module list is fixed in [src/clr/index.js](src/clr/index.js). A script cannot choose a URL to import.

Both routes initialize fields and run the selected type's parameterless constructor. Supply the class name when there are multiple types. Each instance has its own fields and static storage. No entry point runs automatically. Call `invoke` for a synchronous result or await its return value for a task. Always dispose the instance after the last call completes.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const output = [];
const engine = new CSharpInterpreter({ write: text => output.push(text) });
const script = await engine.createAsync(`
  using System;
  using System.Collections.Generic;
  using System.Linq;

  class Sample {
    public int SumSquares() {
      var values = new List<int> { 1, 2, 3, 4 };
      var result = values.Where(n => n % 2 == 0).Select(n => n * n).Sum();
      Console.WriteLine(result);
      return result;
    }
  }`, 'Sample');

try {
  console.log(script.invoke('SumSquares')); // 20
  console.log(output);                      // ["20\n"]
} finally {
  script.dispose();
}
```

For separate downloads in a browser or module worker, enable ESM code splitting in the bundler and deploy all generated chunks alongside the entry point. The loader can also select a parent namespace or find a qualified name in a comment or string. Unrecognized imports do not load assemblies.

## Pass objects and classes from JavaScript

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const meter = { Value: 12 };
const engine = new CSharpInterpreter({
  globals: { Meter: meter },
  classes: {
    Scale: factor => ({ Apply: value => value * factor }),
  },
  maxSteps: 10000,
  maxDepth: 32,
});

const counter = engine.create(`
  public class Counter {
    private int runs = 0;
    public int Update(int factor) {
      var scale = new Scale(factor);
      Meter.Value = scale.Apply(Meter.Value);
      return ++runs;
    }
  }`, 'Counter');

try {
  console.log(counter.invoke('Update', 2)); // 1
  console.log(meter.Value);                 // 24
} finally {
  counter.dispose();
}
```

- `globals` maps identifiers to host values. Supply small objects with own methods, data properties, getters and setters. Methods retain their receiver. Wrap prototype methods explicitly, for example `{ Read: () => sensor.read() }`.
- `classes` maps names used by `new` to synchronous JavaScript factories. Each factory receives the evaluated arguments and returns a host wrapper.
- `write` receives text from `Console.Write` and `Console.WriteLine`. The latter includes a newline. By default, output goes to the JavaScript console.
- Script methods and lambdas can be callbacks. Nested calls share the current execution budget. A later top-level callback gets a fresh budget.
- `dispose()` invalidates the instance and its callbacks and cancels outstanding interpreter `Task.Delay` timers. The host must release external resources it created, including subscriptions and application timers.

## Language and library coverage

The [parser](src/language) and [evaluator](src/runtime) implement a growing subset of modern C#. Parsing a construct does not guarantee full execution semantics or access to the APIs it references.

| Area | Examples with execution support |
| --- | --- |
| Types and members | Classes, constructors, properties, indexers, inheritance, overloads, records, enums, extension methods, operators |
| Expressions | Interpolated and raw strings, lambdas, tuples, null-conditional access, ranges, collection expressions, pattern matching, switch expressions |
| Control flow | Loops, deconstruction, switch, local functions, ref locals, try/catch/finally, using, yield, async/await and async iteration |
| Queries | Filtering, projection, ordering, joins, grouping and continuations |

The [library modules](src/clr) implement selected .NET APIs in JavaScript. Application-specific types such as Optix nodes, project services and periodic tasks belong in the host.

| Namespace | Available examples |
| --- | --- |
| Core `System` | Strings, numeric parsing and conversions, `Math`, `Random`, `DateTime`, `TimeSpan`, `Guid`, `Console`, exceptions, `Array` and `BitConverter` |
| `System.Collections.Generic`, `System.Linq` | `List<T>`, `Dictionary<TKey,TValue>`, `HashSet<T>`, sequence operators and aggregates |
| `System.Text`, `System.Globalization` | `StringBuilder`, UTF-8, ASCII and `CultureInfo.InvariantCulture` |
| `System.Text.Json`, `System.Text.RegularExpressions`, `System.Xml.Linq` | Selected `JsonSerializer` operations, a subset of `Regex.IsMatch`, in-memory `XDocument.Parse` and attribute updates |
| `System.Threading.Tasks` | Promise-backed `Task.Run`, `Delay`, `FromResult` and `WhenAll` |

### Compatibility limits

- Numbers use JavaScript storage. Integer division, casts and checked operations cover common cases. Large 64-bit integers, decimal precision and overflow behavior can differ from .NET.
- Type checks, generic binding, overload resolution and metadata are incomplete. Attributes do not load assemblies. Unsafe pointer operations are rejected at execution.
- LINQ stages materialize sequences. `Task.Run` schedules cooperative work on the JavaScript event loop. There is no native thread pool.
- The package supplies no filesystem, `System.IO.Path`, socket or process access. An application must explicitly register any external service it wants to expose.

## Verify local Optix demos

The optional checks read original sources from unpacked projects under `OPTIX_DEMOS/<project>/ProjectFiles/NetSolution`. Vendor files are not included. Use trusted demo checkouts for creation and execution tests.

```powershell
$env:OPTIX_DEMOS = 'C:\Data\test\plc\rockwell\FactoryTalkOptix'
node scripts/audit.mjs
node scripts/audit.mjs --inventory
node scripts/instantiate.mjs
node --test test/demo.test.js
```

The syntax audit also offers an inventory of imports, constructors and member references. The creation check selects the type matching the filename when possible, creates one instance per file without host objects and disposes it. Constructors and field initializers run. The check never calls `Start` or `Stop`.

| Local project | Files parsed |
| --- | ---: |
| FeaturesDemo2 | 57/57 |
| ModbusTCPToRAEthernetIp | 1/1 |
| Optix_Sample_BadgeReaderEtherNetIP | 7/7 |
| Optix_Sample_ChangeScreenFromTag | 1/1 |
| SMT_Demo | 21/21 |

The local run created **87/87 instances**. **3/3 method tests** passed for MQTT message JSON round-tripping, translation line breaks and badge reader status formatting and byte arrays. These checks cover selected in-memory operations. They do not verify device connections or full project lifecycles. Without `OPTIX_DEMOS`, `npm test` skips the demo tests.

## Limits and host responsibilities

The parser limits input to 1,000,000 characters, 100,000 tokens and 128 tracked nesting levels. The evaluator defaults to 100,000 steps per top-level invocation and 64 nested calls. Hosts can lower those limits with `maxSteps` and `maxDepth`. Concatenated strings are limited to 1,048,576 characters.

**The interpreter is not a security sandbox.** It restricts host member access to own properties, blocks prototype traversal and does not expose ambient JavaScript globals. A registered function can have side effects and any object it returns may grant more capabilities. Validate arguments and writes at the host boundary. Avoid exposing raw application objects or native constructors. For untrusted inputs, use an isolated worker with external termination and resource limits. A step budget cannot interrupt a blocking host function.

## Development

- Add grammar rules under [src/language](src/language) and connect them in [src/parser.js](src/parser.js). Test malformed input alongside valid syntax.
- Implement evaluation under [src/runtime](src/runtime). Preserve access checks, budgets and disposal when adding execution paths.
- Add library modules under [src/clr](src/clr) and register optional namespace loaders in [src/clr/index.js](src/clr/index.js). Keep application-specific wrappers in the consuming project.
- Update [src/index.d.ts](src/index.d.ts) for public API changes. Run `npm test` before submitting changes.
- Run `npm run site:dev` for the local homepage and `npm run site:build` for its production build.

