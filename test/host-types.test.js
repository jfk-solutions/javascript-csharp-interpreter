import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter, createReference, isReference, createRectangularArray, arrayDimensions,
  createDecimal, decimalText, isDecimal } from '../src/index.js';

test('explicit reference casts check script inheritance, interfaces, closed types and lexical aliases',t=>{
  const script = new CSharpInterpreter().create(`
    using System;
    using Chosen = Left.Child;
    namespace Left {
      public interface ITag {}
      public class Parent {}
      public class Child : Parent, ITag {}
      public class Box<T> {}
    }
    namespace Right {
      class Child : Left.Parent {}
      class Probe {
        Left.Parent Node => new Left.Child();
        int Check() {
          int checks = 0;
          object value = Node;
          if ((Chosen)value == value && (Left.ITag)value == value) checks++;
          if ((Child)(object)null == null && (value as Child) == null) checks++;
          try { _ = (Child)Node; } catch (InvalidCastException) { checks++; }
          try { _ = (Left.ITag)(object)new Child(); } catch (InvalidCastException) { checks++; }
          try { _ = (Left.Box<int>)(object)new Left.Box<string>(); }
          catch (InvalidCastException) { checks++; }
          return checks;
        }
      }
    }`,'Right.Probe');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Check'),5);
});

test('explicit script casts honor lazy host identity grants and registered conversions',t=>{
  const accepted = {}, wrapper = {}, rejected = {get Name(){assert.fail('read untrusted object');}};
  const allowed = new WeakMap();
  const script = new CSharpInterpreter({
    globals:{accepted,wrapper,rejected},hostTypes:allowed,
    hostConversions:new WeakMap([[wrapper,(type,mode)=>type==='Tag' && mode==='explicit' ? accepted : undefined]])
  }).create(`
    using System;
    class Tag {}
    class Input { public static explicit operator Tag(Input value) => new Tag(); }
    class Probe {
      object Accepted() => (Tag)accepted;
      object Converted() => (Tag)wrapper;
      bool UserDefined() => (Tag)new Input() is Tag;
      bool Rejected() {
        try { _ = (Tag)rejected; return false; }
        catch (InvalidCastException) { return true; }
      }
    }`,'Probe');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Rejected'),true);
  assert.throws(()=>script.invoke('Accepted'),e=>e.value?.Name==='InvalidCastException');
  allowed.set(accepted,['Tag']);
  assert.equal(script.invoke('Accepted'),accepted);
  assert.equal(script.invoke('Converted'),accepted);
  assert.equal(script.invoke('UserDefined'),true);
});

test('boxed characters and one-character strings keep distinct is and as behavior',t=>{
  const instance = new CSharpInterpreter().create(`
    class Probe {
      bool Character() {
        object c = 'x';
        return c is System.Char && c is not string && c is System.ValueType &&
          (c as string) == null && (c as char?) == 'x';
      }
      bool Text() {
        object s = "x";
        return s is string && s is not char && s is not ValueType &&
          (s as System.String) == "x" && (s as char?) == null;
      }
      bool Assigned() {
        object c = "x";
        c = 'x';
        if (c is string || c is not char) return false;
        c = "x";
        return c is string && (c as System.Nullable<System.Char>) == null;
      }
    }`);
  t.after(()=>instance.dispose());
  for (const method of ['Character','Text','Assigned']) assert.equal(instance.invoke(method),true,method);
});

