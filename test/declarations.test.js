import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/parser.js';

test('compilation units may contain only directives or assembly metadata', () => {
  const imports = parse('global using System.Collections.Generic;');
  assert.equal(imports.classes.length,0);
  assert.equal(imports.usings[0].name,'System.Collections.Generic');
  assert.deepEqual(parse('[assembly: Marker("test")]').classes,[]);
  assert.deepEqual(parse('#if DISABLED\nclass C {}\n#endif').classes,[]);
  assert.throws(() => parse('}'),SyntaxError);
});

test('namespace declarations retain lexical imports, global aliases and containing types', () => {
  const {classes:[outer,inner,leaf,next],externAliases} = parse(`
    extern alias Old;
    global using static System.Math;
    using unsafe Call = delegate* unmanaged[Cdecl]<int*, int>;
    namespace App {
      using Id = Old::Library.Identifier;
      class Outer<T> { class Inner<U> { record Leaf<V, W>; } }
    }
    namespace App {
      using Id = (int Index, string Name);
      file class Next {}
    }
  `);
  assert.deepEqual(externAliases,[{name:'Old',namespace:''}]);
  assert.ok(outer.usings[0].global && outer.usings[0].static);
  assert.ok(inner.usings[1].unsafe);
  assert.equal(leaf.arity,2);
  assert.equal(leaf.declaringType,'Outer.Inner');
  assert.equal(leaf.usings[2].name,'Old.Library.Identifier');
  assert.equal(next.usings[2].name,'(int,string)');
  assert.equal(next.usings[2].namespace,'App');
  assert.equal(next.usings.length,3);
  assert.ok(next.modifiers.includes('file'));
});

test('attribute arguments are parsed as metadata on their respective declarations', () => {
  const {assemblyAttributes,classes:[entry]} = parse(`
    [assembly: Marker<int>(nameof(Entry), Kind = typeof(List<>))]
    [module: Tag]
    [type: Descriptor, Info<string>,]
    public record Entry([property: Label("id")] string Key) {
      [return: Tag] public int Get([param: From("x")] int x) => x;
      [field: Tag] public int Count { get; [Tag] init; }
    }
  `);
  assert.deepEqual(assemblyAttributes.map(a => a.target),['assembly','module']);
  assert.equal(assemblyAttributes[0].args[1].kind,'assign');
  assert.deepEqual(entry.attributes.map(a => a.name),['Descriptor','Info<string>']);
  assert.equal(entry.fields[0].attributes[0].args[0].value,'id');
  assert.equal(entry.methods[1].attributes[0].target,'return');
  assert.equal(entry.methods[1].parameters[0].attributes[0].name,'From');
  assert.equal(entry.fields[1].accessors.set.attributes[0].name,'Tag');
  assert.throws(() => parse('[Invalid(,)] class Bad {}'),SyntaxError);
});

test('contextual keywords, escaped identifiers and parameter modifiers', () => {
  const {classes:[api]} = parse(`
    static class Api {
      public static async async;
      public static int @this;
      public static extern safe void Trace(string fmt, __arglist);
      public static void Set(ref this int x, int value) => x = value;
      public static void Read(scoped x, scoped in int y, params ReadOnlySpan<int> rest) {}
    }
  `);
  assert.equal(api.fields[0].type,'async');
  assert.equal(api.fields[1].name,'this');
  assert.equal(api.methods[0].parameters[1].name,'__arglist');
  assert.ok(api.methods[1].parameters[0].extension);
  assert.equal(api.methods[1].parameters[0].modifier,'ref');
  assert.equal(api.methods[2].parameters[0].type,'scoped');
  assert.ok(api.methods[2].parameters[1].scoped);
});

test('type declarations preserve signatures, imports and nested types', () => {
  const { classes, usings } = parse(`
    global using static System.Math;
    using Names = System.Collections.Generic.List<string>;
    namespace Example.Data;
    interface IReader<out T> { T Read(); }
    delegate void Report<T>(T value);
    public partial class Reader<T> : Base, IReader<T> where T : class, new() {
      public Reader(int n = 1) : base(n) {}
      public event Report<T>? Changed;
      public required T Current { get; init; }
      public T Read() => Current;
      public void Copy([In] ref T source, out T target) { target = source; }
      private enum State : byte { Idle, Ready = 3, Done, }
    }
  `);
  assert.equal(usings[0].static,true);
  assert.equal(usings[1].alias,'Names');
  assert.equal(usings[1].name,'System.Collections.Generic.List<string>');
  const [readerInterface, report, reader, state] = classes;
  assert.equal(readerInterface.methods[0].body,null);
  assert.equal(report.methods[0].name,'Invoke');
  assert.equal(reader.namespace,'Example.Data');
  assert.deepEqual(reader.bases,['Base','IReader<T>']);
  assert.equal(reader.methods[0].parameters[0].init.value,1);
  assert.equal(reader.methods[0].initializer.target,'base');
  assert.ok(reader.fields[0].event);
  assert.ok(reader.fields[1].initOnly);
  assert.deepEqual(reader.methods[2].parameters.map(x => x.modifier),['ref','out']);
  assert.equal(state.declaringType,'Reader');
  assert.equal(state.fields[2].init.left.name,'Ready');
});

