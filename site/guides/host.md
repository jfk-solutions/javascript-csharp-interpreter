Give a script a small JavaScript API for the work it needs to do. Use `globals` for existing values and services, `classes` for objects the script creates with `new`, and `hostEvent` for subscriptions. Each example below runs independently as a JavaScript module.

## Read and update application state

Expose a wrapper with its own properties and methods. A getter reads current state each time C# accesses the property. A setter gives the host a place to validate writes before they reach the application.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

let count = 3;
const counter = {
  get Count() { return count; },
  set Count(value) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 1000)
      throw new RangeError('Count must be an integer from 0 to 1000');
    count = value;
  },
  Add(amount) { this.Count += amount; }
};

const engine = new CSharpInterpreter({ globals: { Counter: counter } });
const script = engine.create(`
  class Batch {
    public int Apply(int size) {
      Counter.Add(size);
      return Counter.Count;
    }
  }`, 'Batch');
try {
  console.log(script.invoke('Apply', 4)); // 7
  count = 10;
  console.log(script.invoke('Apply', 2)); // 12
} finally {
  script.dispose();
}
```

The method keeps its JavaScript receiver, so `this.Count` uses the same getter and setter as the script. Omit the setter for a read-only property. Writable data properties also allow assignments. For an existing JavaScript class, wrap prototype methods explicitly, for example `{ Read: () => device.read() }`.

Engine globals are shared by entries that use the same objects. For a different receiver per entry, use `session.createWithGlobals({ Counter: otherCounter }, 'Batch')`. See [Projects and sessions](../projects/) for shared state and lifetime.

## Create an object that calls back into C#

When C# evaluates `new Transform(...)`, the interpreter passes the evaluated arguments to the synchronous factory registered under `classes.Transform`. The factory can keep a script delegate in a closure.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const engine = new CSharpInterpreter({
  classes: {
    Transform: apply => {
      if (typeof apply !== 'function') throw new TypeError('Expected a callback');
      return { Twice: value => apply(apply(value)) };
    }
  }
});
const script = engine.create(`
  class Calculation {
    public int Run(int offset) {
      var transform = new Transform((int x) => x + offset);
      return transform.Twice(10);
    }
  }`, 'Calculation');
try {
  console.log(script.invoke('Run', 3)); // 16
} finally {
  script.dispose();
}
```

Both callback invocations see the captured `offset` and share the current execution budget. A callback invoked later as a new top-level call gets a fresh budget. Disposal invalidates script callbacks. Release any timers or references your own factory keeps outside the returned object.

## Register a wrapper’s C# type and numeric value

Use `hostTypes` when a script tests a wrapper with `is`, casts it with `as`, or filters a collection with `OfType<T>()`. Register the exact object that reaches the script. Put the concrete type first and any interfaces after it. Names are case-sensitive.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const reading = Object.freeze({ Value: 2.5 });
const engine = new CSharpInterpreter({
  globals: { Sample: reading },
  hostTypes: new WeakMap([[reading, ['Reading', 'IMeasurement']]]),
  hostScalarTypes: new WeakMap([[reading, 'double']]),
  hostConversions: new WeakMap([[reading, (type, mode) => {
    if (type === 'double') return reading.Value;
    if (type === 'int' && mode === 'explicit') return Math.trunc(reading.Value);
    return undefined;
  }]])
});
const script = engine.create(`
  class Probe {
    public bool Matches() => Sample is IMeasurement;
    public double Total() => Sample + Sample;
    public int Whole() => (int)Sample;
  }`, 'Probe');
try {
  console.log(script.invoke('Matches')); // true
  console.log(script.invoke('Total'));   // 5
  console.log(script.invoke('Whole'));   // 2
} finally {
  script.dispose();
}
```

`hostScalarTypes` specifies the preferred scalar type for arithmetic. The converter supplies the value. Returning `undefined` declines a conversion. A property named `Value` has no automatic conversion behavior.

Pass ordinary strings, booleans and numbers directly. Use `bigint` for 64-bit integers outside JavaScript’s safe integer range. For exact decimal inputs, pass `createDecimal('19.9500')` and read decimal results with `decimalText(value)`. Starting from text preserves significant digits and trailing zeros.

## Subscribe and unsubscribe

Use `hostEvent` when the host decides when to call the script. Return a cleanup function for each subscription. The interpreter calls it on `-=` or when it disposes the remaining subscriptions.

```js
import { CSharpInterpreter, hostEvent } from '@jfk-solutions/javascript-csharp-interpreter';

