import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { decimal } from '../src/decimal.js';

test('Math reflection resolves approved overloads by exact local signature and binding flags',t=>{
  const app = new CSharpInterpreter().create(`
    using System;
    using System.Reflection;
    class App {
      public bool Run() {
        var type = typeof(Math);
        var flags = BindingFlags.Public | BindingFlags.Static;
        var abs = type.GetMethod("Abs", new[]{typeof(int)});
        var clamp = type.GetMethod("clamp", flags | BindingFlags.IgnoreCase, null,
          new[]{typeof(int),typeof(int),typeof(int)},null);
        var args = clamp.GetParameters();
        return abs.ReturnType == typeof(int) && abs.IsPublic && abs.IsStatic &&
          abs == type.GetMethod("Abs",new[]{typeof(int)}) &&
          abs != type.GetMethod("Abs",new[]{typeof(double)}) &&
          type.GetMethod("Abs",new[]{typeof(uint)}) == null &&
          clamp.Name == "Clamp" && args[2].Name == "max" && args[2].Member == clamp &&
          type.GetMethod("Min",new[]{typeof(long),typeof(long)}).ReturnType == typeof(long) &&
          type.GetMethod("Max",new[]{typeof(double),typeof(int)}) == null &&
          type.GetMethod("Sign",new[]{typeof(decimal)}).ReturnType == typeof(int) &&
          type.GetMethod("SIN",flags|BindingFlags.IgnoreCase) == type.GetMethod("Sin") &&
          type.GetMethod("Cos",flags).ReturnType == typeof(double) &&
          type.GetMethod("Cos",BindingFlags.Public | BindingFlags.Instance) == null &&
          type.GetMethod("Pow",BindingFlags.NonPublic | BindingFlags.Static) == null &&
          type.GetMethod("constructor") == null && type.GetMethod("PI") == null;
      }
      public bool List() {
        int count=0;
        foreach (var m in typeof(Math).GetMethods(BindingFlags.Public | BindingFlags.Static))
          if (m == typeof(Math).GetMethod("Abs",new[]{typeof(int)})) count++;
        return count == 1 && typeof(Math).GetMethods(BindingFlags.Instance | BindingFlags.Public).Length == 0;
      }
      public object Ambiguous() => typeof(Math).GetMethod("Abs");
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),true);
  assert.equal(app.invoke('List'),true);
  assert.throws(()=>app.invoke('Ambiguous'),/Multiple methods/);
});

test('Math method signatures reject foreign descriptors without probing host getters',t=>{
  const other = new CSharpInterpreter().create('class Other { public object Run()=>typeof(int); }');
  t.after(()=>other.dispose());
  let probes = 0;
  for (const token of [other.invoke('Run'),{get Name(){probes++; return 'Int32';}}]) {
    const app = new CSharpInterpreter({globals:{token}}).create(`
      class App { public object Run()=>typeof(System.Math).GetMethod("Abs",new[]{token}); }`);
    t.after(()=>app.dispose());
    assert.throws(()=>app.invoke('Run'),/type descriptor/);
  }
  assert.equal(probes,0);
});

test('CIL calls the selected Math methods with the declared parameter and result types',async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Reflection.Emit;
    class App {
      public object Run() {
        var m = new DynamicMethod("bound", typeof(int), new[]{typeof(double)});
        var il = m.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Call,typeof(Math).GetMethod("Sign",new[]{typeof(double)}));
        il.Emit(OpCodes.Call,typeof(Math).GetMethod("Abs",new[]{typeof(int)}));
        il.Emit(OpCodes.Ldc_I4_0);
        il.Emit(OpCodes.Ldc_I4_2);
        il.Emit(OpCodes.Call,typeof(Math).GetMethod("Clamp",new[]{typeof(int),typeof(int),typeof(int)}));
        il.Emit(OpCodes.Ret);
        return m.CreateDelegate(typeof(Func<double,int>));
      }
    }`);
  t.after(()=>app.dispose());
  const fn = app.invoke('Run');
  assert.equal(fn(-2.5),1);
  assert.equal(fn(0),0);
});

