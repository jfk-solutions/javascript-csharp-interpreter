// tsc --strict --noEmit --target es2022 --module nodenext test/types/providers.ts
import {
  CSharpInterpreter, type Providers, type ConsoleKeyInfo, type ScriptInstance, type ScriptSession,
  type ScriptBindings, type ScriptEntry
} from '@jfk-solutions/javascript-csharp-interpreter';
import {
  BrowserConsoleProvider, BufferedConsoleProvider, BrowserWebSocketProvider,
  FetchProvider, MemoryFileSystemProvider,
  type ConsoleProvider, type HttpProvider, type HttpListenerProvider, type TcpProvider,
  type WebSocketProvider, type VirtualWebSocketPeer, type TcpPeer
} from '@jfk-solutions/javascript-csharp-interpreter/providers';
import {
  NodeConsoleProvider, NodeTcpProvider, NodeWebSocketProvider
} from '@jfk-solutions/javascript-csharp-interpreter/providers/node';

const input: ConsoleProvider = {
  read(signal) { return signal.aborted ? null : 'first\n'; },
  async readLine(signal) { return signal.aborted ? null : 'second'; },
  async readKey(intercept, signal): Promise<ConsoleKeyInfo> {
    signal.throwIfAborted();
    return {key:'A', keyChar:'a', shift:false, alt:false, control:intercept};
  },
  keyAvailable() { return true; }
};

const http: HttpProvider = {
  request({url, signal}) {
    signal.throwIfAborted();
    return {status:200, body:url};
  }
};
const httpListener: HttpListenerProvider = {
  register(listener) { listener.signal.throwIfAborted(); }
};

function transports(peer: TcpPeer, socket: VirtualWebSocketPeer): Providers {
  // Providers implemented against the previous mutable input signature still type-check.
  const legacy: WebSocketProvider = {
    async connect(endpoint: {url:string; protocols:string[]; signal:AbortSignal}) {
      endpoint.signal.throwIfAborted();
      return socket;
    }
  };
  const tcp: TcpProvider = {
    async connect(endpoint) {
      // @ts-expect-error The runtime freezes connection settings.
      endpoint.port = 80;
      return peer;
    }
  };
  const websocket: WebSocketProvider = {
    async connect(endpoint) {
      // @ts-expect-error The protocol array is also frozen.
      endpoint.protocols.push('other');
      return legacy.connect(endpoint);
    }
  };
  return {console:input, http, httpListener, tcp, websocket};
}

function adapters() {
  const buffered = new BufferedConsoleProvider({maxBufferLength:64, write() {}});
  buffered.push('line\n');
  buffered.close();
  const terminal = new NodeConsoleProvider({
    input: (async function* () { yield 'a'; yield new Uint8Array([10]); })(),
    output: {write: text => text.length}
  });
  const consoles: ConsoleProvider[] = [
    input, buffered, terminal, new BrowserConsoleProvider(), {writeError() {}},
    {read: async () => null}, {readLine: () => 'ok'}, {readKey: () => ({key:'Enter', keyChar:'\r'})}
  ];
  const options = {origins:['wss://example.test']};
  const browsers: WebSocketProvider[] = [new BrowserWebSocketProvider(options), new NodeWebSocketProvider(options)];
  for (const console of consoles) new CSharpInterpreter({providers:{
    console, http:new FetchProvider({origins:['https://example.test']}),
    tcp:new NodeTcpProvider([{host:'127.0.0.1', port:1234}]), websocket:browsers[0],
    filesystem:new MemoryFileSystemProvider()
  }});
  terminal.dispose();
}

function entries(session: ScriptSession) {
  const errors: unknown[] = [];
  const bindings: ScriptBindings = {
    globals: {name:'example'},
    classes: {Point: (x: number, y: number) => ({x, y})},
    onError(error) { errors.push(error); },
    onDispose() { errors.length = 0; }
  };
  const entries: ScriptEntry[] = [
    session.create('Worker', 1),
    session.createWithGlobals({name:'other'}, 'Worker', 2),
    session.createWithBindings(bindings, 'Worker', 3),
    session.createWithBindings({})
  ];
  for (const entry of entries) {
    const signal: AbortSignal = entry.signal;
    if (!signal.aborted) entry.dispose();
    // @ts-expect-error The interpreter owns the entry's cancellation signal.
    entry.signal = signal;
  }
  // @ts-expect-error Disposal callbacks receive no arguments.
  session.createWithBindings({onDispose: (entry: ScriptEntry) => entry.dispose()});
  // @ts-expect-error Only the interpreter can configure the execution limit.
  session.createWithBindings({maxSteps: 42});
}

async function refresh(target: ScriptInstance | ScriptSession): Promise<number> {
  await target.flush();
  await target.refreshFiles({notify:true});
  await target.refreshFiles({notify:false});
  await target.refreshFiles({});
  // @ts-expect-error Watcher notifications require a boolean.
  await target.refreshFiles({notify:'true'});
  return target.refreshFiles();
}

// @ts-expect-error The host supplies text chunks or null, never a numeric character code.
const badChunk: ConsoleProvider = {read: () => 65};
// @ts-expect-error A key response needs both key and keyChar.
const badKey: ConsoleProvider = {readKey: () => ({key:'Enter'})};
// @ts-expect-error Availability is synchronous.
const badAvailability: ConsoleProvider = {keyAvailable: async () => true};

void [transports, adapters, entries, refresh, badChunk, badKey, badAvailability];