test('is and as compare boxed integral widths including nullable and native aliases',t=>{
  const instance = new CSharpInterpreter().create(`
    class Probe {
      bool Widths() {
        object a = 1;
        object b = 1L;
        return a is int && a is not long && b is long && b is not int &&
          (a as int?) == 1 && (a as long?) == null && (b as long?) == 1 && (b as int?) == null;
      }
      bool Nullable() {
        System.Nullable<System.Int64> n = 1L;
        object boxed = n;
        return boxed is System.ValueType && boxed is long && boxed is not int &&
          (boxed as Nullable<long>) == 1L && (boxed as System.Nullable<int>) == null;
      }
      bool Native() {
        object n = (nint)1;
        object u = (nuint)1;
        return n is System.IntPtr && n is not long && (n as IntPtr?) == 1 &&
          u is System.UIntPtr && u is not int && (u as UIntPtr?) == 1;
      }
    }`);
  t.after(()=>instance.dispose());
  for (const method of ['Widths','Nullable','Native']) assert.equal(instance.invoke(method),true,method);
});

test('untyped host scalars remain valid for compatible host reference cells',()=>{
  assert.equal(createReference('char','x').get(),'x');
  assert.equal(createReference('string','x').get(),'x');
  assert.equal(createReference('int',1).get(),1);
  assert.equal(createReference('long',1).get(),1);
  assert.throws(()=>createReference('char','xy'),/Expected a value/);
});

test('host ref and out arguments preserve signed and unsigned 64-bit C# values',t=>{
  const script = new CSharpInterpreter().create(`
    using System;
    class Probe {
      void Limits(out long min, out long max, out ulong top) {
        min = long.MinValue;
        max = long.MaxValue;
        top = ulong.MaxValue;
      }
      bool Step(ref long signed, ref ulong unsigned) {
        if (signed != long.MinValue || unsigned != ulong.MaxValue) return false;
        signed++;
        unsigned--;
        return true;
      }
      void Small(ref ulong n) { n = unchecked(n + 2UL); }
      void Fill(ref long? n) { n ??= long.MaxValue; }
    }`,'Probe');
  t.after(()=>script.dispose());
  const min = createReference('long'), max = createReference('System.Int64'), top = createReference('ulong');
  script.invoke('Limits',min,max,top);
  assert.equal(min.get(),-9223372036854775808n);
  assert.equal(max.get(),9223372036854775807n);
  assert.equal(top.get(),18446744073709551615n);
  const signed = createReference('Int64',min.get()), unsigned = createReference('System.UInt64',top.get());
  assert.equal(script.invoke('Step',signed,unsigned),true);
  assert.equal(signed.get(),-9223372036854775807n);
  assert.equal(unsigned.get(),18446744073709551614n);
  script.invoke('Small',unsigned);
  assert.equal(unsigned.get(),0);
  const optional = createReference('long?',null);
  script.invoke('Fill',optional);
  assert.equal(optional.get(),max.get());
  assert.throws(()=>script.invoke('Small',signed),/wrong argument/);
});

test('wide host reference cells reject rounded, out-of-range and coercive values without changing state',()=>{
  const signed = createReference('long',1n);
  const unsigned = createReference('ulong',9007199254740993n);
  assert.equal(signed.get(),1);
  assert.equal(unsigned.get(),9007199254740993n);
  for (const [ref,min,max] of [[signed,-(1n<<63n),1n<<63n],[unsigned,0n,1n<<64n]]) {
    const saved = ref.get();
    for (const value of [min-1n,max,2**53,-(2**53)]) assert.throws(()=>ref.set(value),RangeError);
    for (const value of [null,undefined,1.5,NaN,true,'17',signed,{valueOf(){assert.fail('coercion');}}])
      assert.throws(()=>ref.set(value),TypeError);
    assert.equal(ref.get(),saved);
  }
  const nullable = createReference('System.Nullable<System.UInt64>',null);
  nullable.set(5n);
  assert.equal(nullable.get(),5);
  assert.throws(()=>nullable.set(-1n),RangeError);
  assert.throws(()=>createReference('int',5n),TypeError);
});

