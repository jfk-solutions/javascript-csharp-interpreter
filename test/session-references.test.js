import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter,createReference,isReference } from '../src/index.js';

function expired(cell) {
  const {get,set}=cell;
  assert.throws(()=>get(),/disposed/i);
  assert.throws(()=>set(99),/disposed/i);
}

test('retained script references expire with their own entry even for fields shared by the session',t=>{
  const session=new CSharpInterpreter().createSession(`
    class Counter {
      static int shared;
      public void Export() => Keep(ref shared, out object result, out _);
      public int Read() => shared;
    }`);
  t.after(()=>session.dispose());
  function make() {
    let cells;
    const entry=session.createWithBindings({globals:{
      Keep(...args) {
        cells=args;
        cells[1].set('ok');
        cells[2].set(1);
      }
    }},'Counter');
    entry.invoke('Export');
    return {entry,cells};
  }
  const a=make(), b=make();
  assert.equal(a.cells.every(isReference),true);
  a.cells[0].set(5);
  assert.equal(b.cells[0].get(),5);
  assert.equal(a.cells[1].get(),'ok');
  a.entry.dispose();
  a.cells.forEach(expired);
  b.cells[0].set(8);
  assert.equal(b.entry.invoke('Read'),8);
  session.dispose();
  b.cells.forEach(expired);
});

test('expiring a checked ref alias does not revoke the original host cell',t=>{
  const session=new CSharpInterpreter({hostTypes:new WeakMap()}).createSession(`
    class Entry { public void Forward(ref int value) { value++; Keep(ref value); } }`);
  t.after(()=>session.dispose());
  const original=createReference('int',10);
  for (const filtered of [false,true]) {
    let alias;
    const entry=session.createWithGlobals({Keep(cell){ alias=cell; }});
    if (filtered) entry.invokeWhere('Forward',()=>true,original);
    else entry.invoke('Forward',original);
    assert.notEqual(alias,original);
    assert.equal(alias.get(),original.get());
    alias.set(alias.get()+1);
    entry.dispose();
    expired(alias);
  }
  session.dispose();
  assert.equal(original.get(),14);
  original.set(42);
  assert.equal(original.get(),42);
});

test('a failed constructor revokes aliases retained by its host during initialization',t=>{
  let retained;
  const session=new CSharpInterpreter().createSession(`
    using System;
    class Entry {
      int value;
      public Entry() { Keep(ref value); throw new InvalidOperationException("setup failed"); }
    }`);
  t.after(()=>session.dispose());
  assert.throws(()=>session.createWithBindings({globals:{Keep(cell){retained=cell;}}}),/setup failed/);
  expired(retained);
});

test('an await inside the argument list keeps the original entry lifetime for live references',async t=>{
  const session=await new CSharpInterpreter().createSessionAsync(`
    using System.Threading.Tasks;
    class Entry {
      int value;
      public async Task Export() { Keep(ref value, await Task.FromResult(7)); }
    }`);
  t.after(()=>session.dispose());
  let retained;
  const entry=session.createWithBindings({globals:{Keep(cell,n){retained=cell; cell.set(n);}}});
  await entry.invoke('Export');
  assert.equal(retained.get(),7);
  entry.dispose();
  expired(retained);
});
