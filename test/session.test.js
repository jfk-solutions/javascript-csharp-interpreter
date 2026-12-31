import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('module startup runs once before entry statics and uses session globals',async t=>{
  const files = [
    {path:'Entry.cs',source:`class App {
      static string initial = State.Text;
      public string Read() => initial + "/" + Owner;
    }`},
    {path:'State.cs',source:'static class State { public static string Text = ""; }'},
    {path:'Init.cs',source:`using System.Runtime.CompilerServices;
      static class Startup {
        [ModuleInitializer] internal static void Begin() { State.Text = Owner; Log(Owner); }
      }`},
    {path:'End.cs',source:`using Start = System.Runtime.CompilerServices.ModuleInitializerAttribute;
      class After { [Start] public static void End() => State.Text += "!"; }`},
    {path:'Other.cs',source:'class Other {}'}
  ];
  const calls = [];
  const engine = new CSharpInterpreter({globals:{Owner:'session',Log:s=>calls.push(s)}});
  engine.parse(files);
  assert.deepEqual(engine.analyzeProject(files).dependencies('App').files,
    ['End.cs','Entry.cs','Init.cs','State.cs']);
  const session = await engine.createSessionAsync(files);
  t.after(()=>session.dispose());
  assert.deepEqual(calls,[]);
  assert.equal(session.createWithGlobals({Owner:'one'},'App').invoke('Read'),'session!/one');
  assert.equal(session.createWithGlobals({Owner:'two'},'App').invoke('Read'),'session!/two');
  assert.deepEqual(calls,['session']);
  const fresh = engine.create(files,'App');
  t.after(()=>fresh.dispose());
  assert.equal(fresh.invoke('Read'),'session!/session');
  assert.deepEqual(calls,['session','session']);
});

test('module startup preserves failures and shares the entry step limit',t=>{
  let count = 0;
  const engine = new CSharpInterpreter({maxSteps:50,globals:{Started(){count++;}}});
  const session = engine.createSession(`class App {
    [System.Runtime.CompilerServices.ModuleInitializerAttribute]
    internal static void Init() { Started(); while(true) {} }
  }`);
  t.after(()=>session.dispose());
  for (let i=0;i<2;i++) assert.throws(()=>session.create('App'),/Step limit/);
  assert.equal(count,1);
});

