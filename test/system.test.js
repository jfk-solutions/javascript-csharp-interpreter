import test from 'node:test';
import assert from 'node:assert/strict';
import { system, format } from '../src/clr/system.js';
import { CSharpInterpreter } from '../src/index.js';

const { globals, classes, member } = system();
const method = (value, name) => member(value, name).get();

test('script property and field descriptors retain closed types, identity and reflected owners', t=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    using System.Reflection;
    class Base<T> {
      public T Item { get; set; }
      public T Code;
      private int Hidden;
      public static int Shared;
    }
    class Box : Base<int> {
      public const int Limit = 10;
      public readonly int Key;
      public int Computed => throw new Exception();
    }
    class Probe {
      bool Run() {
        var type = typeof(Box);
        PropertyInfo item = type.GetProperty("Item");
        FieldInfo code = type.GetField("Code");
        var list = type.GetFields();
        list[0] = null;
        var target = new Box { Item = 8, Code = 3 };
        return item.GetType() == typeof(PropertyInfo) && code.GetType() == typeof(FieldInfo)
          && item is MemberInfo && code is MemberInfo && item.CanRead && item.CanWrite
          && item.DeclaringType == typeof(Base<int>) && item.ReflectedType == type
          && code.DeclaringType == typeof(Base<int>) && code.ReflectedType == type
          && item.PropertyType == typeof(int) && code.FieldType == typeof(int)
          && (int)item.GetValue(target) == 8 && (int)code.GetValue(target) == 3
          && item == type.GetProperty("Item") && code == type.GetField("Code")
          && type.GetFields()[0] != null && !type.GetProperty("Computed").CanWrite
          && type.GetField("Limit").IsLiteral && !type.GetField("Limit").IsInitOnly
          && type.GetField("Key").IsInitOnly && type.GetField("Shared") == null
          && type.GetField("Hidden",BindingFlags.NonPublic | BindingFlags.Instance) == null;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),true);
});

test('Expression.Bind accepts only session-local reflection descriptors without probing host metadata',async t=>{
  const source = `
    using System;
    using System.Linq.Expressions;
    class Box {
      public int Count;
      public int Value { get => throw new Exception(); set => throw new Exception(); }
    }
    class Probe {
      object Field() => typeof(Box).GetFields()[0];
      object Property() => typeof(Box).GetProperties()[0];
      bool Bind(dynamic member) {
        try { return Expression.Bind(member,Expression.Constant(5)).Member == member; }
        catch (ArgumentException) { return false; }
      }
    }`;
  const engine = new CSharpInterpreter();
  const first = await engine.createAsync(source,'Probe');
  const second = await engine.createAsync(source,'Probe');
  t.after(()=>first.dispose());
  t.after(()=>second.dispose());
  for (const kind of ['Field','Property']) {
    const descriptor = first.invoke(kind);
    assert.equal(first.invoke('Bind',descriptor),true);
    assert.equal(second.invoke('Bind',descriptor),false);
    assert.equal(first.invoke('Bind',{...descriptor}),false);
  }
  const fake = {get DeclaringType(){ assert.fail('foreign metadata access'); }};
  assert.equal(first.invoke('Bind',fake),false);
});

test('GetValue checks declaring type identity across namespaces before invoking a getter',t=>{
  let touched = false;
  const trap = {get Value(){ touched=true; return 42; }};
  const instance = new CSharpInterpreter().create(`
    using System;
    namespace A { class Box { public int Value => 1; } }
    namespace B { class Box { public int Value => throw new Exception(); } }
    class Probe {
      bool Read(object target) {
        try { typeof(A.Box).GetProperty("Value").GetValue(target); }
        catch (ArgumentException) { return true; }
        return false;
      }
      bool Other() => Read(new B.Box());
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Read',trap),true);
  assert.equal(instance.invoke('Other'),true);
  assert.equal(touched,false);
});

test('ExpressionVisitor dispatches through base.Visit and traverses lambda parameters after its body',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class TraceVisitor : ExpressionVisitor {
      public string Log = "";
      public override Expression Visit(Expression node) {
        Log += node == null ? "0" : "V";
        return base.Visit(node);
      }
      protected override Expression VisitParameter(ParameterExpression node) {
        Log += "P";
        return base.VisitParameter(node);
      }
      protected override Expression VisitConstant(ConstantExpression node) {
        Log += "C";
        return base.VisitConstant(node);
      }
    }
    class App {
      string Run() {
        Expression<Func<int,int>> tree = x => Math.Abs(x+1);
        var visitor = new TraceVisitor();
        var result = visitor.Visit(tree);
        return object.ReferenceEquals(result,tree) ? visitor.Log : "changed";
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'VV0VVPVCVP');
});

test('ExpressionVisitor validates declared rewrite contracts and built-in operator operand types',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Replace : ExpressionVisitor {
      protected override Expression VisitConstant(ConstantExpression node) =>
        Expression.Parameter(typeof(int),"n");
    }
    class Widen : ExpressionVisitor {
      protected override Expression VisitConstant(ConstantExpression node) => Expression.Constant(2L);
    }
    class App {
      int Run() {
        int checks = 0;
        var replace = new Replace();
        Expression node = Expression.Constant(5);
        if (replace.VisitAndConvert(node,"A").NodeType == ExpressionType.Parameter) checks++;
        try { replace.VisitAndConvert((ConstantExpression)node,"B"); }
        catch (InvalidOperationException) { checks++; }
        var widen = new Widen();
        try { widen.Visit(Expression.Negate(node)); }
        catch (InvalidOperationException) { checks++; }
        try { widen.Visit(Expression.Add(node,node)); }
        catch (InvalidOperationException) { checks++; }
        return checks;
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),4);
});

test('ExpressionVisitor rewrites expression collections and preserves unchanged parameter lists',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class PlusFive : ExpressionVisitor {
      protected override Expression VisitConstant(ConstantExpression node) =>
        Expression.Constant((int)node.Value+5);
    }
    class App {
      int Run() {
        Expression<Func<int,int>> tree = x => x+1;
        var v = new PlusFive();
        if (!object.ReferenceEquals(tree.Parameters,v.VisitAndConvert(tree.Parameters,"Check"))) return -1;
        var array = Expression.NewArrayInit(typeof(int),Expression.Constant(1),Expression.Constant(2));
        var changed = v.Visit(array.Expressions);
        var single = v.VisitAndConvert<Expression>(Expression.Constant(3),"Check");
        return 10 * (int)((ConstantExpression)changed[1]).Value + (int)((ConstantExpression)single).Value;
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),78);
});

test('manual expression trees number unnamed parameter identities and retain nested invocation syntax',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class App {
      public string[] Render() {
        var x = Expression.Parameter(typeof(int));
        var y = Expression.Parameter(typeof(int));
        var n = Expression.Parameter(typeof(int), "n");
        var add = Expression.Add(y,x);
        var fn = Expression.Lambda<Func<int,int>>(Expression.Add(x,x),x);
        return new string[]{
          add.ToString(),
          Expression.Lambda<Func<int,int,int>>(add,x,y).ToString(),
          Expression.Invoke(fn,y).ToString(),
          Expression.Convert(x,typeof(long)).ToString(),
          Expression.Default(typeof(int)).ToString(),
          Expression.Constant(typeof(int)).ToString(),
          Expression.NewArrayInit(typeof(int),x,n).ToString(),
          Expression.NewArrayBounds(typeof(int),n).ToString()
        };
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Render'),[
    '(Param_0 + Param_1)',
    '(Param_0, Param_1) => (Param_1 + Param_0)',
    'Invoke(Param_0 => (Param_0 + Param_0), Param_1)',
    'Convert(Param_0, Int64)',
    'default(Int32)',
    'System.Int32',
    'new [] {Param_0, n}',
    'new System.Int32[](n)'
  ]);
});

test('expression rendering never invokes host coercion and bounds recursive output',async ()=>{
  const {renderExpression} = await import('../src/clr/expression-render.js');
  const {ExpressionType: T} = await import('../src/clr/expression-types.js');
  const value = new Proxy({}, {get(){ assert.fail('Unexpected host member read'); }});
  const constant = {NodeType:T.Constant,Value:value,Type:{FullName:'Demo.Value'}};
  const descriptors = new WeakMap();
  assert.equal(renderExpression(constant,undefined,value=>descriptors.get(value)),'value(Demo.Value)');
  const cycle = {NodeType:T.Not};
  cycle.Operand = cycle;
  assert.throws(()=>renderExpression(cycle),/Expression rendering limit/);
  const parameter = {NodeType:T.Parameter};
  const lambda = {NodeType:T.Lambda,Parameters:[parameter],Body:{
    NodeType:T.Add,Left:parameter,Right:{NodeType:T.Constant,Value:3}
  }};
  let ticks = 0;
  assert.equal(renderExpression(lambda,()=>ticks++),'Param_0 => (Param_0 + 3)');
  assert.equal(ticks,5);
});

test('factory expression notation preserves ref parameters, blocks and unary operator shapes',async ()=>{
  const {renderExpression} = await import('../src/clr/expression-render.js');
  const {ExpressionType: T} = await import('../src/clr/expression-types.js');
  const variable = {NodeType:T.Parameter,Name:'n'};
  const flag = {NodeType:T.Parameter,Name:'flag'};
  const unnamed = {NodeType:T.Parameter,Name:''};
  assert.equal(renderExpression({...variable,IsByRef:true}),'ref n');
  assert.equal(renderExpression({NodeType:T.Block,Variables:[variable,unnamed]}),'{var n;var Param_0; ... }');
  assert.equal(renderExpression({NodeType:T.PreIncrementAssign,Operand:variable}),'++n');
  assert.equal(renderExpression({NodeType:T.PostDecrementAssign,Operand:variable}),'n--');
  assert.equal(renderExpression({NodeType:T.Unbox,Operand:variable,Type:{Name:'Int32'}}),'Unbox(n)');
  assert.equal(renderExpression({NodeType:T.AndAssign,Left:flag,Right:flag,Type:{Name:'Boolean'}}),
    '(flag &&= flag)');
});

test('LINQ expression ToString renders .NET operators, methods, members and branches',async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Test {
      string Predicate() {
        Expression<Func<int,int,bool>> p = (x,y) => x == y || x >= 2 && y < 5;
        return p.ToString();
      }
      string Members() {
        Expression<Func<string,bool>> p = s => s.Length > 0 && s.StartsWith("x");
        return p.ToString();
      }
      string Branch() {
        Expression<Func<int,string>> p = x => x < 0 ? "minus" : x.ToString();
        return p.ToString();
      }
      string StaticCall() {
        Expression<Func<int,int>> p = x => Math.Abs(x);
        return p.ToString();
      }
      string Array() {
        Expression<Func<int[],int>> p = a => a.Length + a[1];
        return p.ToString();
      }
      string Conversion() {
        Expression<Func<int,long>> p = x => checked((long)x);
        return p.ToString();
      }
    }`,'Test');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Predicate'),'(x, y) => ((x == y) OrElse ((x >= 2) AndAlso (y < 5)))');
  assert.equal(app.invoke('Members'),'s => ((s.Length > 0) AndAlso s.StartsWith("x"))');
  assert.equal(app.invoke('Branch'),'x => IIF((x < 0), "minus", x.ToString())');
  assert.equal(app.invoke('StaticCall'),'x => Abs(x)');
  assert.equal(app.invoke('Array'),'a => (ArrayLength(a) + a[1])');
  assert.equal(app.invoke('Conversion'),'x => ConvertChecked(x, Int64)');
});

