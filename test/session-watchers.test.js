import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

const source = `
  using System;
  using System.IO;
  class Observer {
    static FileSystemWatcher shared;
    FileSystemWatcher watcher = new FileSystemWatcher("/work", "*.txt");
    public void Start() {
      watcher.Created += (s,e) => Report(Name, e.Name);
      watcher.EnableRaisingEvents = true;
    }
    public void Publish() => shared = watcher;
    public void Subscribe() {
      shared.Created += (s,e) => Report(Name, e.Name);
      shared.EnableRaisingEvents = true;
    }
    public bool Active() => shared.EnableRaisingEvents;
    public bool Restart() {
      try { shared.EnableRaisingEvents = true; return true; }
      catch (ObjectDisposedException) { return false; }
    }
    public void Write(string name) => File.WriteAllText("/work/" + name, "text");
  }`;

async function setup(t) {
  const events = [];
  const session = await new CSharpInterpreter({
    virtualFiles:[['/work/']],virtualWritable:true
  }).createSessionAsync(source);
  t.after(()=>session.dispose());
  function create(Name,Report=(who,file)=>events.push([who,file])) {
    return session.createWithBindings({globals:{Name,Report}},'Observer');
  }
  return {create,events};
}

test('disposing an entry removes only its watchers from the shared virtual tree',async t=>{
  const {create,events} = await setup(t);
  const a = create('A'), b = create('B'), writer = create('writer');
  a.invoke('Start');
  b.invoke('Start');
  writer.invoke('Write','one.txt');
  a.dispose();
  a.dispose();
  writer.invoke('Write','two.txt');
  b.dispose();
  writer.invoke('Write','three.txt');
  assert.deepEqual(events,[['A','one.txt'],['B','one.txt'],['B','two.txt']]);
});

test('watcher ownership follows construction even when a sibling enables it',async t=>{
  const {create,events} = await setup(t);
  const owner = create('owner'), subscriber = create('subscriber');
  owner.invoke('Publish');
  subscriber.invoke('Subscribe');
  subscriber.invoke('Write','one.txt');
  assert.equal(subscriber.invoke('Active'),true);
  owner.dispose();
  assert.equal(subscriber.invoke('Active'),false);
  assert.equal(subscriber.invoke('Restart'),false);
  subscriber.invoke('Write','two.txt');
  assert.deepEqual(events,[['subscriber','one.txt']]);
});

test('a disabled watcher cannot be started after its owning entry is gone',async t=>{
  const {create} = await setup(t);
  const owner = create('owner'), peer = create('peer');
  owner.invoke('Publish');
  owner.dispose();
  assert.equal(peer.invoke('Restart'),false);
});

test('disposing a subscriber detaches its handlers without stopping another entry’s watcher',async t=>{
  const {create,events} = await setup(t);
  const owner = create('owner'), subscriber = create('subscriber');
  owner.invoke('Start');
  owner.invoke('Publish');
  subscriber.invoke('Subscribe');
  subscriber.dispose();
  owner.invoke('Write','after.txt');
  assert.equal(owner.invoke('Active'),true);
  assert.deepEqual(events,[['owner','after.txt']]);
});

test('disposal during event delivery skips a pending sibling watcher',async t=>{
  const {create,events} = await setup(t);
  const pending = create('pending');
  const first = create('first',()=>pending.dispose());
  const writer = create('writer');
  first.invoke('Start');
  pending.invoke('Start');
  writer.invoke('Write','notice.txt');
  assert.deepEqual(events,[]);
});