test('type relations follow inherited interfaces and reject foreign descriptors without probing them',()=>{
  const fake = {get FullName(){ throw new Error('foreign descriptor read'); }};
  const app = new CSharpInterpreter({globals:{fake}}).create(`
    interface ITag {}
    class Parent : ITag {}
    class Child : Parent {}
    class App {
      bool Run() => typeof(ITag).IsAssignableFrom(typeof(Child))
        && typeof(Child).IsSubclassOf(typeof(Parent))
        && !typeof(Child).IsSubclassOf(typeof(ITag))
        && typeof(Parent).BaseType == typeof(object)
        && !typeof(Child).IsAssignableFrom(null)
        && !typeof(Child).IsInstanceOfType(null)
        && !typeof(Child).IsInstanceOfType(fake)
        && !typeof(Child).IsAssignableFrom(fake)
        && !typeof(Child).IsAssignableTo(fake);
    }`,'App');
  try { assert.equal(app.invoke('Run'),true); }
  finally { app.dispose(); }
});

test('assembly metadata is local to one script and reads literal versions without loading an assembly',()=>{
  const instance = new CSharpInterpreter().create(`
    using System.Reflection;
    [assembly: AssemblyVersion("2.7.12")]
    class Fixture {
      string Read() {
        var a = Assembly.GetExecutingAssembly();
        return $"{a.Location.Length} {a.GetName().Version} {a == Assembly.GetAssembly(typeof(Fixture))} " +
          $"{a == typeof(Fixture[]).Assembly} {a != typeof(int).Assembly}";
      }
    }`,'Fixture');
  try { assert.equal(instance.invoke('Read'),'0 2.7.12.0 True True True'); }
  finally { instance.dispose(); }
  assert.equal(run('return System.Reflection.Assembly.GetExecutingAssembly().GetName().Version.ToString();'),'0.0.0.0');
});

test('file version metadata is local to the configured virtual assembly identity',async()=>{
  const source = `
    using System.Reflection;
    [assembly: AssemblyVersion("2.7.12")]
    [assembly: AssemblyFileVersion("4.1.1.0")]
    [assembly: AssemblyInformationalVersion("4.1-preview")]
    class Fixture {
      string Read() {
        var a = Assembly.GetAssembly(typeof(Fixture));
        var info = System.Diagnostics.FileVersionInfo.GetVersionInfo(a.Location);
        return $"{info.FileName} {info.FileVersion} {info.ProductVersion} {a.GetName().Version}";
      }
      bool Missing(string path) {
        try { System.Diagnostics.FileVersionInfo.GetVersionInfo(path); return false; }
        catch (System.IO.FileNotFoundException) { return true; }
      }
    }`;
  const scriptAssembly = {location:'/virtual/Example.dll'};
  const engine = new CSharpInterpreter({scriptAssembly});
  scriptAssembly.location = 'changed';
  const app = await engine.createAsync(source,'Fixture');
  try {
    assert.equal(app.invoke('Read'),'/virtual/Example.dll 4.1.1.0 4.1-preview 2.7.12.0');
    assert.equal(app.invoke('Missing','/virtual/Other.dll'),true);
  } finally { app.dispose(); }
  const other = await new CSharpInterpreter({scriptAssembly:{location:'other',fileVersion:'2',productVersion:'custom'}}).createAsync(source,'Fixture');
  try { assert.equal(other.invoke('Read'),'other 2 custom 2.7.12.0'); }
  finally { other.dispose(); }
  const empty = await new CSharpInterpreter().createAsync(source,'Fixture');
  try { assert.equal(empty.invoke('Missing','/virtual/Example.dll'),true); }
  finally { empty.dispose(); }
  assert.throws(()=>new CSharpInterpreter({scriptAssembly:{get location(){throw Error('getter');}}}),/Invalid scriptAssembly/);
});

function run(body,types = '',options) {
  const instance = new CSharpInterpreter(options).create(`
    using System;
    using System.Reflection;
    namespace Model;
    ${types}
    class Fixture { public object Run() { ${body} } }
  `, 'Fixture');
  try { return instance.invoke('Run'); }
  finally { instance.dispose(); }
}