test('Index and Range render in interpolation and composite formats without trusting lookalikes', t=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class App {
      string Run() {
        Range window = 1..^2;
        Index last = ^3;
        return $"{window} {last} " + string.Format("{0}", Range.All);
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'1..^2 ^3 0..^0');
  let called = false;
  assert.throws(()=>format({Value:2,IsFromEnd:true,ToString(){called=true;}}),/scalar/);
  assert.equal(called,false);
});

test('Conditional supports aliases, const strings, nameof and alternative symbols',t=>{
  const instance = new CSharpInterpreter().create(`
    #define ONE
    using System.Diagnostics;
    using D = System.Diagnostics;
    using Enabled = System.Diagnostics.ConditionalAttribute;
    namespace N;
    static class Flags {
      static Flags() { throw new System.Exception("Unexpected initialization"); }
      public const string Name = "O"+"NE";
    }
    class App {
      const string Off="DIS"+"ABLED";
      const int ONE=1;
      int x;
      [Conditional(Off)] void Skip(int value) => x+=100;
      [D.Conditional(Flags.Name)] void Direct()=>x+=1;
      [Enabled(nameof(ONE))] void ViaAlias()=>x+=2;
      [global::System.Diagnostics.ConditionalAttribute("OFF"), Conditional("ONE")] void Any()=>x+=4;
      public int Run(){ Skip(++x); Direct(); ViaAlias(); Any(); return x; }
    }
  `,'N.App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),7);
});

test('only the overridden slot inherits Conditional through intermediate base classes',t=>{
  const source = `
    using System.Diagnostics;
    namespace N;
    class Parent {
      protected int x;
      [Conditional("VERBOSE")] public virtual void Log(int value) => x+=100;
      public virtual void Log(string value) => x+=100;
    }
    class Middle : Parent {}
    class App : Middle {
      public override void Log(int value) => x+=10;
      public override void Log(string value) => x+=2;
      public int Run(){ Log(++x); Log("test"); return x; }
    }
  `;
  for (const [symbols,expected] of [[[],2],[['VERBOSE'],13]]) {
    const instance = new CSharpInterpreter({symbols}).create(source,'N.App');
    t.after(()=>instance.dispose());
    assert.equal(instance.invoke('Run'),expected);
  }
});

test('a same-named script attribute shadows only the unqualified Conditional spelling',t=>{
  const instance = new CSharpInterpreter().create(`
    using System.Diagnostics;
    namespace N;
    class ConditionalAttribute : System.Attribute { public ConditionalAttribute(string s) {} }
    class App {
      int x;
      [Conditional("OFF")] void Log()=>x++;
      [System.Diagnostics.Conditional("OFF")] void Other()=>x+=100;
      public int Run(){ Log(); Other(); return x; }
    }
  `,'N.App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),1);
});

test('a new method starts a separate slot even when the base method is conditional',t=>{
  const instance = new CSharpInterpreter().create(`
    using System.Diagnostics;
    namespace N;
    class Parent { [Conditional("VERBOSE")] public virtual void Log(){} }
    class App:Parent { int x; public new void Log()=>x++; public int Run(){ Log();return x;} }
  `,'N.App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),1);
});

test('handler overloads forward the evaluated receiver and prior named arguments exactly once',t=>{
  const instance = new CSharpInterpreter().create(`
    using System.Runtime.CompilerServices;
    [InterpolatedStringHandler]
    struct IntLog {
      public string Text;
      public IntLog(int length,int count,App app,int level,string tag) { Text=app.Prefix+level+tag; }
      public void AppendFormatted(int value) => Text+="="+value;
    }
    [InterpolatedStringHandler]
    struct StringLog {
      public string Text;
      public StringLog(int length,int count,string tag) { Text=tag; }
      public void AppendFormatted(int value) => Text+=":"+value;
    }
    class App {
      public string Prefix="P";
      int reads;
      App Current() { reads++; return this; }
      int Level() => ++reads;
      string Emit(string tag,int level,
        [InterpolatedStringHandlerArgument("",nameof(level),nameof(tag))] IntLog body) => body.Text;
      string Emit(string tag,string level,
        [InterpolatedStringHandlerArgument(nameof(tag))] StringLog body) => body.Text;
      public string Run(){
        var first=Current().Emit(level:Level(),tag:"t",body:$"{++reads}");
        return first+"/"+Emit("s","info",$"{reads}")+"/"+reads;
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'P2t=3/s:3/3');
});

test('String.CopyTo and TryCopyTo respect UTF-16 offsets and check bounds before writing', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      string Copy() {
        var buffer = "----".ToCharArray();
        if (!(buffer is char[]) || buffer is string[] || "abcde".TryCopyTo(buffer)) return "invalid";
        "A😀Z".CopyTo(1,buffer,1,2);
        var first = new string(buffer);
        "xy".CopyTo(buffer);
        if (!"a".TryCopyTo(buffer)) return "short";
        return first + new string(buffer,0,2);
      }
      bool Invalid() {
        var buffer = "abc".ToCharArray();
        try { "xy".CopyTo(0,buffer,2,2); }
        catch (ArgumentOutOfRangeException) { return new string(buffer) == "abc"; }
        return false;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Copy'),'-😀-ay');
  assert.equal(instance.invoke('Invalid'),true);
});

test('String enumerators clone and reset independently with invalid Current outside traversal', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      string Read() {
        var it = "abc".GetEnumerator();
        it.MoveNext();
        var clone = (CharEnumerator)it.Clone();
        it.MoveNext();
        string text = "" + it.Current + clone.Current;
        it.Reset();
        while (it.MoveNext()) text += it.Current;
        try { return text + it.Current; }
        catch (InvalidOperationException) { return text; }
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Read'),'baabc');
});

test('String casing, hash comparisons and Unicode normalization', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Text;
    using System.Globalization;
    class Probe {
      string[] Names() {
        var tr = CultureInfo.GetCultureInfo("tr-TR");
        return new[] { "İıiIßﬀΣΣ".ToLowerInvariant(), "İıiIßﬀΣΣ".ToUpperInvariant(),
            "İıiI".ToLower(tr), "İıiI".ToUpper(tr), "ﬀ".Normalize(NormalizationForm.FormKC),
            "é".Normalize(NormalizationForm.FormD) };
      }
      bool Hash() => "ab".GetHashCode(StringComparison.OrdinalIgnoreCase) == StringComparer.OrdinalIgnoreCase.GetHashCode("AB")
          && "ab".GetHashCode() == string.GetHashCode("ab".AsSpan()) && "ab".GetTypeCode() == TypeCode.String;
    }`, 'Probe');
  assert.deepEqual(instance.invoke('Names'),['İıiißﬀσσ','İıIIßﬀΣΣ','iıiı','İIİI','ff','e\u0301']);
  assert.equal(instance.invoke('Hash'),true);
  assert.equal(method('e\u0301','Normalize')(),'é');
  assert.equal(method('é','IsNormalized')(2),false);
  assert.equal(method('😀','IsNormalized')(),true);
  assert.throws(() => method('\ud800','Normalize')(), e => e.value.Name === 'ArgumentException');
  assert.throws(() => method('x','Normalize')(3), e => e.value.Name === 'ArgumentException');
});

test('Guid parses all standard formats and preserves canonical strings at the host boundary', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      Guid Read(string input,string spec) {
        var id = Guid.ParseExact(input, spec);
        if (!Guid.TryParseExact(id.ToString(spec), spec, out Guid again) || id != again) return Guid.Empty;
        if (!Guid.TryParse(input, out var other) || other.CompareTo(id) != 0) return Guid.Empty;
        return new Guid(input);
      }
      bool Invalid(string input,string spec) {
        if (Guid.TryParseExact(input,spec,out var result) || result != default(Guid)) return false;
        try { Guid.ParseExact(input,spec); } catch (FormatException) { return true; }
        return false;
      }
      string Format(string input) {
        var id = Guid.Parse(input);
        return $"{id:N}/" + string.Format("{0:B}", id) + "/" + id.ToString("P");
      }
    }`, 'Probe');
  const d = '00112233-4455-6677-8899-aabbccddeeff';
  const n = d.replaceAll('-','');
  const x = '{0x00112233,0x4455,0x6677,{0x88,0x99,0xaa,0xbb,0xcc,0xdd,0xee,0xff}}';
  for (const [spec,input] of Object.entries({D:d,N:n,b:'{'+d+'}',P:'('+d+')',X:x}))
    assert.equal(instance.invoke('Read',input.toUpperCase(),spec),d);
  assert.equal(instance.invoke('Format',d),n+'/{'+d+'}/('+d+')');
  for (const [input,spec] of [[d,'N'],[n,'D'],[d,''],[d,'Q'],[x.slice(1),'X'],['0'.repeat(2048),'N']])
    assert.equal(instance.invoke('Invalid',input,spec),true);
});

test('Guid constructors, byte order, typed equality and empty defaults', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      byte[] Bytes(bool big) {
        var id = new Guid(0x00112233,0x4455,0x6677,0x88,0x99,0xaa,0xbb,0xcc,0xdd,0xee,0xff);
        var data = id.ToByteArray(big);
        if (new Guid(data,big) != id || !(data is byte[])) return null;
        var copy = new byte[16];
        if (!id.TryWriteBytes(copy,big,out int written) || written != 16) return null;
        return copy;
      }
      bool Defaults() {
        var id = new Guid();
        Guid[] ids = new Guid[2];
        return id == default(Guid) && ids[1] == Guid.Empty && Guid.Empty.Equals(id)
          && !id.Equals(id.ToString()) && !id.ToString().Equals(id) && id.CompareTo(Guid.AllBitsSet) < 0
          && id is Guid && !(id is string) && id.GetType().Name == "Guid"
          && id.GetHashCode() == 0 && !id.TryWriteBytes(new byte[15]);
      }
      bool New() {
        var id = Guid.NewGuid();
        return id.Version == 4 && id.Variant >= 8 && id.Variant <= 11 && id != Guid.Empty;
      }
    }`, 'Probe');
  const ordered = Array.from({length:16},(_,i) => i*17);
  assert.deepEqual(instance.invoke('Bytes',true),ordered);
  assert.deepEqual(instance.invoke('Bytes',false),[51,34,17,0,85,68,119,102,...ordered.slice(8)]);
  assert.equal(instance.invoke('Defaults'),true);
  assert.equal(instance.invoke('New'),true);
});