test('decimal host wrappers preserve precision through mixed operands and write-through updates', t=>{
  const box = {}, writes = [];
  let amount = createDecimal('9007199254740993.125');
  const sensor = {
    get Value(){ return box; },
    set Value(value){ writes.push(decimalText(value)); amount = value; }
  };
  const app = new CSharpInterpreter({
    globals:{sensor,echo:x=>x},
    hostConversions:new WeakMap([[box,type=>type === 'decimal' ? amount : undefined]]),
    hostScalarTypes:new WeakMap([[box,'decimal']])
  }).create(`
    class App {
      object Sum() => echo(2 + sensor.Value);
      object Difference() => sensor.Value - 9007199254740993L;
      bool Equal() => sensor.Value == 9007199254740993.125m;
      object Update() { sensor.Value += 0.001m; return sensor.Value++; }
    }`);
  t.after(()=>app.dispose());
  assert.equal(decimalText(app.invoke('Sum')),'9007199254740995.125');
  assert.equal(decimalText(app.invoke('Difference')),'0.125');
  assert.equal(app.invoke('Equal'),true);
  assert.equal(decimalText(app.invoke('Update')),'9007199254740993.126');
  assert.ok(isDecimal(amount));
  assert.deepEqual(writes,['9007199254740993.126','9007199254740994.126']);
});

test('decimal operands guide registered conversions in either order without reading foreign objects', t=>{
  const inferred = {}, declared = {}, malformed = {};
  const fake = {toString(){ throw new Error('Untrusted conversion'); }};
  const amount = createDecimal('0.001');
  const app = new CSharpInterpreter({
    globals:{inferred,declared,amount,malformed},
    hostScalarTypes:new WeakMap([[declared,'decimal']]),
    hostConversions:new WeakMap([
      [inferred,type=>type === 'decimal' ? 9007199254740993n : undefined],
      [declared,type=>type === 'decimal' ? 0.5 : undefined],
      [malformed,()=>fake]
    ])
  }).create(`
    class App {
      object Left() => inferred + amount;
      object Right() => amount + inferred;
      object Both() => inferred + declared;
      object Reverse() => declared + inferred;
      object Invalid() => malformed + amount;
    }`);
  t.after(()=>app.dispose());
  for (const name of ['Left','Right']) assert.equal(decimalText(app.invoke(name)),'9007199254740993.001');
  for (const name of ['Both','Reverse']) assert.equal(decimalText(app.invoke(name)),'9007199254740993.5');
  assert.throws(()=>app.invoke('Invalid'),/Expected a decimal host operand/);
});

test('host operands and callbacks preserve integers above the safe Number range',()=>{
  const box = {value:9007199254740993n};
  const sensor = {get Value(){return box;},set Value(value){box.value=value;}};
  const engine = new CSharpInterpreter({
    globals:{sensor,wide:box.value,step:2,echo:v=>v},
    hostConversions:new WeakMap([[box,t=>t==='long'?box.value:undefined]]),
    hostScalarTypes:new WeakMap([[box,'long']])
  });
  const app = engine.create(`
    class App {
      long Sum()=>echo(wide+step);
      long Update(){sensor.Value+=2; return sensor.Value++;}
      long Safe()=>sensor.Value-9007199254740992L;
    }`);
  assert.equal(app.invoke('Sum'),9007199254740995n);
  assert.equal(app.invoke('Update'),9007199254740995n);
  assert.equal(box.value,9007199254740996n);
  assert.equal(app.invoke('Safe'),4);
});

test('scalar operator binding uses only registered conversions and writes through host setters once',()=>{
  const box={Value:7}, writes=[];
  const sensor={get Value(){return box;},set Value(n){writes.push(n);box.Value=n;}};
  const plain={Value:7,valueOf(){throw new Error('must never be called');}};
  const hostConversions=new WeakMap([[box,t=>t==='int'?box.Value:undefined]]);
  const app=new CSharpInterpreter({globals:{sensor,plain},hostConversions}).create(`
    class App {
      int Direct()=>(int)sensor.Value;
      int Add()=>sensor.Value+1;
      bool Equal()=>sensor.Value==7 && 7==sensor.Value && sensor.Value!=null;
      int Divide()=>15/sensor.Value;
      int Update(){sensor.Value+=2; return sensor.Value++;}
      int Prefix()=>++sensor.Value;
      int Denied()=>plain+1;
      bool Different()=>plain!=7;
    }`,'App');
  for(const [name,value] of Object.entries({Direct:7,Add:8,Equal:true,Divide:2,Update:9,Prefix:11,Different:true}))
    assert.equal(app.invoke(name),value);
  assert.deepEqual(writes,[9,10,11]);
  assert.throws(()=>app.invoke('Denied'),/scalar operand/);
});

