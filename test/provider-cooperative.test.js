import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const encode = value=>new TextEncoder().encode(value);
const filesystem = readFile=>({load:()=>[['/foo','initial']],readFile});
function deferred() {
  let resolve;
  const promise = new Promise(ready=>{ resolve = ready; });
  return {promise,resolve};
}

test('live File reads preserve argument order and earlier values across named helpers',async t=>{
  const paths = [];
  const gate = deferred();
  const providers = {filesystem:filesystem(async path=>{
    paths.push(path);
    if (paths.length===1) return gate.promise;
    return encode(paths.length===2 ? 'Z' : 'first\nsecond');
  })};
  const app = await new CSharpInterpreter({providers}).createAsync(`
    using System.IO;
    class App {
      int sequence;
      public int Next() => ++sequence;
      string Fetch() => File.ReadAllText("/foo");
      string Combine(int a, string b, int c) => $"{a}/{b}/{c}";
      public string Run() {
        var result = Combine(Next(), Fetch(), Next());
        return result + "/" + File.ReadAllBytes("/foo")[0] + "/" + File.ReadAllLines("/foo")[1];
      }
    }`);
  t.after(()=>app.dispose());
  const pending = app.invoke('Run');
  assert.ok(pending instanceof Promise);
  assert.equal(app.invoke('Next'),2);
  gate.resolve(encode('live'));
  assert.equal(await pending,'1/live/3/90/second');
  assert.deepEqual(paths,['/foo','/foo','/foo']);
});

test('disposal aborts a pending live read even if the provider never settles',async()=>{
  const started = deferred();
  const providers = {filesystem:filesystem((path,signal)=>{
    started.resolve(signal);
    return new Promise(()=>{});
  })};
  const app = await new CSharpInterpreter({providers}).createAsync(`
    using System.IO;
    class App { public string Read()=>File.ReadAllText("/foo"); }`);
  const pending = app.invoke('Read');
  assert.ok(pending instanceof Promise);
  const signal = await started.promise;
  app.dispose();
  await assert.rejects(pending,/disposed/i);
  assert.equal(signal.aborted,true);
});

test('only registered CLR operations suspend, including when a helper skips a provider branch',async t=>{
  const providers = {filesystem:filesystem(async()=>encode('live'))};
  const globals = {Other:{ReadAllText:()=>Promise.resolve('independent')}};
  const app = await new CSharpInterpreter({providers,globals}).createAsync(`
    using System.IO;
    class App {
      int ReadAllText(int i) => i+1;
      int Fetch(bool useFile) => useFile ? File.ReadAllText("/foo").Length : ReadAllText(9);
      public int Run(bool useFile) { Other.ReadAllText(); return Fetch(useFile); }
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run',false),10);
  assert.equal(await app.invoke('Run',true),4);
});

test('provider continuations share the original execution budget',async t=>{
  let reads = 0;
  const providers = {filesystem:filesystem(async()=>{
    assert.ok(++reads < 100);
    return encode('live');
  })};
  const app = await new CSharpInterpreter({providers,maxSteps:140}).createAsync(`
    using System.IO;
    class App { public void Run() { while (true) File.ReadAllText("/foo"); } }`);
  t.after(()=>app.dispose());
  await assert.rejects(app.invoke('Run'),/Step limit/);
  assert.ok(reads > 1);
});

test('synchronous socket calls suspend for providers, including typed buffers, helpers and disposal',async t=>{
  const events = [];
  const providers = {tcp:{async connect({host,port}) {
    events.push([host,port]);
    return {
      async read(count) {
        events.push(['read',count]);
        return count===1 ? Uint8Array.of(6) : Uint8Array.of(4,5);
      },
      async write(bytes) { events.push(['write',...bytes]); },
      close() { events.push(['closed']); }
    };
  }}};
  const app = await new CSharpInterpreter({providers}).createAsync(`
    using System.Net.Sockets;
    class App {
      int ReadChunk(NetworkStream stream, byte[] data) => stream.Read(data,1,2);
      public int Run() {
        using var client = new TcpClient();
        client.Connect("sample",12);
        var stream = client.GetStream();
        byte[] data = { 1, 2, 3 };
        stream.Write(data,1,2);
        int n = ReadChunk(stream,data);
        stream.WriteByte(data[1]);
        return n*1000 + data[1]*100 + data[2]*10 + stream.ReadByte();
      }
    }`);
  t.after(()=>app.dispose());
  const pending = app.invoke('Run');
  assert.ok(pending instanceof Promise);
  assert.equal(await pending,2456);
  assert.deepEqual(events,[['sample',12],['write',2,3],['read',2],['write',4],['read',1],['closed']]);
});

test('provider failures follow synchronous catches and finally inside an async caller',async t=>{
  const providers = {tcp:{async connect(){ throw new Error('test refusal'); }}};
  const app = await new CSharpInterpreter({providers}).createAsync(`
    using System.Net.Sockets;
    using System.Threading.Tasks;
    class App {
      int state;
      void Open() {
        using var client = new TcpClient();
        try { client.Connect("sample",12); }
        catch (SocketException) { state++; }
        finally { state += 2; }
      }
      public async Task<int> Run() { await Task.Yield(); Open(); return state; }
    }`);
  t.after(()=>app.dispose());
  assert.equal(await app.invoke('Run'),3);
});