test('CLR string lengths, literal replacements and ordinal comparisons', () => {
  const { string, StringComparison } = globals;
  assert.equal(string.IsNullOrEmpty(null), true);
  assert.equal(string.IsNullOrWhiteSpace(' \n '), true);
  assert.equal(string.Equals('DI', 'di', StringComparison.OrdinalIgnoreCase), true);
  assert.equal(string.Equals('DI', 'di', StringComparison.Ordinal), false);
  assert.equal(method('XyZ', 'StartsWith')('x', StringComparison.InvariantCultureIgnoreCase), true);
  assert.equal(method('xyz', 'Substring')(1,1), 'y');
  assert.equal(method('abcaaa', 'TrimEnd')(['a']), 'abc');
  assert.equal(method('abc', 'Remove')(1,1), 'ac');
  assert.equal(method('aaa', 'Replace')('a', '$&'), '$&$&$&');
  assert.throws(() => method('abc', 'Substring')(1,3), RangeError);
  assert.throws(() => classes.string('x', 1048577), RangeError);
  assert.throws(() => method('a'.repeat(1025), 'Replace')('a','b'.repeat(1024)), RangeError);
  assert.equal(member('', 'constructor'), undefined);
  assert.equal(member(1, 'toString'), undefined);
});

test('String search distinguishes comparison enums from offsets and bounds reverse matches', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Search {
      int[] Find() {
        string s = "abAba";
        return new[] {
          s.IndexOf("AB", StringComparison.OrdinalIgnoreCase),
          s.IndexOf("ab", 2, StringComparison.OrdinalIgnoreCase),
          s.IndexOf("ab", 2, 1, StringComparison.OrdinalIgnoreCase),
          s.LastIndexOf("AB", 2, StringComparison.OrdinalIgnoreCase),
          s.LastIndexOf("AB", 3, 2, StringComparison.OrdinalIgnoreCase),
          s.IndexOfAny(new[] {'A', 'b'}, 2, 2),
          s.LastIndexOfAny(new[] {'a', 'b'}, 3, 2)
        };
      }
    }`);
  assert.deepEqual(script.invoke('Find'), [0,2,-1,0,2,2,3]);
  assert.equal(method('abc', 'LastIndexOfAny')(['b'],2,1), -1);
  assert.equal(method('', 'LastIndexOf')(''), 0);
  assert.equal(method('', 'LastIndexOfAny')(['x']), -1);
  assert.throws(() => method('abc', 'IndexOfAny')(['a'],2,2), RangeError);
  assert.throws(() => method('abc', 'LastIndexOf')('x',1,3), RangeError);
  assert.throws(() => method('abc', 'IndexOfAny')(['ab']), TypeError);
});

test('string comparison overloads distinguish Turkish case mappings and ordinal literal replacement',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Globalization;
    class Text {
      string[] Run() {
        var tr = CultureInfo.GetCultureInfo("tr-TR");
        return new[] {
          "iIİı".Replace("i","!",true,tr),
          "iIİı".Replace("I","?",true,tr),
          "iIİı".Replace("I","?",false,tr),
          "iIİı".Replace("i","$&",StringComparison.OrdinalIgnoreCase),
          "aA-x".Replace("a",null,StringComparison.OrdinalIgnoreCase)
        };
      }
      bool Matches() {
        var tr = CultureInfo.GetCultureInfo("tr-TR");
        return "İstanbul".StartsWith("i",true,tr) && "kapı".EndsWith("I",true,tr)
          && string.Compare("ı","I",true,tr) == 0 && string.Compare("xı",1,"I",0,1,true,tr) == 0
          && !"İstanbul".StartsWith("i",StringComparison.OrdinalIgnoreCase);
      }
    }`);
  t.after(()=>script.dispose());
  assert.deepEqual(script.invoke('Run'),['!I!ı','i?İ?','i?İı','$&$&İı','-x']);
  assert.equal(script.invoke('Matches'),true);
});

test('invalid Replace and Split arguments raise catchable CLR exceptions with parameter names',()=>{
  const script = new CSharpInterpreter().create(`
    using System;
    class Text {
      string Run(int test) {
        try {
          if (test == 0) "abc".Replace("","x");
          if (test == 1) "abc".Replace(null,"x");
          if (test == 2) "abc".Split('a',-1);
          if (test == 3) "a".Split(',',(StringSplitOptions)4);
          if (test == 4) "abc".Replace("a","x",(StringComparison)6);
          if (test == 5) "abc".ReplaceLineEndings(null);
          return "missing";
        } catch (ArgumentException e) { return e.Name + "/" + e.ParamName; }
      }
    }`);
  const expected = ['ArgumentException/oldValue','ArgumentNullException/oldValue',
    'ArgumentOutOfRangeException/count','ArgumentException/options','ArgumentException/comparisonType',
    'ArgumentNullException/replacementText'];
  try { expected.forEach((value,i)=>assert.equal(script.invoke('Run',i),value)); }
  finally { script.dispose(); }
});