test('conditions accept registered Boolean scalars and never infer truth from a foreign object',()=>{
  const box = {}, other = {get Value(){throw Error('unapproved getter');}};
  let state = true;
  const engine = new CSharpInterpreter({
    globals:{box,other},
    hostScalarTypes:new WeakMap([[box,'System.Boolean']]),
    hostConversions:new WeakMap([[box,t=>t==='bool' ? state : undefined]])
  });
  const app = engine.create(`class App {
    bool Check(){ if(box) return true; return false; }
    bool Inverse(){ if(!box) return true; return false; }
    bool Invalid()=>!other;
    bool InvalidDirect(){ if(other) return true; return false; }
  }`);
  assert.equal(app.invoke('Check'),true);
  assert.equal(app.invoke('Inverse'),false);
  state=false;
  assert.equal(app.invoke('Check'),false);
  assert.equal(app.invoke('Inverse'),true);
  assert.throws(()=>app.invoke('Invalid'),/boolean/);
  assert.throws(()=>app.invoke('InvalidDirect'),/boolean/);
  app.dispose();
});

test('preferred scalar types preserve fractional values and boolean short circuiting',()=>{
  const a={}, b={}, flag={};
  const hostScalarTypes=new WeakMap([[a,'double'],[b,'double'],[flag,'bool']]);
  const hostConversions=new WeakMap([[a,t=>t==='double'?2.5:undefined],
    [b,t=>t==='double'?1.25:undefined],[flag,t=>t==='bool'?false:undefined]]);
  const app=new CSharpInterpreter({globals:{a,b,flag},hostConversions,hostScalarTypes}).create(`
    class App {
      double Result()=>a+b+1;
      bool Test()=>!(flag && Missing()) && !flag;
    }`);
  assert.equal(app.invoke('Result'),4.75);
  assert.equal(app.invoke('Test'),true);
});

test('unknown plain objects cannot match arbitrary host types', async () => {
  const script=await new CSharpInterpreter({globals:{Items:[{Name:'a'},{Name:'b'}]}}).createAsync(`
    using System.Linq;
    class Probe {
      public bool Check() => Items[0] is Sensor && Items[0] is Pump;
      public int Count() => Items.OfType<Pump>().Count();
      public object Cast() => Items[0] as Sensor;
      string Select(Sensor value) => "sensor";
      string Select(object value) => "object";
      public string Describe() => Select(Items[0]);
    }`);
  assert.equal(script.invoke('Check'),false);
  assert.equal(script.invoke('Count'),0);
  assert.equal(script.invoke('Cast'),null);
  assert.equal(script.invoke('Describe'),'object');
});

test('host type allowlists select interfaces, casts, LINQ and overloads by identity', async () => {
  const a={Name:'a'}, b={Name:'b'}, other={Name:'a'};
  const hostTypes=new WeakMap([[a,['Sensor','IDevice']],[b,['Pump','IDevice']]]);
  const engine=new CSharpInterpreter({globals:{Items:[a,b,other]},hostTypes});
  const script=await engine.createAsync(`
    using System.Linq;
    class Probe {
      string Kind(Sensor x) => "sensor";
      string Kind(IDevice x) => "device";
      string Kind(object x) => "object";
      public string Describe() => Kind(Items[0]) + Kind(Items[1]) + Kind(Items[2]);
      public bool Check() => Items[0] is Sensor s && s.Name == "a" && Items[1] is not Sensor;
      public int Count() => Items.OfType<IDevice>().Count();
      public object Cast() => Items[1] as Pump;
    }`);
  assert.equal(script.invoke('Check'),true);
  assert.equal(script.invoke('Cast'),b);
  assert.equal(script.invoke('Count'),2);
  assert.equal(script.invoke('Describe'),'sensordeviceobject');
});