test('type descriptors are interned and preserve primitive names, rank and type codes', () => {
  assert.equal(run(`
    byte code = 8;
    var values = new double[3,4];
    return typeof(int) == typeof(System.Int32)
      && typeof(bool).IsPrimitive && typeof(string).FullName == "System.String"
      && code.GetType() == typeof(byte)
      && Type.GetTypeCode(code.GetType()) == TypeCode.Byte
      && Type.GetTypeCode(null) == TypeCode.Empty
      && Type.GetTypeCode(typeof(DateTime)) == TypeCode.DateTime
      && values.GetType().GetElementType() == typeof(double)
      && typeof(double[,]).GetArrayRank() == 2
      && typeof(int[][]).GetElementType().GetElementType() == typeof(int)
      && typeof(int[]).GetTypeInfo().FullName == "System.Int32[]";
  `),true);
});

test('type aliases, declared arrays and active script method names', () => {
  assert.equal(run(`
    return typeof(Id) == typeof(int) && typeof(Example[]).FullName == "Model.Example[]"
      && typeof(Example[]).GetElementType() == typeof(Example)
      && Example.Caller() == "Caller" && MethodBase.GetCurrentMethod().Name == "Run";
  `,`using Id = System.Int32;
      class Example { public static string Caller() => MethodBase.GetCurrentMethod().Name; }`),true);
});

const permissions = '[Flags] public enum Access : byte { None, Read, Write, Execute = 4 }';
test('script enums expose names, values, flags and safe parse operations', () => {
  assert.equal(run(`
    Access combined = Enum.Parse<Access>("Read, Write");
    Access next;
    if (!Enum.TryParse<Access>("execute", true, out next)) return false;
    return typeof(Access).IsEnum && Type.GetTypeCode(typeof(Access)) == TypeCode.Byte
      && combined.HasFlag(Access.Read) && !combined.HasFlag(Access.Execute)
      && next.ToString() == "Execute" && combined.ToString() == "Read, Write"
      && Enum.IsDefined(typeof(Access), "Write") && !Enum.IsDefined<Access>(3)
      && Enum.Parse(typeof(Access), "Read") == Access.Read
      && Enum.GetNames<Access>()[2] == "Write" && Enum.GetValues(typeof(Access))[3] == 4
      && !Enum.TryParse<Access>("256", out next) && next == Access.None;
  `,permissions),true);
  assert.equal(run(`
    try { Enum.Parse<Access>("constructor"); }
    catch (ArgumentException) { return true; }
    return false;
  `,permissions),true);
});

test('script metadata exposes only declared fields and properties', () => {
  assert.equal(run(`
    var obj = new Example();
    var t = obj.GetType().GetTypeInfo();
    var props = t.GetProperties(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly);
    return t.FullName == "Model.Example" && t.BaseType == typeof(Parent)
      && t.GetFields().Length == 1 && t.GetField("hidden") == null
      && t.GetField("hidden", BindingFlags.NonPublic | BindingFlags.Instance).FieldType == typeof(string)
      && props.Length == 1 && props[0].Name == "Count" && props[0].CanWrite
      && t.GetProperty("Count").PropertyType == typeof(int)
      && props[0].GetValue(obj) == 7;
  `,`class Parent { public int Inherited; }
      class Example : Parent { private string hidden; public int Count { get; set; } = 7; }`),true);
});

test('method metadata resolves exact overload signatures and snapshots parameters',()=>{
  assert.equal(run(`
    var type = typeof(Service);
    try { type.GetMethod("Read"); return false; }
    catch (AmbiguousMatchException) {}
    MethodInfo method = type.GetMethod("Read", new Type[] { typeof(int) });
    ParameterInfo[] args = method.GetParameters();
    ParameterInfo value = args[0];
    args[0] = null;
    return type.GetMethods().Length == 2 && type.GetMethod("Absent") == null
      && type.GetMethod("Read", Type.EmptyTypes).ReturnType == typeof(void)
      && method.Name == "Read" && method.ReturnType == typeof(string)
      && method.GetType() == typeof(MethodInfo) && value.GetType() == typeof(ParameterInfo)
      && method.GetParameters()[0] == value && value.Member == method
      && value.Position == 0 && value.Name == "id" && value.ParameterType == typeof(int)
      && value.IsOptional && value.HasDefaultValue && value.DefaultValue == 7;
  `,`class Service {
    public Service() {}
    public void Read() {}
    public string Read(int id = 7) => "ok";
  }`),true);
});

