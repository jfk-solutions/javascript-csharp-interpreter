# Build your own providers

A provider is a JavaScript object. Implement the methods for the service you need and pass it to `new CSharpInterpreter({ providers })`. There is no base class or registration step. All examples on this page run offline. Each JavaScript block is a complete ES module.

Use the [built-in adapters](providers.md) for a browser directory, Node.js folder, IndexedDB or an existing transport. Write a custom provider when you want to expose application data, enforce your own permissions or test a script against a predictable service.

## Choose a contract

| Key under `providers` | Required host method | Example use |
| --- | --- | --- |
| `filesystem` | `load()` | Present records as virtual files |
| `console` | All callbacks optional | Supply input, capture output or handle keys |
| `http` | `request(request)` | Serve selected URLs from a cache |
| `httpListener` | `register(listener)` | Deliver an incoming request from your application |
| `tcp` | `connect(endpoint)` | Open an approved byte stream |
| `websocket` | `connect(endpoint)` | Exchange messages with an approved peer |

In TypeScript, import `FileSystemProvider`, `ConsoleProvider`, `HttpProvider`, `HttpListenerProvider`, `TcpProvider` or `WebSocketProvider` from the provider entry. The compiler checks the object shape without adding a runtime dependency. The [provider declarations](../src/providers/types.d.ts) describe the method signatures.

```ts
import type {
  FileSystemProvider, Providers
} from '@jfk-solutions/javascript-csharp-interpreter/providers';

const filesystem: FileSystemProvider = {
  load: () => [['/welcome.txt', 'Hello']]
};
const providers = { filesystem } satisfies Providers;
```

## Release pending operations

Keep pending work separate for each request. When a provider instance is shared, closing one script entry should leave other entries usable. For a backend that supports abort signals, pass through the signal supplied by the interpreter. For a callback API, remove its handler when the operation settles or the signal aborts.

This helper adapts a host's event source into a single console line. The source must return a function that unsubscribes the handler. It can deliver a line immediately during registration.

```js
function readLine(signal, subscribe) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let done = false;
    let unsubscribe;
    function finish(settle, value) {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      settle(value);
      unsubscribe?.();
    }
    function abort() { finish(reject, signal.reason); }
    signal.addEventListener('abort', abort, { once: true });
    try {
      unsubscribe = subscribe(line => finish(resolve, line));
      if (done) unsubscribe();
    } catch (error) {
      finish(reject, error);
    }
  });
}

const handlers = new Set();
function subscribe(handler) {
  handlers.add(handler);
  return () => handlers.delete(handler);
}
const controller = new AbortController();
const pending = readLine(controller.signal, subscribe);
console.log(handlers.size); // 1
controller.abort();
await pending.catch(error => console.log(error.name)); // AbortError
console.log(handlers.size); // 0
```

In your console provider, use `readLine: signal => readLine(signal, subscribe)`. Deliver an empty string for a blank line and `null` at EOF. Use `entry.signal` for additional work started by the host after construction.

## Implement a read-only FileSystemProvider

Only `load()` is required. Return an iterable of file entries or a promise for one. The example exposes two records and one empty directory. The C# script sees virtual paths only.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const filesystem = {
  async load() {
    return [
      ['/notes/title.txt', 'Field notes'],
      ['/notes/photo.jpg', { byteLength: 2048 }],
      ['/archive/']
    ];
  }
};
const engine = new CSharpInterpreter({ providers: { filesystem } });
const script = await engine.createAsync(`
  using System.IO;
  class Notes {
    public string Title() => File.ReadAllText("/notes/title.txt");
  }`, 'Notes');
