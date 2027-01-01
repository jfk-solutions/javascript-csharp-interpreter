# Call compiled static methods from JavaScript and C#

Use the optional `@jfk-solutions/javascript-csharp-interpreter/managed` entry point to run a small, selected set of compiled methods. The host supplies assembly bytes. JavaScript reads the metadata and interprets supported Common Intermediate Language (CIL) instructions. No installed .NET runtime or native loader is required.

## Try the sample assembly

Run this example as an ES module from the repository root in Node.js. The [fixture](../test/fixtures/managed.b64) stores the compiled [calculator](../tools/ManagedFixture/Calculator.cs) as Base64 text. Decode the text once. For a binary DLL, pass the bytes returned by `readFile` directly.

```js
import { readFile } from 'node:fs/promises';
import { loadAssembly } from '@jfk-solutions/javascript-csharp-interpreter/managed';

const encoded = await readFile('test/fixtures/managed.b64', 'utf8');
const bytes = Buffer.from(encoded, 'base64');
const assembly = loadAssembly(bytes, { maxSteps: 10000, maxDepth: 16 });
try {
  console.log(assembly.name);
  console.table(assembly.methods);

  const type = 'Samples.Calculator';
  const add = assembly.bind(type, 'Add', ['int', 'int']);
  const sum = assembly.bind(type, 'Sum', ['int']);
  const root = assembly.bind(type, 'Root', ['double']);

  console.log(add(19, 23)); // 42
  console.log(sum(5));      // 15, the sum of 1 through 5
  console.log(root(81));    // 9
} finally {
  assembly.dispose();
}
```

`loadAssembly(bytes, options?)` is synchronous and accepts a `Uint8Array`. In a browser, a host can pass `new Uint8Array(await file.arrayBuffer())` for a selected file. Check the file size before allocating the buffer. The loader never searches for a DLL by name.

`bind(type, name, parameters)` selects an overload by the fully qualified declaring type, method name and ordered parameter type names. For example, the calculator's `Identity` overloads take `['int']` and `['long']`. Pass `[]` for a parameterless method. The result is a synchronous JavaScript function. Bind once and reuse it while the assembly is alive.

Each item in `assembly.methods` lists a public candidate's `type`, `name`, `parameters` and `result`. The loader skips unsupported signatures such as the fixture's `ArrayLength(int[])`. Binding checks the method body and its dependencies before returning the function. A public method can call supported private static helpers within the assembly.

## Expose one method to a C# script

Use `managedGlobals` to choose which functions a script can call. The `as` property gives the function its script name. Bindings are grouped under the short type name. Here `Calculator.Sum` calls the two-argument `Add` method. The assembly's separate one-argument `Sum` method stays private to the host.

```js
import { readFile } from 'node:fs/promises';
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';
import { loadAssembly, managedGlobals } from '@jfk-solutions/javascript-csharp-interpreter/managed';

const data = await readFile('test/fixtures/managed.b64', 'utf8');
const assembly = loadAssembly(Buffer.from(data, 'base64'));
try {
  const globals = managedGlobals(assembly, [{
    type: 'Samples.Calculator',
    name: 'Add',
    parameters: ['int', 'int'],
    as: 'Sum'
  }]);
  const engine = new CSharpInterpreter({ globals });
  const script = engine.create(`
    class Report {
      public int Run() => Calculator.Sum(20, 22);
    }`, 'Report');
  try {
    console.log(script.invoke('Run')); // 42
  } finally {
    script.dispose();
  }
} finally {
  assembly.dispose();
}
```

Omit `as` to keep the original method name. Assign distinct aliases for overloads. Two different declaring types with the same short name cannot share a globals map.

Keep the assembly alive until all scripts and callbacks that use it have finished. Dispose each script or session first, then dispose the assembly. Select bindings in trusted host code. Keep the assembly object and its `bind` method outside the script's globals.

## Supported subset

- Choose an IL-only assembly and a public, top-level, nongeneric class. A static constructor, including one emitted for a field initializer, excludes the entire class from the method catalog.
- Bind public static methods with scalar signatures. The supported signature types are `bool`, `int`, `uint`, `long`, `ulong`, `double` and `string`, plus `void` for returns. Signatures permit up to 64 parameters and 256 local slots.
- Supported instructions include constants, argument and local access, arithmetic, comparisons, branches, loops, `switch` and selected static calls. The sample's `Root` calls `System.Math.Sqrt(double)`. The [math allowlist](../src/managed/math.js) distinguishes individual overloads.
- Instance methods, generic code, field access, exception handlers, unsafe instructions, native code and platform invocation are unavailable. The loader does not fetch or resolve dependency assemblies. A reference to a framework API is useful only when the interpreter explicitly supports the call.

## Execution limits

Each direct invocation starts with a fresh budget. Nested managed calls share it. The defaults are 100,000 instruction steps and 64 active managed calls. To lower them, pass positive integers for `maxSteps` and `maxDepth` when loading the assembly. Calls through the C# interpreter also consume its execution budget. Keep long-running calls off the browser UI thread.

| Resource | Upper bound |
| --- | ---: |
| Input assembly | 16 MiB |
| CIL code per method | 128 KiB |
| Decoded instructions per method | 8,192 |
| Combined switch destinations per method | 8,192 |
| Declared evaluation stack depth | 256 |
| Methods staged by one bind | 256 |
| Cached instructions, local slots and switch targets combined | 131,072 |
| Explicit globals per mapping | 4,096 |

Assemblies with a module initializer are rejected. Only optimized CLI metadata tables (`#~`) are supported. The loader does not validate assembly signatures or establish the publisher’s identity.

To check the synthetic fixture against .NET 11, run `dotnet run --project tools/ManagedFixture/Generate -c Release -- --check` in the repository. Regenerate the fixture by omitting `-- --check`. The generator checks the finite methods and compares the build output byte for byte, which can vary across SDK versions.

Malformed or unsupported input can fail during loading, binding or execution. Handle these errors at the host boundary. The interpreter is not a security sandbox. Use trusted assemblies and isolate untrusted inputs in a worker or process with independent resource limits.
