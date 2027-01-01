# Host providers

Providers let a host choose which files, network destinations and output streams a C# program can use. Register the services you need under `providers` when constructing `CSharpInterpreter`. A C# `using` directive loads library code. The host decides which external resources that code can reach.

Import shared providers from `@jfk-solutions/javascript-csharp-interpreter/providers`. Import Node.js adapters from `@jfk-solutions/javascript-csharp-interpreter/providers/node` in Node.js entry points only.

To supply your own backend, see [Build your own providers](custom-providers.md). The examples implement all six services with plain JavaScript objects and run without external resources.

## Run a script and publish its changes

This example keeps the files in memory. Running it requires no host files or network connections.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';
import { MemoryFileSystemProvider } from '@jfk-solutions/javascript-csharp-interpreter/providers';

const filesystem = new MemoryFileSystemProvider([
  ['/input.txt', 'Ready'],
  ['/report.txt', '']
]);
const source = `
  using System.IO;
  class Report {
    public string Run() {
      string text = File.ReadAllText("/input.txt").Trim();
      File.WriteAllText("/report.txt", text);
      return text;
    }
  }`;

const engine = new CSharpInterpreter({ providers: { filesystem } });
const script = await engine.createAsync(source, 'Report');
try {
  const result = await script.invoke('Run');
  const count = await script.flush();
  console.log(result, count); // Ready 1
} finally {
  script.dispose();
}
```

1. Filesystem providers require asynchronous creation. `createAsync` loads a snapshot when the program imports or references `System.IO`, `System.IO.Compression` or `System.Xml.Linq`. Use `createSessionAsync` to share a working tree across multiple entries.
2. Await `invoke` even for a synchronous C# signature. A provider can suspend execution during a read. Close or dispose C# streams and writers so their buffered data reaches the working tree.
3. Call `await script.flush()` after successful execution. For a shared session, call `await session.flush()`. The result counts committed changes, including directory operations. Rewriting the same file several times produces at most one final write. A second flush with no changes returns zero.
4. Dispose the script or session in `finally`. Disposal discards pending file changes. It cannot undo completed commits, console output or network traffic.

Configure file access through the provider instead of combining it with `virtualFiles` or `virtualWritable`. Similarly, choose one callback per service. For example, `providers.http` and `httpTransport` are mutually exclusive.

Await one flush before starting another. A rejected flush can leave some external writes in place. Check the destination before retrying. Serialize writes to a shared destination across sessions. A snapshot provides no lock against concurrent changes.

To pick up external additions or removals, close open writers, flush local edits and call `await script.refreshFiles()` or `await session.refreshFiles()`. This calls `load()` again and returns the number of file and directory differences. An allowlist still limits what can appear. A refresh with pending edits fails so the host can resolve the conflict. See [the directory example](custom-providers.md#list-directories-and-receive-newly-created-files).

## When execution can suspend

Ordinary methods can call the three live file readers and provider-backed TCP operations directly or through named helper methods. The interpreter saves intermediate values and resumes at the call site. A host failure during a live file read becomes a catchable `IOException`. Disposing the session aborts pending reads.

Live file reads can also suspend inside script lambdas, local functions and single delegates called directly or through `Invoke`. Use a snapshot for constructors, lock and unsafe blocks, iterators, multicast delegates, dynamic delegate lookups and callbacks invoked by the host or a library. Those paths do not support cooperative live reads. For TCP providers, construct an empty `TcpClient` and call `Connect` or `ConnectAsync` directly. The host-and-port constructor and `BeginConnect` require the synchronous `virtualTcp` adapter.

## Cancel one entry in a shared session

Each entry has an `AbortSignal`. Call `entry.dispose()` to stop it. Call `session.dispose()` to close all entries. A provider can serve several entries at the same time, so use the signal supplied to each operation.

| Resource | What happens when an entry closes |
|---|---|
| Live files and console input | Pending reads for that entry stop. Other entries keep their mount, pending file edits and console cursor. |
| HTTP client | Closing the creator cancels all its requests. Closing another entry that borrowed the client cancels just that entry's requests. |
| TCP client | Closing the creator closes the peer. A borrower can cancel its pending read or write independently. |
| Client WebSocket | Closing the creator or an entry waiting on the socket aborts that socket. The peer API has no separate cancellation operation for one receive. |
| Virtual HTTP listener | Closing its creator unregisters the listener. Closing a consumer ends its pending waits and unfinished responses. |

Forward the provided signal to the underlying operation where possible. If a custom backend ignores cancellation, its work can continue after the interpreter stops waiting. A completed write may already have reached its destination. Disposing an entry never flushes the filesystem.

## Choose a filesystem

| Provider | Backing storage | Changes |
| --- | --- | --- |
| `MemoryFileSystemProvider(entries)` | A tree owned by the provider instance | Files and directories |
| `IndexedDbFileSystemProvider(databaseName)` | A dedicated IndexedDB database | One read/write transaction per batch |
| `NodeFileSystemProvider(root, paths, options)` | Existing regular files below a trusted directory | Explicit overwrites only |
| `BrowserFileSystemProvider(directoryHandle, paths, options)` | Existing files under a browser directory handle | Explicit overwrites only |
| `HttpFileSystemProvider(baseURL, paths, options)` | GET requests below one HTTP or HTTPS base URL | Read-only |

Use absolute virtual paths such as `/reports/today.txt`. A path in the Node.js, browser or HTTP list selects one file. It never grants access to the entire parent directory. Use forward slashes and avoid duplicate names, case-only differences, empty components, `.` and `..`. These adapters limit each file to 1 MiB and the initial load to 16 MiB in total.

For memory and custom providers, a file entry is a tuple such as `['/note.txt', 'Ready']` or `['/image.bin', bytes]` with a `Uint8Array`. A trailing slash marks a directory, as in `['/reports/']`. A file name alone exposes existence, and `{ byteLength: 42 }` exposes size. Neither provides readable content.

### Node.js

To run the report against host files, replace the memory provider above with the following code. Both files must already exist in the selected directory. Setting `writable` permits overwrites of **every listed file**. Use separate mounts to keep input files read-only.

```js
import { NodeFileSystemProvider } from '@jfk-solutions/javascript-csharp-interpreter/providers/node';

