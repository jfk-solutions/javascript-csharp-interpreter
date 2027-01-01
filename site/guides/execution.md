For C# source, start with `CSharpInterpreter`. It parses the source in JavaScript and evaluates methods against a session's state. For an existing managed DLL, use the separate assembly loader. Both paths run in JavaScript without a .NET installation. The [getting started guide](../getting-started/) covers setup.

## From source to a method call

The parser turns tokens into a syntax tree containing declarations, statements and expressions. Call `parse` to inspect declarations without constructing an object or running its initializers. Tools that only need syntax can import it from `@jfk-solutions/javascript-csharp-interpreter/parser`.

For execution, pass the original source to `create` or `createSession`. The interpreter parses it internally, indexes the declarations and resolves names using the surrounding namespace, imports and aliases. There is no need to call `parse` first. Supplying an array of `{ path, source }` records lets several files contribute to one compilation unit.

Use a session when several entry points need to share static state. In this example each counter has its own total, while both update the same call count.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const session = new CSharpInterpreter().createSession(`
  class Counter {
    static int calls;
    int total;
    public string Add(int n) {
      total += n;
      return $"{++calls}/{total}";
    }
  }
`);
try {
  const a = session.create('Counter');
  const b = session.create('Counter');
  console.log(a.invoke('Add', 3)); // 1/3
  console.log(b.invoke('Add', 5)); // 2/5
  console.log(a.invoke('Add', 4)); // 3/7
} finally {
  session.dispose();
}
```

For a single entry, `create(source, className)` gives you an object with `invoke` and `dispose`. Separate calls to `create` isolate script statics. If you pass the same JavaScript object to both through `globals`, changes to that object remain visible to both.

## How calls bind and execute

The evaluator walks the selected method body. A call frame holds the receiver, arguments and locals. Nested blocks introduce scopes, and a lambda can retain a variable after the enclosing call returns.

The runtime tracks C# type information alongside JavaScript values. For example, `1` and `1L` can both use the JavaScript number `1`, yet select different overloads. The binder considers the declared receiver type, argument types, conversions and generic constraints. Once it selects a virtual method, the receiver's runtime type determines which override runs.

Some binding decisions happen only when execution reaches a call. A successful parse therefore tells you little about whether a particular overload, conversion or library method will work. Test the entry points and branches your application uses. Supply `bigint` for integer arguments outside JavaScript's safe integer range to avoid losing precision before the call.

## When to load CLR modules

The synchronous entry points include core types and operations. Use `createAsync` or `createSessionAsync` for optional library modules. Before constructing the entry, the loader examines imports and qualified names, finds matching registered namespaces and loads the selected modules. Awaiting creation loads dependencies. Invoking a method that returns a task can require a separate `await`.

A namespace makes an API available. Access to host resources is a separate choice. For example, importing a networking namespace does not grant an outbound WebSocket connection. The host supplies a provider and decides which origins it permits. See the [CLR guide](../clr/) for module coverage.

## What Compile does

An `Expression<Func<...>>` exposes a typed tree that the script can inspect. For a source lambda, `Compile()` returns the interpreter delegate with its captured state. For a tree assembled with factories such as `Expression.Add`, the runtime translates supported nodes into evaluator operations. Parameter identity matters even when two parameter nodes have the same display name.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const app = await new CSharpInterpreter().createAsync(`
  using System;
  using System.Linq.Expressions;
  class Rule {
    public string Check(int value) {
      Expression<Func<int, bool>> test = n => n > 10;
      return $"{test.Body.NodeType}/{test.Compile()(value)}";
    }
  }
`, 'Rule');
try {
  console.log(app.invoke('Check', 12)); // GreaterThan/True
} finally {
  app.dispose();
}
```

The delegate uses the session's execution limits. Keep the session alive while the host needs its callbacks. Compiling an expression tree generates neither JavaScript source nor a native function.

## Emitted instructions and managed assemblies

`System.Reflection.Emit.DynamicMethod` lets a script build a method from Common Intermediate Language (CIL) instructions. For instance, `Ldarg_0` and `Ldarg_1` push two arguments, `Add` consumes them and pushes their sum, and `Ret` returns the top value. Creating a delegate checks the signature and verifies the stack at reachable instructions and branch targets. A stack interpreter then executes the verified method. Ordinary C# source evaluation skips this step.

For an existing DLL, the host supplies bytes to `loadAssembly`. The loader reads metadata and lists candidate methods. Binding a specific signature checks its body and dependencies. A method can appear in the list and still fail to bind if it uses an unsupported instruction.

This helper expects an assembly containing `public static int Add(int a, int b)` on `Samples.Calculator`.

```js
import { loadAssembly } from '@jfk-solutions/javascript-csharp-interpreter/managed';

export function calculate(bytes) {
  const assembly = loadAssembly(bytes);
  try {
    const add = assembly.bind('Samples.Calculator', 'Add', ['int', 'int']);
    return add(19, 23); // 42
  } finally {
    assembly.dispose();
  }
}
```

To let a script call a DLL method, expose selected bindings through `managedGlobals` and keep the assembly alive for the lifetime of those bindings. The [managed assembly guide](../managed/) describes supported signatures and instructions.

## Boundaries for embedded code

The interpreter implements a subset of C# binding and the .NET libraries. It cannot run arbitrary .NET applications, load native libraries or dereference unsafe pointers. The managed loader does not search the host filesystem for dependencies.

Set `maxSteps` and `maxDepth` when constructing the interpreter. The assembly loader accepts its own limits. These counters cannot interrupt an expensive JavaScript callback or bound the time a provider spends waiting for a response. Expose only the host operations the application needs, handle cancellation in providers and dispose each session when its work ends. Review the [execution limits](../limits/) before embedding untrusted input.
