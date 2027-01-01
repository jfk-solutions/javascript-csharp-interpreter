Use the parser to populate an editor's outline, project analysis to explain which files an entry depends on, and a session to run several entries with shared C# state. The host supplies the source text in all three cases.

## Inspect source without running it

The `/parser` entry point accepts a source string or an array of files. It builds a syntax tree without loading CLR namespaces, invoking host functions or running initializers. Pass preprocessor symbols as the second argument to see the same declarations as a particular build.

```js
import { parse } from '@jfk-solutions/javascript-csharp-interpreter/parser';

const unit = parse([{
  path: 'Pricing/Rules.cs',
  source: `
    namespace Pricing;
    class Rules {
      public int Standard() => 30;
      #if PREVIEW
      public int Trial() => 10;
      #endif
    }`
}], ['PREVIEW']);

const rules = unit.classes[0];
console.log(rules.sourcePath); // Pricing/Rules.cs
console.log(rules.methods.map(m => m.name).join(', ')); // Standard, Trial
```

For an editor, catch `SyntaxError` and use the file's `path` to identify the document. For a method list, read `type.methods`, `method.parameters` and `method.result`. Properties appear in `type.fields` with `property` set. A successful parse leaves type checking and runtime availability open.

If you already have an interpreter, `engine.parse(source)` uses its configured `symbols`. Keep those symbols consistent when previewing, analyzing and executing a project.

## Trace dependencies across files

Give each source a unique, nonempty path. Paths are identifiers. The interpreter reads the supplied strings and never opens a file based on its name. A namespace can span several files, and each part of a partial class keeps its own imports.

This example shows the files behind a quote in an editor, then runs the full project. The display class has no role in calculating the quote, so it only appears in the execution step.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const files = [
  { path: 'Quote.cs', source: `
    namespace Pricing;
    partial class Quote {
      int units;
      public Quote(int units) { this.units = units; }
      public int Total() { Issued++; return Rate.For(units) + Fee; }
    }` },
  { path: 'Fees.cs', source: `
    namespace Pricing;
    partial class Quote {
      const int Fee = 2;
      public static int Issued;
    }` },
  { path: 'Rate.cs', source: `
    namespace Pricing;
    static class Rate { public static int For(int units) => units * 5; }` },
  { path: 'Display.cs', source: `
    namespace Pricing;
    class Display { public int Count() => Quote.Issued; }` }
];

const engine = new CSharpInterpreter();
const project = engine.analyzeProject(files);
const quote = project.dependencies('Pricing.Quote');
console.log(quote.files.join(', ')); // Fees.cs, Quote.cs, Rate.cs
console.log(quote.types.join(', ')); // Pricing.Quote, Pricing.Rate

const session = await engine.createSessionAsync(files);
try {
  const display = session.create('Pricing.Display');
  const small = session.create('Pricing.Quote', 3);
  const large = session.create('Pricing.Quote', 8);
  console.log(small.invoke('Total')); // 17
  console.log(large.invoke('Total')); // 42
  console.log(display.invoke('Count')); // 2
} finally {
  session.dispose();
}
```

Reuse `project` when switching between entries. Each dependency query returns sorted file and type names, including the entry itself. The analysis follows references in signatures and bodies and accounts for module initializers. It caches direct references without executing the code.

Treat the result as an estimate. Reflection, dynamic calls and inferred types can hide dependencies, while multiple extension candidates can add extra files. Keep the full source list for execution when the graph is uncertain. After an edit, build a new analysis and session from the updated files.

## Give each instance its own host bindings

Use `createWithGlobals` when several entries run the same class against different host objects. Each entry sees its own bindings first, then the engine's globals. The bindings stay live, so a change made by the host is visible on the next call.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter({ globals: { Currency: 'EUR' } });
const session = engine.createSession(`
  class PriceTag {
    public string Read() => $"{Item.Name} {Item.Price} {Currency}";
  }`);

try {
  const book = { Name: 'Book', Price: 12 };
  const cover = { Name: 'Cover', Price: 4 };
  const first = session.createWithGlobals({ Item: book }, 'PriceTag');
  const second = session.createWithGlobals({ Item: cover, Currency: 'USD' }, 'PriceTag');
  console.log(first.invoke('Read')); // Book 12 EUR
  console.log(second.invoke('Read')); // Cover 4 USD
  book.Price = 10;
  console.log(first.invoke('Read')); // Book 10 EUR
} finally {
  session.dispose();
}
```

Keep values that vary by entry in instance fields or bindings. A static initializer runs once and can capture the first entry's values. If two customers must have independent static state, create separate sessions and supply separate host objects. Reusing the same JavaScript object still shares its state. See [host integration](../host/) for exposing methods, properties and callbacks.

## Give each entry a factory and a cleanup hook

Use `createWithBindings` when a constructor in the script needs a different JavaScript implementation for each entry. Here two jobs share a sequence number. Each job sends output through its own writer.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const session = new CSharpInterpreter().createSession(`
  class Job {
    static int sequence;
    public void Send() => new Writer().Write(Label, ++sequence);
  }`);

function openJob(name) {
  const resources = new AbortController();
  return session.createWithBindings({
    globals: { Label: name },
    classes: {
      Writer: () => ({
        Write(label, number) {
          resources.signal.throwIfAborted();
          console.log(label, number);
        }
      })
    },
    onError: error => console.error(name, error),
    onDispose: () => resources.abort()
  }, 'Job');
}

try {
  const first = openJob('A');
  const second = openJob('B');
  first.invoke('Send');  // A 1
  first.dispose();
  second.invoke('Send'); // B 2
} finally {
  session.dispose();
}
```

Entry factories take precedence over engine factories of the same name. The host type and conversion maps still belong to the engine. A callback keeps its original entry even when a sibling invokes it. Disposing that entry invalidates the callback. Static fields retain their values, so clear references to obsolete objects if another entry will read them.

Use `entry.signal` for work started after construction. For host resources created during construction, supply a synchronous `onDispose` hook as above. It runs once, even if construction fails. The runtime cannot stop arbitrary JavaScript work by itself. Handle exceptions from `invoke` and rejected promises at the call site. The entry's `onError` handles background errors such as a failing timer and falls back to the engine handler when omitted.

## Keep callbacks valid across entries

A delegate taken from a host method, a compiled expression or a dynamic method keeps its original entry. Once that entry closes, calling the delegate fails even from a sibling. This also applies to a deferred LINQ selector. Materialize the result with `ToArray()` while the entry is active if another entry will consume the data later.

The session removes subscriptions to host events and field-like C# events when the subscribing entry closes. If you implement custom `add` and `remove` accessors, release any external resources they manage yourself. For file reads, shared sockets and requests, see [provider cancellation](../providers/).

## Choose who owns the lifetime

- For one entry, `engine.create` or `await engine.createAsync` returns an instance that owns its lifetime. Call `instance.dispose()` in a `finally` block.
- For several entries, call `entry.dispose()` when one finishes. This releases its host event subscriptions, timers and file watchers and interrupts suspended script work. Call `session.dispose()` to close all remaining entries and shared resources.
- Use the synchronous APIs for built-in types. Use the async APIs to load optional CLR namespaces or a filesystem provider. Await asynchronous method results before disposing. If you want to persist provider-backed file changes, await `session.flush()` or `instance.flush()` on the success path. Disposal never commits pending changes.

See [execution](../execution/) for invocation limits and async behavior, and the [API reference](../api/) for source, session and entry signatures.
