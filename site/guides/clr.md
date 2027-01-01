The C# interpreter runs source code against a selection of .NET APIs implemented in JavaScript. A script can parse successfully and still call an unavailable method. Check the [searchable runtime catalog](../../#runtime) for the type, member and known limitations before porting a dependency.

## Choose how to load a script

`create()` and `createSession()` include core `System` types and basic reflection. This covers strings, numeric conversions, decimal arithmetic, dates, arrays, exceptions and console output.

Use `createAsync()` or `createSessionAsync()` for additional namespaces, even when the script method runs synchronously. These entry points inspect the project's `using` directives and fully qualified references, then import the matching modules before the session starts.

For example, a script that builds a `List<int>` and calls `.Where(...)` needs both `System.Collections.Generic` and `System.Linq`. Each reference selects the most specific registered namespace. Importing `System` alone leaves both modules unloaded. See [execution and sessions](../execution/) for the host lifecycle.

## Coverage by area

- **Collections and queries.** The `System.Collections` family includes generic, immutable, concurrent and specialized collections. Many `System.Linq` transformations defer work until enumeration. Sorting and grouping buffer input.
- **Text and data.** `System.Text` and `System.Globalization` cover encodings, formatting and selected cultures. JSON and XML serializers handle supported script types. Regular expressions support named captures, with no lookarounds or pattern backreferences.
- **Scheduling and diagnostics.** Tasks, cancellation and timers run cooperatively on the JavaScript event loop. `System.Diagnostics` includes timing, tracing and metrics. Concurrent collections do not imply parallel execution.
- **Reflection and interop.** Reflection describes script declarations and selected library signatures. Expression trees and dynamic methods run through interpreters. Marshaling uses session-local virtual memory, with no native pointer access.

## Numeric values and random samples

The runtime distinguishes integral-valued `double` expressions from `int` when selecting overloads. For `Single` and `Double`, `Equals` treats two NaNs as equal while the `==` operator returns false. `IsNegative` distinguishes positive and negative zero. JavaScript engines can change the sign bit of a NaN, so avoid relying on that bit.

Use a seeded `Random` for repeatable test data or `Random.Shared` for a session's shared generator. `NextInt64()` accepts zero arguments, an exclusive upper bound, or an inclusive lower and exclusive upper bound. `NextBytes` fills an existing byte array or writable byte span. The interpreter limits a single fill to 1 MiB and charges a step per byte.

```cs
var samples = new Random(42);
long id = samples.NextInt64(1000, 2000);
byte[] buffer = new byte[8];
samples.NextBytes(buffer.AsSpan(2, 4));
```

Only bytes 2 through 5 change. For a JavaScript call to a script method that accepts `byte[]`, pass an ordinary array of byte values.

## Binary data

For binary data, `System.Buffers.ArrayPool<T>` rents arrays from a session-local pool. Use `System.Buffers.Binary.BinaryPrimitives` to read and write either byte order and `System.Numerics.BitOperations` to count or rotate bits. The **Binary packets** example in the [playground](../../#playground) uses all three without external access.

## SHA-2 hashes

The **SHA-2** example in the [playground](../../#playground) compares a byte array with a stream. Importing `System.Security.Cryptography` loads a separate JavaScript module backed by `@noble/hashes`. It supports SHA-256, SHA-384 and SHA-512. Use `HashData` for one input or `Create()` and `ComputeHash` for repeated calls. Each stream read starts at the current position. Hashing does not grant filesystem access.

## Host access

`System.IO` supports in-memory streams. File paths and ZIP archives use a virtual file tree. Network clients, process operations and certificate data depend on explicit host configuration. A `using` directive alone grants no access to the machine. See [providers](../providers/) to configure access for a deployment.
