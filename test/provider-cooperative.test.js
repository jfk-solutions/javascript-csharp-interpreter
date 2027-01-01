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

test('live reads through delegate fields, method groups and nested functions suspend in source order',async t=>{
  const gate = deferred();
  const paths = [];
  const providers = {filesystem:filesystem(async path=>{
    paths.push(path);
    return paths.length===1 ? gate.promise : encode('read'+paths.length);
  })};
  const app = await new CSharpInterpreter({providers}).createAsync(`
    using System;
    using System.IO;
    delegate string ReadNow();
    class App {
      Func<string,string> file = File.ReadAllText;
      int completed;
      public int Completed() => completed;
      string Use(ReadNow action) => action() + "!";
      public string Run() {
        string Local() => file.Invoke("/foo");
        ReadNow first = Local;
        var copy = first;
        string prefix = Use(copy);
        completed++;
        var read = () => File.ReadAllText("/foo");
        Func<Func<string>,string> apply = fn => fn() + "?";
        return prefix + apply(read) + read?.Invoke();
      }
    }`,'App');
  t.after(()=>app.dispose());
  const pending = app.invoke('Run');
  assert.ok(pending instanceof Promise);
  assert.equal(app.invoke('Completed'),0);
  assert.deepEqual(paths,['/foo']);
  gate.resolve(encode('start'));
  assert.equal(await pending,'start!read2?read3');
  assert.equal(app.invoke('Completed'),1);
  assert.deepEqual(paths,['/foo','/foo','/foo']);
});