test('String.Split handles count, overlapping separators and trimmed empty fields', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Fields {
      string[] Keep(int n) => "a;;b;c".Split(';', n);
      string[] Trim() => " ::a::  --b::c  ".Split(new[]{"::","--"}, 2,
          StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
      string[] Overlap() => "a::b".Split(new string[]{":","::"}, StringSplitOptions.None);
      string[] Chars() => "a,b;c".Split(',', ';');
      string[] NullText() => "a b".Split((string)null, StringSplitOptions.None);
      string[] NullChars() => "a b".Split((char[])null, StringSplitOptions.None);
    }`);
  assert.deepEqual(script.invoke('Keep',0), []);
  assert.deepEqual(script.invoke('Keep',1), ['a;;b;c']);
  assert.deepEqual(script.invoke('Keep',2), ['a',';b;c']);
  assert.deepEqual(script.invoke('Trim'), ['a','b::c']);
  assert.deepEqual(script.invoke('Overlap'), ['a','','b']);
  assert.deepEqual(script.invoke('Chars'), ['a','b','c']);
  assert.deepEqual(script.invoke('NullText'), ['a b']);
  assert.deepEqual(script.invoke('NullChars'), ['a','b']);
});

test('String slicing, comparison, line endings and composite formatting support CLR overloads', () => {
  const script = new CSharpInterpreter({environment:{platform:'Win32NT'}}).create(`
    using System;
    class Text {
      string[] Render() => new[] {
        new string("abcd".ToCharArray(),1,2),
        string.Join("/", new[]{"a","b","c","d"},1,2),
        string.Format("{{{0 , -5 :D2}}}", 3),
        "a\\nb".ReplaceLineEndings(),
        "aA".Replace("a", "!", true, null)
      };
      bool Invalid() {
        try { string.Format("{1}", 0); return false; }
        catch (FormatException) { return true; }
      }
    }`);
  assert.deepEqual(script.invoke('Render'), ['bc','b/c','{03   }','a\r\nb','!!']);
  assert.equal(script.invoke('Invalid'), true);
  assert.equal(globals.String.Compare('abc',1,'BC',0,8,true), 0);
  assert.equal(globals.String.CompareOrdinal('abc',1,'bc',0,8), 0);
  assert.equal(globals.String.Copy(method('abc','Clone')()), 'abc');
  assert.equal(method('a\r\nb\u0085c\u2029d','ReplaceLineEndings')('$&'), 'a$&b$&c$&d');
  assert.throws(() => method('\n\n','ReplaceLineEndings')('x'.repeat(524289)), RangeError);
  assert.throws(() => globals.String.Join(',', ['a'],1,1), RangeError);
  assert.throws(() => globals.String.Format('{0}}',1), err => err.value.Name === 'FormatException');
});

test('CLR numeric rounding, parsing, byte order and overflow', () => {
  const { Convert, Math, BitConverter, uint, char, bool } = globals;
  assert.equal(Math.Round(1.125, 2), 1.12);
  assert.deepEqual([2.5, 3.5, -2.5, -3.5].map(Convert.ToInt32), [2, 4, -2, -4]);
  assert.equal(Convert.ToDouble('1.25E2'), 125);
  assert.equal(BitConverter.ToUInt32([0,255,255,255,255],1), 4294967295);
  assert.equal(char.IsWhiteSpace('\t'), true);
  assert.equal(bool.Parse(' False '), false);
  assert.throws(() => uint.Parse('-1'), e => e.value.Name === 'OverflowException');
  assert.throws(() => uint.Parse('1a'), e => e.value.Name === 'FormatException');
  assert.equal(format(254,'X4'),'00FE');
  assert.equal(format(1600.5,'n2'),'1,600.50');
});

test('Base64 and BitConverter share typed host view bounds without reading shadow accessors',t=>{
  const bytes = new Uint8Array([99,0,0,0,0,99]);
  const data = bytes.subarray(1,5);
  let touched = false;
  for (const key of ['length',Symbol.toStringTag]) Object.defineProperty(data,key,{get(){ touched=true; }});
  const script = new CSharpInterpreter({globals:{Data:data}}).create(`
    using System;
    class Codec {
      string RoundTrip() {
        if (!Convert.TryFromBase64String("AQIDBA==",Data,out var n) || n != 4) return "";
        var value = BitConverter.ToUInt32(Data,0);
        if (!BitConverter.TryWriteBytes(Data, value + 1U)) return "";
        return Convert.ToBase64String(Data);
      }
      bool TooLong() => Convert.TryFromBase64String("AQIDBAU=", Data, out _);
    }`);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('RoundTrip'),'AgIDBA==');
  assert.equal(script.invoke('TooLong'),false);
  assert.deepEqual([...bytes],[99,2,2,3,4,99]);
  assert.equal(touched,false);
});

test('byte codecs reject mismatched C# element types and readonly destinations',t=>{
  const script = new CSharpInterpreter().create(`
    using System;
    class Codec {
      bool WrongArray() => Convert.TryFromBase64String("YQ==",new int[1],out int count);
      bool WrongCount() => Convert.TryFromBase64String("YQ==",new byte[1],out long count);
      bool WrongText() => Convert.TryToBase64Chars(new byte[1],new byte[4],out int count);
      bool WrongBytes() => BitConverter.TryWriteBytes(new int[4],42);
      bool ReadOnly() {
        ReadOnlySpan<byte> dest = stackalloc byte[4];
        return BitConverter.TryWriteBytes(dest,42);
      }
      string Decode() => Convert.ToHexString(Convert.FromHexString(new char[]{'0','a'}));
    }`);
  t.after(()=>script.dispose());
  for (const name of ['WrongArray','WrongText','WrongBytes'])
    assert.throws(()=>script.invoke(name),/Incompatible array element type/);
  assert.throws(()=>script.invoke('WrongCount'),/Expected out int/);
  assert.throws(()=>script.invoke('ReadOnly'),/Read-only span/);
  assert.equal(script.invoke('Decode'),'0A');
});

test('BitConverter distinguishes a short span, an invalid index and insufficient array data',()=>{
  const {BitConverter} = globals;
  const failure = (name,param)=>error=>error.value.Name===name && error.value.ParamName===param;
  for (const key of ['ToUInt16','ToInt32','ToSingle','ToDouble','ToUInt64']) {
    assert.throws(()=>BitConverter[key]([0]),failure('ArgumentOutOfRangeException','value'));
    assert.throws(()=>BitConverter[key]([0],1),failure('ArgumentOutOfRangeException','startIndex'));
    assert.throws(()=>BitConverter[key]([0],0),failure('ArgumentException','value'));
  }
});

test('Convert hex round trips byte arrays, slices and UTF-8 input', () => {
  const { Convert } = globals;
  const bytes = Uint8Array.from({length:256},(_,i)=>i);
  const text = Convert.ToHexString(bytes);
  assert.equal(text.length,512);
  assert.equal(text.slice(0,8),'00010203');
  assert.equal(Convert.ToHexStringLower(bytes,252,4),'fcfdfeff');
  assert.equal(Convert.ToHexString(bytes,256,0),'');
  assert.deepEqual(Convert.FromHexString(text),[...bytes]);
  assert.deepEqual(Convert.FromHexString(''),[]);
  assert.deepEqual(Convert.FromHexString(new Uint8Array([48,102,70,97])),[15,250]);
  const script = new CSharpInterpreter().create(`
    using System;
    class Hex {
      string Slice() => Convert.ToHexString(new byte[] { 0, 10, 255, 34 }, 1, 2);
      string Lower() => Convert.ToHexStringLower(Convert.FromHexString("Ce09"u8));
      int Read() => BitConverter.ToUInt16(Convert.FromHexString("CDab"), 0);
      bool Invalid(string text) {
        try { Convert.FromHexString(text); return false; }
        catch (FormatException) { return true; }
      }
    }`);
  assert.equal(script.invoke('Slice'),'0AFF');
  assert.equal(script.invoke('Lower'),'ce09');
  assert.equal(script.invoke('Read'),0xabcd);
  for (const invalid of ['A','0x','-1',' A','AB\nC','ＦＦ']) assert.equal(script.invoke('Invalid',invalid),true);
});

test('Convert hex reports range, null, size and execution limits', () => {
  const { Convert } = globals;
  for (const [offset,length,param] of [[-1,1,'offset'],[0,-1,'length'],[2,0,'offset'],[1,1,'offset']])
    assert.throws(()=>Convert.ToHexString([0],offset,length),
      error=>error.value.Name === 'ArgumentOutOfRangeException' && error.value.ParamName === param);
  assert.throws(()=>Convert.ToHexString(null),error=>error.value.Name === 'ArgumentNullException');
  assert.throws(()=>Convert.FromHexString(null),error=>error.value.Name === 'ArgumentNullException');
  assert.throws(()=>Convert.ToHexString([256]),/Expected a byte/);
  assert.throws(()=>Convert.ToHexStringLower(new Uint8Array(524289)),/String limit/);
  assert.throws(()=>Convert.FromHexString('00'.repeat(524289)),/String limit/);
  const script = new CSharpInterpreter({maxSteps:50}).create(`
    class C { byte[] Decode(string value) => Convert.FromHexString(value); }
  `);
  assert.throws(()=>script.invoke('Decode','0F'.repeat(100)),/Step limit/);
});

test('CLR clocks interoperate with host dates and preserve UTC through arithmetic', () => {
  const { DateTime, TimeSpan, DateTimeKind } = globals;
  const date = classes.DateTime(1601, 1, 1, 0, 0, 0, 0, DateTimeKind.Utc);
  assert.equal(format(classes.DateTime(0), 'yyyy/MM/dd HH:mm:ss'), '0001/01/01 00:00:00');
  assert.equal(format(date, 'dd.MM.yyyy'), '01.01.1601');
  assert.equal(format(method(DateTime.UnixEpoch, 'AddHours')(-1), 'yyyy/MM/dd HH:mm:ss'), '1969/12/31 23:00:00');
  assert.equal(method(new Date(2026,0,1,7,4), 'ToString')('HH:mm'), '07:04');
  assert.equal(TimeSpan.FromMilliseconds(1500).TotalSeconds, 1.5);
  assert.throws(() => classes.DateTime(2026,2,29), RangeError);
});

test('Seeded Random is reproducible and upper bound is exclusive', () => {
  const a = classes.Random(11), b = classes.Random(11);
  for (let i=0; i<10; i++) {
    const n = a.Next(-3,4);
    assert.equal(n,b.Next(-3,4));
    assert.ok(n >= -3 && n < 4);
    const sample = a.NextSingle();
    assert.equal(sample, b.NextSingle());
    assert.ok(sample >= 0 && sample < 1);
  }
});

test('System works synchronously with script out parameters, typed catch and console capture', () => {
  let text = '';
  const c = new CSharpInterpreter({write: s => { text += s; }}).create(`
    using System;
    class C {
      int Read(string s) {
        if (int.TryParse(s, out int n)) {
          Console.Write("{0:X2}", n);
          Console.WriteLine(true);
          return n;
        }
        try { return Int32.Parse(s); }
        catch (FormatException e) { return -1; }
      }
    }`);
  assert.equal(c.invoke('Read','15'), 15);
  assert.equal(c.invoke('Read','bad'), -1);
  assert.equal(text, '0FTrue\n');
});

test('DateTime, numeric and string values compose in C# without host registrations', () => {
  const c = new CSharpInterpreter().create(`
    using System;
    class C {
      string Stamp(string id) {
        var date = new DateTime(1601, 1, 1, 0, 0, 0, 0, DateTimeKind.Utc);
        var label = date.AddHours(13).ToString("hh:mm tt");
        var code = Convert.ToInt32(id.Trim()).ToString("X4");
        return string.Concat(label, " ", code);
      }
    }`);
  assert.equal(c.invoke('Stamp',' 255 '), '01:00 PM 00FF');
});

// Reference results generated with .NET 11.0.0, CultureInfo.InvariantCulture.
test('Display formatting matches .NET for midpoint ties, signed zero, exponents and clock formats', () => {
  const values = [0.125, 1.125, 2.675, 1e9, -0, -0.00001, -1.125];
  assert.deepEqual(values.map(n => format(n, 'n2')),
    ['0.12','1.12','2.67','1,000,000,000.00','-0.00','-0.00','-1.12']);
  assert.deepEqual([0.00001, 0.0001, -0].map(n => format(n)), ['1E-05', '0.0001', '-0']);
  const d = classes.DateTime(2024, 2, 29, 17, 3, 7, 450);
  const specs = ['dd.MM.yyyy', 'hh:mm tt', 'HH:mm', 'MM.dd.yyyy', 'yyyy/MM/dd HH:mm:ss', ''];
  assert.deepEqual(specs.map(spec => format(d, spec)),
    ['29.02.2024','05:03 PM','17:03','02.29.2024','2024/02/29 17:03:07','02/29/2024 17:03:07']);
  assert.equal(format(classes.DateTime(0), 'hh:mm tt'), '12:00 AM');
  for (const [month, day] of [[3,11], [4,1], [10,28], [11,4]]) {
    const localNoon = classes.DateTime(2024,month,day,12,0,0);
    assert.equal(format(method(localNoon, 'AddHours')(-24), 'HH:mm'), '12:00');
    assert.equal(format(method(localNoon, 'AddDays')(-1), 'HH:mm'), '12:00');
  }
  assert.throws(() => method(classes.DateTime(0), 'AddDays')(-1), RangeError);
});

test('Floating point TryParse handles .NET invariant grouped numbers, infinity and NaN', () => {
  const c = new CSharpInterpreter().create(`
    class C {
      float Read(string s) {
        if (float.TryParse(s, out float value)) return value;
        return -42;
      }
    }`);
  const cases = ['NaN', 'Infinity', '-Infinity', '1,250', '1.2e7', '12.12345', '1e99999', '-0', 'invalid'];
  assert.deepEqual(cases.map(s => c.invoke('Read', s)),
    [NaN, Infinity, -Infinity, 1250, 12000000, Math.fround(12.12345), Infinity, -0, -42]);
});

test('Seeded Random matches .NET for consecutive integer, double, single and ranged draws', () => {
  for (const [seed, integer, double, single, last] of [
    [0, 1559595546, 0.8173253595909687, 0.7680227, 52],
    [1, 534011718, 0.11074397718102856, 0.46701068, 167],
    [123, 2114319875, 0.9078153231683258, 0.74354553, 188],
    [999, 1351050993, 0.9425243320607228, 0.057025176, 61],
    [-1, 534011718, 0.11074397718102856, 0.46701068, 167],
  ]) {
    const r = classes.Random(seed);
    assert.deepEqual([r.Next(), r.NextDouble(), r.NextSingle(), r.Next(-1,1), r.Next(0,255)],
      [integer, double, Math.fround(single), 0, last]);
  }
});

test('Join accepts a deferred projection, including an empty first item', async () => {
  const c = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class C {
      string Run() {
        var labels = new string[] { "", "AB", "CD" };
        return string.Join(";", labels.Select(s => s.ToLower()));
      }
    }`);
  assert.equal(c.invoke('Run'), ';ab;cd');
});