test('module startup rejects invalid signatures before execution and ignores unrelated attributes',t=>{
  let calls = 0;
  const engine = new CSharpInterpreter({globals:{Started(){calls++;}}});
  assert.throws(()=>engine.create(`using System.Runtime.CompilerServices;
    class App {
      [ModuleInitializer] public static void First() => Started();
      [ModuleInitializer] public static void Invalid(int arg) => Started();
    }`,'App'),/Invalid module initializer/);
  const app = engine.create(`using System.Runtime.CompilerServices;
    class ModuleInitializerAttribute : System.Attribute {}
    class App {
      [ModuleInitializer] public static void Other() => Started();
      [Custom.ModuleInitializer] public static void Unrelated() => Started();
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(calls,0);
});

test('entry globals retain live accessors, method receivers and constructor arguments',t=>{
  const engine = new CSharpInterpreter({globals:{Owner:'default',Suffix:'!'}});
  const session = engine.createSession(`
    class Entry {
      string initial = Owner;
      string label;
      public Entry(string prefix,int id) { label = prefix + id + ":" + Owner; }
      public string Describe() => initial + "/" + label + "/" + Owner + Suffix;
      public void Rename(string value) { Owner = value; }
      public string Call() => Display();
    }
  `);
  t.after(()=>session.dispose());
  const globals = {
    name:'one',
    get Owner(){ assert.equal(this,globals); return this.name; },
    set Owner(value){ assert.equal(this,globals); this.name = value; },
    Display(){ assert.equal(this,globals); return this.name.toUpperCase(); }
  };
  const first = session.createWithGlobals(globals,'Entry','a',1);
  const second = session.createWithGlobals({Owner:'two'},'Entry','b',2);
  const plain = session.create('Entry','p',3);
  assert.equal(first.invoke('Describe'),'one/a1:one/one!');
  globals.name = 'live';
  assert.equal(first.invoke('Call'),'LIVE');
  first.invoke('Rename','changed');
  assert.equal(globals.name,'changed');
  assert.equal(first.invoke('Describe'),'one/a1:one/changed!');
  assert.equal(second.invoke('Describe'),'two/b2:two/two!');
  assert.equal(plain.invoke('Describe'),'default/p3:default/default!');
});

test('different entry classes share statics without leaking Owner to plain entries',t=>{
  const session = new CSharpInterpreter({globals:{Owner:'plain'}}).createSession(`
    static class Counter { public static int Value; }
    class First { public string Next() => Owner + ":" + (++Counter.Value); }
    class Second { public string Next() => Owner + ":" + (++Counter.Value); }
  `);
  t.after(()=>session.dispose());
  const a = session.createWithGlobals({Owner:'A'},'First');
  const b = session.createWithGlobals({Owner:'B'},'Second');
  const original = session.create('First');
  assert.equal(a.invoke('Next'),'A:1');
  assert.equal(b.invoke('Next'),'B:2');
  assert.equal(original.invoke('Next'),'plain:3');
  assert.equal(a.invoke('Next'),'A:4');
});

test('a shared script object retains the Owner of its creator when called through another entry',t=>{
  const session = new CSharpInterpreter().createSession(`
    class Shared { public string Read() => Owner; }
    class Entry {
      static Shared item;
      public void Publish() { item = new Shared(); }
      public Shared Current() => item;
      public string Read() => Owner + "/" + item.Read() + "/" + Owner;
    }
  `);
  t.after(()=>session.dispose());
  const a = session.createWithGlobals({Owner:'A'},'Entry');
  const b = session.createWithGlobals({Owner:'B'},'Entry');
  a.invoke('Publish');
  assert.equal(b.invoke('Read'),'B/A/B');
  const saved = b.invoke('Current');
  assert.equal(b.invokeOnWhere(saved,'Read',()=>true),'A');
  b.invoke('Publish');
  assert.equal(a.invoke('Read'),'A/B/A');
  assert.equal(b.invokeOnWhere(saved,'Read',()=>true),'A');
});

test('escaped lambdas and method groups keep their live entry globals until session disposal',t=>{
  const session = new CSharpInterpreter().createSession(`
    using System;
    class Entry {
      string Name() => Owner;
      public Func<string> Lambda() => () => Owner;
      public Func<string> Method() => Name;
    }
  `);
  t.after(()=>session.dispose());
  const globals = {Owner:'A'};
  const a = session.createWithGlobals(globals,'Entry');
  const b = session.createWithGlobals({Owner:'B'},'Entry');
  const lambda = a.invokeWhere('Lambda',()=>true);
  const method = a.invoke('Method');
  const other = b.invoke('Method');
  assert.equal(lambda(),'A');
  assert.equal(other(),'B');
  globals.Owner = 'updated';
  assert.equal(method(),'updated');
  assert.equal(lambda(),'updated');
  assert.equal(other(),'B');
  session.dispose();
  session.dispose();
  for (const callback of [lambda,method,other]) assert.throws(callback,/disposed/i);
  assert.throws(()=>a.invoke('Method'),/disposed/i);
  assert.throws(()=>session.createWithGlobals({},'Entry'),/disposed/i);
});

test('static method groups capture the entry at binding even when the static class is shared',t=>{
  const session = new CSharpInterpreter({globals:{Owner:'plain'}}).createSession(`
    using System;
    static class Shared { public static string Read() => Owner; }
    class Entry {
      public Func<string> Capture() => Shared.Read;
      public string Call(Func<string> callback) => Owner + "/" + callback() + "/" + Owner;
    }
  `);
  t.after(()=>session.dispose());
  const first = {Owner:'A'};
  const a = session.createWithGlobals(first,'Entry');
  const b = session.createWithGlobals({Owner:'B'},'Entry');
  const plain = session.create('Entry');
  const readA = a.invoke('Capture');
  const readB = b.invoke('Capture');
  const readPlain = plain.invoke('Capture');
  assert.equal(readB(),'B');
  assert.equal(readA(),'A');
  assert.equal(readPlain(),'plain');
  first.Owner = 'A2';
  assert.equal(b.invoke('Call',readA),'B/A2/B');
  assert.equal(a.invoke('Call',readB),'A2/B/A2');
  assert.equal(plain.invoke('Call',readA),'plain/A2/plain');
  assert.equal(b.invoke('Call',readPlain),'B/plain/B');
});

test('struct copies keep their creator globals and independent field storage across entries',t=>{
  const session = new CSharpInterpreter().createSession(`
    struct Snapshot {
      public int Value;
      public string Describe() => Owner + ":" + Value;
    }
    class Entry {
      static Snapshot shared;
      public void Publish(int value) { shared = new Snapshot { Value = value }; }
      public string Inspect() {
        Snapshot copy = shared;
        copy.Value++;
        return Owner + "/" + copy.Describe() + "/" + shared.Describe() + "/" + Owner;
      }
    }
  `);
  t.after(()=>session.dispose());
  const first = {Owner:'A'};
  const a = session.createWithGlobals(first,'Entry');
  const b = session.createWithGlobals({Owner:'B'},'Entry');
  a.invoke('Publish',3);
  assert.equal(b.invoke('Inspect'),'B/A:4/A:3/B');
  first.Owner = 'A2';
  assert.equal(b.invoke('Inspect'),'B/A2:4/A2:3/B');
  b.invoke('Publish',8);
  assert.equal(a.invoke('Inspect'),'A2/B:9/B:8/A2');
});

test('overlapping async calls preserve entry globals across interleaved continuations',async t=>{
  const engine = new CSharpInterpreter({globals:{Owner:'plain'}});
  const session = await engine.createSessionAsync(`
    using System.Threading.Tasks;
    class Entry {
      public string Name() => Owner;
      public async Task<string> Run() {
        string before = Owner;
        await Wait();
        return before + "/" + Owner + "/" + Name();
      }
    }
  `);
  t.after(()=>session.dispose());
  let releaseA, releaseB;
  const gateA = new Promise(resolve=>{ releaseA = resolve; });
  const gateB = new Promise(resolve=>{ releaseB = resolve; });
  const first = {Owner:'A',Wait:()=>gateA};
  const a = session.createWithGlobals(first,'Entry');
  const b = session.createWithGlobals({Owner:'B',Wait:()=>gateB},'Entry');
  const runA = a.invoke('Run'), runB = b.invoke('Run');
  first.Owner = 'A2';
  assert.equal(session.create('Entry').invoke('Name'),'plain');
  releaseA();
  assert.equal(await runA,'A/A2/A2');
  releaseB();
  assert.equal(await runB,'B/B/B');
  const pending = session.createWithGlobals({Owner:'pending',Wait:()=>new Promise(()=>{})},'Entry').invoke('Run');
  session.dispose();
  await assert.rejects(pending,/disposed/i);
});
