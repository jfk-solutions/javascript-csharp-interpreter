import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('extracted host methods retain receiver and lifetime even across shared static fields',t=>{
  const writes = [];
  const source = `
    using System;
    class Example {
      static Func<int> saved;
      public Func<int> Direct() => Next;
      public Func<int> Nested() => Api.Next;
      public Action<string> Writer() => Console.Write;
      public void Save() { saved = Api.Next; }
      public int Invoke() => saved();
    }`;
  const globals = {Api:{count:0,Next(){return ++this.count;}},Next:()=>42};
  const engine = new CSharpInterpreter({globals,write:text=>writes.push(text)});
  const session = engine.createSession(source);
  t.after(()=>session.dispose());
  const first=session.create('Example'), second=session.create('Example');
  const direct=first.invoke('Direct'), nested=first.invoke('Nested'), writer=first.invoke('Writer');
  assert.equal(first.invoke('Nested'),nested);
  assert.equal(direct(),42);
  assert.equal(nested(),1);
  writer('ok');
  first.invoke('Save');
  assert.equal(second.invoke('Invoke'),2);
  first.dispose();
  for (const invoke of [direct,nested,()=>writer('late'),()=>second.invoke('Invoke')])
    assert.throws(invoke,/disposed/i);
  assert.deepEqual(writes,['ok']);
  const live=second.invoke('Nested');
  assert.equal(live(),3);
  session.dispose();
  assert.throws(live,/disposed/i);
  const standalone=engine.create(source,'Example');
  const escaped=standalone.invoke('Direct');
  standalone.dispose();
  assert.throws(escaped,/disposed/i);
});

const source = `
  using System;
  class Entry {
    static int sequence;
    string label;
    public Entry(string prefix, int number) {
      label = new Token(prefix,number).Text + new Suffix().Text;
    }
    public int Next() => ++sequence;
    public string Describe() => label + "/" + Owner;
    public string Build() => new Token(Owner,Next()).Text;
    public Func<string> Callback() => Build;
    public Func<string> Closure() => () => Build();
  }
  class Broken {
    public Broken() {
      new Listener(Read);
      throw new InvalidOperationException("constructor failed");
    }
    public string Read() => Owner;
  }`;

const token = label=>(prefix,number)=>({Text:label+'['+prefix+number+']'});
function setup(t) {
  const session = new CSharpInterpreter({
    globals:{Owner:'default'},
    classes:{Token:token('session'),Suffix:()=>({Text:'!'})}
  }).createSession(source);
  t.after(()=>session.dispose());
  return session;
}

test('entry factories override only their own names during construction and later calls',t=>{
  const session = setup(t);
  const globals = {Owner:'A'};
  const left = session.createWithBindings({globals,classes:{Token:token('left')}},'Entry','a',1);
  const right = session.createWithBindings({classes:{Token:token('right')}},'Entry','b',2);
  const plain = session.createWithBindings({},'Entry','c',3);
  const legacy = session.createWithGlobals({Owner:'D'},'Entry','d',4);
  assert.equal(left.invoke('Describe'),'left[a1]!/A');
  assert.equal(right.invoke('Describe'),'right[b2]!/default');
  assert.equal(plain.invoke('Describe'),'session[c3]!/default');
  assert.equal(legacy.invoke('Describe'),'session[d4]!/D');
  globals.Owner = 'updated';
  assert.equal(left.invokeWhere('Build',()=>true),'left[updated1]');
  assert.equal(right.invoke('Build'),'right[default2]');
  assert.equal(plain.invoke('Build'),'session[default3]');
  assert.equal(legacy.invoke('Build'),'session[D4]');
});

test('callbacks restore live entry globals and factories while sharing session statics',t=>{
  const session = setup(t);
  const globals = {Owner:'first'};
  const a = session.createWithBindings({globals,classes:{Token:token('one')}},'Entry','a',1);
  const b = session.createWithBindings({
    globals:{Owner:'second'},classes:{Token:token('two')}
  },'Entry','b',2);
  const method = a.invoke('Callback'), closure = a.invoke('Closure');
  const other = b.invoke('Callback');
  assert.equal(method(),'one[first1]');
  assert.equal(other(),'two[second2]');
  globals.Owner = 'changed';
  assert.equal(closure(),'one[changed3]');
  a.dispose();
  for (const fn of [method,closure]) assert.throws(fn,/disposed/i);
  assert.equal(other(),'two[second4]');
  const replacement = session.create('Entry','c',3);
  assert.equal(replacement.invoke('Build'),'session[default5]');
  session.dispose();
  assert.throws(other,/disposed/i);
});

test('every entry has an independent lifetime even when two entries reuse the same globals',t=>{
  const session = setup(t);
  const events = [], shared = {Owner:'shared'};
  const bindings = {globals:shared,onDispose:()=>events.push('cleanup')};
  const entries = [
    session.create('Entry','plain',1),
    session.createWithGlobals(shared,'Entry','global',2),
    session.createWithGlobals(shared,'Entry','global',3),
    session.createWithBindings(bindings,'Entry','bound',4),
    session.createWithBindings(bindings,'Entry','bound',5)
  ];
  assert.equal(new Set(entries.map(entry=>entry.signal)).size,entries.length);
  const aborted = [];
  for (const [i,entry] of entries.entries()) {
    assert.ok(entry.signal instanceof AbortSignal);
    assert.equal(entry.signal.aborted,false);
    entry.signal.addEventListener('abort',()=>aborted.push(i));
  }
  for (const i of [0,1,3]) {
    const entry = entries[i];
    entry.dispose();
    entry.dispose();
    assert.equal(entry.signal.aborted,true);
    assert.throws(()=>entry.invoke('Next'),/disposed/i);
    assert.throws(()=>entry.invokeWhere('Next',()=>true),/disposed/i);
  }
  assert.deepEqual(aborted,[0,1,3]);
  assert.deepEqual(events,['cleanup']);
  assert.equal(entries[2].invoke('Next'),1);
  assert.equal(entries[4].invoke('Next'),2);
  session.dispose();
  session.dispose();
  for (const entry of entries) {
    assert.equal(entry.signal.aborted,true);
    entry.dispose();
  }
  assert.deepEqual(aborted.sort(),[0,1,2,3,4]);
  assert.deepEqual(events,['cleanup','cleanup']);
});

test('constructor failure cleans up its entry once and invalidates callbacks handed to a factory',t=>{
  const session = setup(t);
  const existing = session.create('Entry','ok',1);
  let retained;
  const events = [];
  const bindings = {
    globals:{Owner:'failed'},
    classes:{Listener(callback){ retained = callback; events.push('registered'); return {}; }},
    onDispose(){ events.push('released'); }
  };
  assert.throws(()=>session.createWithBindings(bindings,'Broken'),/constructor failed/);
  assert.deepEqual(events,['registered','released']);
  assert.equal(typeof retained,'function');
  assert.throws(retained,/disposed/i);
  assert.equal(existing.signal.aborted,false);
  assert.equal(existing.invoke('Build'),'session[default1]');
  session.dispose();
  assert.deepEqual(events,['registered','released']);
});