test('live delegates keep synchronous branches synchronous and async lambda results awaitable',async t=>{
  let calls = 0;
  const providers = {filesystem:filesystem(async()=>encode('live'+ ++calls))};
  const app = await new CSharpInterpreter({providers}).createAsync(`
    using System;
    using System.IO;
    using System.Threading.Tasks;
    class App {
      int Twice(Func<int> f) => f() + f();
      public int Locked() {
        Func<int> get = () => 3;
        lock (this) { return get() + Twice(get); }
      }
      public string Run(bool live) {
        Func<string> read = () => live ? File.ReadAllText("/foo") : "cached";
        return read() + "!";
      }
      public async Task<string> RunAsync() {
        Func<Task<string>> fetch = async () => {
          await Task.Yield();
          return File.ReadAllText("/foo");
        };
        var pending = fetch();
        return (await pending) + "!";
      }
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Locked'),9);
  assert.equal(app.invoke('Run',false),'cached!');
  assert.equal(calls,0);
  assert.equal(await app.invoke('Run',true),'live1!');
  assert.equal(await app.invoke('RunAsync'),'live2!');
  assert.equal(app.invoke('Run',false),'cached!');
});

test('a live delegate resumed repeatedly still consumes the original step budget',async t=>{
  let calls = 0;
  const providers = {filesystem:filesystem(async()=>{
    assert.ok(++calls<100);
    return encode('next');
  })};
  const app = await new CSharpInterpreter({providers,maxSteps:180}).createAsync(`
    using System;
    using System.IO;
    class App {
      public void Run() {
        Func<string> fetch = () => File.ReadAllText("/foo");
        while (fetch()=="next") {}
      }
    }`);
  t.after(()=>app.dispose());
  await assert.rejects(app.invoke('Run'),/Step limit/);
  assert.ok(calls>1);
});

test('live reads cancel per entry while siblings keep the shared mount',async t=>{
  const reads = [];
  const providers = {filesystem:filesystem((path,signal)=>{
    const gate = deferred();
    reads.push({signal,resolve:gate.resolve});
    return gate.promise;
  })};
  const session = await new CSharpInterpreter({providers}).createSessionAsync(`
    using System.IO;
    class App {
      static int completed;
      public string Read() { var s = File.ReadAllText("/foo"); completed++; return s; }
      public int First() => File.ReadAllBytes("/foo")[0];
      public string Line() => File.ReadAllLines("/foo")[1];
      public int Completed() => completed;
    }`);
  t.after(()=>session.dispose());
  const a = session.create('App'), b = session.create('App');
  const first = a.invoke('Read'), second = b.invoke('First'), third = a.invoke('Line');
  assert.equal(reads.length,3);
  assert.equal(reads[0].signal,a.signal);
  assert.equal(reads[1].signal,b.signal);
  assert.equal(reads[2].signal,a.signal);
  a.dispose();
  await Promise.all([assert.rejects(first,/disposed/i),assert.rejects(third,/disposed/i)]);
  assert.equal(reads[0].signal.aborted,true);
  assert.equal(reads[1].signal.aborted,false);
  reads[0].resolve(encode('late'));
  reads[2].resolve(encode('too\nlate'));
  reads[1].resolve(encode('A'));
  assert.equal(await second,65);
  assert.equal(b.invoke('Completed'),0);
  const line = b.invoke('Line');
  reads[3].resolve(encode('first\nsecond'));
  assert.equal(await line,'second');
  const last = b.invoke('Read');
  session.dispose();
  await assert.rejects(last,/disposed/i);
  assert.equal(reads[4].signal.aborted,true);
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

test('console reads resume through named helpers and captured delegates without promoting unrelated calls',async t=>{
  const gate = deferred(), started = deferred(), lines = ['second','third'];
  let count = 0;
  const providers = {console:{readLine(signal) {
    if (++count===1) { started.resolve(signal); return gate.promise; }
    return lines.shift();
  }}};
  const globals = {Other:{ReadLine:()=>Promise.resolve('independent')}};
  const app = await new CSharpInterpreter({providers,globals}).createAsync(`
    using System;
    class App {
      int sequence;
      public int Next() => ++sequence;
      string Fetch() => Console.ReadLine();
      public string Run(bool live) {
        Other.ReadLine();
        if (!live) return "skipped";
        Func<string> next = Console.In.ReadLine;
        return $"{Next()}/{Fetch()}/{Next()}/{next.Invoke()}";
      }
      public string Immediate() => Console.ReadLine() + "!";
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run',false),'skipped');
  assert.equal(count,0);
  const pending = app.invoke('Run',true);
  assert.ok(pending instanceof Promise);
  assert.equal((await started.promise).aborted,false);
  assert.equal(app.invoke('Next'),2);
  gate.resolve('first');
  assert.equal(await pending,'1/first/3/second');
  assert.equal(app.invoke('Immediate'),'third!');
  assert.equal(count,3);
});

test('Console and a captured Console.In share the same asynchronous input cursor',async t=>{
  const chunks = ['A','B','cd\n','E','F',null];
  const providers = {console:{async read(){return chunks.shift();}}};
  const app = await new CSharpInterpreter({providers}).createAsync(`
    using System;
    using System.Threading.Tasks;
    class App {
      public async Task<string> Run() {
        var reader = Console.In;
        int first = reader.Peek();
        int a = Console.In.Read();
        await Task.Yield();
        int b = Console.Read();
        string line = reader.ReadLine();
        return $"{first}/{a}/{b}/{line}/{Console.In.ReadToEnd()}";
      }
    }`);
  t.after(()=>app.dispose());
  assert.equal(await app.invoke('Run'),'65/65/66/cd/EF');
  assert.equal(chunks.length,0);
});

test('three-argument Console.In reads suspend in helpers and resume with the original buffer',async t=>{
  const gate = deferred(), chunks = [gate.promise,'b','c'];
  const providers = {console:{async read(){return chunks.shift();}}};
  const app = await new CSharpInterpreter({providers}).createAsync(`
    using System;
    class App {
      int next = 1;
      public int Offset() => next;
      int Fill(char[] buffer) => Console.In.ReadBlock(buffer, 2, 2);
      public string Run() {
        char[] data = ['-', '-', '-', '-', '-'];
        int first = Console.In.Read(data, next++, 3);
        int rest = Fill(data);
        return $"{first}/{rest}/{next}/{new string(data)}";
      }
    }`);
  t.after(()=>app.dispose());
  const pending = app.invoke('Run');
  assert.ok(pending instanceof Promise);
  assert.equal(app.invoke('Offset'),2);
  gate.resolve('a');
  assert.equal(await pending,'1/2/2/-abc-');
  assert.equal(chunks.length,0);
});

for (const [name,type,expected] of [
  ['Read','Func<char[], int, int, int>','1/-a---'],
  ['ReadBlock','FillBuffer','3/-abc-']
]) test('Console.In.'+name+' as a method group suspends through a delegate parameter',async t=>{
  const chunks = ['a','bc',null];
  const providers = {console:{async read(){return chunks.shift();}}};
  const app = await new CSharpInterpreter({providers}).createAsync(`
    using System;
    delegate int FillBuffer(char[] buffer, int index, int count);
    class App {
      string Use(${type} fill) {
        char[] data = ['-', '-', '-', '-', '-'];
        int count = fill.Invoke(data, 1, 3);
        return $"{count}/{new string(data)}";
      }
      public string Run() => Use(Console.In.${name});
    }`,'App');
  t.after(()=>app.dispose());
  const pending = app.invoke('Run');
  assert.ok(pending instanceof Promise);
  assert.equal(await pending,expected);
});

test('Console.ReadKey suspends through a delegate and a local function',async t=>{
  const events = [];
  const providers = {console:{write(){},async readKey(intercept) {
    events.push(intercept);
    return {key:'A',keyChar:intercept ? 'A' : 'a'};
  }}};
  const app = await new CSharpInterpreter({providers}).createAsync(`
    using System;
    class App {
      public string Run() {
        Func<bool,ConsoleKeyInfo> key = Console.ReadKey;
        char Next() => key(true).KeyChar;
        return $"{Console.ReadKey().KeyChar}/{Next()}";
      }
    }`);
  t.after(()=>app.dispose());
  assert.equal(await app.invoke('Run'),'a/A');
  assert.deepEqual(events,[false,true]);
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
