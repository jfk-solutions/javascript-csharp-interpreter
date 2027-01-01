# Build your own providers

A provider is a JavaScript object. Implement the methods for the service you need and pass it to `new CSharpInterpreter({ providers })`. There is no base class or registration step. All examples on this page run offline. Each JavaScript block is a complete ES module.

Use the [built-in adapters](providers.md) for a browser directory, Node.js folder, IndexedDB or an existing transport. Write a custom provider when you want to expose application data, enforce your own permissions or test a script against a predictable service.

## Choose a contract

| Key under `providers` | Required host method | Example use |
| --- | --- | --- |
| `filesystem` | `load()` | Present records as virtual files |
| `console` | `write(text)` | Route script output to a panel |
| `http` | `request(request)` | Serve selected URLs from a cache |
| `httpListener` | `register(listener)` | Deliver an incoming request from your application |
| `tcp` | `connect(endpoint)` | Open an approved byte stream |
| `websocket` | `connect(endpoint)` | Exchange messages with an approved peer |

In TypeScript, import types from the provider entry. The compiler checks the object shape without adding a runtime dependency. The [provider declarations](../src/providers/types.d.ts) describe the method signatures.

```ts
import type {
  FileSystemProvider, Providers
} from '@jfk-solutions/javascript-csharp-interpreter/providers';

const filesystem: FileSystemProvider = {
  load: () => [['/welcome.txt', 'Hello']]
};
const providers = { filesystem } satisfies Providers;
```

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

The HTTP handler may return a response immediately or through a promise. Forward the request signal when making a real call. The console callbacks are synchronous. Provide `writeError(text)` to route errors separately and bound the output you keep.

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
