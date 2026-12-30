import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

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

test('synthetic reflection cannot inspect host members or call matching getters', () => {
  let touched = false;
  const options = {globals:{External:{get Count() { touched = true; return 3; }}}};
  assert.equal(run('return External.GetType().GetFields().Length;', '', options),0);
  assert.throws(()=>run('return typeof(Example).GetProperty("Count").GetValue(External);',
    'class Example { public int Count { get; set; } }', options),/declaring script type/);
  assert.throws(()=>run('return typeof(string).Assembly;', '', options),/Unavailable/);
  assert.equal(touched,false);
});
