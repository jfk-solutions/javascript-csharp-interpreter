import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('multi-file conditional probes use merged generic members and the current file imports',async t=>{
  const sources = [
    {path:'Values.cs',source:`using Formula = Narrow;
      public partial class Meter<T> {
        T Reading => throw new System.Exception("skipped property");
        T Fetch() => throw new System.Exception("skipped method");
      }
      static class Narrow { public static int Get() => 5; }`},
    {path:'Methods.cs',source:`using System;
      using Formula = Wide;
      public partial class Meter<T> {
        public string Parse(bool active) {
          var number = active ? Convert.ToInt64("42") : 0;
          return $"{number.GetType().Name}/{number}";
        }
        public double Probe(bool active) =>
          (active ? Reading : 1) / 2 + (active ? Fetch() : 1) / 2 + (active ? Formula.Get() : 1) / 2;
      }
      static class Wide { public static double Get() => throw new Exception("skipped alias"); }`},
    {path:'Entry.cs',source:`class Entry {
      Meter<double> meter = new Meter<double>();
      public string Parse(bool active) => meter.Parse(active);
      public double Probe() => meter.Probe(false);
    }`}
  ];
  const session = await new CSharpInterpreter().createSessionAsync(sources);
  t.after(()=>session.dispose());
  const entry = session.createWithGlobals({},'Entry');
  assert.equal(entry.invoke('Parse',false),'Int64/0');
  assert.equal(entry.invoke('Parse',true),'Int64/42');
  assert.equal(entry.invoke('Probe'),1.5);
});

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

test('multi-file sessions isolate shared statics and bind type startup to the first caller',async t=>{
  const files = [
    {path:'Entries/Meter.cs',source:`namespace Plant;
      public partial class Meter {
        string label;
        public Meter(string label) { this.label = label; }
        public string Read() => label + "/" + State.Next();
      }`},
    {path:'State/State.cs',source:`namespace Plant;
      static class State {
        static readonly string initial = Owner.Name;
        static int count;
        static State() { Record(initial); }
        public static string Next() => initial + "/" + Owner.Name + "/" + (++count);
      }`},
    {path:'Entries/Meter.Name.cs',source:`namespace Plant;
      public partial class Meter {
        public string Name() => Owner.Name;
      }`},
    {path:'Entries/Monitor.cs',source:`namespace Plant;
      class Monitor { public string Read() => State.Next(); }`}
  ];
  const started = [];
  const engine = new CSharpInterpreter({globals:{Owner:{Name:'default'},Record:name=>started.push(name)}});
  const first = await engine.createSessionAsync(files);
  const second = await engine.createSessionAsync(files);
  t.after(()=>{ first.dispose(); second.dispose(); });
  const globals = {Owner:{Name:'left'}};
  const left = first.createWithGlobals(globals,'Plant.Meter','meter');
  const right = first.createWithGlobals({Owner:{Name:'right'}},'Plant.Monitor');
  const isolated = second.createWithGlobals(globals,'Plant.Meter','other');
  assert.equal(left.invoke('Name'),'left');
  assert.deepEqual(started,[]);
  assert.equal(right.invoke('Read'),'right/right/1');
  assert.equal(left.invoke('Read'),'meter/right/left/2');
  assert.equal(isolated.invoke('Read'),'other/left/left/1');
  globals.Owner.Name = 'updated';
  assert.equal(left.invoke('Read'),'meter/right/updated/3');
  assert.equal(first.create('Plant.Monitor').invoke('Read'),'right/default/4');
  first.dispose();
  assert.throws(()=>right.invoke('Read'),/disposed/i);
  assert.equal(isolated.invoke('Read'),'other/left/updated/2');
  assert.deepEqual(started,['right','left']);
});