test('MemoryExtensions searches vectors, managed stack spans and array slices',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      object Run() {
        int[] data = { 7,1,7,3 };
        Span<int> stack = stackalloc int[] { 1,7 };
        ReadOnlySpan<int> slice = data.AsSpan(1,2);
        return new object[] { MemoryExtensions.Contains<int>(data,3),MemoryExtensions.Min<int>(data),
          MemoryExtensions.Max<int>(stack),MemoryExtensions.Contains<int>(slice,3),
          MemoryExtensions.SequenceEqual<int>(slice,stack),slice.Contains(1),stack.Min(),
          MemoryExtensions.ContainsAny<int>(data,4,7),MemoryExtensions.IndexOf<int>(data,stack),
          MemoryExtensions.LastIndexOf<int>(data,7),MemoryExtensions.Count<int>(data,7),
          MemoryExtensions.Count<int>(new[]{1,1,1,1,1},new[]{1,1}),
          MemoryExtensions.StartsWith<int>(data,new[]{7,1}),MemoryExtensions.EndsWith<int>(data,3) };
      }
    }`);
  try { assert.deepEqual(instance.invoke('Run'),[true,1,7,false,true,true,1,true,1,2,2,2,true,true]); }
  finally { instance.dispose(); }
});

test('MemoryExtensions observes backing storage and checks read-only and out-of-range views',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      int Run() {
        int[] data = { 4,1,7,3 };
        var slice = MemoryExtensions.AsSpan<int>(data,1,2);
        ReadOnlySpan<int> view = data;
        slice[0] = 6;
        return data[1]*100+view.Slice(1,2).Min();
      }
      bool Invalid() {
        try { new[]{1}.AsSpan(0,2); }
        catch (ArgumentOutOfRangeException) { return true; }
        return false;
      }
      void ReadOnly() { ReadOnlySpan<int> view = new[]{1}; view[0]=2; }
    }`);
  try {
    assert.equal(instance.invoke('Run'),606);
    assert.equal(instance.invoke('Invalid'),true);
    assert.throws(()=>instance.invoke('ReadOnly'),/assignment|read.only/i);
  } finally { instance.dispose(); }
});

test('MemoryExtensions retains typed extrema and handles nulls, NaN and empty spans',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      object Run() {
        bool caught = false;
        try { MemoryExtensions.Min<int>(new int[0]); }
        catch (InvalidOperationException) { caught = true; }
        var data = new[]{1d,double.NaN,-2d};
        return new object[] { caught, MemoryExtensions.Min<int?>(new int?[0]),
          MemoryExtensions.Min<int?>(new int?[]{null,3,2}), MemoryExtensions.Min<string>(new string[]{null,"b","a"}),
          MemoryExtensions.Min<double>(data),MemoryExtensions.Max<double>(data),
          MemoryExtensions.Min<long>(new long[]{3,1}).GetType().Name,
          MemoryExtensions.LastIndexOf<int>(new[]{1,2},new int[0]),
          MemoryExtensions.Contains<string>(new[]{"ABC"},"abc",StringComparer.OrdinalIgnoreCase) };
      }
    }`);
  try { assert.deepEqual(instance.invoke('Run'),[true,null,2,'a',NaN,1,'Int64',2,true]); }
  finally { instance.dispose(); }
});

test('MemoryExtensions charges scans to the budget and does not invoke host array accessors',()=>{
  const instance = new CSharpInterpreter({maxSteps:100}).create(`
    using System;
    class Probe {
      bool First(int[] data) => MemoryExtensions.Contains<int>(data,1);
      int Last(int[] data) => MemoryExtensions.Min<int>(data);
      int View(int[] data) => data.AsSpan()[0];
    }`);
  try {
    const data = Array(500).fill(1);
    assert.equal(instance.invoke('First',data),true);
    assert.throws(()=>instance.invoke('Last',data),/Step limit/);
    const malicious = [];
    Object.defineProperty(malicious,0,{get:()=>{throw new Error('Host getter invoked');}});
    for (const method of ['Last','View']) assert.throws(()=>instance.invoke(method,malicious),/Expected array data/);
  } finally { instance.dispose(); }
});

test('Read-only character slices, split options and whitespace share CLR string semantics', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class C {
      string Wrap(string data) {
        var slice = MemoryExtensions.AsSpan(data, 0, data.Length - 1);
        var parts = slice.Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        return string.Concat("{", string.Join(",", parts), "}");
      }
    }`);
  assert.equal(script.invoke('Wrap', ' A ; ;B;;'), '{A,B}');
  assert.equal(globals.char.IsWhiteSpace('\u0085'), true);
  assert.equal(globals.char.IsWhiteSpace('\ufeff'), false);
  assert.equal(globals.string.IsNullOrWhiteSpace('\u0085'), true);
  assert.deepEqual(method('abc', 'Split')(''), ['abc']);
  assert.deepEqual(method('a;b;', 'Split')(';'), ['a','b','']);
});