try {
  console.log(await script.invoke('Title')); // Field notes
} finally {
  script.dispose();
}
```

Use absolute virtual paths with forward slashes. A trailing slash declares a directory. Strings provide text and `Uint8Array` values provide bytes. An entry with only a path exposes existence. Adding `byteLength` exposes size. Neither grants access to the contents.

Use `createAsync()` or `createSessionAsync()` with a filesystem provider. The interpreter loads the tree when the program needs the supported filesystem, ZIP or XML APIs. In a shared session, all entries see the same working tree.

## List directories and receive newly created files

`load()` supplies the initial tree. The runtime infers parent directories from file paths. Add an entry ending in `/` for an empty directory. C# calls such as `Directory.GetFiles`, `GetDirectories` and `DirectoryInfo.GetFileSystemInfos` query the session's tree. There is no separate listing callback or per-entry timestamp or permission field.

| What happens | What the provider sees |
| --- | --- |
| C# creates a directory | `mkdir` with its path on flush |
| C# creates or replaces a file | `write` with its path and final bytes on flush |
| C# deletes a file or directory | `delete` or `rmdir` on flush |
| Another app creates a file in the backing store | Call `await script.refreshFiles()` to repeat `load()` |

This provider stores both directory entries and files in a JavaScript map. The script sees its own changes immediately. The map only changes when the host flushes.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const entries = new Map([['/in/job.txt', 'Ready'], ['/empty/', undefined]]);
const filesystem = {
  load() { return entries; },
  commit(changes) {
    for (const change of changes) {
      const { kind, path } = change;
      console.log(kind, path);
      if (kind === 'mkdir') entries.set(path + '/', undefined);
      if (kind === 'write') entries.set(path, change.data.slice());
      if (kind === 'delete') entries.delete(path);
      if (kind === 'rmdir') entries.delete(path + '/');
    }
  }
};
const engine = new CSharpInterpreter({ providers: { filesystem } });
const script = await engine.createAsync(`
  using System.IO;
  class Job {
    public int Save() {
      if (!Directory.Exists("/empty")) return -1;
      Directory.CreateDirectory("/out");
      File.WriteAllText("/out/count.txt", Directory.GetFiles("/in").Length.ToString());
      return Directory.GetFiles("/out").Length;
    }
    public int Jobs() => Directory.GetFiles("/in").Length;
  }`, 'Job');
try {
  console.log(await script.invoke('Save')); // 1
  console.log(entries.has('/out/count.txt')); // false
  await script.flush(); // mkdir /out, then write /out/count.txt
  console.log(new TextDecoder().decode(entries.get('/out/count.txt'))); // 1
  entries.set('/in/new.txt', 'Ready');
  console.log(await script.refreshFiles()); // 1 external change
  console.log(await script.invoke('Jobs')); // 2
} finally {
  script.dispose();
}
```

The batch describes the final differences. Creating and deleting the same new file before flushing leaves no change. To distinguish creation from replacement, check the last saved paths.

Use `session.refreshFiles()` for shared sessions. Close open writers and flush first. Refresh rejects pending edits, including edits made while the provider is loading. A failed load leaves the current tree intact. It only exposes the paths the provider returns. The optional `readFile()` hook below refreshes content for existing readable files only.

### Notify a C# file watcher

Refresh is silent by default. Call `await script.refreshFiles({ notify: true })` to deliver differences to enabled `FileSystemWatcher` instances. Directories and files can raise `Created` or `Deleted`. Changes to file contents, readability or reported size raise `Changed`. Moving a file between snapshots appears as a deletion and a creation. The interpreter never polls the host.

Handlers see the new tree. Their edits remain pending for the next flush. One execution budget covers the entire batch. If a handler throws or exhausts that budget, the refresh promise rejects, the new tree stays in place and the runtime does not replay the batch.

## Add live reads and controlled writes

Here the host keeps a dashboard title in memory and accepts one output file. Change the title after construction to see the difference between the initial snapshot and a live read. Replace the two data operations with your application's storage calls to connect another backend.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

class DashboardFiles {
  writable = true;
  title = 'Draft';
  report = new Uint8Array();

  load() {
    return [['/title.txt', this.title], ['/report.txt', this.report.slice()]];
  }

  async readFile(path, signal) {
    signal.throwIfAborted();
    if (path === '/title.txt') return new TextEncoder().encode(this.title);
    return undefined;
  }

  canWrite(path) {
    return path === '/report.txt';
  }

  validate(changes) {
    for (const change of changes) {
      if (change.kind !== 'write' || !this.canWrite(change.path)) {
        throw new Error('Only report writes are allowed');
      }
      if (change.data.byteLength > 4096) throw new Error('Report too large');
    }
  }

  async commit(changes) {
    this.validate(changes);
    for (const change of changes) this.report = change.data.slice();
  }
}

const filesystem = new DashboardFiles();
const engine = new CSharpInterpreter({ providers: { filesystem } });
const script = await engine.createAsync(`
  using System.IO;
  class Report {
    public void Save() {
      File.WriteAllText("/report.txt", File.ReadAllText("/title.txt"));
    }
  }`, 'Report');