test('method filters honor visibility, static inheritance, overrides and by-reference signatures',()=>{
  assert.equal(run(`
    var type = typeof(Child);
    var mask = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.IgnoreCase;
    var method = type.GetMethod("fill", mask, null, new [] {typeof(int).MakeByRefType()}, null);
    var p = method.GetParameters()[0];
    return type.GetMethods().Length == 2 && type.GetMethods(mask).Length == 1
      && type.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly).Length == 1
      && type.GetMethod("Start").IsVirtual && type.GetMethod("Start").DeclaringType == type
      && type.GetMethod("Help").DeclaringType == typeof(Parent) && type.GetMethod("Help").ReflectedType == type
      && type.GetMethod("Count", BindingFlags.Static | BindingFlags.Public | BindingFlags.FlattenHierarchy).IsStatic
      && method.IsPrivate && p.IsOut && p.ParameterType.IsByRef && p.ParameterType.GetElementType() == typeof(int);
  `,`class Parent {
    public static int Count() => 5;
    public virtual void Start() {}
    public void Help() {}
    private void Hide() {}
  }
  class Child : Parent {
    public override void Start() {}
    private void Fill(out int id) { id = 3; }
  }`),true);
});

test('generic method signatures expose method and class parameters without invocation',()=>{
  assert.equal(run(`
    var method = typeof(Box<int>).GetMethod("Choose");
    var t = method.GetGenericArguments()[0];
    return method.IsGenericMethodDefinition && method.ReturnType == t
      && t.IsGenericParameter && t.DeclaringMethod == method
      && method.GetParameters()[0].ParameterType == typeof(int)
      && method.GetParameters()[1].ParameterType == t;
  `,'class Box<T> { public U Choose<U>(T key, U item) => item; }'),true);
});

test('method metadata neither calls host getters nor exposes invocation',()=>{
  let touched = false;
  const forged = Object.defineProperty([],0,{get(){ touched=true; return null; }});
  const options = {globals:{External:{get Run() { touched=true; return 0; }},forged}};
  assert.equal(run('return External.GetType().GetMethods().Length;', '', options),0);
  assert.throws(()=>run('return typeof(Fixture).GetMethod("Run").Invoke(External, null);','', options),/Unavailable/);
  assert.throws(()=>run('return typeof(Fixture).GetMethod("Run", new [] {External});','', options),/type descriptor/);
  assert.throws(()=>run('return typeof(Fixture).GetMethod("Run", forged);','', options),/type descriptor/);
  assert.equal(touched,false);
});

test('method lookup counts filtered declarations against the step budget',()=>{
  const declarations = Array.from({length:150},(_,i)=>'private void M'+i+'() {}').join(' ');
  assert.throws(()=>run('return typeof(Many).GetMethod("Missing");','class Many { '+declarations+' }',
    {maxSteps:80}),/limit/i);
});

test('synthetic reflection cannot inspect host members or call matching getters', () => {
  let touched = false;
  const options = {globals:{External:{get Count() { touched = true; return 3; }}}};
  assert.equal(run('return External.GetType().GetFields().Length;', '', options),0);
  assert.throws(()=>run('return typeof(Example).GetProperty("Count").GetValue(External);',
    'class Example { public int Count { get; set; } }', options),/declaring script type/);
  assert.equal(run('return typeof(string).Assembly.Location;', '', options),'');
  assert.throws(()=>run('return typeof(string).Assembly.GetTypes();', '', options),/Unavailable/);
  assert.throws(()=>run('return Assembly.Load("External");', '', options),/Unavailable/);
  assert.throws(()=>run('return Assembly.GetAssembly(External);', '', options),/Expected a type descriptor/);
  assert.equal(touched,false);
});