const handlers = new Set();
const inbox = {
  Received: hostEvent(handler => {
    const listener = value => handler(value);
    handlers.add(listener);
    return () => handlers.delete(listener);
  })
};
const script = new CSharpInterpreter({ globals: { Inbox: inbox } }).create(`
  class Listener {
    int total;
    void Add(int value) => total += value;
    public void Start() => Inbox.Received += Add;
    public void Stop() => Inbox.Received -= Add;
    public int Total() => total;
  }`, 'Listener');
try {
  script.invoke('Start');
  for (const send of handlers) send(8);
  console.log(script.invoke('Total')); // 8
  script.invoke('Stop');
  console.log(handlers.size); // 0
  script.invoke('Start');
} finally {
  script.dispose();
}
console.log(handlers.size); // 0
```

Each subscription gets its own listener so adding the same method twice still registers two callbacks. For an ordinary method with explicit generic arguments, wrap it in `genericMethod`. A call to `Store.Read<int>(key)` then passes a frozen array containing `'int'` before the key.

## Pass a result through an out parameter

Use `createReference('int')` for an `out int` argument. Supplying an initial value, as in `createReference('int', 5)`, creates a `ref int` argument instead. A JavaScript method receiving a reference can check its type and write through `set`.

```js
import { CSharpInterpreter, createReference, isReference }
  from '@jfk-solutions/javascript-csharp-interpreter';

const store = {
  TryRead(key, result) {
    if (!isReference(result) || result.type !== 'int' || result.modifier !== 'out')
      throw new TypeError('Expected out int');
    result.set(key === 'size' ? 42 : 0);
    return key === 'size';
  }
};
const script = new CSharpInterpreter({ globals: { Store: store } }).create(`
  class Lookup {
    public bool Find(string key, out int value) => Store.TryRead(key, out value);
  }`, 'Lookup');
try {
  const result = createReference('int');
  console.log(script.invoke('Find', 'size', result)); // true
  console.log(result.get()); // 42
} finally {
  script.dispose();
}
```

## Approve a typed output parameter

Pass a fresh `createReference(type)` for each output. The predicate selects the declarations the host allows. Overload resolution then checks the reference type and modifier. Reading an unassigned output throws.

```js
import { CSharpInterpreter, createReference }
  from '@jfk-solutions/javascript-csharp-interpreter';

const id = { value: 42 };
const engine = new CSharpInterpreter({
  globals: { CurrentId: id },
  hostTypes: new WeakMap([[id, ['DeviceId']]])
});
const script = await engine.createAsync(`
  public class Lookup {
    public bool Find(string key, out DeviceId result) {
      result = CurrentId;
      return key == "meter";
    }
    public bool Find(string key) => false;
  }`, 'Lookup');
try {
  const result = createReference('DeviceId');
  const allow = (method, owner) => owner === 'Lookup' &&
    method.modifiers.includes('public') && method.parameters.length === 2 &&
    method.parameters[0].type === 'string' &&
    method.parameters[1].modifier === 'out' &&
    method.parameters[1].type === 'DeviceId';
  const found = await script.invokeWhere('Find', allow, 'meter', result);
  console.log(found, result.get() === id); // true true
} finally {
  script.dispose();
}
```

In TypeScript, use `createReference<typeof id>('DeviceId')` to type the result. For a `ref DeviceId` parameter, pass `createReference('DeviceId', id)`. An explicit initial `null` also selects `ref`. The same arguments work with `invokeOnWhere(receiver, name, allow, ...args)`.

When you supply `hostTypes`, register each wrapper under the declared type or interface before passing it in or writing it back. The interpreter checks the value at the session boundary. Without this option, opaque application references retain their previous behavior. For exact 64-bit values outside JavaScript’s safe integer range, use `bigint`.

## Keep the host boundary small

Every object a host method returns can expose more operations. Validate inputs and writes, return only the fields the script needs, and avoid handing out native constructors or raw application objects. For file or network operations, see [Providers](../providers/).

The interpreter cannot interrupt a blocking JavaScript function. Run untrusted code in an isolated worker with external termination and resource limits. Review [Execution limits](../limits/) and the [API reference](../api/) before deploying an integration.