test('DateTime supports ISO round trips, exact timestamps, month boundaries and tick arithmetic', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Clock {
      string RoundTrip(string input) {
        if (!DateTime.TryParse(input, null, 128, out DateTime stamp)) return "bad";
        return stamp.AddMonths(1).AddTicks(1).ToString("O");
      }
      string Exact(string input) {
        if (!DateTime.TryParseExact(input, "dd-MM-yyyy HH:mm:ss.fff", null, 0, out DateTime stamp)) return "bad";
        return stamp.ToString("yyyyMMdd");
      }
      double Elapsed() {
        var stamp = DateTime.UnixEpoch;
        var end = stamp + TimeSpan.FromSeconds(81.25);
        return (end - stamp).TotalMilliseconds;
      }
    }`);
  assert.equal(script.invoke('RoundTrip','2024-01-31T12:23:34.4567890Z'), '2024-02-29T12:23:34.4567891Z');
  assert.equal(script.invoke('RoundTrip','2024-02-30'), 'bad');
  assert.equal(script.invoke('Exact','29-02-2024 12:00:00.123'), '20240229');
  assert.equal(script.invoke('Exact','29-02-2024 12:00:00'), 'bad');
  assert.equal(script.invoke('Elapsed'), 81250);
  assert.equal(globals.DateTime.DaysInMonth(2100, 2), 28);
  assert.equal(format(globals.DateTime.ParseExact('April 2025', 'MMMM yyyy'), 'MMMM yyyy'), 'April 2025');
});

test('TimeSpan handles clock intervals, escaped format strings and subtraction', () => {
  const script = new CSharpInterpreter().create(String.raw`
    using System;
    class Interval {
      string Duration(string value) {
        if (!TimeSpan.TryParse(value, out TimeSpan span)) return "bad";
        var delta = span - TimeSpan.FromSeconds(1);
        return delta.ToString(@"d\.hh\:mm\:ss");
      }
    }`);
  assert.equal(script.invoke('Duration', '1.04:01:00'), '1.04:00:59');
  assert.equal(script.invoke('Duration', '05:30'), '0.05:29:59');
  assert.equal(script.invoke('Duration', '04:60'), 'bad');
  assert.equal(format(globals.TimeSpan.Parse('-00:00:01.3333333')), '-00:00:01.3333333');
});

test('DateTimeOffset preserves Unix milliseconds and floors negative Unix seconds', () => {
  const offset = globals.DateTimeOffset.FromUnixTimeMilliseconds(-1);
  assert.equal(offset.ToUnixTimeSeconds(), -1);
  assert.equal(offset.ToUnixTimeMilliseconds(), -1);
  assert.equal(format(offset.UtcDateTime,'o'), '1969-12-31T23:59:59.9990000Z');
  assert.equal(format(offset.DateTime,'o'), '1969-12-31T23:59:59.9990000');
  assert.equal(format(method(offset.LocalDateTime,'ToUniversalTime')(),'o'), format(offset.UtcDateTime,'o'));
  assert.equal(method(globals.DateTime.UnixEpoch,'AddTicks')(-1).getTime(), -1);
});

test('Conversions preserve binary floating values and validate base64, hex, GUIDs and integer range', () => {
  const { Convert, BitConverter, double } = globals;
  assert.equal(Convert.ToByte('ff', 16), 255);
  assert.equal(Convert.ToBase64String([0,255,1]), 'AP8B');
  assert.deepEqual(Convert.FromBase64String('A P8B'), [0,255,1]);
  assert.throws(() => Convert.FromBase64String('bad'), /Invalid base64/);
  assert.equal(BitConverter.ToSingle([0,0,128,63]), 1);
  assert.equal(BitConverter.ToDouble([0,0,0,0,0,0,240,63]), 1);
  assert.equal(BitConverter.ToInt64(Array(8).fill(255)), -1);
  assert.equal(BitConverter.ToUInt64(Array(8).fill(255)), 18446744073709551615n);
  assert.equal(double.IsFinite(Infinity), false);
  const c = new CSharpInterpreter().create(`
    using System;
    class TypeChecks {
      string Id(string s) => Guid.TryParse(s, out Guid g) ? g.ToString("N") : "bad";
      int Change() => (int)Convert.ChangeType("17", typeof(int));
    }`);
  assert.equal(c.invoke('Id','DEADBEEF-0000-0000-0000-000000000000'), 'deadbeef000000000000000000000000');
  assert.equal(c.invoke('Id','bad'), 'bad');
  assert.equal(c.invoke('Change'), 17);
});

test('Calendar methods cooperate with optional globalization metadata', async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Globalization;
    class Calendar {
      bool Run() {
        var date = new DateTime(2024, 3, 10);
        var label = date.ToString("MMMM yyyy", CultureInfo.CurrentCulture);
        var month = DateTime.ParseExact(label, "MMMM yyyy", CultureInfo.CurrentCulture);
        return date.DayOfWeek == DayOfWeek.Sunday && month.Month == 3 && month.Day == 1;
      }
    }`);
  assert.equal(script.invoke('Run'), true);
});

test('SuppressFinalize validates its argument without executing a destructor',()=>{
  const app = new CSharpInterpreter().create(`
    using System;
    class Example {
      int calls;
      ~Example() { calls++; }
      int Run() {
        GC.SuppressFinalize(this);
        GC.SuppressFinalize(this);
        try { GC.SuppressFinalize(null); }
        catch (ArgumentNullException ex) { return calls + (ex.ParamName=="obj" ? 7 : 0); }
        return -1;
      }
    }`);
  assert.equal(app.invoke('Run'),7);
  app.dispose();
});

const environmentSource = `
  using System;
  class HostInfo {
    string Name() => Environment.MachineName;
    string Line() => System.Environment.NewLine;
    bool Unix() => Environment.OSVersion.Platform == PlatformID.Unix;
    int Platform() => (int)System.Environment.OSVersion.Platform;
    void Print() => Console.WriteLine(Name());
    object Invalid() => Environment.GetEnvironmentVariable("SECRET");
    void Rename() { Environment.MachineName = "replacement"; }
    void ChangePlatform() { Environment.OSVersion.Platform = PlatformID.Unix; }
  }`;

test('Environment exposes only configured virtual host properties and a portable newline', () => {
  const script = new CSharpInterpreter().create(environmentSource);
  assert.equal(script.invoke('Line'), '\n');
  assert.throws(() => script.invoke('Name'), /environment\.machineName/);
  assert.throws(() => script.invoke('Unix'), /environment\.platform/);
  assert.throws(() => script.invoke('Invalid'), /Unavailable/);
  assert.throws(() => new CSharpInterpreter({environment:{machineName:42}}), /machineName/);
  for (const platform of ['constructor', '__proto__', 'Linux', false, null])
    assert.throws(() => new CSharpInterpreter({environment:{platform}}), /environment\.platform/);
});

test('Environment is immutable per interpreter and determines Console.WriteLine terminators', async () => {
  const environment = { machineName: 'HMI-01', platform: 'Win32NT' };
  const writes = [];
  const windows = new CSharpInterpreter({environment, write: s => writes.push(s)});
  environment.platform = 'Unix';
  environment.machineName = 'HMI-02';
  const first = windows.create(environmentSource);
  const second = await new CSharpInterpreter({environment, write: s => writes.push(s)}).createAsync(environmentSource);
  assert.equal(first.invoke('Unix'), false);
  assert.equal(first.invoke('Platform'), 2);
  assert.equal(first.invoke('Line'), '\r\n');
  assert.equal(second.invoke('Unix'), true);
  assert.equal(second.invoke('Platform'), 4);
  assert.throws(() => first.invoke('Rename'), /Read-only/);
  assert.throws(() => first.invoke('ChangePlatform'), /Read-only/);
  first.invoke('Print');
  second.invoke('Print');
  assert.deepEqual(writes, ['HMI-01\r\n', 'HMI-02\n']);
});

