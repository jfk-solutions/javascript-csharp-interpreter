import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';
import {BrowserConsoleProvider,MemoryFileSystemProvider,FetchProvider} from '@jfk-solutions/javascript-csharp-interpreter/providers';
import {NodeFileSystemProvider,NodeTcpProvider} from '@jfk-solutions/javascript-csharp-interpreter/providers/node';

const source = `using System.IO;
class FileTest {
  public string Read() { try { return File.ReadAllText("/log"); } catch (IOException) { return "failed"; } }
  public void Save(string value) => File.WriteAllText("/log",value);
}`;
function engine(filesystem) { return new CSharpInterpreter({providers:{filesystem}}); }

test('a session shares edits between entries and publishes only on host flush',async()=>{
  const storage = new MemoryFileSystemProvider([['/log','start']]);
  const interpreter = engine(storage);
  const a = await interpreter.createSessionAsync(source);
  const b = await interpreter.createAsync(source,'FileTest');
  const writer = a.create('FileTest'), reader = a.create('FileTest');
  writer.invoke('Save','latest');
  assert.equal(reader.invoke('Read'),'latest');
  assert.equal(b.invoke('Read'),'start');
  assert.equal(await a.flush(),1);
  assert.equal(await a.flush(),0);
  assert.equal(b.invoke('Read'),'start');
  b.invoke('Save','discard');
  b.dispose();
  await assert.rejects(b.flush(),/disposed/);
  const c = await interpreter.createAsync(source,'FileTest');
  assert.equal(c.invoke('Read'),'latest');
  c.dispose();
  a.dispose();
});

test('failed commits retry detached data and writes during flush stay pending',async()=>{
  const pending = Promise.withResolvers();
  let calls = 0;
  const script = await engine({
    load:()=>[['/log','start']],
    async commit([change]) {
      const expected = ++calls===3 ? 'second' : 'first';
      assert.equal(new TextDecoder().decode(change.data),expected);
      change.data.fill(0);
      if (calls===1) throw Error('rejected');
      await pending.promise;
    }
  }).createAsync(source,'FileTest');
  script.invoke('Save','first');
  await assert.rejects(script.flush(),/rejected/);
  const first = script.flush();
  await assert.rejects(script.flush(),/in progress/);
  script.invoke('Save','second');
  pending.resolve();
  assert.equal(await first,1);
  assert.equal(await script.flush(),1);
  assert.equal(await script.flush(),0);
  assert.equal(script.invoke('Read'),'second');
  script.dispose();
});

test('live reads convert provider errors, never flush a refresh or overwrite staged writes',async()=>{
  let reads = 0;
  const script = await engine({
    load:()=>[['/log','start']],
    readFile:async()=>{ if (!reads++) throw Error('private'); return new TextEncoder().encode('fresh'); },
    commit:()=>{}
  }).createAsync(source,'FileTest');
  assert.equal(await script.invoke('Read'),'failed');
  assert.equal(await script.invoke('Read'),'fresh');
  assert.equal(await script.flush(),0);
  script.invoke('Save','edit');
  assert.equal(await script.invoke('Read'),'edit');
  assert.equal(await script.flush(),1);
  assert.equal(reads,2);
  script.dispose();
});

test('provider entry points, bound methods, conflicts and lazy filesystem loading',async()=>{
  for (const klass of [FetchProvider,NodeFileSystemProvider,NodeTcpProvider]) assert.equal(typeof klass,'function');
  const messages = [];
  const filesystem = {load(){throw Error('unused');}};
  const console = new BrowserConsoleProvider({log:t=>messages.push(t),error:t=>messages.push(t)});
  const script = await new CSharpInterpreter({providers:{console,filesystem}}).createAsync(
    'using System; class Log { public void Run()=>Console.WriteLine("OK"); }','Log');
  script.invoke('Run');
  assert.equal(messages.join('').trim(),'OK');
  assert.equal(await script.flush(),0);
  script.dispose();
  assert.throws(()=>new CSharpInterpreter({providers:{filesystem},virtualFiles:[]}),/filesystem/);
  assert.throws(()=>engine(filesystem).create(source,'FileTest'),/createAsync/);
  assert.throws(()=>new CSharpInterpreter({providers:{http:{request(){}}},httpTransport(){}}),/provider/);
  await assert.rejects(engine({load:()=>[['/../log','bad']]}).createAsync(source,'FileTest'),/path/);
});