test('record signatures, custom accessors, indexers and top-level statements', () => {
  const { classes: [pair, counter, program] } = parse(`
    var count = 0;
    readonly record struct Pair(int X, int Y);
    class Counter {
      int value;
      int Count { get => value; private set => this.value = value; }
      int this[int i] => Count + i;
    }
  `);
  assert.ok(pair.recordStruct);
  assert.deepEqual(pair.methods[0].params,['X','Y']);
  assert.equal(counter.fields[1].get.kind,'return');
  assert.equal(counter.fields[1].set.kind,'expr');
  assert.deepEqual(counter.fields[2].params,['i']);
  assert.equal(program.methods[0].name,'Main');
});

test('declarations reject malformed signatures and accessors', () => {
  for (const text of ['class A { int X { get; get; } }', 'class A { int X { } }',
    'class A { void Run(int x, string x) {} }', 'class A { void F(); }',
    'class A { [Attr(] int x; }', 'record Pair(int X)'])
    assert.throws(() => parse(text),SyntaxError);
});

test('partial extension classes lower instance members to receiver-first methods', () => {
  const { classes } = parse(`
    static partial class Helpers {
      extension<T>(IEnumerable<T> values) where T : class {
        public bool Empty => !values.Any();
        public T FirstOr(T fallback) => values.FirstOrDefault() ?? fallback;
      }
    }
    static partial class Helpers {
      extension(string) { public static string Blank => ""; }
      public static async Task<int> TestAsync() => await Read();
    }
  `);
  assert.equal(classes.length,1);
  const [helpers] = classes;
  assert.equal(helpers.fields[0].extensionType,'string');
  const method = helpers.methods.find(m => m.name === 'FirstOr');
  assert.deepEqual(method.params,['values','fallback']);
  assert.ok(method.parameters[0].extension);
  assert.ok(helpers.methods.find(m => m.name === 'get_Empty').static);
  assert.ok(helpers.methods.find(m => m.name === 'TestAsync').body.async);
});

test('C# 15 union cases, closed records and extension indexers', () => {
  const {classes:[state, running, result, extensions]} = parse(`
    public closed record class State;
    public record Running(int Id) : State;
    public union Result<T>(T, string, (int Code, string Text)) where T : State {
      public bool Success => Value is T;
    }
    static class Extensions {
      extension(Running current) {
        public int this[int offset] => current.Id + offset;
      }
    }
  `);
  assert.ok(state.closed);
  assert.equal(running.base,'State');
  assert.deepEqual(result.caseTypes,['T','string','(int,string)']);
  assert.equal(result.methods.filter(m => m.name === 'Result').length,3);
  assert.deepEqual(extensions.methods[0].params,['current','offset']);
  assert.throws(() => parse('union Invalid();'),SyntaxError);
});

test('qualified generic implementations, ref signatures and operators', () => {
  const {classes:[callback, store]} = parse(`
    extern alias Library;
    delegate ref readonly T Lookup<T>(scoped ref readonly T item);
    unsafe struct Store : Library::IStore<int> {
      private fixed byte samples[32];
      ref readonly int IStore<int>.this[int index] => ref items[index];
      T IStore<int>.Get<T>(int key) where T : allows ref struct => default;
      public static Store operator checked +(Store x, Store y) => x;
      public static Store operator >>>(Store x, int n) => x;
      public void operator +=(int n) {}
      public static explicit operator checked int(Store x) => 0;
      static Store IAdd<Store>.operator +(Store a, Store b) => a;
    }
  `);
  assert.ok(callback.methods[0].readonlyReturn);
  assert.ok(callback.methods[0].parameters[0].scoped);
  assert.ok(callback.methods[0].parameters[0].readonly);
  assert.equal(store.fields[0].bufferSize.value,32);
  assert.ok(store.fields[1].readonlyReturn);
  assert.equal(store.methods[0].explicitInterface,'IStore<int>');
  assert.deepEqual(store.methods[0].generic,['T']);
  assert.ok(store.methods[1].checked);
  assert.equal(store.methods[2].name,'operator >>>');
  assert.equal(store.methods[3].name,'operator +=');
  assert.ok(store.methods[4].checked);
  assert.equal(store.methods[5].explicitInterface,'IAdd<Store>');
  assert.throws(() => parse('class C { public static C operator ?(C c) => c; }'),SyntaxError);
});

test('function pointer fields stay distinct from nested delegate declarations', () => {
  const {classes:[table, handler]} = parse(`
    unsafe class Table {
      delegate* unmanaged[Cdecl]<byte*, int, void> send;
      delegate*<ref readonly int, int> next;
      delegate void Handler(int value);
    }
  `);
  assert.equal(table.fields[0].type,'delegate* unmanaged[Cdecl]<byte*,int,void>');
  assert.equal(table.fields[1].type,'delegate*<ref readonly int,int>');
  assert.equal(handler.kind,'delegate');
});

test('partial constructors, events and properties bind to their implementations', () => {
  const {classes:[counter]} = parse(`
    partial class Counter {
      public partial Counter(int value);
      public partial event Action Changed;
      public partial int Value { get; set; }
    }
    partial class Counter {
      int count;
      public partial Counter(int value) => count = value;
      public partial event Action Changed { add {} remove {} }
      public partial int Value { get => count; set => count = value; }
    }
  `);
  assert.equal(counter.methods.length,1);
  assert.ok(counter.methods[0].body);
  assert.equal(counter.fields.length,3);
  assert.ok(counter.fields[1].add);
  assert.ok(counter.fields[2].get);
});
