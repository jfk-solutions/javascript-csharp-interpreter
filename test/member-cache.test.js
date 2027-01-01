import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('reentrant calls across standalone instances keep their static and instance storage separate',t=>{
  let other;
  const engine = new CSharpInterpreter({globals:{Nested:()=>other.invoke('Next',false)}});
  const source = `
    class Counter {
      static int total;
      int value;
      public int Next(bool nested) {
        int delta = nested ? Nested() : 1;
        value += delta;
        return value + ++total;
      }
    }
  `;
  const outer = engine.create(source);
  other = engine.create(source);
  t.after(()=>{ outer.dispose(); other.dispose(); });
  // The inner counter returns 2, 4, 6, ... while the outer sums those values.
  for (let i=1;i<=128;i++) assert.equal(outer.invoke('Next',true),i*(i+1)+i);
  outer.dispose();
  assert.equal(other.invoke('Next',false),258);
});

test('one dynamic call site follows changing script receivers and overload argument types',t=>{
  const app = new CSharpInterpreter().create(`
    class Counter {
      public int Value;
      public string Take(int x) => "number/" + (Value += x);
      public string Take(string x) => x + "/" + Value;
    }
    class Alternate {
      public int Value { get; set; }
      public string Take(int x) => "other/" + (Value -= x);
      public string Take(string x) => Value + "/" + x;
    }
    class App {
      Counter first = new Counter();
      Counter second = new Counter();
      Alternate third = new Alternate();
      dynamic Pick(int i) {
        if (i==0) return first;
        if (i==1) return second;
        return third;
      }
      public string Run(int i, dynamic arg) => Pick(i).Take(arg);
      public int Read(int i) => Pick(i).Value;
    }
  `,'App');
  t.after(()=>app.dispose());
  for (let n=1;n<=64;n++) {
    assert.equal(app.invoke('Run',0,1),'number/'+n);
    assert.equal(app.invoke('Run',1,2),'number/'+(2*n));
    assert.equal(app.invoke('Run',2,3),'other/'+(-3*n));
    assert.equal(app.invoke('Run',0,'v'),'v/'+n);
    assert.equal(app.invoke('Run',2,'v'),(-3*n)+'/v');
    assert.equal(app.invoke('Read',1),2*n);
    assert.equal(app.invoke('Read',2),-3*n);
  }
});

test('compound assignment captures the current receiver once and resolves the next receiver afresh',t=>{
  const left = {Value:1}, right = {Value:10};
  let active = left, gets = 0;
  const globals = {
    get Current() { gets++; return active; },
    Swap() { active = active===left ? right : left; return 2; }
  };
  const app = new CSharpInterpreter({globals}).create(`
    class App { public int Run() => Current.Value += Swap(); }
  `);
  t.after(()=>app.dispose());
  for (let i=1;i<=64;i++) {
    assert.equal(app.invoke('Run'),1+2*i);
    assert.equal(app.invoke('Run'),10+2*i);
    assert.equal(gets,2*i);
    assert.equal(left.Value,1+2*i);
    assert.equal(right.Value,10+2*i);
  }
});

test('warmed host references respect replaced accessors, methods and removal of own properties',t=>{
  const host = Object.create({Value:999});
  host.n = 1;
  host.Read = function(){return this.n;};
  Object.defineProperty(host,'Value',{configurable:true,get(){return this.n;}});
  const app = new CSharpInterpreter({globals:{Host:host}}).create(`
    class App {
      public int Read() => Host.Value;
      public int Call() => Host.Read();
      public void Write(int n) { Host.Value = n; }
    }
  `);
  t.after(()=>app.dispose());
  for (let i=1;i<=128;i++) {
    host.n = i;
    assert.equal(app.invoke('Read'),i);
    assert.equal(app.invoke('Call'),i);
  }
  Object.defineProperty(host,'Value',{
    configurable:true,get(){ return this.n*2; },set(n){ this.n = n+1; }
  });
  host.Read = function(){return -this.n;};
  app.invoke('Write',4);
  assert.equal(app.invoke('Read'),10);
  assert.equal(app.invoke('Call'),-5);
  delete host.Value;
  assert.throws(()=>app.invoke('Read'),/Unavailable member/);
  host.Value = 42;
  assert.equal(app.invoke('Read'),42);
});

test('entry callbacks retain their receiver and live globals while each local shadows its field',t=>{
  const engine = new CSharpInterpreter({globals:{Owner:'default',Value:999}});
  const session = engine.createSession(`
    using System;
    class Entry {
      int Value;
      public Entry(int start) { Value = start; }
      public string Next(int Value) {
        this.Value += Value;
        return Owner + "/" + this.Value + "/" + Value;
      }
      public Func<int,string> Method() => Next;
      public Func<int,string> Closure(int Value) => step => Next(Value += step);
    }
  `);
  t.after(()=>session.dispose());
  const globals = {Owner:'A'};
  const a = session.createWithGlobals(globals,'Entry',10);
  const b = session.createWithGlobals({Owner:'B'},'Entry',20);
  const plain = session.create('Entry',30);
  const nextA = a.invoke('Method'), nextB = b.invoke('Method');
  const first = a.invoke('Closure',1), second = a.invoke('Closure',10);
  for (let i=1;i<=128;i++) {
    assert.equal(nextA(1),'A/'+(10+i)+'/1');
    assert.equal(nextB(2),'B/'+(20+2*i)+'/2');
    assert.equal(plain.invoke('Next',3),'default/'+(30+3*i)+'/3');
  }
  globals.Owner = 'updated';
  assert.equal(first(2),'updated/141/3');
  assert.equal(second(1),'updated/152/11');
  assert.equal(first(1),'updated/156/4');
  assert.equal(nextB(1),'B/277/1');
  session.dispose();
  for (const fn of [first,second,nextA,nextB]) assert.throws(()=>fn(0),/disposed/i);
});