test('Version parsing preserves omitted fields and compares numeric components', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Versions {
      string Inspect(string input) {
        if (!Version.TryParse(input, out var v)) return v == null ? "invalid" : "wrong";
        return $"{v} [{v.Major},{v.Minor},{v.Build},{v.Revision}]";
      }
      bool Compare() {
        var a = new Version(1, 10);
        var b = System.Version.Parse("1.10.0");
        var c = new Version("1.10.0.0");
        return a > new Version(1, 9) && b > a && b < c && c != b
          && c == new Version(1,10,0,0) && b.Equals(new Version("1.10.0"))
          && a.CompareTo(b) < 0 && c.ToString(2) == "1.10";
      }
    }`);
  assert.equal(script.invoke('Inspect','01.2'), '1.2 [1,2,-1,-1]');
  assert.equal(script.invoke('Inspect','3.4.5.6'), '3.4.5.6 [3,4,5,6]');
  for (const text of [null, '', '12', '1.', '.1', '1.0-beta', '1.2.-1', '1.2.3.4.5', '2147483648.0'])
    assert.equal(script.invoke('Inspect',text),'invalid');
  assert.equal(script.invoke('Compare'), true);
});

test('Stopwatch accumulates only running intervals and supports repeated Start and Stop', async () => {
  const { diagnostics } = await import('../src/clr/diagnostics.js');
  let ms = 0;
  const { Stopwatch } = diagnostics({now: () => ms}).globals;
  const timer = Stopwatch.StartNew();
  ms = 12.5;
  timer.Start();
  ms = 18.75;
  timer.Stop();
  ms = 30;
  timer.Stop();
  assert.equal(timer.ElapsedMilliseconds, 18);
  assert.equal(timer.Elapsed.TotalMilliseconds, 18.75);
  assert.equal(timer.IsRunning, false);
  timer.Start();
  ms = 31.25;
  assert.equal(timer.Elapsed.TotalMilliseconds, 20);
  timer.Restart();
  ms = 33.25;
  assert.equal(timer.Elapsed.TotalMilliseconds, 2);
  timer.Reset();
  assert.equal(timer.IsRunning, false);
  assert.equal(timer.Elapsed.Ticks, 0);
});

test('Optional Diagnostics supports Debug output and Stopwatch without process access', async () => {
  const lines = [];
  const script = await new CSharpInterpreter({
    write: text => lines.push(text), environment: {platform:'Win32NT'},
  }).createAsync(`
    using System.Diagnostics;
    class Measure {
      bool Run() {
        var watch = Stopwatch.StartNew();
        Debug.WriteLine("active");
        watch.Stop();
        var other = new Stopwatch();
        return !watch.IsRunning && watch.Elapsed.TotalSeconds >= 0 && other.ElapsedMilliseconds == 0;
      }
      void Invalid() { Process.GetCurrentProcess(); }
    }`);
  assert.equal(script.invoke('Run'), true);
  assert.deepEqual(lines, ['active\r\n']);
  assert.throws(() => script.invoke('Invalid'), /Unavailable/);
});

test('Debug and Trace separate informational output from failed assertions and warnings',async t=>{
  const output = [], errors = [];
  const instance = await new CSharpInterpreter({
    write:s=>output.push(s),writeError:s=>errors.push(s),environment:{platform:'Win32NT'}
  }).createAsync(`
    using System.Diagnostics;
    class Probe {
      int Check() {
        Debug.Assert(true,"ignored");
        Trace.Assert(true);
        Debug.Assert(false,"count","expected {0:D2}",3);
        Debug.Fail("failure","detail");
        Trace.Assert(false);
        Trace.Fail("bad state");
        Trace.TraceWarning("warm {0}",42);
        Trace.TraceError("bad {0}","input");
        Trace.TraceInformation("done {0}",true);
        Trace.Flush();
        return 7;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Check'),7);
  assert.deepEqual(errors,[
    'Fail: count expected 03\r\n','Fail: failure detail\r\n','Fail: Assertion failed.\r\n',
    'Fail: bad state\r\n','Warning: warm 42\r\n','Error: bad input\r\n'
  ]);
  assert.deepEqual(output,['Information: done True\r\n']);
});

test('diagnostic writes preserve categories, conditional output and declared formatting widths',async t=>{
  const output = [];
  const instance = await new CSharpInterpreter({write:s=>output.push(s)}).createAsync(`
    using System.Diagnostics;
    class Probe {
      void Log() {
        long n = -1;
        Debug.Write("part");
        Debug.WriteLine("ready","state");
        Debug.WriteLine("{0:X}",n);
        Debug.Print("{0:D3} {1}",new object[] { 7, "files" });
        Trace.WriteIf(false,"ignored");
        Debug.WriteLineIf(false,"ignored");
        Trace.WriteIf(true,12,"count");
        Debug.WriteLineIf(true,"!");
        Trace.WriteLine("stop");
        Trace.TraceError("fallback");
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  instance.invoke('Log');
  assert.deepEqual(output,['part','state: ready\n','FFFFFFFFFFFFFFFF\n','007 files\n',
    'count: 12','!\n','stop\n','Error: fallback\n']);
});

test('diagnostics do not invoke host coercion or untrusted params array accessors',async t=>{
  let touched = false;
  const fake = {toString(){touched=true; return 'bad';}};
  const args = Object.defineProperty([],0,{get(){touched=true; return fake;}});
  const instance = await new CSharpInterpreter({globals:{Fake:fake,Args:args}}).createAsync(`
    using System.Diagnostics;
    class Probe {
      void Failures() { Debug.Assert(false); Trace.Fail("bad"); Trace.TraceError("error"); }
      void Skip() { Debug.Assert(true,"skipped","{0}",Args); Trace.WriteLineIf(false,Fake); }
      void Format() => Trace.TraceError("{0}",Args);
      void Write() => Debug.WriteLine(Fake);
      void Access() => Trace.Listeners.Clear();
    }`,'Probe');
  t.after(()=>instance.dispose());
  instance.invoke('Failures');
  instance.invoke('Skip');
  assert.throws(()=>instance.invoke('Format'),/argument data/);
  assert.throws(()=>instance.invoke('Write'),/scalar value/);
  assert.throws(()=>instance.invoke('Access'),/Unavailable/);
  assert.equal(touched,false);
});

test('Int64 and UInt64 parsing preserves every bit and resets failed out parameters', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Limits {
      long Signed(string s) => long.Parse(s);
      ulong Unsigned(string s) => UInt64.Parse(s);
      long SignedOrZero(string s) { Int64.TryParse(s, out long value); return value; }
      ulong UnsignedOrZero(string s) { ulong.TryParse(s, out ulong value); return value; }
      bool Bounds() => long.MinValue < 0 && long.MaxValue == Int64.Parse("9223372036854775807")
                     && ulong.MinValue == 0 && UInt64.MaxValue == ulong.Parse("18446744073709551615");
    }`);
  assert.equal(script.invoke('Bounds'), true);
  assert.equal(script.invoke('Signed',' -9223372036854775808 '), -9223372036854775808n);
  assert.equal(script.invoke('Signed','+9007199254740991'), Number.MAX_SAFE_INTEGER);
  assert.equal(script.invoke('Signed','-9007199254740992'), -9007199254740992n);
  assert.equal(script.invoke('Unsigned','0009007199254740993'), 9007199254740993n);
  assert.equal(script.invoke('SignedOrZero','9223372036854775807'), 9223372036854775807n);
  assert.equal(script.invoke('UnsignedOrZero','18446744073709551615'), 18446744073709551615n);
  for (const [name,text] of [['Signed','9223372036854775808'], ['Signed','-9223372036854775809'],
    ['Unsigned','-1'], ['Unsigned','18446744073709551616'], ['Unsigned','9'.repeat(10000)]]) {
    assert.equal(script.invoke(name+'OrZero',text), 0);
    assert.throws(() => script.invoke(name,text), error => error.value.Name === 'OverflowException');
  }
  assert.equal(script.invoke('UnsignedOrZero',null), 0);
  assert.equal(script.invoke('SignedOrZero','1.2'), 0);
});

test('Convert handles signed two’s complement and unsigned bounds in bases 2, 8, 10 and 16', () => {
  const { Convert } = globals;
  const max = 18446744073709551615n;
  for (const radix of [2,8,16]) {
    assert.equal(Convert.ToInt64(max.toString(radix), radix), -1);
    assert.equal(Convert.ToInt64((1n << 63n).toString(radix), radix), -9223372036854775808n);
    assert.equal(Convert.ToUInt64(max.toString(radix), radix), max);
    assert.throws(() => Convert.ToUInt64((max+1n).toString(radix), radix), e => e.value.Name === 'OverflowException');
  }
  assert.equal(Convert.ToUInt64('18446744073709551615',10), max);
  assert.equal(Convert.ToUInt64('+0xFF',16), 255);
  assert.equal(Convert.ToInt64(-2.5), -2);
  assert.equal(Convert.ToInt64(-3.5), -4);
  assert.equal(Convert.ToUInt64(9007199254740992), 9007199254740992n);
  assert.equal(Convert.ToString(max), '18446744073709551615');
  assert.equal(Convert.ToString(-9223372036854775808n,16), '8000000000000000');
  assert.throws(() => Convert.ToInt64(max), e => e.value.Name === 'OverflowException');
  assert.throws(() => Convert.ToInt64(Infinity), e => e.value.Name === 'OverflowException');
  assert.throws(() => Convert.ToUInt64(-1n), e => e.value.Name === 'OverflowException');
  assert.throws(() => Convert.ToInt64('2',2), e => e.value.Name === 'FormatException');
  assert.throws(() => Convert.ToInt64('-1',16), e => e.value.Name === 'ArgumentException');
  assert.throws(() => Convert.ToInt64('1',3), e => e.value.Name === 'ArgumentException');
});

test('BitConverter preserves signed, unsigned and compact Int64 widths in little-endian arrays', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Bits {
      byte[] Bytes(long value) => BitConverter.GetBytes(value);
      byte[] Signed() => BitConverter.GetBytes(long.Parse("-1"));
      byte[] Unsigned() => BitConverter.GetBytes(Convert.ToUInt64("1"));
      long Character() => Convert.ToInt64('9');
      long SignedRead(byte[] bytes) => BitConverter.ToInt64(bytes,1);
      ulong UnsignedRead(byte[] bytes) => BitConverter.ToUInt64(bytes,1);
      string Hex(long value) => Convert.ToString(value,16);
    }`);
  assert.deepEqual(script.invoke('Bytes', -9223372036854775808n), [0,0,0,0,0,0,0,128]);
  assert.deepEqual(script.invoke('Bytes', 42), [42,0,0,0,0,0,0,0]);
  assert.deepEqual(script.invoke('Signed'), Array(8).fill(255));
  assert.deepEqual(script.invoke('Unsigned'), [1,0,0,0,0,0,0,0]);
  assert.equal(script.invoke('Character'), 57);
  assert.equal(script.invoke('Hex', -1), 'ffffffffffffffff');
  assert.equal(script.invoke('SignedRead', [1,0,0,0,0,0,0,0,128]), -9223372036854775808n);
  assert.equal(script.invoke('UnsignedRead', Array(9).fill(255)), 18446744073709551615n);
  assert.equal(script.invoke('SignedRead', Array(9).fill(255)), -1);
});

test('DateTime tick values remain exact across construction, parsing, arithmetic and formatting', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class ClockTicks {
      long RoundTrip(long ticks) => new DateTime(ticks).Ticks;
      long Parsed(string s) {
        if (!DateTime.TryParse(s, null, 128, out DateTime stamp)) return -1;
        return stamp.Ticks;
      }
      string Format(long ticks) => new DateTime(ticks, DateTimeKind.Utc).ToString("O");
      long Shift(long n) => DateTime.UnixEpoch.AddTicks(n).Ticks;
      long LastTick() => DateTime.MaxValue.Ticks;
      long Delta() => (DateTime.MaxValue - DateTime.MinValue).Ticks;
      bool Distinct() => DateTime.UnixEpoch != DateTime.UnixEpoch.AddTicks(1);
    }`);
  const epoch = 621355968000000000n, last = 3155378975999999999n;
  assert.equal(script.invoke('RoundTrip', 1), 1);
  assert.equal(script.invoke('RoundTrip', Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  for (const ticks of [9007199254740992n, epoch - 1n, epoch, epoch + 1n, last])
    assert.equal(script.invoke('RoundTrip', ticks), ticks);
  // These wall-clock times fall into spring-forward gaps in Berlin and New York.
  for (const day of [10,31]) {
    const ticks = epoch + BigInt(Date.UTC(2024,2,day,2,30)) * 10000n + 42n;
    assert.equal(script.invoke('RoundTrip', ticks), ticks);
  }
  assert.equal(script.invoke('Parsed', '1970-01-01T00:00:00.1234567Z'), epoch + 1234567n);
  assert.equal(script.invoke('Format', epoch - 1n), '1969-12-31T23:59:59.9999999Z');
  assert.equal(script.invoke('Format', last), '9999-12-31T23:59:59.9999999Z');
  assert.equal(script.invoke('Shift', -epoch), 0);
  assert.equal(script.invoke('Shift', last - epoch), last);
  assert.equal(script.invoke('LastTick'), last);
  assert.equal(script.invoke('Delta'), last);
  assert.equal(script.invoke('Distinct'), true);
  assert.throws(() => script.invoke('RoundTrip', last + 1n), /Invalid DateTime ticks/);
});

test('TimeSpan preserves signed tick limits, addition, components and exact fractional seconds', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Intervals {
      long Parse(string value) => TimeSpan.Parse(value).Ticks;
      string Max() => TimeSpan.MaxValue.ToString();
      string Min() => TimeSpan.MinValue.ToString();
      long Add(long a, long b) => (TimeSpan.FromTicks(a) + new TimeSpan(b)).Ticks;
      long Remaining() => (TimeSpan.MaxValue - TimeSpan.FromTicks(1)).Ticks;
      long WholeSeconds() => TimeSpan.FromSeconds(922337203685L).Ticks;
      bool Try(string input) => TimeSpan.TryParse(input, out var value);
    }`);
  const max = 9223372036854775807n, min = -9223372036854775808n;
  assert.equal(script.invoke('Max'), '10675199.02:48:05.4775807');
  assert.equal(script.invoke('Min'), '-10675199.02:48:05.4775808');
  assert.equal(script.invoke('Parse', '10675199.02:48:05.4775807'), max);
  assert.equal(script.invoke('Parse', '-10675199.02:48:05.4775808'), min);
  assert.equal(script.invoke('Try', '10675199.02:48:05.4775808'), false);
  assert.equal(script.invoke('Add', min, max), -1);
  assert.equal(script.invoke('Add', min, 1), min + 1n);
  assert.equal(script.invoke('Remaining'), max - 1n);
  assert.equal(script.invoke('WholeSeconds'), 9223372036850000000n);
  assert.throws(() => script.invoke('Add', max, 1), error => error.value.Name === 'OverflowException');
  assert.throws(() => script.invoke('Add', min, -1), error => error.value.Name === 'OverflowException');
});

test('Decimal.GetBits preserves signed words, scale, negative zero and 96-bit limits', () => {
  const { Decimal } = globals;
  const max = '79228162514264337593543950335';
  assert.equal(Decimal.MaxValue.toString(), max);
  assert.equal(Decimal.MinValue.toString(), '-' + max);
  assert.deepEqual(Decimal.GetBits(Decimal.MaxValue), [-1,-1,-1,0]);
  assert.deepEqual(Decimal.GetBits(Decimal.MinValue), [-1,-1,-1,-2147483648]);
  const words = [123400,-1,42,-2147221504];
  assert.deepEqual(Decimal.GetBits(classes.Decimal(words)), words);
  assert.deepEqual(Decimal.GetBits(classes.decimal(0,0,0,true,2)), [0,0,0,-2147352576]);
  assert.equal(classes.decimal(123400,0,0,true,4).toString(), '-12.3400');
  assert.equal(classes.decimal().toString(), '0');
  assert.throws(() => classes.Decimal([0,0,0,1]), e => e.value.Name === 'ArgumentException');
  assert.throws(() => classes.Decimal([0,0,0,29<<16]), e => e.value.Name === 'ArgumentException');
  assert.throws(() => classes.decimal(0,0,0,true,29), e => e.value.Name === 'ArgumentOutOfRangeException');
  assert.throws(() => Decimal.Add(Decimal.MaxValue, Decimal.One), e => e.value.Name === 'OverflowException');
});

test('Decimal conversions distinguish truncation from nearest-even rounding without precision loss', () => {
  const { Decimal, Convert, Math } = globals;
  const exact = '18,446,744,073,709,551,615.49';
  const value = Convert.ToDecimal(exact);
  assert.equal(value.toString(), '18446744073709551615.49');
  assert.equal(Convert.ToUInt64(value), 18446744073709551615n);
  assert.equal(Convert.ToDecimal(18446744073709551615n).toString(), '18446744073709551615');
  assert.equal(Decimal.ToUInt64(Decimal.Parse('18446744073709551615.9')), 18446744073709551615n);
  assert.throws(() => Convert.ToUInt64(Decimal.Parse('18446744073709551615.5')), e => e.value.Name === 'OverflowException');
  assert.equal(Decimal.ToInt32(Decimal.Parse('-3.9')), -3);
  assert.equal(Convert.ToInt32(Decimal.Parse('-3.5')), -4);
  assert.equal(Convert.ToInt32(Decimal.Parse('-2.5')), -2);
  assert.equal(Decimal.Subtract(Decimal.One, Decimal.MinusOne).toString(), '2');
  assert.equal(Decimal.Divide(Decimal.One, Decimal.Parse('4')).toString(), '0.25');
  assert.equal(Math.Sign(Decimal.Parse('-0.00')), 0);
  assert.equal(Math.Abs(Decimal.Parse('-1.2300')).toString(), '1.2300');
  assert.equal(Math.Ceiling(Decimal.Parse('-1.0001')).toString(), '-1');
  assert.equal(Math.Floor(Decimal.Parse('-1.0001')).toString(), '-2');
  assert.equal(Math.Truncate(Decimal.Parse('-2.01')).toString(), '-2');
  assert.equal(Math.Max(Decimal.MinValue, Decimal.MaxValue).toString(), Decimal.MaxValue.toString());
  assert.equal(Math.Max(Decimal.Parse('1.0'), Decimal.Parse('1.000')).toString(), '1.0');
  assert.equal(Math.Min(Decimal.Parse('1.0'), Decimal.Parse('1.000')).toString(), '1.000');
  assert.equal(Math.Clamp(value, Decimal.Zero, Decimal.One).toString(), '1');
  assert.equal(Convert.ToDouble(Decimal.Parse('1.125')), 1.125);
  assert.equal(Convert.ToDecimal(true).toString(), '1');
  assert.equal(Convert.ToBoolean(Decimal.Zero), false);
});

test('Decimal.TryParse, constructors and midpoint overloads dispatch in interpreted C#', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Scaled {
      decimal Parse(string s) {
        decimal.TryParse(s, out decimal amount);
        return amount;
      }
      decimal Rounded() => Math.Round(decimal.Parse("-2.5"), MidpointRounding.AwayFromZero);
      decimal Directed() => decimal.Round(Decimal.Parse("-2.31"), 1, MidpointRounding.ToNegativeInfinity);
      decimal Even() => decimal.Round(decimal.Parse("12.345"), 2);
      decimal Rebuild() => new decimal(Decimal.GetBits(new Decimal(23450,0,0,true,3)));
      int Truncated() => decimal.ToInt32(Decimal.Parse("-3.75"));
      int RoundedInteger() => Convert.ToInt32(Decimal.Parse("-3.75"));
      double Floating() => Math.Round(-2.5, MidpointRounding.AwayFromZero);
    }`);
  assert.equal(script.invoke('Parse',' 1,234.5600- ').toString(), '-1234.5600');
  assert.equal(script.invoke('Parse','79228162514264337593543950336').toString(), '0');
  assert.equal(script.invoke('Parse','1E2').toString(), '0');
  assert.equal(script.invoke('Rounded').toString(), '-3');
  assert.equal(script.invoke('Directed').toString(), '-2.4');
  assert.equal(script.invoke('Even').toString(), '12.34');
  assert.equal(script.invoke('Rebuild').toString(), '-23.450');
  assert.equal(script.invoke('Truncated'), -3);
  assert.equal(script.invoke('RoundedInteger'), -4);
  assert.equal(script.invoke('Floating'), -3);
});