test('explicit and implicit conversions are scoped to a registered wrapper',()=>{
  const boxed={Value:7}, modes=[];
  const hostConversions = new WeakMap([[boxed,(type,mode)=>{
    if (type !== 'int') return;
    modes.push(mode);
    return boxed.Value;
  }]]);
  const script=new CSharpInterpreter({hostConversions,globals:{Sensor:{Value:boxed}}}).create(`
    class Probe {
      int Direct() => (int)Sensor.Value;
      int Nested() => (int)Sensor.Value.Value;
      int Assigned() { int n = Sensor.Value; return n; }
      int Take(int n) => n;
      int Argument() => Take(Sensor.Value);
      int Returned() => Sensor.Value;
    }`);
  for (const name of ['Direct','Nested','Assigned','Argument','Returned'])
    assert.equal(script.invoke(name),7);
  assert.deepEqual(modes,['explicit','implicit','implicit','implicit']);
});

test('typed CLR string arguments ask registered wrappers for string conversions even for integer scalars',t=>{
  const box = {Value:4088}, calls = [];
  const app = new CSharpInterpreter({
    globals:{box},
    hostScalarTypes:new WeakMap([[box,'int']]),
    hostConversions:new WeakMap([[box,(type,mode)=>{
      calls.push([type,mode]);
      if (type==='string') return box.Value===null ? null : String(box.Value);
    }]])
  }).create(`
    using System;
    class Probe {
      int Port() {
        if (string.IsNullOrEmpty(box)) return -1;
        if (int.TryParse(box,out int port)) return port;
        return port;
      }
      bool Aliases() => !System.String.IsNullOrEmpty(box) && Int32.TryParse(box,out var n) && n==4088;
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Port'),4088);
  assert.equal(app.invoke('Aliases'),true);
  box.Value='invalid';
  assert.equal(app.invoke('Port'),0);
  box.Value='';
  assert.equal(app.invoke('Port'),-1);
  box.Value=null;
  assert.equal(app.invoke('Port'),-1);
  assert.deepEqual(calls,Array(8).fill(['string','implicit']));
});

test('CLR string parameters never unwrap unregistered or declined host objects',t=>{
  const plain = {get Value(){assert.fail('read Value');},toString(){assert.fail('called toString');}};
  const declined = Object.create(plain), malformed = {};
  const app = new CSharpInterpreter({
    globals:{plain,declined,malformed},
    hostConversions:new WeakMap([[declined,()=>undefined],[malformed,()=>plain]])
  }).create(`
    class Probe {
      bool Check() => !string.IsNullOrEmpty(plain) && !int.TryParse(plain,out var a)
        && !string.IsNullOrEmpty(declined) && !int.TryParse(declined,out var b) && a==0 && b==0;
      bool Bad() => string.IsNullOrEmpty(malformed);
      bool ParseBad() => int.TryParse(malformed,out var result);
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Check'),true);
  for (const name of ['Bad','ParseBad']) assert.throws(()=>app.invoke(name),/string host argument/);
});

test('host method writes a zero-row matrix through a typed out parameter',()=>{
  const Store={Read(out) {
    assert.ok(isReference(out));
    assert.equal(out.type,'object[,]');
    const matrix=createRectangularArray('object',[0,4]);
    assert.deepEqual(arrayDimensions(matrix),[0,4]);
    out.set(matrix);
  }};
  const script=new CSharpInterpreter({globals:{Store}}).create(`
    Store.Read(out object[,] rows);
    return rows.GetLength(1);`);
  assert.equal(script.invoke('Main'),4);
});