test('closed generic metadata distinguishes specializations and reflects substituted fields',()=>{
  assert.equal(run(`
    var instance = new Box<int>();
    var number = instance.GetType();
    var text = typeof(Box<string>);
    return number == typeof(Box<System.Int32>) && number != text
      && number.Name == "Box\`1" && number.Namespace == "Model"
      && number.FullName == "Model.Box\`1[System.Int32]"
      && number.IsGenericType && number.IsConstructedGenericType && !number.ContainsGenericParameters
      && number.GetGenericArguments()[0] == typeof(int)
      && text.GenericTypeArguments[0] == typeof(string)
      && number.GetField("Value").FieldType == typeof(int)
      && typeof(Box<>).GetField("Value").FieldType.IsGenericParameter
      && text.GetProperty("Item").PropertyType == typeof(string)
      && typeof(Box<int>[]).GetElementType() == number;
  `,'class Box<T> { public T Value; public T Item { get; set; } }'),true);
});

test('open definitions expose generic parameters and construct interned closed metadata',()=>{
  assert.equal(run(`
    var closed = typeof(Pair<int,string>);
    var definition = closed.GetGenericTypeDefinition();
    var args = definition.GetGenericArguments();
    return definition == typeof(Pair<,>) && definition.IsGenericTypeDefinition
      && definition.ContainsGenericParameters && definition.GenericTypeArguments.Length == 0
      && args[0].IsGenericParameter && args[0].Name == "TLeft"
      && args[1].GenericParameterPosition == 1 && args[1].DeclaringType == definition
      && definition.MakeGenericType(typeof(int),typeof(string)) == closed
      && definition.MakeGenericType(closed.GenericTypeArguments) == closed;
  `,'class Pair<TLeft,TRight> {}'),true);
});

test('generic CLR metadata canonicalizes nested type names, arrays and nullable values',()=>{
  assert.equal(run(`
    var type = typeof(Dictionary<string,List<int[]>>);
    var args = type.GetGenericArguments();
    return type.Namespace == "System.Collections.Generic"
      && args.Length == 2 && args[0] == typeof(string)
      && args[1].GetGenericArguments()[0].GetElementType() == typeof(int)
      && type.GetGenericTypeDefinition() == typeof(System.Collections.Generic.Dictionary<,>)
      && typeof(int?) == typeof(Nullable<int>) && typeof(int?).IsValueType
      && typeof(int?).GetGenericTypeDefinition() == typeof(Nullable<>);
  `,'using System.Collections.Generic;'),true);
});

test('metadata rejects invalid type construction and fabricated type descriptors',()=>{
  assert.equal(run(`
    try { typeof(int).GetGenericTypeDefinition(); }
    catch (InvalidOperationException) {
      try { typeof(Box<>).MakeGenericType(new { Name = "System.Int32" }); }
      catch (ArgumentException) { return true; }
    }
    return false;
  `,'class Box<T> {}'),true);
});

test('nested types retain the outer and inner generic argument order',()=>{
  assert.equal(run(`
    var instance = new Outer<int>.Inner<string>();
    var type = instance.GetType();
    var args = type.GetGenericArguments();
    return type == typeof(Outer<int>.Inner<string>)
      && type != typeof(Outer<double>.Inner<string>)
      && type.FullName == "Model.Outer\`1+Inner\`1[System.Int32,System.String]"
      && args.Length == 2 && args[0] == typeof(int) && args[1] == typeof(string)
      && type.DeclaringType == typeof(Outer<>)
      && type.GetGenericTypeDefinition().MakeGenericType(args) == type
      && type.GetField("First").FieldType == typeof(int)
      && type.GetField("Second").FieldType == typeof(string);
  `,'class Outer<T> { public class Inner<U> { public T First; public U Second; } }'),true);
});

