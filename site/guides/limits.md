Use execution budgets to stop runaway loops and recursion. Use a separate worker when the caller also needs a deadline. Neither measure makes the interpreter a security sandbox. The host decides which data and operations a script can reach.

## Set a budget

The [interpreter options](../api/) `maxSteps` and `maxDepth` accept positive integers up to their defaults.

- **Steps** default to 100,000 per top-level invocation. Nested calls share the budget. An `await` resumes with the remaining steps, even if another invocation ran in between. A step measures interpreter work, so a single C# statement can cost several steps.
- **Call depth** defaults to 64 nested calls. Lower it to catch unintended recursion sooner.
- **Parsing** has separate limits of 1,000,000 UTF-16 code units per source file, 100,000 tokens across the compilation and 128 tracked nesting levels.

These settings do not cap elapsed time, memory use or console output. A host callback can block without consuming more interpreter steps. Limit incoming data and accumulated output separately.

## Locate a failure

Wrap creation and invocation in the same `try` block. Parsing, module loading and constructors can fail before you have an instance. Using `await` on the invocation covers both synchronous errors and rejected tasks.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter({
  maxSteps: 500, maxDepth: 16, diagnostics: true
});
let app;
try {
  app = await engine.createAsync([{
    path: 'Job.cs',
    source: 'class Job { public void Run() { while (true) {} } }'
  }], 'Job');
  await app.invoke('Run');
} catch (error) {
  const at = error?.location;
  if (at) console.error(at.sourcePath, at.line, at.column, at.methodName);
  console.error(error?.message ?? String(error));
} finally {
  app?.dispose();
}
```

This loop raises a JavaScript `RangeError` with the message `Step limit exceeded`. A C# `catch` can handle modeled exceptions such as `FormatException`. Execution limits and errors thrown directly by JavaScript host callbacks propagate to the host.

Runtime locations can include `sourcePath`, `className`, `methodName`, `line` and `column`. Lines and columns start at one. Columns count UTF-16 code units. A single source string has a null path. Always allow for missing locations, especially on frozen errors and thrown primitives.

## Cancel work and release resources

For cooperative cancellation inside C#, pass a `CancellationToken` to an operation that observes it. For example, this method cancels its pending delay and handles the cancellation. Load it with `createAsync()`.

```csharp
using System;
using System.Threading;
using System.Threading.Tasks;

class Job {
    public async Task<bool> Run() {
        using var source = new CancellationTokenSource();
        var pending = Task.Delay(30000, source.Token);
        source.Cancel();
        try { await pending; }
        catch (OperationCanceledException) { return true; }
        return false;
    }
}
```

Canceling a `Task.WaitAsync` wait leaves the underlying task running. To retire a standalone instance or a whole [shared session](../execution/), call `dispose()`. This invalidates callbacks and interrupts interpreter waits such as `Task.Delay`. Have providers honor their abort signals and release resources owned by the host. Disposal cannot undo completed writes.

## Enforce a deadline outside the worker

For a browser application, run creation and execution in a dedicated module worker. The example assumes a bundler that resolves the package import in `job.worker.js`. It accepts a single C# source string declaring `Job.Run()` and reports only success or failure.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

self.onmessage = async ({ data }) => {
  let app, ok = false;
  try {
    app = await new CSharpInterpreter().createAsync(data, 'Job');
    await app.invoke('Run');
    ok = true;
  } catch {
    ok = false;
  } finally {
    app?.dispose();
  }
  self.postMessage(ok);
};
```

In the calling module, start the timer before sending the source. It covers startup, parsing and execution, including a stalled callback inside the worker.

```js
export async function run(source) {
  const worker = new Worker(new URL('./job.worker.js', import.meta.url), {
    type: 'module'
  });
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Job timed out')), 2000);
      worker.onmessage = event => resolve(event.data);
      worker.onerror = () => reject(new Error('Worker failed'));
      worker.postMessage(source);
    });
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}
```

Termination can skip cleanup inside the worker. Keep critical cleanup under the caller's control. See [Worker termination](https://developer.mozilla.org/en-US/docs/Web/API/Worker/terminate).

## Keep host access narrow

Expose only the [host methods and properties](../host/) the job needs. A method that returns a live application object also grants access to its exposed members. Prefer copied data, validate arguments and writes, and avoid passing native constructors or credentials. Configure [providers](../providers/) with explicit paths, destinations and size limits. For untrusted code, enforce resource and permission limits outside the interpreter as well.
