import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

const source = `
  using System;
  using System.Linq.Expressions;
  using System.Threading.Tasks;
  class Target {
    public string Who() => Owner;
    public async Task<string> Across() {
      string before = Owner;
      await Wait();
      return before + "/" + Owner;
    }
  }
  class Entry {
    public Target Make() => new Target();
    public string Read(Target obj) => obj.Who();
    public string Bound(Target obj) {
      var call = Expression.Call(Expression.Constant(obj), typeof(Target).GetMethod("Who"));
      return Expression.Lambda<Func<string>>(call).Compile()();
    }
  }`;
const allow = (method,type)=>type==='Target' && ['Who','Across'].includes(method.name);

test('compiled expression calls use the receiver globals even for a plain session entry',async t=>{
  const session = await new CSharpInterpreter({globals:{Owner:'session'}}).createSessionAsync(source);
  t.after(()=>session.dispose());
  const plain = session.create('Entry');
  const first = session.createWithGlobals({Owner:'first'},'Entry');
  const second = session.createWithGlobals({Owner:'second'},'Entry');
  for (const [creator,owner] of [[plain,'session'],[first,'first'],[second,'second']]) {
    const target = creator.invoke('Make');
    assert.equal(second.invoke('Read',target),owner);
    assert.equal(second.invokeOnWhere(target,'Who',allow),owner);
    assert.equal(second.invoke('Bound',target),owner);
  }
});

test('cross-entry invokeOnWhere restores live receiver globals after suspension',async t=>{
  let release;
  const gate = new Promise(resolve=>{ release=resolve; });
  const session = await new CSharpInterpreter().createSessionAsync(source);
  t.after(()=>session.dispose());
  const globals = {Owner:'first',Wait:()=>gate};
  const first = session.createWithGlobals(globals,'Entry');
  const second = session.createWithGlobals({Owner:'second',Wait:()=>Promise.resolve()},'Entry');
  const a = first.invoke('Make'), b = second.invoke('Make');
  const pending = second.invokeOnWhere(a,'Across',allow);
  assert.equal(await first.invokeOnWhere(b,'Across',allow),'second/second');
  globals.Owner='updated';
  release();
  assert.equal(await pending,'first/updated');
  assert.equal(first.invokeOnWhere(b,'Who',allow),'second');
});

test('invokeOnWhere rejects foreign receivers and disposed sessions before checking policy',t=>{
  const engine = new CSharpInterpreter();
  const session = engine.createSession(source);
  const other = engine.createSession(source);
  t.after(()=>{ session.dispose(); other.dispose(); });
  const owner = session.createWithGlobals({Owner:'first'},'Entry');
  const handle = session.createWithGlobals({Owner:'second'},'Entry');
  const foreign = other.createWithGlobals({Owner:'other'},'Entry');
  const target = owner.invoke('Make');
  const unexpected = ()=>assert.fail('Unusable receiver reached policy');
  assert.equal(handle.invokeOnWhere(target,'Who',allow),'first');
  assert.throws(()=>foreign.invokeOnWhere(target,'Who',unexpected),/constructed script instance/);
  session.dispose();
  assert.throws(()=>handle.invokeOnWhere(target,'Who',unexpected),/disposed/i);
  assert.throws(()=>foreign.invokeOnWhere(target,'Who',unexpected),/constructed script instance/);
  assert.equal(foreign.invokeOnWhere(foreign.invoke('Make'),'Who',allow),'other');
});

test('disposing the receiver owner cancels a suspended cross-entry method',async t=>{
  let release;
  const gate = new Promise(resolve=>{ release=resolve; });
  const session = await new CSharpInterpreter().createSessionAsync(source);
  t.after(()=>session.dispose());
  const owner = session.createWithGlobals({Owner:'first',Wait:()=>gate},'Entry');
  const handle = session.createWithGlobals({Owner:'second'},'Entry');
  const pending = handle.invokeOnWhere(owner.invoke('Make'),'Across',allow);
  owner.dispose();
  release();
  await assert.rejects(pending,/disposed/i);
  assert.equal(handle.invokeOnWhere(handle.invoke('Make'),'Who',allow),'second');
});

test('disposing a receiver owner blocks calls through another live entry',t=>{
  const session = new CSharpInterpreter().createSession(source);
  t.after(()=>session.dispose());
  const owner = session.createWithGlobals({Owner:'first'},'Entry');
  const handle = session.createWithGlobals({Owner:'second'},'Entry');
  const target = owner.invoke('Make');
  assert.equal(handle.invokeOnWhere(target,'Who',allow),'first');
  owner.dispose();
  assert.throws(()=>handle.invokeOnWhere(target,'Who',()=>assert.fail('Unexpected receiver policy call')),/disposed/i);
  assert.equal(handle.invokeOnWhere(handle.invoke('Make'),'Who',allow),'second');
});

test('disposing a calling handle blocks invokeOnWhere even while its receiver remains live',t=>{
  const session = new CSharpInterpreter().createSession(source);
  t.after(()=>session.dispose());
  const owner = session.createWithGlobals({Owner:'first'},'Entry');
  const handle = session.createWithGlobals({Owner:'second'},'Entry');
  const target = owner.invoke('Make');
  const call = handle.invokeOnWhere;
  assert.equal(call(target,'Who',allow),'first');
  handle.dispose();
  assert.throws(()=>call(target,'Who',()=>assert.fail('Unexpected handle policy call')),/disposed/i);
  assert.equal(owner.invokeOnWhere(target,'Who',allow),'first');
});

for (const disposed of ['owner','handle']) {
  test('invokeOnWhere rechecks the '+disposed+' after a reentrant approval callback',t=>{
    const session = new CSharpInterpreter().createSession(source);
    t.after(()=>session.dispose());
    let reads = 0, checks = 0;
    // Sharing the same host object must not tie the two lifetimes together.
    const globals = {get Owner() { reads++; return 'shared'; }};
    const owner = session.createWithGlobals(globals,'Entry');
    const handle = session.createWithGlobals(globals,'Entry');
    const target = owner.invoke('Make');
    const victim = disposed==='owner' ? owner : handle;
    const live = disposed==='owner' ? handle : owner;
    assert.throws(()=>handle.invokeOnWhere(target,'Who',()=>{
      checks++;
      victim.dispose();
      return true;
    }),/disposed/i);
    assert.equal(checks,1);
    assert.equal(reads,0);
    assert.equal(live.invokeOnWhere(live.invoke('Make'),'Who',allow),'shared');
    assert.equal(reads,1);
  });
}