try {
  filesystem.title = 'Published';
  await script.invoke('Save');
  console.log(filesystem.report.length); // 0
  console.log(await script.flush()); // 1
  console.log(new TextDecoder().decode(filesystem.report)); // Published
  console.log(await script.flush()); // 0
} finally {
  script.dispose();
}
```

### How the read resumes

For an already readable file, `File.ReadAllText`, `ReadAllBytes` and `ReadAllLines` can suspend while `readFile(path, signal)` fetches current bytes. Await the outer invocation even when the C# method is synchronous. Forward the abort signal to your backend and check permissions on each read. Return `undefined` to use the snapshot. Reject the promise if the read must fail. A rejected read surfaces as an `IOException`.

A live read cannot expose a metadata-only entry, restore a deleted file or override local edits. Directory listings and stream reads use the working tree. See [suspension limits](providers.md#when-execution-can-suspend) for supported call sites.

### How writes reach the host

1. A `commit` method enables writes unless `writable` is false. Use synchronous `canWrite(path)` to restrict the working tree. Close script writers before flushing.
2. On `flush()`, the runtime compares the working tree with its last saved snapshot. It groups changes into `delete`, `rmdir`, `mkdir` and `write` operations. All have a path. Only writes include `Uint8Array` data.
3. Optional `validate(changes)` runs synchronously. Check the whole batch before side effects. Enforce permissions again at the storage boundary. Copy any bytes you retain.
4. `commit(changes)` can be asynchronous. Resolve only after persistence succeeds. The runtime advances its snapshot on success. A rejected commit may have partially changed the backend, so use a transaction where possible and check before retrying.

Use `session.flush()` for shared sessions. Disposal discards pending changes without flushing. A custom mount can also be a child of `MountFileSystem`. Each child receives paths relative to its own root, so a provider mounted at `/dashboard` sees `/report.txt` when C# writes `/dashboard/report.txt`.


## Read from the console

Implement just the callbacks your application needs. A form can resolve a promise on submit. The C# method can keep its synchronous signature when called through `createAsync()` and `await script.invoke(...)`.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const lines = ['Ada', 'Lovelace'];
const terminal = {
  async readLine(signal) {
    signal.throwIfAborted();
    return lines.shift() ?? null;
  },
  write(text) { console.log(text); }
};
const engine = new CSharpInterpreter({ providers: { console: terminal } });
const script = await engine.createAsync(`
  using System;
  class Greeting {
    public void Run() {
      string first = Console.ReadLine();
      string last = Console.ReadLine();
      Console.Write(first + " " + last);
    }
  }`, 'Greeting');
try {
  await script.invoke('Run'); // Ada Lovelace
} finally {
  script.dispose();
}
```

| Optional callback | Contract |
| --- | --- |
| `readLine(signal)` | Return one line without a terminator. An empty string is a blank line. Return `null` at EOF. |
| `read(signal)` | Return a text chunk including any line endings, or `null` at EOF. Takes precedence over `readLine`. |
| `readKey(intercept, signal)` | Return a plain object such as `{ key: 'A', keyChar: 'A', shift: true }`. Optional modifiers are `shift`, `control` and `alt`. The host controls echo and should suppress it when `intercept` is true. |
| `keyAvailable()` | Return a boolean synchronously without consuming a key. |
| `write(text)`, `writeError(text)` | Receive normal and error output synchronously. |

