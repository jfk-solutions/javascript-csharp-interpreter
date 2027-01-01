# JavaScript C# Interpreter

Run C# scripts in a browser, a Web Worker or Node.js. The interpreter starts with a syntax tree and compiles frequently called numeric methods to verified bytecode when eligible. Both paths run in JavaScript without a .NET installation. The host supplies application objects and decides which methods to call.

Run `npm ci` in a fresh checkout. The optional SHA-2 module imports `@noble/hashes/sha2.js`. For browser deployments, use an ESM bundler or provide a browser import map for that package. The core interpreter and parser do not load it.

[Project homepage](https://jfk-solutions.github.io/javascript-csharp-interpreter/) · [Developer guides](https://jfk-solutions.github.io/javascript-csharp-interpreter/docs/getting-started/) · [Bundle sizes](https://jfk-solutions.github.io/javascript-csharp-interpreter/#size) · [TypeScript declarations](src/index.d.ts) · [Examples and tests](test)

The site build uses Node.js 24 to render the Markdown guides, measure minified and compressed production modules, and check links. Edit the guide sources in `site/guides/` or the shared pages in `docs/`. Run `npm run site:build` for the whole site or `npm run site:sizes` for the size report alone.

## Managed DLLs in JavaScript

The optional [managed assembly loader](docs/managed.md) reads host-supplied DLL bytes and runs selected static methods through the CIL interpreter. Use `loadAssembly(bytes)` from `@jfk-solutions/javascript-csharp-interpreter/managed`, then bind a method by its full type name, method name and parameter types. Scripts see only the bindings you expose through `managedGlobals`. The loader supports a subset of IL-only assemblies and never loads native code or resolves dependencies from disk.

## Host providers

The host can mount a browser directory, Node.js files, IndexedDB, HTTP assets and in-memory storage under separate virtual paths. File edits stay local until the host calls `await script.flush()`. Optional live reads let a synchronous C# call such as `File.ReadAllText(path)` suspend while a JavaScript provider waits for data. Use `await script.invoke(...)` to receive the result.

Use `await script.refreshFiles()` to reload external changes after flushing local edits. For interactive input, a [console provider](docs/custom-providers.md#read-from-the-console) can supply lines, text chunks or individual keys. Each provider has a named TypeScript interface exported from `@jfk-solutions/javascript-csharp-interpreter/providers`.

[Provider guide and integration examples](docs/providers.md) cover file permissions, custom middleware, HTTP, WebSockets, TCP and console output. No provider is installed automatically.

[Build your own providers](docs/custom-providers.md) shows how to implement a `FileSystemProvider` with live reads and controlled writes, capture console output and connect custom HTTP, listener, TCP and WebSocket services.

## Install and test

Use Node.js 22 or newer for development. Run `npm ci` and `npm test` in this checkout. From a sibling application, run `npm install ../javascript-csharp-interpreter` to use the local ESM package.

## Inspect source without running it

The parser entry point has no dependency on the evaluator or library modules. It returns a syntax tree and throws a `SyntaxError` on malformed input. Reading the tree never constructs a class, runs field initializers or calls host functions.

```js
import { parse } from '@jfk-solutions/javascript-csharp-interpreter/parser';

const unit = parse('namespace Example; class Calculator { int Double(int n) => 2 * n; }');
for (const type of unit.classes) {
  console.log(type.namespace, type.name, type.methods.map(method => method.name));
}
```

The package root also exports `parse`. Supply preprocessor symbols as the second argument, or configure `new CSharpInterpreter({ symbols: ['DEBUG'] })` and call `engine.parse(source)`. The engine uses the same symbols for execution. Parsing does not resolve external references or validate types.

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

For separate downloads in a browser or module worker, enable ESM code splitting in the bundler and deploy all generated chunks alongside the entry point. The loader uses the closest matching namespace and ignores comments and string literals. Unrecognized imports do not load assemblies.

## Work with multiple files

Pass the same array of in-memory source files to `parse`, `create` or `createAsync`. Each path is a unique label for diagnostics. The interpreter never opens it. Choose the entry type by its full name.

```js
import { CSharpInterpreter, parse } from '@jfk-solutions/javascript-csharp-interpreter';

const files = [
  { path: 'Math/Scale.cs', source: `
    namespace Tools;
    public static class Scale { public static int Twice(int x) => x * 2; }` },
  { path: 'Report.cs', source: `
    using Tools;
    namespace App;
    public class Report { public int Run() => Scale.Twice(21); }` }
];
console.log(parse(files).classes.map(type => type.sourcePath));
const app = await new CSharpInterpreter().createAsync(files, 'App.Report');
try {
  console.log(app.invoke('Run')); // 42
} finally {
  app.dispose();
}
```

Files share the parser token budget. Preprocessor definitions and ordinary imports stay local to each file. Global imports apply across files, and partial types merge in input order. For a merged class, inspect each method or field's `sourcePath` to locate its declaration. A syntax error in a file carries its `path` and uses positions relative to that file.

### Run module initializers

The first entry created in a session runs methods marked with `System.Runtime.CompilerServices.ModuleInitializer` before the entry type initializes. Use a public or internal static parameterless `void` method on a non-generic type. Initializers see session globals. Per-entry overrides apply after startup. A failed initialization stays failed for that session.

Parsing and project analysis never run these methods. Dependency results include the initializer types and their dependencies, even when the entry has no direct reference to them.

### Omit conditional calls

The interpreter checks a script method's `[Conditional]` attributes against the symbols at the call site. With no matching symbol, the receiver and arguments are skipped. The same applies to optional `partial void` declarations with no implementation. Host calls through `invoke` and `invokeWhere` remain explicit.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const source = `
  using System.Diagnostics;
  class Probe {
    int calls;
    [Conditional("LOG")] void Record(int value) { }
    public int Run() { Record(++calls); return calls; }
  }`;

for (const symbols of [[], ['LOG']]) {
  const probe = new CSharpInterpreter({ symbols }).create(source, 'Probe');
  console.log(probe.invoke('Run')); // 0, then 1
  probe.dispose();
}
```

In a multi-file project, `#define` and `#undef` affect only the file containing the directive. Multiple conditional attributes on one method are alternatives. The built-in `Debug` and `Trace` callbacks keep their existing behavior and run when reached.

### Capture caller information

Optional parameters can record the calling member and the original argument text.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const probe = await new CSharpInterpreter().createAsync(`
  using System.Runtime.CompilerServices;
  class Probe {
    string Describe(int n, [CallerArgumentExpression("n")] string text = "",
                    [CallerMemberName] string caller = "") => caller + " / " + text;
    public string Run() => Describe(2 + 3);
  }`, 'Probe');
console.log(probe.invoke('Run')); // Run / 2 + 3
probe.dispose();
```

`CallerLineNumber` and `CallerFilePath` use the call site and the supplied source path. A bare source string has an empty path. A `#line` directive can override these values without changing physical error locations or reading files. Explicit arguments take precedence. Calls from JavaScript via `invoke` use the declared defaults.

### Use inline arrays and collection builders

An inline array is a fixed-size struct. Copying it creates independent storage. A span over the same variable shares its elements, including when you assign another buffer to the variable.

```csharp
using System;
using System.Runtime.CompilerServices;

Channels live = default;
live[1] = 20;
var snapshot = live;
Span<int> middle = live[1..3];
middle[0] += 5;
Console.WriteLine($"{snapshot[1]} → {live[1]}"); // 20 → 25

[InlineArray(4)]
struct Channels { private int first; }
```

The managed implementation accepts one instance field and lengths from 1 to 100,000. It supports indexing from the end, ranges, spread elements, `ref foreach` and conversion to `Span<T>` or `ReadOnlySpan<T>`. The runtime rejects default equality and hashing on inline arrays, as .NET 9 and later do.

Generic methods can infer element types from [collection expressions](test/parity/GenericCollections.cs), including nested collections and spreads. For example, `First<T>(T[] data)` can infer `int` from `First([1, 2, 3])`. When choosing between [array and span overloads](test/parity/SpanOverloads.cs), the runtime distinguishes an existing array from a collection expression. A span slice shares storage with its source. Use `ToArray()` to take a snapshot.

Both span types support [overlapping copies](test/parity/SpanRanges.cs). If the destination is too short, `TryCopyTo` returns `false` and leaves the destination unchanged. `CopyTo` throws `ArgumentException`. A `ReadOnlySpan<char>` can slice text by UTF-16 code unit and convert the result back to a string.

When a method group is assigned to a delegate, omitted arguments use the [delegate's defaults](test/parity/DelegateDefaults.cs). Calling the original method directly uses its own defaults.

`CollectionBuilderAttribute` can route a collection expression or expanded `params` arguments to a static script factory taking a `ReadOnlySpan<T>`. The [builder examples](test/parity/CollectionBuilders.cs) include generic factories, spreads and nested collections.

### Customize interpolated strings

Script types marked with `InterpolatedStringHandler` can receive interpolations through typed locals, returns, method arguments and constructors. `InterpolatedStringHandlerArgument` forwards the receiver or earlier arguments to the handler. A constructor with an `out bool` can skip formatting, and an append method returning `false` skips the remaining expressions. See the [executable examples](test/parity/InterpolationHandlers.cs) for overloads, alignment and format strings.

## Restrict external calls to selected overloads

`invokeWhere` checks each candidate before overload resolution. Only a synchronous `true` admits a method. Use a host-owned allowlist for the type, method and signature. A script can declare its own attributes, so an attribute alone cannot establish trust.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const app = new CSharpInterpreter().create(`
  class Report {
    [Export] public int Score(int value) => value * 2;
    public int Score(string label) => label.Length;
  }`);
try {
  const allowed = (method, owner) => owner === 'Report' &&
    method.modifiers?.includes('public') === true &&
    method.attributes?.some(a => a.name === 'Export') === true &&
    method.parameters.length === 1 && method.parameters[0].type === 'int';
  console.log(app.invokeWhere('Score', allowed, 21)); // 42
} finally {
  app.dispose();
}
```

The filter applies only to the current external entry. Initializers, internal C# calls and ordinary `invoke` calls retain their usual behavior. Keep the instance private to the host when enforcing a policy.

### Reuse a compilation and its static fields

The interpreter resolves relative type names from the innermost scope outwards. A nearer namespace import can hide an outer alias or import. Two imports at the same level that supply the same type name are ambiguous. Use `global::Models.Item` to start at the root or `using Data = global::Models;` and `Data::Item` to qualify through an alias. Each part of a partial class keeps its own imports. See the [namespace lookup cases](test/parity/NamespaceLookup.cs).

Use `engine.analyzeProject(files).dependencies('Demo.Entry')` to inspect a project without running initializers or loading CLR modules. The result contains sorted `types` and `files` arrays including the entry itself. Reuse the analysis across entries to cache each type's direct references. It follows base types, partial declarations, aliases, member signatures and bodies, and visible extension candidates. Use qualified names for ambiguous entries.

This is a static estimate. Dynamic calls, reflection, complex overloads and inferred receiver types can produce missing or extra dependencies. Keep the full project for execution when selection is uncertain.

For several entry classes in one project, use `createSessionAsync(files)` once. It parses the sources and loads the requested CLR modules. Each `session.create` constructs an entry with its own instance fields and optional constructor arguments. Static fields belong to the session.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter();
const session = await engine.createSessionAsync([
  { path: 'Total.cs', source: 'static class Total { public static int Value; }' },
  { path: 'Counter.cs', source: `class Counter {
      int step;
      public Counter(int step) { this.step = step; }
      public void Add() { Total.Value += step; }
    }` },
  { path: 'Display.cs', source: 'class Display { public int Read() => Total.Value; }' }
]);
try {
  const display = session.create('Display');
  session.create('Counter', 3).invoke('Add');
  session.create('Counter', 4).invoke('Add');
  console.log(display.invoke('Read')); // 7
} finally {
  session.dispose();
}
```

Use the synchronous `createSession` for built-in types only. Dispose the session once to invalidate all entries. Separate sessions and standalone `create` calls have isolated script state. JavaScript objects explicitly supplied to both sessions remain shared.

Use `session.createWithGlobals(bindings, className, ...constructorArgs)` to override engine globals for one entry. Own properties on the bindings object stay live. Expose a setter to allow assignments. Script instances, escaped callbacks, iterators and async continuations retain their originating bindings. A static initializer runs once and sees the bindings of the entry that first initializes the type.

Use `session.createWithBindings({ globals, classes, onError, onDispose }, className, ...constructorArgs)` for per-entry factories and cleanup. All four options are optional. Entry names override matching engine globals and factories. Call `entry.dispose()` to abort `entry.signal`, stop its timers and host subscriptions, and invalidate its callbacks while siblings continue using shared statics. Release host-owned resources in the synchronous `onDispose` hook. See the [worked example](site/guides/projects.md).

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const session = new CSharpInterpreter().createSession(`
  class Meter {
    static int reads;
    public string Read() => $"{Owner.Name} #{++reads}";
  }`);
try {
  const left = session.createWithGlobals({ Owner: { Name: 'Left' } }, 'Meter');
  const right = session.createWithGlobals({ Owner: { Name: 'Right' } }, 'Meter');
  console.log(left.invoke('Read'));  // Left #1
  console.log(right.invoke('Read')); // Right #2
} finally {
  session.dispose();
}
```

If a script registers a callback object with the host, keep the opaque receiver and use `entry.invokeOnWhere(receiver, 'Hi', (method, owner) => owner === 'Demo.Observer' && method.parameters.length === 0)`. This accepts only public instance methods of constructed objects belonging to the same session. As with `invokeWhere`, the predicate runs before overload selection on every call.

### Locate a runtime error

Set `diagnostics: true` on the interpreter. Catch errors around `await script.invoke(...)` to cover synchronous and asynchronous failures. Where available, `error.location` contains `sourcePath`, `className`, `methodName`, `line` and `column`. Positions start at one and columns count UTF-16 code units. A single source string has a null path. Rethrowing preserves the original location. Frozen errors and thrown primitives can lack this property.

## Run a LINQ query

Use `createAsync` to load `System.Linq`. Here `let` computes a value once per input element, `where` filters it and `ToArray()` enumerates the result.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const report = await new CSharpInterpreter().createAsync(`
  using System.Linq;
  class Report {
    public int[] Run(int[] numbers) {
      var query = from n in numbers
                  let square = n * n
                  where square >= 5
                  orderby square descending
                  select square;
      return query.ToArray();
    }
  }`);
try {
  console.log(report.invoke('Run', [3, 1, 4, 2])); // [16, 9]
} finally {
  report.dispose();
}
```

The parser translates query clauses to method calls and lambdas. The [reference cases](test/parity/QueryExpressions.cs) also cover multiple `from` clauses, joins, group joins, `group … by` and continuations with `into`.

An empty source still carries type information. For example, `(from n in Enumerable.Empty<int>() let next = n + 1 select next).DefaultIfEmpty().Single()` returns `0`. The interpreter infers the projected type without calling the selector. The [empty query tests](test/parity/EmptyQueries.cs) cover joins, group keys, captured variables and nullable numbers.

Use `items.Take(1..^1)` to omit the first and last items or `items.ElementAt(^1)` to read the last item. `items.TryGetNonEnumeratedCount(out var count)` checks for a known length without running the query. A filtered sequence usually needs enumeration to count its matches.

## Build a dynamic method

Use `createAsync` with `System.Reflection.Emit`. An IL generator records instructions. The first successful `CreateDelegate` validates the stack, branches, return type and delegate signature, then seals the method. Calls run in a JavaScript CIL interpreter with fresh locals, a fresh stack and the enclosing session's step and depth limits.

```cs
using System;
using System.Reflection.Emit;

// Build a reusable function from four stack instructions.
var method = new DynamicMethod("Add", typeof(int),
    new[] { typeof(int), typeof(int) });
var il = method.GetILGenerator();
il.Emit(OpCodes.Ldarg_0);
il.Emit(OpCodes.Ldarg_1);
il.Emit(OpCodes.Add);
il.Emit(OpCodes.Ret);

var add = (Func<int,int,int>)method.CreateDelegate(
    typeof(Func<int,int,int>));

Console.WriteLine($"10 + 20 = {add(10, 20)}");
Console.WriteLine($"-7 + 12 = {add(-7, 12)}");
```

The [CIL examples](test/parity/EmittedMethods.cs) cover checked and unchecked integer arithmetic, signed and unsigned shifts and comparisons, integer conversions, locals, loops, `switch`, `call` and `callvirt`. Signatures support `int`, `uint`, `long`, `ulong`, `bool`, `double`, `string`, script reference types and `void` returns. Use matching `Func` or `Action` delegates. Pass JavaScript `bigint` values for integers outside the safe number range.

Method operands must be session-owned descriptors for public script methods or approved `System.Math` overloads with supported signatures. Script calls share static state with ordinary C# calls. The interpreter checks labels and locals for ownership. A switch table is copied when emitted and accepts up to 8,192 destinations across a method.

The limits per method are 8,192 instructions, 4,096 labels, 256 locals and 256 evaluation stack slots. Assembly loading, type generation, by-reference operands, unsafe instructions and exception regions are unavailable.

## Inspect and run a typed lambda

`Expression.GetFuncType`, `GetActionType` and `GetDelegateType` can construct closed delegate signatures for `Expression.Lambda` with up to 16 parameters. For ordinary script method groups, `delegateValue.Method.Name` returns the declared method name of the last invocation. This metadata is unavailable for anonymous callbacks and host functions.

Use `createAsync` with `using System.Linq.Expressions;` to load expression tree support. You can inspect the nodes before executing the delegate.

```csharp
Expression<Func<int, int>> formula = x => x * 3 + 2;
var sum = (BinaryExpression)formula.Body;
Console.WriteLine(sum.NodeType.ToString());      // Add
Console.WriteLine(sum.Left.NodeType.ToString()); // Multiply
var calculate = formula.Compile();
Console.WriteLine(calculate(4));                 // 14
```

`Compile()` and `Compile(true)` both return an interpreted delegate. The runtime keeps captured variables live and applies the same host permissions and execution limits as for other script callbacks. It emits no IL or JavaScript source. See the [comparison cases](test/parity/ExpressionTrees.cs) for the supported shapes.

You can also build a formula at runtime. Reuse the same parameter object in the body and in the parameter list. A second parameter with the same name represents a different variable.

```csharp
var x = Expression.Parameter(typeof(int), "x");
var product = Expression.Multiply(x, Expression.Constant(3));
var sum = Expression.Add(product, Expression.Constant(2));
var formula = Expression.Lambda<Func<int, int>>(sum, x);
Console.WriteLine(formula.Compile()(4)); // 14
```

The [factory examples](test/parity/TreeFactories.cs), [operators](test/parity/TreeOperators.cs) and [blocks](test/parity/TreeBlocks.cs) show how to build a tree with local variables, assignments and conditional branches. `Compile()` translates supported factory nodes into interpreter instructions. The delegate runs under the same execution limits. It generates no JavaScript or native code.

Use an [ExpressionVisitor](test/parity/TreeVisitors.cs) to change part of a formula. Unchanged branches keep their identity. Both delegates below read the current value of the captured fee.

```csharp
using System;
using System.Linq.Expressions;

int fee = 2;
Expression<Func<int, int>> price = hours => Math.Max(1, hours) * 3 + fee;
var revised = (Expression<Func<int, int>>)new ChangeRate().Visit(price);
var before = price.Compile();
var after = revised.Compile();
fee = 4;
Console.WriteLine($"{before(8)} → {after(8)}"); // 28 → 44

class ChangeRate : ExpressionVisitor
{
    protected override Expression VisitConstant(ConstantExpression node)
        => node.Value is int n && n == 3
            ? Expression.Constant(5)
            : base.VisitConstant(node);
}
```

The [method call examples](test/parity/TreeCalls.cs) cover rewritten lambdas with captured instances, nested calls and virtual dispatch through bound methods. The supported calls include script methods with matching signatures, selected string operations and numeric overloads of `Math.Abs`, `Math.Sign`, `Math.Min`, `Math.Max` and `Math.Clamp`. Source lambdas can infer generic script method arguments from the declared types of their operands. A rewritten call keeps its original overload even if a replacement argument has a more specific type. You can reuse its `.Method` in another `Expression.Call` within the same session. Copied descriptors, arbitrary reflection metadata and methods from other sessions are rejected.

Captured locals appear as symbolic closure members. Closure names and constant folding can differ from Roslyn. Calls without a supported binding can still appear in the inspected tree. Recompiling a rewritten tree containing such calls and translating queries for external providers remain outside this subset.

### Construct an object from an expression

The [construction examples](test/parity/TreeConstruction.cs) show how to compile and rewrite object initializers. For example, a host can let a script select a constructor and a writable property by name. Each delegate call creates a fresh instance, then applies its assignments in order.

```csharp
using System;
using System.Linq.Expressions;

var product = typeof(Product);
var id = Expression.Parameter(typeof(int), "id");
var ctor = product.GetConstructor(new[] { typeof(int) });
var create = Expression.New(ctor!, id);
var cost = Expression.Multiply(id, Expression.Constant(12));
var price = Expression.Bind(product.GetProperty("Price")!, cost);
var body = Expression.MemberInit(create, price);
var factory = Expression.Lambda<Func<int, Product>>(body, id).Compile();
Console.WriteLine(factory(3).Price); // 36

class Product
{
    public int Id { get; }
    public int Price { get; set; }
    public Product(int id) { Id = id; }
}
```

`GetConstructors()` lists public instance constructors declared by a script type, including implicit class constructors. `GetConstructor(Type[])` looks for an exact signature. `Expression.New(typeof(T))` also supports zero-initialized value types. Use `Expression.Bind` for direct field or property assignments. The factories accept metadata from the current session only. They never invoke host constructors or expose reflection-based invocation.

If the delegate signature is known only at runtime, `Expression.Lambda(sum, x).Compile().DynamicInvoke(4)` returns a boxed result. This overload accepts individual arguments or an `object[]`. The interpreter supports it on delegates returned by expression tree compilation.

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

### Host types, conversions and output parameters

Register a wrapper by identity in `hostTypes`. List its concrete type first, followed by any interfaces. Names are case-sensitive. An unregistered JavaScript object no longer matches an arbitrary application type in `is`, `as` or `OfType<T>()`. If an existing script uses `Owner as Label`, register the owner with `new WeakMap([[Owner, ['Label']]])`.

The optional `hostConversions` map holds a converter for each wrapper. It receives the target type and either `'explicit'` or `'implicit'`. Return `undefined` to leave the value unchanged. The interpreter never automatically unwraps a property named `Value`.

Arithmetic and comparisons request an implicit conversion to the other operand's scalar type. For example, `sensor.Value + 1` and `sensor.Value == 7` request `int` from the converter registered for `sensor.Value`. For two wrappers or a preferred numeric type, supply `hostScalarTypes: new WeakMap([[reading, 'double']])` alongside the converter. Increment and decrement default to `int`. Updates such as `sensor.Value++` write the scalar result to the host property. Use a setter to keep the original wrapper and its registrations.

```js
import {
  CSharpInterpreter, arrayDimensions, createRectangularArray, createReference, isReference
} from '@jfk-solutions/javascript-csharp-interpreter';

const reading = {Value: 7};
const sensor = {Value: reading};
const engine = new CSharpInterpreter({
  globals: {
    Items: [sensor, {}],
    Store: {
      Read(rows) {
        if (!isReference(rows)) throw new TypeError('Expected an output argument');
        rows.set(createRectangularArray('object', [0, 4]));
      }
    }
  },
  hostTypes: new WeakMap([[sensor, ['Sensor', 'IDevice']]]),
  hostConversions: new WeakMap([[reading, type => type === 'int' ? reading.Value : undefined]])
});
const script = await engine.createAsync(`
  using System.Linq;
  class Probe {
    public int Read(out object[,] rows) {
      Store.Read(out rows);
      return (int)Items.OfType<Sensor>().First().Value;
    }
  }`);
try {
  const rows = createReference('object[,]');
  console.log(script.invoke('Read', rows)); // 7
  console.log(arrayDimensions(rows.get())); // [0, 4]
} finally {
  script.dispose();
}
```

Calling `createReference(type, initialValue)` supplies a `ref` argument. Omitting the initial value supplies an `out` argument. To populate an array, pass a flat, row-major iterable as the third argument to `createRectangularArray`.

Use the same cells with `invokeWhere` and `invokeOnWhere`. When `hostTypes` is configured, register host wrappers for their declared reference type before use. The [typed output example](site/guides/host.md#approve-a-typed-output-parameter) demonstrates overload filtering and object identity. Use `bigint` for `long` or `ulong` values outside the safe JavaScript integer range.

### Pass decimal values without losing digits

Use text for exact inputs. The interpreter represents C# `decimal` with a 96-bit magnitude, a sign and a scale from 0 to 28. Returned values are immutable objects. Use `decimalText` or `.toString()` to preserve trailing zeros.

```js
import { CSharpInterpreter, createDecimal, decimalText, isDecimal }
  from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter({
  globals: { Price: createDecimal('9007199254740993.0100') }
});
const invoice = engine.create(`
  class Invoice {
    public decimal Total(decimal fee) => Price + fee;
  }
`, 'Invoice');
const total = invoice.invoke('Total', createDecimal('0.2'));
if (isDecimal(total)) console.log(decimalText(total)); // 9007199254740993.2100
invoice.dispose();
```

For native JavaScript JSON, use a replacer such as `(_, v) => isDecimal(v) ? decimalText(v) : v` to store decimals as strings. The interpreter's JSON module writes them as numeric tokens. Decimal parsing uses invariant formatting. Custom number formats and parsing styles have partial support.

### Generic host calls and events

Use `genericMethod` to receive explicit C# type arguments as a frozen array of strings before the regular arguments. It also works on factories in `classes`. Use `hostEvent` to expose a subscription. The returned cleanup function runs on `-=` or when the instance is disposed.

```js
import { CSharpInterpreter, genericMethod, hostEvent } from '@jfk-solutions/javascript-csharp-interpreter';

const listeners = new Set();
const sensor = {
  Read: genericMethod(([type], value) => type === 'int' ? Math.trunc(value) : value),
  Changed: hostEvent(handler => {
    listeners.add(handler);
    return () => listeners.delete(handler);
  }),
};
const script = new CSharpInterpreter({ globals: { Sensor: sensor } }).create(`
  class Monitor {
    int last;
    void Update(double value) => last = Sensor.Read<int>(value);
    public void Start() => Sensor.Changed += Update;
    public int Read() => last;
  }`);
try {
  script.invoke('Start');
  for (const listener of listeners) listener(23.5);
  console.log(script.invoke('Read')); // 23
} finally {
  script.dispose();
}
```

## Language and library coverage

Before running initializers, the interpreter checks selected `required` declarations, missing required initializers and common cases where a returned reference would outlive a local or parameter. These diagnostics cover a subset of compiler checks. The parse-only API still accepts incomplete projects.

Required members must stay visible and remain required in overrides. Mutating a nested collection does not satisfy a required assignment. Constructor checks account for named arguments and `SetsRequiredMembers` chains. A type with outstanding required members cannot satisfy a `new()` constraint. Generic method candidates are checked during overload resolution.

The evaluator restricts `init` writes to object and `with` initializers, constructors and other init accessors on the same receiver. This also applies to positional properties on record classes and readonly record structs. A later assignment fails at execution. Ordinary positional record structs retain mutable properties.

Managed `sizeof` supports primitive types, enums and known struct layouts, including nested fields, packing, fixed buffers and inline arrays. It can differ from `Marshal.SizeOf` for fields such as `bool` and `char`. Layout calculations do not grant memory access.

The [C# 15 fixture suite](test/syntax) checks parser acceptance and selected syntax tree structures. Run `npm run test:syntax` with the .NET 11 SDK to check the same inputs with Roslyn. The 22 valid fixtures exercise 247 of 250 concrete Roslyn node classes, including structured comments and directives. The other three appear in the malformed fixture. This inventory measures the diversity of the inputs. It cannot establish full grammar or execution compatibility.

Script types can declare implicit and explicit conversion operators, including checked explicit conversions. The interpreter compares applicable operators before invoking one. It supports nullable lifting and standard numeric or reference conversions on either side of a user-defined conversion.

`OverloadResolutionPriority` filters applicable overloads within each declaring type before ordinary argument ranking. It accepts integer literals and simple constant expressions using fields of the declaring type. External invocation predicates still restrict the candidates first.

Calls can infer the target of `new()`, `default` and collection expressions from a method, constructor or delegate signature. Common generic collection operations such as `List<T>.Add` also supply a target. See the [argument examples](test/parity/TargetArguments.cs) for nested expressions and overloads.

Typed collection calls such as `List<T>.Add`, `Queue<T>.Enqueue` and `Dictionary<TKey,TValue>.Add` apply script conversions in argument evaluation order. The [union examples](test/parity/UnionCases.cs) show how numeric alternatives retain their runtime type.

`Type.IsAssignableFrom`, `IsAssignableTo`, `IsSubclassOf` and `IsInstanceOfType` cover script inheritance, interfaces and selected CLR relationships. Type comparisons use descriptors from the current interpreter session.

Expanded `params` arguments can populate a `HashSet<T>`, a list for `IList<T>` or `ICollection<T>`, or a script collection that directly implements `IEnumerable<T>` and has a parameterless constructor and an `Add` method. Extension methods named `Deconstruct` work in assignments, declarations and positional patterns.

Closed script types such as `Box<int>` and `Box<string>` have separate static storage. Generic methods support explicit arguments and inference from common primitive, array and constructed types.

Structs and record structs copy their fields on assignment, by-value calls and returns. Nested structs are copied recursively. A class reference inside a struct still points to the same instance. Mutating an array element directly changes its stored value. Reading a struct from a `List<T>` or `Queue<T>` returns a copy. Collections and LINQ compare struct keys by their declared type and fields. Custom equality comparers and primitive boxing have partial support.

The parser keeps `where` clauses on declarations. Method selection checks constraints such as `class`, `struct`, `unmanaged`, `new()`, base types and interfaces before running the selected body. This applies to local functions and generic extensions too. Interface matching follows inherited script declarations. Built-in interface matching covers common collections and scalar types. Nullable reference annotations are advisory.

The same syntax command checks a separate [contextual keyword matrix](test/syntax/contextual.json) with both parsers. It places 49 identifiers in 19 positions, including constructors, conditional lambdas, extension receivers, indexers and local functions. The matrix uses the `@` prefix where the surrounding grammar requires an escaped identifier.

Extension blocks support instance and static methods, properties, indexers and operators. Generic receiver arguments are bound separately from method arguments. A `ref` receiver must refer to writable storage. For example, `items[i++].Increase(2)` updates the array element and advances `i` once. Extension resolution across competing scopes and overloads remains partial.

Set `environment: { machineName: 'demo', platform: 'Unix' }` in the interpreter options to supply virtual values for `Environment.MachineName` and `Environment.OSVersion.Platform`. Reading either value without its corresponding option throws. The interpreter never queries the operating system. Windows platform names select CRLF for `Environment.NewLine`, `Console.WriteLine` and `StringBuilder.AppendLine`. The default is LF.

`Environment.ProcessorCount` defaults to one. `TickCount64` measures elapsed milliseconds since interpreter construction. `TickCount` returns the signed low 32 bits. Supply `environment.processorCount` and `environment.tickCount64` to simulate a different machine or clock. An explicit `environment.variables` string dictionary enables `GetEnvironmentVariable`. Only the virtual process scope uses this snapshot. No host variables are inherited.

The [parser](src/language) and [evaluator](src/runtime) implement a growing subset of modern C#. Parsing a construct does not guarantee full execution semantics or access to the APIs it references.

| Area | Examples with execution support |
| --- | --- |
| Types and members | Classes, constructors, properties, indexers, inheritance, overloads, records, enums, extension methods, operators |
| Expressions | Interpolated and raw strings, lambdas, tuples, null-conditional access, ranges, collection expressions, pattern matching, switch expressions |
| Control flow | Loops, deconstruction, switch, local functions, ref locals and reassignment, ref returns, try/catch/finally, using, yield, async/await and async iteration |
| Queries | Filtering, projection, ordering, joins, grouping and continuations |

The [library modules](src/clr) implement selected .NET APIs in JavaScript. The host supplies application-specific types and services.

| Namespace | Available examples |
| --- | --- |
| Core `System` | Strings, numeric parsing and conversions, `Math`, `Random`, `DateTime`, `TimeSpan`, `Guid`, `Console`, exceptions, `Array` and `BitConverter` |
| `System.Collections.Generic`, `System.Linq` | `List<T>`, `LinkedList<T>`, `Dictionary<TKey,TValue>`, `HashSet<T>`, `SortedSet<T>`, `Queue<T>`, `PriorityQueue<TElement,TPriority>`, `Stack<T>`, `GroupBy`, `ToLookup`, `CountBy`, `AggregateBy`, `Index`, `Shuffle`, `Zip`, `SequenceEqual`, `LeftJoin` and `RightJoin` |
| `System.Text`, `System.Globalization` | `StringBuilder`, `Rune`, UTF-8, ASCII and read-only culture, number and date information |
| `System.Text.Json`, `System.Text.RegularExpressions`, `System.Xml.Linq` | Selected `JsonSerializer` operations, bounded regex matching, splitting and replacement, in-memory `XDocument.Parse` and attribute updates |
| `System.IO` | `MemoryStream`, `BinaryReader`, `BinaryWriter`, `StreamReader`, `StreamWriter`, `StringReader`, `StringWriter`, `IOException`, `EndOfStreamException`, `InvalidDataException`. In-memory data only |
| `System.Buffers` | Session-local `ArrayPool<T>.Shared`, `Create`, `Rent` and `Return`. Return only to the originating pool. Up to 100,000 elements per buffer, with 256 buffers and 100,000 cached elements per session |
| `System.Buffers.Binary` | `BinaryPrimitives` read, write and try methods for signed and unsigned 16/32/64-bit integers, Single and Double in either byte order. Integer endianness reversal includes overlapping spans |
| `System.Numerics` | `BitOperations` counts, rotates, powers of two, integer logarithm and CRC-32C |
| `System.Xml.Serialization` | Write script objects to a `StringWriter` and deserialize from a local `StringReader` or `StreamReader` into a declared script type |
| `System.Net.Http`, `System.Net.NetworkInformation` | Text requests through a host callback and read-only interface snapshots supplied by the host |
| `System.Threading.Tasks` | Promise-backed `Task.Run`, `Delay`, `FromResult`, `WhenAll`, `WhenAny`, `WhenEach` and `TaskCompletionSource<T>` |
| `System.Timers` | `Timer` with `Elapsed`, `Start`, `Stop`, `AutoReset` and instance cleanup. The `onError` option receives uncaught timer errors. |
| `System.Reflection` | In-memory descriptions of script types, fields and properties |
| `System.Threading` | Cooperative cancellation, immediate event polling and single-threaded `Interlocked.Increment` |
| `System.Collections`, `System.Collections.Specialized` | `ArrayList` and `NameValueCollection` |
| `System.Collections.Concurrent` | Queue and dictionary operations within one interpreter and nonblocking collection access |
| `System.Diagnostics` | `Stopwatch`, `Debug` and `Trace` output, assertions, conditional writes and virtual process data. Calls execute when reached regardless of the DEBUG and TRACE compilation symbols. |
| `System.Runtime.CompilerServices` | `DefaultInterpolatedStringHandler`, `RuntimeHelpers.GetHashCode` and `IsReferenceOrContainsReferences<T>()` |
| `System.Collections.Immutable` | `ImmutableDictionary<TKey,TValue>`, `ImmutableArray<T>` and its mutable builder. `MoveToImmutable` checks capacity and copies the backing data. |
| `System.Net`, `System.Net.Sockets` | IPv4 and IPv6 literals, address mapping, `IPEndPoint`, `AddressFamily`, `TcpClient` and `NetworkStream`. Optional Node.js TCP provider with explicit IP and port pairs |
| `System.Net.WebSockets` | Virtual server-side upgrades, provider-backed `ClientWebSocket`, fragmented messages, close handshakes, cancellation and receive results |
| `System.Runtime.InteropServices` | `Marshal.SizeOf` and `Marshal.OffsetOf` for sequential and explicit structs, including literal `Pack`, `Size` and `FieldOffset`. Virtual `RuntimeInformation`, `OSPlatform` and `Architecture` |
| `System.ComponentModel`, `System.Drawing` | Property change arguments, invalid enum exceptions and selected named colors |

`Assembly.GetExecutingAssembly()` and `Assembly.GetAssembly(typeof(Example))` describe virtual assemblies. The script version comes from a literal `[assembly: AssemblyVersion("2.7.12.0")]` or defaults to `0.0.0.0`. The location defaults to an empty string. Scripts cannot load assemblies or discover host paths.

Set `scriptAssembly: { location: '/app/Example.dll', fileVersion: '1.2.0.0', productVersion: '1.2-beta' }` to give the script a virtual identity. With `createAsync`, `System.Diagnostics.FileVersionInfo.GetVersionInfo(assembly.Location)` accepts only this exact location and never opens a file. Omitted versions use literal `AssemblyFileVersion` and `AssemblyInformationalVersion` attributes. File version falls back to the literal assembly version, product version to the file version. Missing values are null.

`Environment.ExpandEnvironmentVariables` substitutes `%NAME%` once from the same virtual snapshot as `GetEnvironmentVariable`. Unknown references stay intact, including when the host supplies no variables. Expansion is limited to 1,048,576 characters.

### Waiting without blocking the browser

Use `await Task.Delay(ms)` in asynchronous code. Pass `Timeout.Infinite` or `Timeout.InfiniteTimeSpan` with a cancellation token to wait for cancellation. For ordinary methods with direct `Thread.Sleep` calls, opt into cooperative waiting and await the invocation.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter({ cooperativeSleep: true });
const app = await engine.createAsync(`
  using System.Threading;
  class Job {
    public int Run() { Thread.Sleep(10); return 42; }
  }`);
try {
  console.log(await app.invoke('Run'));
} finally {
  app.dispose();
}
```

In this mode, ordinary methods that call a waiting method by name may also return a promise. Independent calls can run while a job is suspended. Disposing the instance rejects pending waits, including `Thread.Sleep(-1)`. The analysis covers direct calls and named helpers. Constructors, property accessors, iterators and indirect delegate calls are outside this mode.

For synchronous virtual time, use a separate interpreter with `sleep: ms => { clock.elapsed += ms; }`. The callback must return synchronously without a value. Without either option, `Thread.Sleep` raises `PlatformNotSupportedException`.

Core types also include `Version` and `Uri`. URI parsing uses the JavaScript URL implementation and performs no network requests. Unusual schemes and file paths may differ from .NET. Pass `writeError` to capture `Console.Error` separately. It falls back to `write` and then the JavaScript error console. Exception stack traces contain script frames only.

`DateTime` and `TimeSpan` preserve 100 ns ticks. The interpreter associates sub-millisecond digits with the original JavaScript `Date` object. Copying that object in host code loses these extra digits. Pass the original object or its tick count when you need the full precision.

`TimeSpan` supports component constructors, duration arithmetic, comparisons, standard `c`, `g` and `G` formats and selected custom patterns. For example, `TimeSpan.ParseExact("02-03", "hh'-'mm", null, TimeSpanStyles.AssumeNegative)` returns a negative duration of two hours and three minutes. The [date and duration tests](test/dates.test.js) show supported patterns.

For supported primitive arrays, `AsSpan(start, length)` creates a view over the original storage. Writes through the span affect the array. `ToArray()` creates a copy. The [memory extension tests](test/system.test.js) cover searching, comparing and slicing these views.

Pass `environment: { specialFolders: { LocalApplicationData: '/virtual/local' } }` to enable `Environment.GetFolderPath`. The interpreter returns the supplied string or an empty string for an unmapped folder. It never checks the filesystem. The `Create` option throws `PlatformNotSupportedException`.

### Supply a virtual HTTP service

`HttpClient` has no default transport. This example handles one route entirely in memory.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter({
  httpTransport({ method, url }) {
    if (method === 'GET' && url === 'https://demo.invalid/status')
      return { status: 200, body: 'ready' };
    return { status: 403, body: 'Denied' };
  }
});
const script = await engine.createAsync(`
  using System.Net.Http;
  using System.Threading.Tasks;
  class Probe {
    async Task<string> Run() {
      using var client = new HttpClient();
      return await client.GetStringAsync("https://demo.invalid/status");
    }
  }`, 'Probe');
try {
  console.log(await script.invoke('Run')); // ready
} finally {
  script.dispose();
}
```

The callback also receives headers, an optional text body and an abort signal. It can return a promise. A real transport must validate destinations, methods, headers and redirects, apply timeouts and honor cancellation. Each session or standalone script allows 32 pending requests in total. Text bodies are limited to 1,048,576 UTF-16 code units.

For offline network diagnostics, supply either or both snapshots when constructing the interpreter.

```js
const engine = new CSharpInterpreter({
  virtualPing: [{ host: 'demo.invalid', address: '192.0.2.1', roundtripTime: 8 }],
  virtualTcpListeners: [{ address: '127.0.0.1', port: 8080 }]
});
```

With `using System.Net.NetworkInformation;`, `Ping.Send` returns a synchronous reply and `SendPingAsync` returns an already completed task. `PingOptions` tracks TTL and fragmentation preferences without simulating network hops. An unknown host or a configured delay above the requested timeout yields `IPStatus.TimedOut`. `IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners()` returns the configured endpoints. Both features require explicit snapshots of up to 256 entries each and never access the network.

For `NetworkInterface`, pass a separate snapshot such as `networkInterfaces: [{ id: 'demo', name: 'Virtual', networkInterfaceType: 6, operationalStatus: 1, addresses: ['192.0.2.1'] }]`. The numbers represent Ethernet and Up. Use an empty array for a machine with no adapters. Omitting the option makes discovery throw `PlatformNotSupportedException`.

`HttpResponseMessage.StatusCode` carries a `System.Net.HttpStatusCode` value. String concatenation prints the enum name, such as `Created`. Cast to `(int)response.StatusCode` for the numeric code `201`.

### Sending requests to a virtual HTTP listener

`virtualHttpListener` registers an in-memory endpoint on `HttpListener.Start()`. Only the host holding that registration can inject requests. No socket is bound. Each request must match a registered HTTP or HTTPS prefix, including the port and path. The response promise settles when the script closes its response or output stream.

```js
let endpoint
const engine = new CSharpInterpreter({virtualHttpListener: value => { endpoint = value }})
const app = await engine.createAsync(`
  using System.Net;
  using System.Text;
  using System.Threading.Tasks;
  class Service {
    HttpListener listener = new HttpListener();
    public void Start() {
      listener.Prefixes.Add("http://demo.invalid/orders/");
      listener.Start();
    }
    public async Task Serve() {
      var context = await listener.GetContextAsync();
      string id = context.Request.QueryString["id"] ?? "unknown";
      context.Response.Close(Encoding.UTF8.GetBytes("Order " + id), false);
    }
  }`, 'Service')
try {
  app.invoke('Start')
  const serving = app.invoke('Serve')
  const result = await endpoint.request({url: 'http://demo.invalid/orders/?id=42'})
  await serving
  console.log(new TextDecoder().decode(result.body)) // Order 42
} finally { app.dispose() }
```

`GetContext()` accepts already queued requests. For pending work use `GetContextAsync()` or `BeginGetContext` and `EndGetContext`. Stop and disposal abort the registration signal and reject unfinished requests. Restarting creates a new registration. A session supports 16 listeners, 32 open requests and 32 pending waits. Request and response bodies are limited to 1 MiB each and script execution budgets still apply.

### Exchanging WebSocket messages in memory

Import `System.Net` and `System.Net.WebSockets` in the script. On the registration received by `virtualHttpListener`, call `openWebSocket({url})` to queue an upgrade. Only that explicit operation sets `Request.IsWebSocketRequest`. An ordinary request with an Upgrade header remains HTTP. The script accepts the request using `await context.AcceptWebSocketAsync(null)` and obtains its `WebSocket`. To select a subprotocol, offer it in the request's `Sec-WebSocket-Protocol` header.

```js
// The script is waiting for a request under the registered /echo/ prefix.
const peer = await endpoint.openWebSocket({url: 'http://demo.invalid/echo/inbox'})
peer.send('hello from the browser')
const reply = await peer.receive()
console.log(reply.type, new TextDecoder().decode(reply.body))
peer.close(1000, 'receipt confirmed')
```

`peer.send` accepts a string or `Uint8Array`. Supply `'text'` or `'binary'` and a third argument of `false` for a non-final fragment. Reads into small buffers preserve the remainder for the next receive. Each direction queues up to 256 frames and 1 MiB. One receive may wait on each side. `CloseAsync` waits for the peer's close frame. Aborting, stopping the listener or canceling a pending receive terminates the virtual connection. The [playground](https://jfk-solutions.github.io/javascript-csharp-interpreter/) includes an echo example with a fixed in-memory peer.

### Testing byte streams with a virtual peer

Supply a synchronous `virtualTcp` callback to model an endpoint entirely in memory. Without one, connecting throws `PlatformNotSupportedException`. Returning `null` refuses an endpoint with `SocketException`. Treat the host and port as opaque keys.

```js
const engine = new CSharpInterpreter({
  virtualTcp: ({host, port}) => host === 'demo' && port === 80
    ? { initial: [42], write: bytes => bytes } : null
})
const app = await engine.createAsync(`
  using System.Net.Sockets;
  class Echo {
    public int Run() {
      using var client = new TcpClient("demo", 80);
      var stream = client.GetStream();
      stream.WriteByte(7);
      return stream.ReadByte() + stream.ReadByte();
    }
  }`, 'Echo')
try { console.log(app.invoke('Run')) } finally { app.dispose() } // 49
```

Each connection gets its own byte queue. The host receives a fresh copy on every write and may return more bytes. A read consumes up to the requested count and immediately returns zero for an empty queue. `ReadByte()` returns `-1` when empty. Timeout settings are stored for inspection. `BeginConnect` completes synchronously. A session permits 128 active clients and 1 MiB of queued bytes in total, with at most 4,096 pending chunks per client. Closing a stream also closes its client.

### Synthetic certificate fixtures

`System.Security.Cryptography` provides `SHA256`, `SHA384` and `SHA512` through the JavaScript package `@noble/hashes`. Use `HashData` with byte data or a mounted stream, `TryHashData` with byte data and a destination, or `Create().ComputeHash(...)` for a byte range. Stream hashing reads from the current position through the end and leaves the stream open. This module does not provide key generation, signing or certificate verification.

`System.Security.Cryptography.X509Certificates` accepts explicit test fixtures through `virtualCertificate`. Use synthetic data only. The script can read all returned metadata and any export bytes you supply. The callback receives the script's path, test password and numeric storage flags. Treat the path as an opaque fixture name. Return `null` to reject a lookup.

```js
const engine = new CSharpInterpreter({
  virtualCertificate: ({path}) => path === 'sample'
    ? {subject: 'CN=Sample', issuer: 'CN=Test', certificate: Uint8Array.of(1, 2, 3)}
    : null
})
const app = await engine.createAsync(`
  using System.Security.Cryptography.X509Certificates;
  class Demo {
    public string Read() {
      using var cert = X509Certificate.CreateFromCertFile("sample");
      return cert.Subject;
    }
  }`, 'Demo')
try { console.log(app.invoke('Read')) } finally { app.dispose() } // CN=Sample
```

The runtime copies bytes without decoding them. `X509Certificate2.Export(X509ContentType.Pfx)` requires both the `Exportable` flag and an explicit `pfx` byte fixture. Each byte array is limited to 100,000 elements. The host supplies any thumbprint and serial number. There is no key handling, certificate verification, store lookup, TLS negotiation or automatic file access.

### Simulating a completed process

`ProcessStartInfo` stores settings in memory. All process operations use explicit, independent callbacks. An absent callback raises `PlatformNotSupportedException`. Keep requests as data and never forward script input to a shell.

```js
const engine = new CSharpInterpreter({
  virtualProcesses: {
    start: request => request.fileName === 'report' && request.arguments === 'weekly'
      ? { exitCode: 0, stdout: '37 orders\n' } : null,
    current: () => ({ id: 1, processName: 'demo', workingSet64: 2097152, totalProcessorMilliseconds: 12 }),
    list: () => [{ id: 1, processName: 'demo', totalProcessorMilliseconds: 12 }]
  }
})
const app = await engine.createAsync(`
  using System.Diagnostics;
  class Report {
    public string Run() {
      using var p = Process.Start(new ProcessStartInfo("report", "weekly") {
        RedirectStandardOutput = true
      });
      return p?.StandardOutput.ReadToEnd().Trim() ?? "Unavailable";
    }
  }`, 'Report')
try { console.log(app.invoke('Run')) } finally { app.dispose() }
```

`start` receives a frozen copy of the settings and returns a completed result synchronously. Returning `null` indicates that no process started. Redirected output and error streams each accept up to 1,048,576 characters. Input redirection is unavailable. `WaitForExit` never blocks. Current process counters call `current` again on each read. `GetProcesses()` accepts up to 4,096 snapshots from `list`. These operations never query the operating system.

### Collect histogram measurements

`System.Diagnostics.Metrics` forwards measurements synchronously to an optional host callback. With no callback, recording is silent. The host can group samples or send them to a dashboard.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const samples = [];
const engine = new CSharpInterpreter({ onMeasurement: sample => samples.push(sample) });
const app = await engine.createAsync(`
  using System.Diagnostics.Metrics;
  class Report {
    public void Observe(double elapsed) {
      using var meter = new Meter("Editor", "1.0");
      var duration = meter.CreateHistogram<double>("render", "ms");
      duration.Record(elapsed);
    }
  }`, 'Report');
try {
  app.invoke('Observe', 12.5);
  console.log(samples[0]); // { meter: 'Editor', name: 'render', value: 12.5, unit: 'ms' }
} finally {
  app.dispose();
}
```

Large `long` samples use `bigint` when needed. Decimal measurements convert to JavaScript numbers. Tags and automatic aggregation are unavailable.

### Boxed values

C# unions such as `union Result(int, string);` behave as value types with a read-only `Value`. The default union has a null payload. The [union tests](test/expressions.test.js) illustrate case matching and boxing.

The interpreter tracks primitive types in script-created `object[]` and `List<object>` containers. For example, `new object[] { 1, 1L }.OfType<long>().Count()` returns one. Unbox a value to its original type before converting it. For a boxed `long`, use `(int)(long)value`. Host callbacks still receive ordinary JavaScript values. Host-created numbers alone cannot communicate the original integer width.

### Lambda arguments and declaration metadata

Lambda calls evaluate arguments in source order. The declared delegate supplies the parameter names and default values. For example, with `delegate int Adjust(int offset = 2, int step = 9);` and `Adjust f = (a, b) => a * 10 + b;`, the call `f(step: 5)` returns `25`. Natural lambda types can use generated names such as `arg1` and `arg2`. The [reference cases](test/parity/NaturalLambdas.cs) cover named arguments, defaults, references, arrays and `params List<T>`.

The parser keeps the ordered parameter names in `generic`. When a type or method declares variance or generic parameter attributes, `genericParameters` also provides each parameter's name, attributes and variance. Lambda nodes distinguish `delegate { }` from `delegate() { }` with `omittedParameters`.

Generic calls can infer delegate results from script method groups and calls inside lambdas. For example, given `string Label(int n)` and `R Map<T,R>(T value, Func<T,R> f)`, both `Map(3, Label)` and `Map(3, n => Label(n))` infer `string`. The interpreter inspects signatures without invoking the projection during inference. The [inference fixtures](test/parity/LambdaInference.cs) include overloaded methods, chained projections and common string and math operations. The [overload tests](test/overloads.test.js) also cover calls with `ref`, `in` and `out var` inside lambdas.

For partial methods, constructors and indexers, named arguments use the parameter names from the defining declaration. If the implementation uses a different name, the merged parameter exposes both `definitionName` and the implementation's `name`.

### XML data

The serializer reads and writes `byte[]` as Base64 in XML elements, attributes and text. Explicit `[XmlArray]` mappings use numeric items.

`XmlSerializer.Deserialize` uses the declared script type and its public writable members. It supports nested data objects, scalar fields and repeated `[XmlElement]` entries in arrays or `List<T>`. Use `[XmlArray("Items"), XmlArrayItem("Item")]` for a wrapper containing repeated elements of the declared item type. Load `System.Collections.Generic` to use lists. The serializer invokes script constructors and setters under the execution budget. It rejects DTDs, dynamic `xsi:type` selection, paths and foreign readers.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const script = await new CSharpInterpreter().createAsync(`
  using System.IO;
  using System.Xml.Serialization;
  [XmlRoot("item")]
  public class Item {
    [XmlAttribute("qty")] public int Quantity { get; set; }
    [XmlText] public string Name;
  }
  class Report {
    public string Run(string xml) {
      using var reader = new StringReader(xml);
      var item = (Item)new XmlSerializer(typeof(Item)).Deserialize(reader);
      return $"{item.Quantity} × {item.Name}";
    }
  }`, 'Report');
try {
  console.log(script.invoke('Run', '<item qty="8">Pencil</item>')); // 8 × Pencil
} finally {
  script.dispose();
}
```

### Virtual files and session-local writes

Use `FileSystemWatcher` with a mounted directory to observe changes in this session. Set `Path`, optionally set a file name `Filter` and `IncludeSubdirectories`, subscribe to `Created`, `Changed`, `Deleted` or `Renamed`, then enable `EnableRaisingEvents`. Notifications run synchronously after a successful change. Writing identical text produces no event. A move inside the watched tree raises `Renamed` with both `OldFullPath` and `FullPath`. A move into or out of scope raises `Created` or `Deleted`. Dispose the watcher to unsubscribe. No operating system watcher is created.

For example, mount `[['/reports/']]` with `virtualWritable: true` and run the following method. The observer sees the committed content. A handler that writes another file runs inside the same call depth and step limits.

```csharp
using System.IO;

class Report {
    public string Run() {
        using var watcher = new FileSystemWatcher("/reports", "*.txt");
        string observed = "";
        watcher.Created += (sender, e) => observed = File.ReadAllText(e.FullPath);
        watcher.EnableRaisingEvents = true;
        File.WriteAllText("/reports/status.txt", "ready");
        return observed; // ready
    }
}
```

Both `XDocument.Load(path)` and `XElement.Load(path)` use the same mounted text and path aliases as `File.ReadAllText`. They parse the text in memory. Loading a URL never issues a network request.

Supply `virtualFiles` to enable the virtual `System.IO` file and directory APIs. The interpreter captures the iterable once. Each session gets its own index, released on disposal. There is no operating system fallback.

Use explicit `FileAccess.Read` on a read-only mount. The two-argument `FileStream(path, FileMode.Open)` requests read/write access. Writes require `virtualWritable: true` and are visible in the session after flush or disposal. The `FileStreamOptions` overloads for `FileStream` and `StreamWriter` accept `Mode`, `Access` and `Share`. Sharing flags are validated without simulating operating system locks.

Binary mounts accept a copied `Uint8Array`, for example `virtualFiles: [['/in/archive.zip', bytes]]`. A `{ byteLength }` entry still exposes only its size. With `createAsync`, importing `System.IO.Compression` enables ZIP access to the same virtual tree.

```cs
using System.IO.Compression;

using (var zip = ZipFile.Open("/report.zip", ZipArchiveMode.Update))
{
    zip.CreateEntryFromFile("/notes.txt", "docs/notes.txt");
}
ZipFile.ExtractToDirectory("/report.zip", "/out");
```

Set `virtualWritable: true` to create, update or extract archives. Changes are saved on disposal. `ZipFile.OpenRead` also works on read-only mounts. ZIP input supports UTF-8 names, stored entries and raw DEFLATE. The writer emits uncompressed entries for all compression levels. Archives and their combined expanded contents are each limited to 1 MiB and 2,048 entries. Encrypted archives, ZIP64 and multi-volume files are unsupported. Extraction checks paths, collisions and checksums before writing.

To expose selected roots through `DriveInfo.GetDrives()`, add `virtualDrives: [['/media', 'Removable']]` alongside `virtualFiles: [['/media/report.txt', 'Ready']]`. Each root must be an existing absolute virtual directory. This option labels the directory and grants no additional access.

Use `File.ReadLines` to enumerate lines lazily or `File.ReadAllLines` for a string array. `File.ReadAllBytes` returns a fresh byte array. Mounted text uses UTF-8. `File.OpenRead` and `FileInfo.OpenRead` open independent read-only streams. Use `new StreamReader(path)`, `File.OpenText(path)` or `FileInfo.OpenText()` to read text. These operations require supplied content or data written by the current session.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter({
  virtualFiles: [
    ['/project/messages/en.txt', 'Ready'],
    ['/project/messages/fr.txt'], // visible name, no content access
    ['/project/archive/']        // empty directory
  ],
  virtualWorkingDirectory: '/project',
  virtualPathAliases: { '%MESSAGES%': '/project/messages' }
});
const script = await engine.createAsync(`
  using System.IO;
  class Report {
    public string Run() {
      var dir = new DirectoryInfo("messages");
      var count = dir.GetFileSystemInfos().Length;
      var text = File.ReadAllText(Path.Combine("%MESSAGES%", "en.txt"));
      return $"{count} entries, {text}";
    }
  }`, 'Report');
try {
  console.log(script.invoke('Run')); // 2 entries, Ready
} finally {
  script.dispose();
}
```

Paths are case-sensitive. Both slash styles are accepted and output uses forward slashes. Host entries always start at the virtual root. Relative script paths start at `virtualWorkingDirectory`, an existing absolute virtual directory that defaults to `/`. The working directory is a starting point. Scripts can access every supplied entry, including siblings. Attempts to traverse above the virtual root fail. Listings include immediate children by default. Pass a file name pattern with `*` or `?` and `SearchOption.AllDirectories` for recursive searches. For example, `Directory.GetFiles("messages", "*.txt", SearchOption.AllDirectories)` searches the entire mounted messages directory. A name alone enables `File.Exists`. Pass `['/project/image.png', {byteLength: 12345}]` to expose `FileInfo.Length` without granting access to the contents. Text entries report their UTF-8 byte length.

An alias matches the first complete segment of a relative path or the longest complete prefix of an absolute path, including case. In the example, `%MESSAGES%/en.txt`, `messages/en.txt` and `/project/messages/en.txt` resolve to one file. Adding `'/app/data': '/project/messages'` maps `/app/data/en.txt` to the same file and leaves `/app/database` alone. Targets must be absolute directories in the mounted tree. Aliases never expand recursively. Use `Path.GetFullPath` to resolve an alias before checking the root with `Path.IsPathRooted`.

For lazy traversal, use `Directory.EnumerateFiles`, `EnumerateDirectories` or `EnumerateFileSystemEntries`. Their `DirectoryInfo` counterparts yield typed entries.

By default, `Directory.CreateDirectory` returns metadata for an existing directory and throws `UnauthorizedAccessException` for a missing one. Set `virtualWritable: true` alongside `virtualFiles` to allow directory creation and the session-local file operations `WriteAllText`, `WriteAllLines`, `AppendAllText` and `AppendAllLines`. Changes stay in memory and disappear on disposal. They never reach the host files or another session.

### Compatibility limits

With a virtual file tree mounted, `Path.ChangeExtension` and `Path.HasExtension` operate on names. `Path.GetRandomFileName()` returns an 8.3 name without creating or reserving a file.

Generated async iterators support `[EnumeratorCancellation]` and `WithCancellation` with up to 256 active linked registrations per session. `ConfigureAwait` does not switch synchronization contexts.

`System.Text.Json` encodes `byte[]` as a Base64 string. Use `List<byte>` for numeric arrays. `System.Security.Authentication.SslProtocols` provides enum values only. Transport configuration stays with the host.

Stream readers and writers accept a `MemoryStream` created in the same interpreter session. Readers also accept `new FileStream(path, FileMode.Open, FileAccess.Read)` for a mounted file with supplied text. Each handle reads UTF-8 bytes from an independent cursor. Missing files raise `FileNotFoundException`. Missing permissions raise `UnauthorizedAccessException`. Pass an encoding and `leaveOpen` set to true to reuse a stream after disposing its reader or writer. A stream holds up to 1 MiB and the normal execution budget still applies. A supplied byte array provides fixed-size backing storage. The text reader decodes the remaining buffer on first access, so the stream position can advance ahead of the characters returned.

With writes enabled, `File.Copy`, `File.Move`, `File.Delete` and `Directory.Delete` operate on the session copy. Copying or moving requires readable source content. An existing destination requires the overwrite flag. Recursive deletion protects the virtual root, working directory and alias targets. The playground starts with a fresh writable virtual tree on every run.

Use `File.WriteAllBytes` for binary data or `File.Create(path)` to create or truncate a file. The returned stream publishes buffered bytes on flush or close. Readers already open keep their original bytes. A stream cannot restore a file that another operation moved, replaced or deleted. The path overload of `StreamWriter` supports UTF-8 without a BOM, including append mode.

The writable overlay accepts up to 1 MiB per file and 16 MiB across active writes. Replacing a metadata-only entry makes the newly supplied text readable without revealing its previous contents.

Use `Task.Wait()` for tasks that have already completed. `Task.Wait(0)` returns false if work is pending. A synchronous wait that would block the event loop fails immediately. Use `await` or `WaitAsync` when completion depends on asynchronous work.

`Task.WaitAsync` supports cancellation tokens, timeouts up to 2,147,483,647 milliseconds and combinations of both. Canceling a wait leaves the original task running. Custom time providers are unavailable.

`RuntimeInformation` reads the supplied `environment` options only. For example, set `{ platform: 'Unix', osPlatform: 'Linux', osArchitecture: 'Arm64' }` to distinguish Linux from other Unix systems. Additional options include `processArchitecture`, `osDescription`, `runtimeIdentifier` and `frameworkDescription`. Unspecified details can throw on access.

Pinned byte arrays and virtual allocations can exchange binary data with script structs. The [marshaling examples](test/parity/VirtualMarshal.cs) use `GCHandle.Alloc(bytes, GCHandleType.Pinned)`, `Marshal.PtrToStructure<T>`, `StructureToPtr`, `Copy` and `AllocHGlobal`. Release each pin with `Free()` and each allocation with `FreeHGlobal`. Addresses are opaque and session-local. The limits are 1 MiB per allocation and 16 MiB across at most 4,096 live allocations. A disposed session invalidates every address.

The binary layout is little-endian. Supported fields include numeric scalars, ASCII characters, booleans, GUIDs, decimals, nested structs, fixed primitive buffers and inline arrays. Serializing overlapping fields is rejected. Native pointers and pointer arithmetic are unavailable.

Marshaled layouts assume default packing of 8 bytes and ANSI characters. Explicit offsets may overlap for size and offset calculations. Script fields still store independent values, so writing one field does not reinterpret bits in another. Native memory operations are unavailable.

- Signed and unsigned 64-bit integer operations use exact integer arithmetic. Values inside the JavaScript safe integer range use `number`. Wider integers use `bigint`, including in host callbacks and literal syntax nodes. Supply a `bigint` for wide inputs because rounding that has already occurred in a JavaScript number cannot be undone. Native `JSON.stringify` requires a replacer for `bigint`. The interpreter's JSON module can write these values directly. Binary floating-point arithmetic uses JavaScript numbers.
- The declared receiver type selects hidden methods and virtual calls follow overrides. Type checks, generic binding and overload resolution remain incomplete. `GetMethods` and `GetMethod` expose script metadata for inspection. Selected public signatures are available to expression trees and CIL. Arbitrary host inspection and `MethodInfo.Invoke` are unavailable.
- Managed `stackalloc` supports explicit `Span<T>` and `ReadOnlySpan<T>` targets with primitive elements. Lifetime analysis is incomplete. Unsafe pointer operations are rejected at execution.
- LINQ transformations and iterator methods defer work until enumeration. Sorting and grouping buffer input. Each enumeration of a script iterator gets its own parameters, including async iterators. Captured variables and the receiver remain shared. `Task.Run` schedules cooperative work on the JavaScript event loop. There is no native thread pool.
- Regex supports named captures and replacement strings such as `${name}`. Lookarounds, balancing groups and pattern backreferences are unavailable.
- The package supplies no native filesystem, socket or process access. The [virtual files example](examples/virtual-files.js) also supports hosts that register individual globals.
- Default equality in `Dictionary<object,T>`, `HashSet<object>` and LINQ set operations distinguishes boxed values such as `1` and `1L`. JavaScript hosts receive iterables for these object-keyed collections because a native `Map` or `Set` would merge the two numeric values. The dictionary yields key-value pairs.
- Exception filters run before synchronous cleanup, including inside synchronous helpers called by async methods. An awaited cleanup can finish before the outer filter runs. The [ordering tests](test/async-exceptions.test.js) cover nested calls and concurrent invocations.

## Performance measurements

`source-sum-100` and `managed-sum-100` sum the same integers from 1 to 100. Both reuse an initialized entry point. The managed measurement calls a bound function directly. The source measurement includes method lookup via `invoke`. The separate `managed-load-bind` workload reads an assembly already in memory, binds the method, calls it once with 1 and disposes the assembly.

On the 24th call, the interpreter checks whether it can compile the whole method. The supported subset covers short methods with by-value `int` and `double` inputs and locals. Results can be `int`, `double` or `bool`. It handles numeric arithmetic, bit operations, comparisons, conditional expressions (`?:`), `if`, `for` and `while`. The compiler verifies the generated CIL and maps stack operands to registers in a JavaScript VM. Each invocation gets fresh registers. Source step limits apply before and after compilation.

LINQ can reuse verified bytecode for predicates and projections with one or two `int` or `double` parameters. This includes indexed queries such as `values.Where((x, i) => i > skip).Select(x => x * factor)` and compatible direct `Func` calls. Each lambda can reach the 24-call threshold during its first enumeration. The VM reads captured `int` and `double` locals on every call, so changing `factor` affects later results. References, host getters and other numeric captures use the syntax tree evaluator. Array sums and averages read elements in order and check each partial integer sum at the required width.

Conditions can short-circuit with `&&`, `||` and `!`. Eligible methods can also read and update simple instance `int` and `double` fields and auto-properties. Each invocation resolves storage on the current object. The compiler can bind a single nonvirtual numeric helper in the same class if its entire body can run using only its arguments and locals. The helper shares the caller's step and depth limits.

Diagnostics, extension operators and unsupported bodies such as host calls, custom accessors, checked expressions and reference parameters keep the syntax tree evaluator. Run `npm run benchmark -- --generic --rounds 41` on Node.js 24 to disable both source bytecode and the simple integer loop optimization in the benchmark process. Managed DLL methods and `DynamicMethod` delegates use the CIL stack VM.

For browser comparisons with a locally installed Playwright and Chromium, use `node scripts/benchmark-browser.mjs --compare ../baseline --rounds 41`. Pass `--playwright /path/to/playwright/index.mjs` to use an installation outside this checkout. The command bundles both versions in memory, runs offline and checks each batch.

For browser apps that run scripts without calling `analyzeProject()`, import `CSharpInterpreter` from `@jfk-solutions/javascript-csharp-interpreter/runtime`. This entry retains multi-file sessions, optional CLR loading and providers. The main package also includes project analysis.

Run `npm run benchmark` for local medians. To compare against a second checkout, run `npm run benchmark -- --compare ../baseline --rounds 21`. The harness uses the same inputs for both versions, alternates their order each round and verifies checksums. Add `--json` to get the individual timings. Run benchmarks on an idle machine when possible.

The measurements separate parsing, standalone creation and disposal, session entry construction, repeated invocations, arithmetic, script and host calls, LINQ and boxed array access. Session entry creation reuses a loaded project and preserves its static state. Timings exclude initial module downloads. Node.js results can differ from a browser worker.

## Limits and host responsibilities

The parser limits each file to 1,000,000 characters and 128 tracked nesting levels. All files in a compilation share a 100,000-token budget. The evaluator defaults to 100,000 steps per top-level invocation and 64 nested calls. Hosts can lower those limits with `maxSteps` and `maxDepth`. Concatenated strings are limited to 1,048,576 characters.

**The interpreter is not a security sandbox.** It restricts host member access to own properties, blocks prototype traversal and does not expose ambient JavaScript globals. A registered function can have side effects and any object it returns may grant more capabilities. Validate arguments and writes at the host boundary. Avoid exposing raw application objects or native constructors. For untrusted inputs, use an isolated worker with external termination and resource limits. A step budget cannot interrupt a blocking host function.

## Development

Run `npm run test:parity` with the .NET 11 SDK to compare the [C# fixtures](test/parity) with compiled reference results. The cases cover integer and decimal arithmetic, conversions, generic constraints and value semantics. The verifier only compiles this repository's test cases. The ordinary `npm test` suite checks the interpreter against the committed reference output without requiring an SDK.

- Add grammar rules under [src/language](src/language) and connect them in [src/parser.js](src/parser.js). Test malformed input alongside valid syntax.
- Implement evaluation under [src/runtime](src/runtime). Preserve access checks, budgets and disposal when adding execution paths.
- Add library modules under [src/clr](src/clr) and register optional namespace loaders in [src/clr/index.js](src/clr/index.js). Keep application-specific wrappers in the consuming project.
- Update [src/index.d.ts](src/index.d.ts) for public API changes. Run `npm test` before submitting changes.
- Run `npm run site:dev` for the local homepage and `npm run site:build` for its production build.

