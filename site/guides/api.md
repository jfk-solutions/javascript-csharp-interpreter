Import `CSharpInterpreter` and the value helpers from `@jfk-solutions/javascript-csharp-interpreter`. Use `createAsync` for one entry or `createSessionAsync` to share state between entries. If you only need syntax, import `parse` from the package's `/parser` entry point. The [getting started guide](../getting-started/) walks through the first invocation.

## Run one entry

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter'

const engine = new CSharpInterpreter({ diagnostics: true })
const script = await engine.createAsync(`
  namespace Demo;
  public class Counter {
    int total;
    public int Add(int n) => total += n;
  }
`, 'Demo.Counter')

try {
  console.log(await script.invoke('Add', 3)) // 3
  console.log(await script.invoke('Add', 4)) // 7
} finally {
  script.dispose()
}
```

- `new CSharpInterpreter(options?: InterpreterOptions)` configures the engine. Each standalone creation starts fresh script state.
- `engine.createAsync(source: SourceInput, className?: string): Promise<ScriptInstance>` loads optional CLR modules selected by imports and qualified names. It also prepares configured filesystem access.
- `engine.create(source: SourceInput, className?: string): ScriptInstance` runs synchronously with the core library. A filesystem provider requires asynchronous creation.

Both methods construct an entry without constructor arguments. Omit `className` when there is exactly one eligible top-level declaration. For multiple types, use a fully qualified name. A `ScriptInstance` provides all three invocation methods below plus `flush` and `dispose`.

**Creation and invocation have separate timing.** An asynchronously created instance can return a plain value immediately. An invocation can return a Promise for an asynchronous script method or a call that suspends for cooperative sleep, TCP or live file reads. Use `await` inside `try` to handle both synchronous exceptions and rejected Promises.

## Parse source and inspect dependencies

`SourceInput` accepts a string or a readonly array of `SourceFile` objects shaped as `{ path: string, source: string }`. Give each file a unique path. Paths identify supplied text for diagnostics and analysis. The engine never opens them.

- `parse(source: SourceInput, symbols?: readonly string[]): CompilationUnit` is available from the package root and `@jfk-solutions/javascript-csharp-interpreter/parser`.
- `engine.parse(source: SourceInput): CompilationUnit` applies the configured symbols and diagnostics. Both parse APIs run synchronously without loading optional modules or executing initializers.
- `engine.analyzeProject(files: readonly SourceFile[]): ProjectAnalysis` builds a reusable index. Call `analysis.dependencies(className: string): ProjectDependencies` for sorted `types` and `files` arrays. The result includes the entry type itself. See [multi-file projects](../projects/) for the scope of static analysis.

A `CompilationUnit` exposes `classes` as a readonly array of type declarations, `usings` as a readonly array of import directives and `qualified` as a readonly set of strings. Inspect `type.namespace`, `type.name`, `type.fields` and `type.methods` to find candidates. Successful parsing alone does not guarantee that a method can run.

## Create entries that share state

- `engine.createSessionAsync(source: SourceInput): Promise<ScriptSession>` loads optional modules once for the session.
- `engine.createSession(source: SourceInput): ScriptSession` creates a core-only session synchronously.
- `session.create(className?: string, ...constructorArgs: unknown[]): ScriptEntry` constructs a new entry. Pass `undefined` for an inferred class name when supplying constructor arguments.
- `session.createWithGlobals(entryGlobals: Record<string, unknown>, className?: string, ...constructorArgs: unknown[]): ScriptEntry` overrides engine globals for this entry. Its own properties stay live, including in callbacks and continuations.

- `session.createWithBindings(bindings: ScriptBindings, className?: string, ...constructorArgs: unknown[]): ScriptEntry` accepts optional `globals`, `classes`, `onError` and `onDispose`. See [entry factories and cleanup](../projects/).

Entries have separate instance fields and lifetimes. They share static state. Module initializers run before the first entry with session globals. A type initializer runs once and can see the bindings of the entry that first initializes the type. Objects explicitly passed to different sessions can still share host state.

## Invoke a method or callback

These methods are available on both `ScriptEntry` and `ScriptInstance`. Each returns `unknown`. Check the resolved value before using it as a particular host type.

- `entry.invoke(name: string, ...args: unknown[]): unknown` resolves a method by name and arguments.
- `entry.invokeWhere(name: string, allow: Allow, ...args: unknown[]): unknown` filters candidate methods before overload resolution.
- `entry.invokeOnWhere(receiver: object, name: string, allow: Allow, ...args: unknown[]): unknown` dispatches to a constructed script object from the same session. Only public instance methods are eligible.

Here `Allow` stands for `(method: MethodDeclaration, declaringType: string) => boolean`. Only a synchronous `true` admits a candidate. Check the declaring type, method name, parameters and result against a host-owned policy. A script can declare its own attributes. See [host bindings](../host/) for callback examples.

## Save changes and release resources

On a standalone instance or a session, `flush(): Promise<number>` commits pending filesystem provider changes and returns their count. With no pending provider changes it returns zero. Await one flush before starting another. A failed commit rejects the Promise.

`refreshFiles(options?): Promise<number>` loads the provider tree again and returns the number of file and directory differences. Flush pending edits and close open writers first. Refresh rejects concurrent flushes, invalid trees and unsaved changes. Without a mounted provider it returns zero. All entries in the session see the replacement together. Pass `{ notify: true }` to [notify file watchers](../custom-providers/#notify-a-c-file-watcher) after the replacement.

Call `entry.dispose()` to abort its `entry.signal` and release just that entry. Call `session.dispose()` in a `finally` block to close all remaining entries. Both operations are idempotent. Disposal never commits pending changes. Call `await session.flush()` after successful work if changes should persist. Use `await session.refreshFiles({ notify: true })` to reload a filesystem snapshot and notify watchers.

## Expose host capabilities

The following optional `InterpreterOptions` properties control host bindings.

- `globals` maps names to JavaScript values. Expose own properties, accessors and methods intentionally. `classes` maps class names to synchronous factories returning objects.
- `hostTypes`, `hostConversions` and `hostScalarTypes` accept objects with a WeakMap-style `get` method. Map a wrapper to its type names, its `(targetType, mode) => unknown` converter or its preferred scalar type for operators. Conversion mode is `'implicit'` or `'explicit'`.
- `write(text)` and `writeError(text)` receive output. The error sink falls back to `write`. Without configured sinks, output goes to the JavaScript console.
- `onError(error)` receives supported background callback failures. Catch direct invocation failures at the call site. `onMeasurement(sample)` receives synchronous histogram samples with `meter`, `name`, `value` and optional `unit`.

Two exported helpers adapt host functions.

- `genericMethod(method)` wraps a function that takes `(types: readonly string[], ...args)`. The interpreter supplies the generic type arguments first and passes through the return value.
- `hostEvent(subscribe): object` creates an event binding. The host's `subscribe(handler)` must return an unsubscribe function. The interpreter uses it on removal and disposal.

## Configure execution and diagnostics

- `symbols: readonly string[]` supplies preprocessor symbols. The default is an empty array.
- `diagnostics: true` requests source locations. When present, `error.location` contains `sourcePath`, `className`, `methodName`, `line` and `column`. A source string has a null path. Positions start at one and columns count UTF-16 code units.
- `maxSteps` and `maxDepth` accept positive integers up to their defaults of 100,000 and 64 respectively. See [execution limits](../limits/) for what they cover.
- `sleep(milliseconds)` supplies a synchronous clock adapter. Alternatively, `cooperativeSleep: true` lets ordinary methods suspend during sleep after asynchronous creation. Choose one mode.
- `scriptAssembly` supplies a virtual `location` and optional `fileVersion` and `productVersion`. `environment` can set platform and architecture labels, machine identity, processor count, a `tickCount64` callback, variables and special folders. Variables come only from the supplied record.

## Select providers or virtual fixtures

`providers` accepts optional `filesystem`, `console`, `http`, `httpListener`, `tcp` and `websocket` adapters. Use the [providers guide](../providers/) to choose an adapter or [build your own providers](../custom-providers/) with a plain JavaScript object. The package exports provider helpers under `/providers` and Node-specific adapters under `/providers/node`.

- `virtualFiles` accepts iterable entries of the form `[path, data?]`. A trailing slash declares a directory. Data can be text, a `Uint8Array` or a size-only `{ byteLength }` record. Omit data for a name-only entry. The engine captures the tree at construction.
- `virtualWritable` enables session-local changes to that tree. It defaults to `false`. Choose either this virtual tree or `providers.filesystem`. Use `virtualWorkingDirectory`, `virtualPathAliases` and `virtualDrives` to configure path resolution and drive metadata.
- `httpTransport`, `virtualHttpListener` and `virtualTcp` supply direct callbacks. Configure each capability once, either as a callback or through its matching provider. `virtualTcp` uses synchronous in-memory peers.
- `networkInterfaces`, `virtualPing` and `virtualTcpListeners` supply snapshots. `virtualProcesses` accepts synchronous `start`, `current` and `list` callbacks. `virtualCertificate` accepts a synchronous fixture callback. Use synthetic data and keep private material out of these fixtures.

## Exchange typed values

- `createDecimal(value: string | number | bigint | DecimalValue): DecimalValue` creates a decimal value. Pass text to retain significant digits and trailing zeros. `isDecimal(value)` narrows the type and `decimalText(value: DecimalValue): string` returns the decimal text.
- `createReference<T>(type: string, initial?: T): Reference<T>` creates an `out` argument when the initial value is omitted and a `ref` argument when supplied. Explicit `null` counts as supplied. `isReference(value)` checks the wrapper. Read `type`, `modifier` and `get()`, or call `set(value)` on a writable reference.
- `createRectangularArray(elementType: string, dimensions: readonly number[], values?: Iterable<unknown>): unknown[]` builds a fixed-shape array. Supply flat values in row-major order or omit them for defaults. The TypeScript overloads return `T[]` for one dimension and `T[][]` for two.
- `arrayDimensions(value): readonly number[] | undefined` returns a shape snapshot or `undefined` for a non-array. Ordinary nested JavaScript arrays report only their outer length.

For precompiled inputs, the separate `@jfk-solutions/javascript-csharp-interpreter/managed` entry point exports `loadAssembly` and `managedGlobals`. See [managed assemblies](../managed/) for the supported signatures and binding checks.