test('closed generic static fields are shared per type across separate entry sources',async t=>{
  const session = await new CSharpInterpreter().createSessionAsync([
    {path:'State.cs',source:`namespace Session;
      static class Counter<T> {
        static readonly string initial = Owner;
        static int value;
        public static string Next() => $"{initial}/{Owner}/{++value}";
      }`},
    {path:'A.cs',source:`namespace Session;
      class A { public string Next()=>Counter<int>.Next()+":"+Counter<string>.Next(); }`},
    {path:'B.cs',source:`using Session;
      class B { public string Next()=>Counter<string>.Next(); }`}
  ]);
  t.after(()=>session.dispose());
  const a = session.createWithGlobals({Owner:'a'},'Session.A');
  const b = session.createWithGlobals({Owner:'b'},'B');
  assert.equal(b.invoke('Next'),'b/b/1');
  assert.equal(a.invoke('Next'),'a/a/1:b/a/2');
  assert.equal(b.invoke('Next'),'b/b/3');
  assert.equal(a.invoke('Next'),'a/a/2:b/a/4');
});

test('published async instance callbacks retain their entry across replacement from another source',async t=>{
  const files = [
    {path:'Registry.cs',source:`using System;
      using System.Threading.Tasks;
      static class Registry {
        public static Func<Task<string>> Current;
        public static int Count;
      }`},
    {path:'Listener.cs',source:`using System.Threading.Tasks;
      class Listener {
        int count;
        public void Publish() => Registry.Current = Receive;
        async Task<string> Receive() {
          string before = Owner;
          await Wait();
          return $"{before}/{Owner}/{++count}/{++Registry.Count}";
        }
      }`},
    {path:'Dispatcher.cs',source:`using System;
      using System.Threading.Tasks;
      class Dispatcher {
        public Func<Task<string>> Capture() => Registry.Current;
        public async Task<string> Send() {
          string result = await Registry.Current();
          return Owner + "/" + result + "/" + Owner;
        }
      }`}
  ];
  let release;
  const gate = new Promise(resolve=>{ release = resolve; });
  const session = await new CSharpInterpreter().createSessionAsync(files);
  t.after(()=>session.dispose());
  const globals = {Owner:'one',Wait:()=>gate};
  const first = session.createWithGlobals(globals,'Listener');
  const second = session.createWithGlobals({Owner:'two',Wait:()=>Promise.resolve()},'Listener');
  const sender = session.createWithGlobals({Owner:'sender'},'Dispatcher');
  first.invoke('Publish');
  const saved = sender.invoke('Capture');
  const pending = sender.invoke('Send');
  second.invoke('Publish');
  assert.equal(await sender.invoke('Send'),'sender/two/two/1/1/sender');
  globals.Owner = 'changed';
  release();
  assert.equal(await pending,'sender/one/changed/1/2/sender');
  assert.equal(await saved(),'changed/changed/2/3');
  assert.equal(await sender.invoke('Send'),'sender/two/two/2/4/sender');
  session.dispose();
  assert.throws(saved,/disposed/i);
});

test('static event subscribers from separate entries retain their own live host receivers',async t=>{
  const session = await new CSharpInterpreter().createSessionAsync([
    {path:'Hub.cs',source:`using System;
      static class Hub {
        public static event Action<string> Changed;
        public static void Raise() => Changed?.Invoke(Owner);
      }`},
    {path:'Subscriber.cs',source:`class Subscriber {
      public void Start() => Hub.Changed += Changed;
      public void Stop() => Hub.Changed -= Changed;
      void Changed(string sender) => Record(sender,Owner);
    }`},
    {path:'Sender.cs',source:'class Sender { public string Raise() { Hub.Raise(); return Owner; } }'}
  ]);
  t.after(()=>session.dispose());
  const log = [];
  const host = name=>({Owner:name,Record(sender,owner){ log.push([this.Owner,sender,owner]); }});
  const first = host('first');
  const a = session.createWithGlobals(first,'Subscriber');
  const b = session.createWithGlobals(host('second'),'Subscriber');
  const sender = session.createWithGlobals({Owner:'source'},'Sender');
  a.invoke('Start');
  b.invoke('Start');
  first.Owner = 'changed';
  assert.equal(sender.invoke('Raise'),'source');
  a.invoke('Stop');
  assert.equal(sender.invoke('Raise'),'source');
  b.invoke('Stop');
  assert.equal(sender.invoke('Raise'),'source');
  assert.deepEqual(log,[
    ['changed','source','changed'],['second','source','second'],['second','source','second']
  ]);
});