const filesystem = new NodeFileSystemProvider(
  './report-data',
  ['/input.txt', '/report.txt'],
  { writable: true, liveReads: true }
);
```

Use a dedicated directory controlled by the host. The adapter checks regular files, link counts and canonical paths. Keep other processes from replacing files or ancestor directories during use. The checks cannot prevent every concurrent rename. Physical writes can fail partway through a batch.

### Browser

Obtain the directory handle in a user gesture in a browser that supports the File System Access API. This example only grants reads. Pass the resulting provider to the interpreter and use a script that reads `/input.txt`.

```js
import { BrowserFileSystemProvider } from '@jfk-solutions/javascript-csharp-interpreter/providers';

async function chooseInput() {
  const directory = await window.showDirectoryPicker({ mode: 'read' });
  return new BrowserFileSystemProvider(directory, ['/input.txt'], { liveReads: true });
}
```

For overwrites, obtain a handle with read/write permission and set `writable: true`. Each writer closes separately. The adapter never creates a missing file or directory. Use IndexedDB for an application-owned tree when a directory picker is unavailable.

### Live reads

The default is a snapshot. With `liveReads: true`, Node.js and browser providers can fetch current bytes for `File.ReadAllText`, `File.ReadAllBytes` and `File.ReadAllLines` on explicitly listed paths. The interpreter suspends the call while the host reads and then resumes it. Keep awaiting the outer invocation. Locally edited content takes precedence. Live reads cannot restore deleted files or reveal metadata-only content. Directory listings and other file APIs do not continuously track the backing store.

### Combine providers in one tree

`MountFileSystem` maps disjoint virtual directories to providers. The script below reads `/input/note.txt` from a read-only provider and writes to a separate memory tree. Each child receives absolute paths relative to its own root.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';
import { MemoryFileSystemProvider, MountFileSystem } from '@jfk-solutions/javascript-csharp-interpreter/providers';

const output = new MemoryFileSystemProvider();
const filesystem = new MountFileSystem({
  '/input': { load: () => [['/note.txt', 'Ready']] },
  '/output': output
});
const engine = new CSharpInterpreter({ providers: { filesystem } });
const session = await engine.createSessionAsync(`
  using System.IO;
  class Copy {
    public void Run() {
      File.WriteAllText("/output/copy.txt", File.ReadAllText("/input/note.txt"));
    }
  }`);
try {
  await session.create('Copy').invoke('Run');
  console.log(await session.flush()); // 1
  const files = new Map(output.load());
  console.log(new TextDecoder().decode(files.get('/copy.txt'))); // Ready
} finally {
  session.dispose();
}
```

A mount at `/input` cannot coexist with one at `/input/sub`. Use `/` only as the sole mount. The router checks all affected batches before calling the first child commit. Commits across providers are sequential and do not form one transaction.

## Connect a console

For browser input, pass a buffered console as `providers.console`. Connect your submit handler to `push()` and include the newline yourself. When input ends, `close()` lets readers drain the remaining text before returning EOF.

```js
import { BufferedConsoleProvider } from '@jfk-solutions/javascript-csharp-interpreter/providers';

const terminal = new BufferedConsoleProvider({ write: text => console.log(text) });
terminal.push('Ada\n');
terminal.close();
```

The default buffer holds 65,536 UTF-16 code units. Use `maxBufferLength` to change it. For Node.js, pass the streams explicitly. Dispose the adapter when finished to release pending reads. The host retains ownership of its streams.