test('exception metadata uses the runtime exception type and direct base',()=>{
  assert.equal(run(`
    Exception ex = new ArgumentNullException("key");
    return ex.GetType() == typeof(ArgumentNullException)
      && ex.GetType().BaseType == typeof(ArgumentException)
      && ex.GetType().BaseType.BaseType == typeof(SystemException);
  `),true);
});

test('integer aliases retain their type regardless of magnitude or JavaScript storage',()=>{
  assert.equal(run(`
    Int64 signed = 7;
    System.UInt64 unsigned = 7;
    var upper = 18446744073709551615UL;
    var lower = -9223372036854775808L;
    nint native = 7;
    nuint address = 7;
    return signed.GetType() == typeof(long) && unsigned.GetType() == typeof(ulong)
      && upper.GetType() == typeof(ulong) && lower.GetType() == typeof(long)
      && (1UL).GetType() == typeof(System.UInt64) && (1L).GetType() == typeof(Int64)
      && ((ulong)42).GetType() == typeof(ulong)
      && Type.GetTypeCode(signed.GetType()) == TypeCode.Int64
      && Type.GetTypeCode(unsigned.GetType()) == TypeCode.UInt64
      && native.GetType() == typeof(System.IntPtr) && address.GetType() == typeof(UIntPtr)
      && typeof(Int16) == typeof(short) && typeof(UInt16) == typeof(ushort)
      && typeof(SByte) == typeof(sbyte) && typeof(Byte) == typeof(byte)
      && typeof(Int32) == typeof(int) && typeof(UInt32) == typeof(uint);
  `),true);
});

test('untyped host numbers outside Int32 and wide bigint values expose lossless metadata',()=>{
  const options = {globals:{
    Signed:-(1n << 63n), Positive:(1n << 63n)-1n, Unsigned:(1n << 64n)-1n,
    Safe:Number.MAX_SAFE_INTEGER, Small:42, Fraction:0.125
  }};
  assert.equal(run(`
    return Signed.GetType() == typeof(long) && Positive.GetType() == typeof(long)
      && Unsigned.GetType() == typeof(ulong) && Safe.GetType() == typeof(long)
      && Small.GetType() == typeof(int) && Fraction.GetType() == typeof(double);
  `,'',options),true);
});

test('namespace aliases and methods returning small 64-bit values retain declared integer types',()=>{
  assert.equal(run(`
    Identifier id = 1;
    return id.GetType() == typeof(long)
      && long.Parse("1").GetType() == typeof(Int64)
      && ulong.Parse("1").GetType() == typeof(UInt64)
      && Convert.ToUInt64(1).GetType() == typeof(ulong);
  `,'using Identifier = System.Int64;'),true);
});

test('decimal metadata preserves the value type and verifies host values by identity',()=>{
  const options = {globals:{
    Amount:decimal('9007199254740993.00001'),
    Imitation:{get coefficient(){throw new Error('unexpected observation');},scale:5}
  }};
  assert.equal(run(`
    object boxed = 1.2300m;
    return boxed.GetType() == typeof(decimal) && Amount.GetType() == typeof(System.Decimal)
      && typeof(decimal).IsValueType && !typeof(decimal).IsPrimitive
      && Type.GetTypeCode(Amount.GetType()) == TypeCode.Decimal
      && typeof(decimal?).GetGenericArguments()[0] == typeof(Decimal)
      && Imitation.GetType() == typeof(object);
  `,'',options),true);
});

test('wide enums parse the full signed and unsigned ranges and preserve exact flag combinations',()=>{
  const sample = '[Flags] enum Access : ulong { Low = 1, High = 9223372036854775808UL } enum Code : long { Zero = 0 }';
  assert.equal(run('return Enum.Parse<Access>("High, Low");',sample),(1n << 63n)+1n);
  assert.equal(run('return Enum.Parse<Code>("-9223372036854775808");',sample),-(1n << 63n));
  assert.equal(run('return Enum.Parse<Access>("18446744073709551615");',sample),(1n << 64n)-1n);
  assert.equal(run('return Enum.Parse<Access>("000001");',sample),1);
  assert.equal(run('return Enum.GetName(typeof(Access), Small);',sample,{globals:{Small:1n}}),'Low');
  assert.equal(run(`
    Access flags = Enum.Parse<Access>("High, Low");
    return flags.HasFlag(Access.High) && flags.HasFlag(Access.Low)
      && flags.ToString() == "Low, High" && Enum.GetNames<Access>()[0] == "Low"
      && !Enum.TryParse<Code>("9223372036854775808", out var signed)
      && !Enum.TryParse<Access>("18446744073709551616", out var unsigned);
  `,sample),true);
});