The three read callbacks can return promises. Release pending input handlers when the signal aborts. `Console.Read()` and `Console.In.Peek()` return a UTF-16 code unit or −1. They share the cursor with `ReadLine()`, `Console.In.ReadToEnd()`, `ReadLineAsync()` and `ReadToEndAsync()`. Keys use a separate input channel. A missing input capability raises `PlatformNotSupportedException`. See [built-in console adapters](providers.md#connect-a-console) for browser and Node examples.

### Work with character buffers

`Console.In.Read(buffer, index, count)` can return as soon as one chunk is available. Use `ReadBlock` to fill the requested range across multiple chunks. Both return the number of characters copied, including zero at EOF. The `ReadAsync` and `ReadBlockAsync` overloads accept the same `char[]` arguments.

On output, `Console.Write(buffer, index, count)` passes the selected text to the provider. `Console.Out` and `Console.Error` also support `WriteAsync`, `WriteLineAsync`, `Flush` and `FlushAsync`. These writers deliver text immediately. The host owns any additional buffering.

## Answer HTTP requests and capture console output

The host handles one exact GET request through `providers.http`. The script prints the reply through `providers.console`. Both callbacks run entirely in memory.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

let output = '';
const engine = new CSharpInterpreter({ providers: {
  http: {
    request({ method, url }) {
      return method === 'GET' && url === 'https://demo.invalid/status'
        ? { status: 200, body: 'ready' }
        : { status: 404 };
    }
  },
  console: { write(text) { output += text; } }
} });

const app = await engine.createAsync(`
  using System;
  using System.Net.Http;
  using System.Threading.Tasks;
  class Check {
    public async Task Run() {
      using var client = new HttpClient();
      var status = await client.GetStringAsync("https://demo.invalid/status");
      Console.Write("Status: " + status);
    }
  }`, 'Check');
try {
  await app.invoke('Run');
  console.log(output); // Status: ready
} finally {
  app.dispose();
}
```

The HTTP handler may return a response immediately or through a promise. Forward the request signal when making a real call. Console output is synchronous. Provide `writeError(text)` to route errors separately and bound the output you keep.

## Deliver a request to a C# listener

`HttpListener.Start()` calls `providers.httpListener.register` without opening a network port. Queue a matching request before calling the synchronous `GetContext()`. Await the response after the script closes it.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

let endpoint;
const engine = new CSharpInterpreter({ providers: {
  httpListener: { register(listener) { endpoint = listener; } }
} });

const app = await engine.createAsync(`
  using System.Net;
  using System.Text;
  class Greeting {
    HttpListener listener = new HttpListener();
    public void Start() {
      listener.Prefixes.Add("http://demo.invalid/hello/");
      listener.Start();
    }
    public void Reply() {
      var context = listener.GetContext();
      var name = context.Request.QueryString["name"];
      context.Response.Close(Encoding.UTF8.GetBytes("Hello, " + name), false);
    }
  }`, 'Greeting');
try {
  app.invoke('Start');
  const pending = endpoint.request({ url: 'http://demo.invalid/hello/?name=Ada' });
  app.invoke('Reply');
  const response = await pending;
  console.log(new TextDecoder().decode(response.body)); // Hello, Ada
} finally {
  app.dispose();
}
```


## Echo one TCP write

`providers.tcp.connect` receives the host, port and cancellation signal. Check both address fields before creating a peer. This offline peer echoes one write and keeps any unread bytes for the next read. An empty result signals end of stream.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const tcp = {
  async connect({ host, port, signal }) {
    signal.throwIfAborted();
    if (host !== 'echo.invalid' || port !== 7000) throw new Error('Denied');
    let data = new Uint8Array();
    return {
      async write(bytes) { data = bytes.slice(); },
      async read(count) {
        const part = data.slice(0, count);
        data = data.subarray(part.length);
        return part;
      },
      close() { data = new Uint8Array(); }
    };
  }
};
const script = await new CSharpInterpreter({ providers: { tcp } }).createAsync(`
  using System.Net.Sockets;
  using System.Threading.Tasks;
  class Client {
    public async Task<int> Run() {
      using var client = new TcpClient();
      await client.ConnectAsync("echo.invalid", 7000);
      using var stream = client.GetStream();
      await stream.WriteAsync(new byte[] { 42 }, 0, 1);
      var reply = new byte[1];
      return await stream.ReadAsync(reply, 0, 1) == 1 ? reply[0] : -1;
    }
  }`, 'Client');
try { console.log(await script.invoke('Run')); } // 42
finally { script.dispose(); }
```

## Receive a WebSocket frame

`providers.websocket.connect` receives a URL, requested subprotocols and a cancellation signal. This read-only peer accepts one URL without a subprotocol and returns a complete binary frame. Each connection owns its own abort controller.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';

const websocket = {
  async connect({ url, protocols, signal }) {
    signal.throwIfAborted();
    if (url !== 'wss://feed.invalid/value' || protocols.length) throw new Error('Denied');
    const stop = new AbortController();
    return {
      protocol: null, signal: stop.signal,
      send() { throw new Error('Read only'); },
      async receive() {
        stop.signal.throwIfAborted();
        return { type: 'binary', body: Uint8Array.of(17), endOfMessage: true };
      },
      close() { stop.abort(); },
      abort() { stop.abort(); }
    };
  }
};
const script = await new CSharpInterpreter({ providers: { websocket } }).createAsync(`
  using System;
  using System.Net.WebSockets;
  using System.Threading;
  using System.Threading.Tasks;
  class Client {
    public async Task<int> Run() {
      using var socket = new ClientWebSocket();
      var token = CancellationToken.None;
      await socket.ConnectAsync(new Uri("wss://feed.invalid/value"), token);
      var data = new byte[1];
      var frame = await socket.ReceiveAsync(new ArraySegment<byte>(data), token);
      return frame.Count == 1 ? data[0] : -1;
    }
  }`, 'Client');
try { console.log(await script.invoke('Run')); } // 17
finally { script.dispose(); }
```