```js
import { NodeConsoleProvider } from '@jfk-solutions/javascript-csharp-interpreter/providers/node';

const terminal = new NodeConsoleProvider({
  input: process.stdin, output: process.stdout, error: process.stderr
});
```

Use `createAsync()` and await the invocation so synchronous C# reads can suspend. Both adapters provide text input. To handle individual keys, implement [custom console callbacks](custom-providers.md#read-from-the-console).

## HTTP and console middleware

A provider is an object implementing the relevant methods. You can wrap a provider to narrow its permissions. Here the host allows one exact GET URL and records script output without forwarding arbitrary fields to the console.

```js
import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';
import { FetchProvider } from '@jfk-solutions/javascript-csharp-interpreter/providers';

const client = new FetchProvider({ origins: ['https://reports.example'] });
const output = [];
const engine = new CSharpInterpreter({
  providers: {
    http: {
      request(request) {
        if (request.method !== 'GET' || request.url !== 'https://reports.example/status') {
          return { status: 403, body: 'Denied' };
        }
        return client.request(request);
      }
    },
    console: {
      write(text) { output.push(text); },
      writeError(text) { output.push('Error: ' + text); }
    }
  }
});
```

Replace the example origin and URL with a service you control. Bound retained output in long-running applications. For direct logging use `new BrowserConsoleProvider()`. Output callbacks run synchronously.

`FetchProvider` requires a nonempty allowlist of exact HTTP(S) origins, including any nondefault port. One origin authorizes all paths on it. The adapter permits GET, POST, PUT, PATCH and DELETE. It forwards selected content, language and conditional request headers, omits credentials and referrers, and rejects redirects. Request and response bodies are limited to 1 MiB each. Responses are decoded as UTF-8. Browser cross-origin rules still apply. Use the request's `signal` if you implement your own transport and set an application deadline where required.

For binary files, use `new HttpFileSystemProvider('https://reports.example/data/', ['/table.bin'])`. It loads `/data/table.bin` from that origin and presents it as `/table.bin`. It accepts an optional `{ fetch, signal }` argument. These requests use the file adapter's own transport, independently of `providers.http`.

## TCP, WebSocket and inbound HTTP

| Provider key | Host contract | Scope |
| --- | --- | --- |
| `tcp` | `connect({ host, port, signal })` resolves to a peer with asynchronous `read` and `write` and synchronous `close`. | `NodeTcpProvider` accepts exact IP literal and port pairs. No DNS lookup. |
| `websocket` | `connect({ url, protocols, signal })` resolves to a message peer. | `BrowserWebSocketProvider` and `NodeWebSocketProvider` use an exact list of `ws:` or `wss:` origins. |
| `httpListener` | `register(listener)` receives prefixes, an abort signal and the `request` and `openWebSocket` entry points. | The host chooses which requests to deliver. Registering a listener opens no server port. |

For example, the following declarations allow one TCP endpoint and one secure WebSocket origin. They require a Node.js runtime with a compatible WebSocket implementation.

```js
import { NodeTcpProvider, NodeWebSocketProvider } from '@jfk-solutions/javascript-csharp-interpreter/providers/node';

const tcp = new NodeTcpProvider([{ host: '192.0.2.10', port: 9000 }], { maxConnections: 2 });
const websocket = new NodeWebSocketProvider({ origins: ['wss://reports.example'] });
// Pass { providers: { tcp, websocket } } to CSharpInterpreter.
```

The TCP adapter allows up to 128 simultaneous connections by default, including pending attempts. Its default receive capacity and maximum individual read or write size are 1 MiB per peer. A peer can have one read and one write pending. Aborting a write closes the connection.

WebSocket messages and queues default to 1 MiB each. A browser WebSocket handshake can carry cookies even when your separate HTTP transport omits credentials. Only authorize origins that you trust with the browser's current identity. Validate inbound requests and remove host registrations when the listener's signal aborts.

## Implement a filesystem

The [provider interfaces](../src/providers/types.d.ts) define the contract. Implement `load()` to return an iterable of entries or a promise for one. Expose a read-only view by omitting write support. For a writable provider, set `writable: true` and implement `commit(changes)`.

- `canWrite(path)` can restrict changes by path. Enforce the same policy again at commit.
- `validate(changes)` checks the whole batch synchronously without side effects. Reject unsupported operations before publishing anything.
- `commit(changes)` can return a promise. A `write` carries a path and `Uint8Array` data. A `delete`, `mkdir` or `rmdir` carries a path. Copy data before retaining it. Use transactions if the backing store supports them.
- `readFile(path, signal)` enables cooperative reads. Check authorization on every call, honor cancellation and enforce size limits before allocating a buffer.

Treat script inputs as untrusted. Keep token-bearing URLs, credentials, private files and unrestricted host objects outside the script's reach. Granting a script both file reads and outbound networking lets it transmit anything it can read. The interpreter is not a security sandbox. Run untrusted code in an isolated worker or process with independent time and memory limits.