test('enum arrays are typed, independent snapshots in unsigned value order',()=>{
  assert.equal(run(`
    var type = typeof(Status);
    var values = Enum.GetValues<Status>();
    var names = Enum.GetNames(type);
    var raw = Enum.GetValuesAsUnderlyingType<Status>();
    values[0] = Status.Last;
    names[0] = "changed";
    return type.GetEnumUnderlyingType() == typeof(short)
      && type.GetEnumValues().GetType() == typeof(Status[])
      && type.GetEnumNames().GetType() == typeof(string[])
      && type.GetEnumValuesAsUnderlyingType().GetType() == typeof(short[])
      && Enum.GetValuesAsUnderlyingType(type).GetType().GetElementType() == typeof(short)
      && raw[0] == 0 && raw[1] == 10 && raw[2] == -1
      && Enum.GetValues<Status>()[0] == Status.First
      && Enum.GetNames<Status>()[0] == "First";
  `,'enum Status : short { Last = -1, First = 0, Other = 10 }'),true);
});

test('enum lookup and parsing infer type arguments from enum values and out variables',()=>{
  assert.equal(run(`
    Access value;
    if (!Enum.TryParse("read", true, out value)) return false;
    object parsed;
    return Enum.TryParse(typeof(Access), "Write", out parsed)
      && (Access)parsed == Access.Write
      && Enum.GetName(value) == "Read" && Enum.IsDefined(Access.Execute)
      && !Enum.IsDefined((Access)7) && Enum.GetName((Access)7) == null
      && Enum.Parse<Access>("write", true).ToString() == "Write"
      && Access.Execute.GetTypeCode() == TypeCode.Byte
      && Access.Read.CompareTo(Access.Write) < 0
      && Enum.GetName(TypeCode.Boolean) == "Boolean"
      && Enum.IsDefined(typeof(BindingFlags), "Public");
  `,permissions),true);
});

test('enum formatting distinguishes names, flags, decimal and fixed-width hexadecimal',()=>{
  assert.equal(run(`
    Access value = (Access)Enum.ToObject(typeof(Access), 259);
    return value.ToString("G") == "Read, Write"
      && Enum.Format(typeof(Access), value, "d") == "3"
      && Enum.Format(typeof(Access), value, "X") == "03"
      && Enum.Format(typeof(Signed), (Signed)3, "F") == "A, B"
      && Enum.Format(typeof(Signed), (Signed)3, "G") == "3"
      && Signed.Minus.ToString("x") == "FFFF"
      && Wide.Minus.ToString("X") == "FFFFFFFFFFFFFFFF";
  `,permissions + ' enum Signed : short { A = 1, B = 2, Minus = -1 } enum Wide : long { Minus = -1 }'),true);
});

test('enum parse failures and unsupported format strings are catchable without host coercion',()=>{
  let touched = false;
  assert.equal(run(`
    int checks = 0;
    try { Enum.Parse<Access>("999"); } catch (OverflowException) { checks++; }
    try { Enum.Parse<Access>(null); } catch (ArgumentNullException) { checks++; }
    try { Enum.Format(typeof(Access), 1, "Q"); } catch (FormatException) { checks++; }
    try { Enum.Format(typeof(Access), External, "D"); } catch (ArgumentException) { checks++; }
    try { Enum.ToObject(typeof(Access), External); } catch (ArgumentException) { checks++; }
    return checks;
  `,permissions,{globals:{External:{valueOf(){touched=true; return 1;},toString(){touched=true; return '1';}}}}),5);
  assert.equal(touched,false);
});
