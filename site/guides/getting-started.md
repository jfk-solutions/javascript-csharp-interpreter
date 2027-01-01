Run a C# method from JavaScript and keep its state between calls. The interpreter runs in Node.js, browsers and Web Workers without a .NET installation. To try it before installing, open the [playground](../../#playground).

## Install from a local checkout

Use Node.js 22 or newer and npm. From an existing application directory with a `package.json`, install the checkout beside it. If you already have the repository, skip the clone and adjust the path.

```sh
git clone https://github.com/jfk-solutions/javascript-csharp-interpreter.git ../javascript-csharp-interpreter
npm install ../javascript-csharp-interpreter
```

The package ships JavaScript ES modules and TypeScript declarations. No build step is required. If you are working inside the interpreter checkout itself, run `npm ci` there to install development tools. The same package imports work from a file in the checkout root.

## Create an instance and call it twice

Save this as `counter.mjs` in your application and run `node counter.mjs`.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter();
const counter = engine.create(`
  class Counter {
    int total;
    public int Add(int amount) => total += amount;
  }
`, 'Counter');

try {
  console.log(counter.invoke('Add', 2)); // 2
  console.log(counter.invoke('Add', 3)); // 5
} finally {
  counter.dispose();
}
```

`create` initializes the selected class. Your JavaScript chooses when to call a method by passing its C# name and arguments to `invoke`. The two calls share one counter. Calling `engine.create` again creates a fresh instance with its own state. Keep the instance until the last call finishes and use `finally` so it gets disposed even if a call throws.

## Load optional namespaces

Use `createAsync` when a script needs optional library modules. Save this second example as `report.mjs` and run `node report.mjs`. The `using System.Linq` directive tells the loader to include LINQ. The host routes the script's console output through its own `write` callback.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter({
  write: text => console.log(text.trimEnd())
});
const report = await engine.createAsync(`
  using System;
  using System.Linq;

  class Report {
    public int Sum(int count) {
      int total = Enumerable.Range(1, count).Sum();
      Console.WriteLine($"Total = {total}");
      return total;
    }
  }
`, 'Report');

try {
  const result = await report.invoke('Sum', 4); // prints Total = 10
  console.log(result); // 10
} finally {
  report.dispose();
}
```

Loading and calling are separate steps. The first `await` waits for the required modules and the script instance. The second works with both immediate values and asynchronous results, keeping the script alive until the call completes. See [execution and lifecycle](../execution/) for details.

## Use TypeScript

Import types from the same package. In a bundler project, use TypeScript's `bundler` module resolution. For Node.js, use `NodeNext` with an ES module such as a `.mts` file. The return type of `invoke` is `unknown` because the script determines the result. Check it before passing it on.

```ts
import type { ScriptInstance } from '@jfk-solutions/javascript-csharp-interpreter';

export async function add(counter: ScriptInstance, amount: number): Promise<number> {
  const value = await counter.invoke('Add', amount);
  if (typeof value !== 'number') throw new TypeError('Expected a number from Add');
  return value;
}
```

## Bundle for the browser

Use the same package import in your browser entry module. Keep dynamic imports enabled so your bundler can split optional namespaces into separate chunks. Deploy those chunks alongside the entry bundle and configure the asset base path for the directory where you serve the application. Test a script that uses an optional namespace in the deployed build to catch missing chunks.

For longer runs, create the interpreter inside a Web Worker and send inputs and results as messages. Keep the script instance inside the worker. Use the [host integration guide](../host/) to expose application objects, the [projects guide](../projects/) to load multiple source files and the [API reference](../api/) to check signatures.
