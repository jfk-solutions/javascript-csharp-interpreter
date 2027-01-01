import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/parser.js';
import { CSharpInterpreter } from '../src/index.js';

test('required member checks match named arguments against a partial constructor definition',()=>{
  const instance = new CSharpInterpreter().create(`
    using System.Diagnostics.CodeAnalysis;
    partial class Target {
      public required int Id { get; init; }
      [SetsRequiredMembers] public partial Target(int input);
      public partial Target(int value) => Id = value;
    }
    class Test { public int Run()=>new Target(input:3).Id; }`, 'Test');
  assert.equal(instance.invoke('Run'),3);
  instance.dispose();
});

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

test('pointer and array suffixes can alternate on tuple and function pointer types', () => {
  const {classes:[type],usings} = parse(`
    #nullable enable
    using unsafe Callback = delegate*<ref readonly (int X,int Y)[]*, int*[]*>;
    unsafe class Pointers {
      public (int X,int Y)[]**[,]?*[] Coordinates;
      public delegate* unmanaged[Cdecl]<int*, void>[]* Callbacks;
      public int?*[]?* Map(string[]?*[] source, Callback invoke) => null;
    }
  `,undefined,true);
  assert.equal(usings[0].name,'delegate*<ref readonly (int X,int Y)[]*,int*[]*>');
  assert.deepEqual(type.fields.map(f=>f.type),[
    '(int X,int Y)[]**[,]?*[]','delegate* unmanaged[Cdecl]<int*,void>[]*'
  ]);
  assert.equal(type.methods[0].result,'int?*[]?*');
  assert.equal(type.methods[0].parameters[0].type,'string[]?*[]');
  assert.throws(()=>parse('unsafe class Bad { int[]*? Field; }'),SyntaxError);
});

test('nullable tuple aliases preserve element names, generic arguments and constraints', () => {
  const {classes:[contract],usings} = parse(`
    #nullable enable
    using Key = (string? Name, int? Number);
    using Alias = global::System.Collections.Generic.IReadOnlyList<(int X, int Y)?[]?>;
    interface Contract<T> where T : class?, Alias?, new() {
      (Key?[] Values, global::System.Collections.Generic.Dictionary<string,T?>? Index) Get();
    }
  `,undefined,true);
  assert.equal(usings[0].name,'(string? Name,int? Number)');
  assert.equal(usings[1].name,'System.Collections.Generic.IReadOnlyList<(int X,int Y)?[]?>');
  assert.deepEqual(contract.constraints,[{parameter:'T',types:['class?','Alias?','new()']}]);
  assert.equal(contract.methods[0].result,'(Key?[] Values,global::System.Collections.Generic.Dictionary<string,T?>? Index)');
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

test('parameter attributes and variance survive partial declarations and extension lowering', () => {
  const {classes:[,converter,map,box,tools]} = parse(`
    [System.AttributeUsage(System.AttributeTargets.All, AllowMultiple = true)]
    public class TagAttribute(string label) : System.Attribute;
    public interface IConvert<[typevar: Tag("input")] in T, out TResult> {
      TResult Convert(T item);
    }
    [return: Tag("result")]
    public delegate TResult Map<in T, [Tag("output")] out TResult>([Tag("item")] T item);
    [method: Tag("ctor")]
    public partial class Box<[Tag("a")] T>([Tag("value")] T value) {
      public partial U Read<[Tag("definition")] U>(U input);
    }
    public partial class Box<[Tag("b")] T> {
      public partial U Read<[Tag("body")] U>(U input) => input;
    }
    public static class Tools {
      extension<[Tag("receiver type")] T>([Tag("receiver")] T x) {
        public U Choose<[Tag("method type")] U>(U value) => value;
        public int Count => 1;
      }
    }
  `);
  const labels = node=>node.attributes.map(a=>a.args[0].value);
  assert.deepEqual(converter.generic,['T','TResult']);
  assert.deepEqual(converter.genericParameters.map(p=>[p.name,p.variance,labels(p)]),[
    ['T','in',['input']],['TResult','out',[]]
  ]);
  assert.equal(converter.genericParameters[0].attributes[0].target,'typevar');
  assert.deepEqual(map.genericParameters.map(labels),[[],['output']]);
  assert.deepEqual(labels(map.methods[0]),['result']);
  assert.deepEqual(labels(map.methods[0].parameters[0]),['item']);
  assert.deepEqual(labels(box.methods[0]),['ctor']);
  assert.deepEqual(box.genericParameters.map(labels),[['a','b']]);
  assert.deepEqual(box.methods[1].genericParameters.map(labels),[['definition','body']]);
  assert.deepEqual(tools.methods[0].genericParameters.map(labels),[['receiver type'],['method type']]);
  assert.deepEqual(tools.methods[1].genericParameters.map(labels),[['receiver type']]);
  assert.deepEqual(labels(tools.methods[0].parameters[0]),['receiver']);
});

test('caller attributes retain arguments, targets and aliases across callable declarations', () => {
  const {classes:[report,entry,primary,logger,tools]} = parse(`
    using System.Runtime.CompilerServices;
    using Expr = global::System.Runtime.CompilerServices.CallerArgumentExpressionAttribute;
    using Info = System.Runtime.CompilerServices;
    delegate string Report(int value, [param: CallerArgumentExpression(nameof(value))] string expr = "");
    record Entry([property: System.Obsolete] [param: CallerMemberName] string Member = "");
    class Primary([CallerFilePath] string file = "") {}
    partial class Logger {
      public Logger([CallerLineNumber] int line = 0) {}
      public void Write([global::System.Runtime.CompilerServices.CallerMemberNameAttribute] string member = "") {
        static string Local(int n, [Expr(parameterName: nameof(n))] string expr = "") => expr;
      }
      public partial string Capture(int argument, [Expr("argument")] string expr = "");
    }
    partial class Logger {
      public partial string Capture(int input, string source) => source;
    }
    static class Tools {
      public static string Describe(this string text, [Info.CallerArgumentExpression("text")] string expr = "") => expr;
      extension(string receiver) {
        public string Name([CallerArgumentExpression(nameof(receiver))] string expr = "") => expr;
      }
    }
  `,undefined,true);
  const [ctor,write,capture] = logger.methods;
  const [local] = write.body.items;
  const attr = method=>method.parameters.at(-1).attributes[0];
  assert.equal(attr(report.methods[0]).target,'param');
  assert.equal(attr(report.methods[0]).args[0].value,'value');
  assert.deepEqual(entry.methods[0].parameters[0].attributes.map(a=>a.name),['CallerMemberName']);
  assert.deepEqual(entry.fields[0].attributes.map(a=>a.name),['System.Obsolete']);
  assert.equal(attr(primary.methods[0]).name,'CallerFilePath');
  assert.equal(attr(ctor).name,'CallerLineNumber');
  assert.equal(attr(write).name,'global::System.Runtime.CompilerServices.CallerMemberNameAttribute');
  assert.equal(attr(local).args[0].argName,'parameterName');
  assert.equal(attr(local).args[0].value,'n');
  assert.equal(attr(local).aliasTarget,'System.Runtime.CompilerServices.CallerArgumentExpressionAttribute');
  assert.equal(attr(capture).args[0].value,capture.parameters[0].definitionName);
  assert.equal(attr(capture).aliasTarget,attr(local).aliasTarget);
  assert.equal(attr(tools.methods[0]).aliasTarget,'System.Runtime.CompilerServices.CallerArgumentExpression');
  assert.equal(attr(tools.methods[1]).args[0].value,tools.methods[1].parameters[0].name);
});

test('caller aliases use the defining file and later global imports before partial merging', () => {
  const {classes:[type]} = parse([
    {path:'definition.cs',source:`
      using Origin = System.Runtime.CompilerServices.CallerFilePathAttribute;
      partial class C { public partial void M([Origin] string file = "", [Line] int line = 0); }
    `},
    {path:'body.cs',source:`
      using Origin = System.Runtime.CompilerServices.CallerMemberNameAttribute;
      partial class C {
        public partial void M(string file, int line) {
          static void Inner([Origin] string member = "", [Line] int n = 0) {}
        }
      }
    `},
    {path:'global.cs',source:'global using LineAttribute = System.Runtime.CompilerServices.CallerLineNumberAttribute;'}
  ]);
  const targets = method=>method.parameters.map(p=>p.attributes[0].aliasTarget.split('.').at(-1));
  assert.deepEqual(targets(type.methods[0]),['CallerFilePathAttribute','CallerLineNumberAttribute']);
  assert.deepEqual(targets(type.methods[0].body.items[0]),['CallerMemberNameAttribute','CallerLineNumberAttribute']);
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

test('explicit positional members keep their own initializer and primary constructor parameters', () => {
  const {classes:[,point,sample,counter]} = parse(`
    interface IPoint { int X { get; } }
    public record Point(int X, int Y) {
      public int X { get; init; } = X + 1;
    }
    public readonly record struct Sample(int X, int Y) : IPoint {
      int IPoint.X => X + 1;
    }
    public class Counter(int value) {
      public int value = value + 1;
    }
  `);
  const assignments = type=>type.methods.find(m=>m.primary).body.items.map(item=>item.expr.left.name);
  assert.deepEqual(point.methods[0].params,['X','Y']);
  assert.deepEqual(assignments(point),['Y']);
  assert.equal(point.fields.filter(f=>f.name === 'X').length,1);
  assert.equal(point.fields.find(f=>f.name === 'X').init.op,'+');
  assert.deepEqual(assignments(sample),['X','Y']);
  assert.equal(sample.fields.filter(f=>f.name === 'X').length,2);
  assert.deepEqual(assignments(counter),[]);
  assert.equal(counter.fields.length,1);
  assert.equal(counter.fields[0].init.op,'+');
});

test('an explicit positional field in a separate partial record replaces generated storage in either order', () => {
  const parts = [
    {path:'signature.cs',source:'public partial record Part(int X,int Y);'},
    {path:'body.cs',source:'public partial record Part { public int X = X + 1; }'}
  ];
  for (const files of [parts,[...parts].reverse()]) {
    const [part] = parse(files).classes;
    assert.equal(part.fields.length,2);
    assert.equal(part.fields.find(f=>f.name === 'X').sourcePath,'body.cs');
    assert.deepEqual(part.methods[0].params,['X','Y']);
    assert.deepEqual(part.methods[0].body.items.map(item=>item.expr.left.name),['Y']);
  }
  assert.throws(()=>parse('partial class A(int x); partial class A(string x);'),/Duplicate primary constructor/);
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
  assert.equal(helpers.methods.find(m=>m.name === 'get_Blank').extensionType,'string');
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

test('generic union case lists synthesize public constructors and a read-only nullable payload', () => {
  const {classes:[,result,pair,envelope,option]} = parse(`
    #nullable enable
    public interface IResult { bool HasValue { get; } }
    public partial union Result<T> : IResult where T : struct {
      public bool HasValue => Value is not null;
    }
    public partial union Result<T>(T?, (int Code, string? Message), string?[]);
    public union Pair<T,U>(T,U) where T : class? where U : unmanaged;
    public union Envelope<T>(T,int) where T : struct, System.Runtime.CompilerServices.IUnion;
    public union Option<T>(T, string) where T : notnull {
      public Option() : this("empty") {}
    }
  `,undefined,true);
  assert.deepEqual(result.caseTypes,['T?','(int Code,string? Message)','string?[]']);
  assert.deepEqual(result.constraints,[{parameter:'T',types:['struct']}]);
  assert.deepEqual(result.bases,['IResult']);
  const payload = result.fields.find(f=>f.name === 'Value');
  assert.equal(payload.type,'object?');
  assert.ok(payload.public && payload.readonly && payload.accessors.get);
  assert.equal(payload.accessors.set,undefined);
  assert.deepEqual(result.methods.map(m=>m.parameters[0].type),result.caseTypes);
  assert.ok(result.methods.every(m=>m.modifiers.includes('public') && m.params[0] === 'value'));
  assert.deepEqual(pair.constraints,[{parameter:'T',types:['class?']},{parameter:'U',types:['unmanaged']}]);
  assert.deepEqual(envelope.constraints[0].types,['struct','System.Runtime.CompilerServices.IUnion']);
  assert.equal(option.methods.at(-1).initializer.target,'this');
  assert.throws(()=>parse('partial union U(int); partial union U(string);'),/Duplicate union case list/);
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

test('partial constructors keep optional arguments and combine attributes with the implementation', () => {
  const {classes:[,counter]} = parse(`
    [System.AttributeUsage(System.AttributeTargets.All, AllowMultiple=true)]
    class LabelAttribute(string value) : System.Attribute;
    partial class Counter {
      [Label("constructor")]
      public partial Counter([Label("argument")] int count = 4);
      [Label("notification")] public partial event System.Action Changed;
      public partial int this[int index] { [Label("getter")] get; }
    }
    partial class Counter {
      [Label("body")]
      public partial Counter([Label("input")] int count) => Count = count;
      public int Count;
      [Label("implementation")] public partial event System.Action Changed {
        add {} remove {}
      }
      public partial int this[int index] => Count + index;
      public static Counter Create() => new();
    }
  `);
  const labels = node=>node.attributes.map(a=>a.args[0].value);
  const ctor = counter.methods.find(m=>m.name === 'Counter');
  assert.equal(ctor.parameters[0].init.value,4);
  assert.deepEqual(labels(ctor),['constructor','body']);
  assert.deepEqual(labels(ctor.parameters[0]),['argument','input']);
  assert.deepEqual(labels(counter.fields.find(f=>f.event)),['notification','implementation']);
  assert.deepEqual(labels(counter.fields.find(f=>f.name === 'this').accessors.get),['getter']);
});

test('partial signatures match qualified and aliased type names, keeping both parameter names', () => {
  const {classes:[box]} = parse(`
    #nullable enable
    using Size = System.Int32;
    using List = System.Collections.Generic;
    partial class Box {
      public partial Box(global::System.Int32 initial = 7);
      public partial int this[Size index] { get; }
      public partial T Read<T>(List.List<(System.Int32 Item, T Data)>?[]? values)
        where T : System.IComparable<T>;
    }
    partial class Box {
      public partial Box(int count) {}
      public partial int this[int pos] => pos;
      public partial U Read<U>(System.Collections.Generic.List<(int Item, U Data)>?[] rows)
        where U : System.IComparable<U> => rows[0]![0].Data;
    }
  `,undefined,true);
  assert.equal(box.methods.length,2);
  assert.equal(box.fields.length,1);
  const [ctor,read] = box.methods;
  assert.equal(ctor.parameters[0].init.value,7);
  assert.deepEqual([ctor,box.fields[0],read].map(m=>{
    const [p] = m.parameters;
    return [p.definitionName,p.name];
  }),[['initial','count'],['index','pos'],['values','rows']]);
  assert.deepEqual(read.constraints,[{parameter:'U',types:['System.IComparable<U>']}]);
});

test('partial property backing fields initialize in source order at the part with the initializer',()=>{
  const source = `
    partial class Example {
      static int counter;
      static int Next() => ++counter;
      public partial int First { get; init; } = Next();
      public partial int Last { get => field; set => field = value; }
      public int Middle = Next();
      public partial int First { get => field; init => field = value; }
      public partial int Last { get; set; } = Next();
      public partial string Name { get; } = "ok";
      public partial string Name => field;
      public partial int Fourth { get; set; }
      public partial int Fourth { get => field; set => field = value; } = Next();
      public int Computed => Next();
      public string Run() => $"{First}:{Middle}:{Last}:{Name}:{Fourth}:{counter}:{Computed}";
    }`;
  const instance = new CSharpInterpreter().create(source,'Example');
  try { assert.equal(instance.invoke('Run'),'1:2:3:ok:4:4:5'); }
  finally { instance.dispose(); }
});

test('partial property initializers retain the aliases of the defining source file',()=>{
  const instance = new CSharpInterpreter().create([
    {path:'Accessor.cs',source:`
      using Origin = Second;
      class Second { public static int Value => 7; }
      partial class Example {
        public partial int Value { get => field + Origin.Value; set => field = value; }
        public int Run() => Value;
      }`},
    {path:'Definition.cs',source:`
      using Origin = First;
      class First { public static int Value => 20; }
      partial class Example {
        public partial int Value { get; set; } = Origin.Value;
      }`}
  ],'Example');
  try { assert.equal(instance.invoke('Run'),27); }
  finally { instance.dispose(); }
});

test('partial constructors and indexers pair short and qualified ReadOnlySpan signatures',()=>{
  const source = `
    using System;
    partial class Example {
      public int Count;
      public Example() {}
      public partial Example(params ReadOnlySpan<int> values);
      public partial Example(params System.ReadOnlySpan<int> items) { Count = items.Length; }
      public partial int this[ReadOnlySpan<int> values] { get; }
      public partial int this[System.ReadOnlySpan<int> actual] => actual.Length;
      public int Run() {
        return new Example(1,2,3,4).Count * 10 + this[values:[2,3]];
      }
    }`;
  const instance = new CSharpInterpreter().create(source,'Example');
  try { assert.equal(instance.invoke('Run'),42); }
  finally { instance.dispose(); }
});

test('named indexer arguments use the interface contract and evaluate collections in source order',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    interface IKeys { int this[int index, ReadOnlySpan<int> values] { get; set; } }
    class Example : IKeys {
      int sequence, stored;
      int Next() => ++sequence;
      int IKeys.this[int offset, ReadOnlySpan<int> keys] {
        get => stored + offset + keys.Length;
        set => stored = keys[0]*1000 + keys[1]*100 + offset*10 + value;
      }
      public int Run() {
        IKeys item = this;
        item[values:[Next(),Next()],index:Next()] = Next();
        return item[index:5,values:[0,1]];
      }
    }`,'Example');
  try { assert.equal(instance.invoke('Run'),1241); }
  finally { instance.dispose(); }
});

test('overloaded indexer collection targets are selected without running rejected accessors',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class Example {
      public int this[ReadOnlySpan<int> items] => items.Length;
      public int this[ReadOnlySpan<string> items] => items.Length * 10;
      public int this[int items] => throw new Exception();
      public int Run() => this[items:["a","b"]] + this[items:[1,2,3]];
    }`,'Example');
  try { assert.equal(instance.invoke('Run'),23); }
  finally { instance.dispose(); }
});

test('partial overloads distinguish user-defined short names and nullable value types', () => {
  const {classes:[,demo]} = parse(`
    #nullable enable
    class Int32 {}
    partial class Demo {
      public partial int Read(System.Int32 value);
      public partial int Read(int? maybe);
      public partial int Read(Int32 custom);
      public partial int Read(System.String? name);
      public partial int Read(string text) => 4;
      public partial int Read(int? optional) => 2;
      public partial int Read(Int32 instance) => 3;
      public partial int Read(int number) => 1;
    }
  `);
  assert.deepEqual(demo.methods.map(m=>m.parameters[0].definitionName),['name','maybe','custom','value']);
});

test('partial declarations pair tuple syntax with the underlying System.ValueTuple signature',()=>{
  const source = `
    partial class Example {
      public partial int Sum(System.ValueTuple<int,int> value);
      public partial int Sum((int,int) pair) => pair.Item1 + pair.Item2;
      public partial int Read<T>((int,(T,string)) item);
      public partial int Read<U>(System.ValueTuple<int,System.ValueTuple<U,string>> row) => row.Item1;
      public int Run() => Sum(value:(3,4)) + Read<string>(item:(5,("hi","hello")));
    }`;
  const [type] = parse(source).classes;
  assert.deepEqual(type.methods.map(m=>m.name),['Sum','Read','Run']);
  assert.equal(type.methods[1].parameters[0].type,'(int,(U,string))');
  const instance = new CSharpInterpreter().create(source,'Example');
  try { assert.equal(instance.invoke('Run'),12); }
  finally { instance.dispose(); }
});

test('long tuple signatures count array ranks and nested generic arguments as single elements',()=>{
  const [type] = parse(`
    partial class Example {
      public partial int Read((int[,],System.Tuple<int,int>,int,int,int,int,int,int,int) input);
      public partial int Read(System.ValueTuple<int[,],System.Tuple<int,int>,int,int,int,int,int,
        System.ValueTuple<int,int>> row) => 1;
    }`).classes;
  assert.equal(type.methods.length,1);
  assert.equal(type.methods[0].parameters[0].definitionName,'input');
});

test('imported ValueTuple and tuple syntax match in either partial declaration',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    partial class Example {
      public partial int Sum(ValueTuple<int,int> input);
      public partial int Sum((int,int) pair) => pair.Item1 + pair.Item2;
      public partial int First((int,(int,int)) value);
      public partial int First(ValueTuple<int,ValueTuple<int,int>> row) => row.Item1;
      public int Run() => Sum(input:(3,4)) + First(value:(5,(6,7)));
    }`,'Example');
  try { assert.equal(instance.invoke('Run'),12); }
  finally { instance.dispose(); }
});

test('generic imports in partial signatures use arity even when a short alias exists',async()=>{
  const source = `
    using System.Collections.Generic;
    using List = System.String;
    partial class Example {
      public partial int Count(List<int> input);
      public partial int Count(System.Collections.Generic.List<int> items) => items.Count;
      public partial int Count(List text);
      public partial int Count(string s) => s.Length;
      public int Run() => Count(input:[2,3]) + Count(text:"abc");
    }`;
  const instance = await new CSharpInterpreter().createAsync(source,'Example');
  try { assert.equal(instance.invoke('Run'),5); }
  finally { instance.dispose(); }
});

test('a nested generic of the same arity remains distinct from imported CLR overloads',()=>{
  const [type] = parse(`
    using System;
    using System.Collections.Generic;
    partial class Example {
      public class List<T> {}
      public class ValueTuple<T,U> {}
      public partial int Read(List<int> data);
      public partial int Read(System.Collections.Generic.List<int> items);
      public partial int Read(ValueTuple<int,int> custom);
      public partial int Read((int,int) pair);
      public partial int Read(ValueTuple<int,int> a) => 1;
      public partial int Read(System.Collections.Generic.List<int> b) => 2;
      public partial int Read((int,int) c) => 3;
      public partial int Read(List<int> d) => 4;
    }`).classes;
  assert.deepEqual(type.methods.map(m=>m.parameters[0].definitionName),['custom','items','pair','data']);
});

test('ambiguous imported generic names stay unresolved during partial merging',()=>{
  // Semantic ambiguity must not silently attach a body to a declaration.
  for (const directive of ['using UserTypes;', 'using static Container;']) {
    const [type] = parse(`
      using System.Collections.Generic;
      ${directive}
      partial class Example {
        public partial int Read(List<int> data);
        public partial int Read(System.Collections.Generic.List<int> items) => 2;
      }
      namespace UserTypes { public class List<T> {} }
      static class Container { public class List<T> {} }
    `).classes;
    assert.equal(type.methods.length,2);
    assert.equal(type.methods[1].parameters[0].definitionName,undefined);
  }
});

test('extern partial constructors, methods, properties and events bind without script bodies', () => {
  const {classes:[native]} = parse(`
    partial class Native {
      public partial Native(int id);
      public partial event System.Action Changed;
      public partial int Id { get; set; }
      public partial int Read();
    }
    partial class Native {
      public extern partial Native(int id);
      public extern partial event System.Action Changed;
      public extern partial int Id { get; set; }
      public extern partial int Read();
    }
  `);
  assert.deepEqual(native.methods.map(m=>m.name),['Native','Read']);
  assert.deepEqual(native.fields.map(f=>f.name),['Changed','Id']);
  assert.ok([...native.methods,...native.fields].every(m=>m.modifiers.includes('extern')));
});

test('extension property lowering preserves getter return and setter parameter attributes', () => {
  const {classes:[,helpers]} = parse(`
    [System.AttributeUsage(System.AttributeTargets.All, AllowMultiple=true)]
    class TagAttribute(string value) : System.Attribute;
    static class Properties {
      extension(string text) {
        [Tag("property")]
        public int Value {
          [return: Tag("result")] get => text.Length;
          [param: Tag("setter")] set {}
        }
      }
    }
  `);
  const [get,set] = helpers.methods;
  assert.deepEqual(get.attributes.map(a=>a.args[0].value),['property','result']);
  assert.equal(get.attributes[1].target,'return');
  assert.equal(set.parameters.at(-1).attributes[0].args[0].value,'setter');
});

test('semicolon type bodies and partial unions retain constructors and case types', () => {
  const {classes:[tag,marker,empty,phase,derived,result]} = parse(`
    public interface ITag;
    public readonly struct Marker : ITag;
    public enum Empty : byte;
    public closed class Phase;
    public sealed class Countdown(int seconds) : Phase;
    public partial union Result { public bool IsText => Value is string; }
    public partial union Result(int, string);
  `);
  assert.equal(tag.kind,'interface');
  assert.deepEqual(marker.bases,['ITag']);
  assert.equal(empty.fields.length,0);
  assert.ok(phase.closed);
  assert.deepEqual(derived.methods[0].params,['seconds']);
  assert.deepEqual(result.caseTypes,['int','string']);
  assert.equal(result.methods.length,2);
  assert.ok(result.fields.some(f=>f.name === 'IsText' && f.get));
});

test('generic method parameter attributes and alias-qualified explicit conversions', () => {
  const {classes:[,converter]} = parse(`
    namespace Values;
    interface IConvert<T> {
      static abstract explicit operator int(T x);
      void Map<K, V>(K key, V value);
    }
    struct Converter : IConvert<Converter> {
      static explicit global::Values.IConvert<Converter>.operator int(Converter x) => 0;
      void IConvert<Converter>.Map<K, [Marker] V>(K key, V value) {}
    }
    class MarkerAttribute : System.Attribute;
  `);
  assert.equal(converter.methods[0].explicitInterface,'Values.IConvert<Converter>');
  assert.equal(converter.methods[1].explicitInterface,'IConvert<Converter>');
  assert.deepEqual(converter.methods[1].generic,['K','V']);
  assert.throws(()=>parse('class Bad { void M<T, [A]>() {} }'),SyntaxError);
});

test('nested generic interface members share the exact type name of the base declaration', () => {
  const source = `
    namespace Ops;
    public class Group<T> {
      public interface I<TSelf> where TSelf : I<TSelf> {
        T this[int index] { get; }
        TResult Map<TResult>(T input, System.Func<T,TResult> fn) where TResult : notnull;
        static abstract TSelf operator +(TSelf left, TSelf right);
        static abstract explicit operator int(TSelf value);
      }
    }
    public readonly record struct Code(int Value) : global::Ops.Group<int>.I<Code> {
      int global::Ops.Group<int>.I<Code>.this[int index] => Value + index;
      TResult global::Ops.Group<int>.I<Code>.Map<TResult>(int input, System.Func<int,TResult> fn) => fn(input);
      static Code global::Ops.Group<int>.I<Code>.operator +(Code left,Code right) => new(left.Value + right.Value);
      static explicit global::Ops.Group<int>.I<Code>.operator int(Code value) => value.Value;
    }
  `;
  const {classes:[,contract,code]} = parse(source);
  assert.deepEqual(contract.constraints,[{parameter:'TSelf',types:['I<TSelf>']}]);
  assert.deepEqual(contract.methods[0].constraints,[{parameter:'TResult',types:['notnull']}]);
  assert.equal(code.base,'Ops.Group<int>.I<Code>');
  const members = [...code.fields,...code.methods].filter(m=>m.explicitInterface);
  assert.deepEqual(members.map(m=>m.name),['this','Map','operator +','explicit operator int']);
  assert.ok(members.every(m=>m.explicitInterface === code.base));
  assert.deepEqual(members[1].generic,['TResult']);
  const qualified = parse(source,undefined,true).classes[2];
  assert.equal(qualified.base,'global::Ops.Group<int>.I<Code>');
  const explicit = [...qualified.fields,...qualified.methods].filter(m=>m.explicitInterface);
  assert.equal(explicit.length,4);
  assert.ok(explicit.every(m=>m.explicitInterface === qualified.base));
});

test('qualified top-level resources and using aliases coexist with partial Program', () => {
  const {usings,classes:[program]} = parse(`
    using var = System.Int32;
    using global::System.IDisposable? item = null;
    using System.Collections.Generic.IEnumerator<int> cursor = Open();
    public partial class Program {
      static System.Collections.Generic.IEnumerator<int> Open() => throw new System.Exception();
    }
  `);
  assert.equal(usings.length,1);
  assert.equal(usings[0].alias,'var');
  const main = program.methods.find(m=>m.name === 'Main');
  assert.deepEqual(main.body.items.map(s=>s.resource.type),[
    'System.IDisposable?','System.Collections.Generic.IEnumerator<int>'
  ]);
  assert.ok(program.methods.some(m=>m.name === 'Open'));
});

test('contextual type names and extended parameter modifiers are distinguished', () => {
  const {classes:[methods]} = parse(`
    static class Methods {
      public static void Read(params scoped System.ReadOnlySpan<int> values) {}
      public static void Keep(scoped[] values, scoped<int> value) {}
      public static T Identity<T>(T value) where T : allows => value;
      extension([Marker] scoped ref int counter) { public void Add(int step) => counter += step; }
    }
    class @scoped;
    class @scoped<T>;
    interface allows;
    class MarkerAttribute : System.Attribute;
  `);
  const [read,keep] = methods.methods;
  assert.ok(read.parameters[0].scoped);
  assert.equal(read.parameters[0].modifier,'params');
  assert.deepEqual(keep.parameters.map(x=>x.type),['scoped[]','scoped<int>']);
  assert.ok(methods.extensions[0].receiver.scoped);
  assert.equal(methods.extensions[0].receiver.attributes[0].name,'Marker');
});

test('partial nested types remain separate across enclosing generic arities', () => {
  const {classes} = parse(`
    class Container { public partial class State { public int Id; } }
    class Container<T> { public partial class State { public T Data; } }
  `);
  const nested = classes.filter(c=>c.declaringType === 'Container');
  assert.deepEqual(nested.map(c=>c.fields.map(f=>f.name)),[['Id'],['Data']]);
});

test('type, delegate, method and local function constraints retain parameter names and order', () => {
  const {classes:[factory,base,derived]} = parse(`
    delegate T Factory<T>() where T : class?, INode<T>, new();
    abstract class Repository<TKey, TValue>
      where TKey : notnull
      where TValue : struct, System.IComparable<TValue>
    {
      public abstract T? Read<T>(TKey key);
      public void Write<T>(T input) where T : IWriter<TKey, TValue>, allows ref struct {
        static int Size<TItem>() where TItem : unmanaged => sizeof(TItem);
      }
    }
    class Store : Repository<int, long> {
      public override T? Read<T>(int key) where T : default => default;
    }
  `);
  assert.deepEqual(factory.constraints,[{parameter:'T',types:['class?','INode<T>','new()']}]);
  assert.deepEqual(base.constraints,[
    {parameter:'TKey',types:['notnull']},
    {parameter:'TValue',types:['struct','System.IComparable<TValue>']},
  ]);
  const write = base.methods.find(m=>m.name === 'Write');
  assert.deepEqual(write.constraints,[{parameter:'T',types:['IWriter<TKey,TValue>','allows ref struct']}]);
  assert.deepEqual(write.body.items[0].constraints,[{parameter:'TItem',types:['unmanaged']}]);
  assert.deepEqual(derived.methods[0].constraints,[{parameter:'T',types:['default']}]);
});

test('extension lowering preserves receiver and method constraints independently', () => {
  const [helpers] = parse(`
    static class Helpers {
      extension<T>(ICollection<T> source) where T : class {
        public int Length => source.Count;
        public U Create<U>() where U : T, new() => new U();
      }
    }
  `).classes;
  const block = [{parameter:'T',types:['class']}];
  const method = [{parameter:'U',types:['T','new()']}];
  assert.deepEqual(helpers.extensions[0].constraints,block);
  assert.deepEqual(helpers.extensions[0].methods[0].constraints,method);
  assert.deepEqual(helpers.methods.find(m=>m.name === 'Create').constraints,[...block,...method]);
  assert.deepEqual(helpers.methods.find(m=>m.name === 'get_Length').constraints,block);
});

test('static extension accessors and operators bind to their own extended type', () => {
  const [helpers] = parse(`
    static class Helpers {
      private static int level;
      extension(Point) {
        public static int Level { get => level; set => level = value; }
        public static Point operator +(Point left, Point right) => new(left.X + right.X);
      }
      extension(Line line) {
        public static int Level => 1;
        public int Length => line.End - line.Start;
      }
    }
    readonly record struct Point(int X);
    readonly record struct Line(int Start, int End);
  `).classes;
  assert.deepEqual(helpers.fields.map(f=>f.name),['level']);
  const getters = helpers.methods.filter(m=>m.name === 'get_Level');
  assert.deepEqual(getters.map(m=>m.extensionType),['Point','Line']);
  assert.ok(getters.every(m=>m.extensionStatic && m.static && !m.params.length));
  assert.equal(getters[0].body,helpers.extensions[0].fields[0].get);
  assert.equal(getters[1].body,helpers.extensions[1].fields[0].get);
  const setter = helpers.methods.find(m=>m.name === 'set_Level');
  assert.deepEqual(setter.params,['value']);
  assert.equal(setter.extensionType,'Point');
  assert.ok(setter.extensionStatic);
  const operator = helpers.methods.find(m=>m.name === 'operator +');
  assert.deepEqual(operator.params,['left','right']);
  assert.ok(operator.extensionStatic);
  assert.equal(operator.extensionType,'Point');
  assert.deepEqual(operator.extensionGeneric,[]);
  const length = helpers.methods.find(m=>m.name === 'get_Length');
  assert.equal(length.extensionStatic,false);
  assert.deepEqual(length.params,['line']);
});

test('extension block generic parameters stay separate from method parameters and ref receivers', () => {
  const [helpers] = parse(`
    static class Helpers {
      extension<T>(Box<T>) where T : class, new() {
        public static T Empty => new T();
        public static T Create<U>(U seed) where U : struct => new T();
      }
      extension<T>(ref Slot<T> slot) where T : struct {
        public T Value { get => slot.Item; set => slot.Item = value; }
        public void Clear() => slot.Item = default;
      }
    }
    class Box<T>;
    struct Slot<T> { public T Item; }
  `).classes;
  for (const method of helpers.methods) assert.deepEqual(method.extensionGeneric,['T']);
  const create = helpers.methods.find(m=>m.name === 'Create');
  assert.deepEqual(create.generic,['T','U']);
  assert.deepEqual(create.params,['seed']);
  assert.equal(create.extensionType,'Box<T>');
  assert.ok(create.extensionStatic);
  const empty = helpers.methods.find(m=>m.name === 'get_Empty');
  assert.deepEqual(empty.params,[]);
  assert.deepEqual(empty.constraints,[{parameter:'T',types:['class','new()']}]);
  assert.deepEqual(create.constraints,[...empty.constraints,{parameter:'U',types:['struct']}]);
  const slot = helpers.methods.filter(m=>m.extensionType === 'Slot<T>');
  assert.deepEqual(slot.map(m=>m.name).sort(),['Clear','get_Value','set_Value']);
  for (const method of slot) {
    assert.equal(method.extensionStatic,false);
    assert.equal(method.parameters[0].modifier,'ref');
    assert.equal(method.parameters[0].extension,true);
    assert.deepEqual(method.constraints,[{parameter:'T',types:['struct']}]);
  }
});

test('merged partial declarations retain constraints without duplicate clauses', () => {
  const [cache] = parse(`
    partial class Cache<T> {
      partial void Add<U>(U value) where U : class, new();
    }
    partial class Cache<T> where T : notnull {
      partial void Add<U>(U value) where U : class, new() {}
    }
    partial class Cache<T> where T : notnull {}
  `).classes;
  assert.deepEqual(cache.constraints,[{parameter:'T',types:['notnull']}]);
  assert.equal(cache.methods.length,1);
  assert.deepEqual(cache.methods[0].constraints,[{parameter:'U',types:['class','new()']}]);
});

test('type-wide modifiers from later parts control constructor visibility and type metadata',()=>{
  const source = `
    partial class Abstract(int id);
    public abstract partial class Abstract;
    partial class Utility {}
    public static partial class Utility {}
    partial record Base(int Id);
    public abstract partial record Base;
    partial struct Token {}
    public readonly ref partial struct Token {}
    partial class Closed {}
    closed partial class Closed {}
    class Test {
      public int Run() => typeof(Abstract).GetConstructors().Length
        + typeof(Utility).GetConstructors().Length + typeof(Base).GetConstructors().Length;
    }`;
  const [abstract,utility,base,token,closed] = parse(source).classes;
  assert.ok(abstract.modifiers.includes('abstract') && abstract.modifiers.includes('public'));
  assert.ok(utility.static && utility.modifiers.includes('static'));
  assert.ok(base.modifiers.includes('abstract'));
  assert.ok(token.modifiers.includes('ref') && token.modifiers.includes('readonly'));
  assert.ok(closed.closed && closed.modifiers.includes('closed'));
  const instance = new CSharpInterpreter().create(source,'Test');
  try { assert.equal(instance.invoke('Run'),0); }
  finally { instance.dispose(); }
});

test('required member accessibility accounts for public visibility in another partial declaration',()=>{
  const source = `
    partial class Target { internal required int X; }
    public partial class Target {}
    class Test {}
  `;
  assert.doesNotThrow(()=>parse(source));
  assert.throws(()=>new CSharpInterpreter().create(source,'Test'),/CS9032/);
});

test('partial classes inherit a concrete base from another file regardless of interface order',()=>{
  const files = [
    {path:'Contract.cs',source:`
      namespace Work;
      interface Tag {}
      partial class Item : Tag {}
      partial class Box : Tag {}
      class Test { public int Run() => new Item(4).Id + new Box().Value; }
    `},
    {path:'Derived.cs',source:`
      using Root = Models.Parent;
      using Models;
      namespace Work;
      partial class Item(int x) : Root(x + 1) {}
      partial class Box : Base<int> {}
    `},
    {path:'Base.cs',source:`
      namespace Models;
      class Parent(int id) { public int Id => id; }
      class Base<T> { public int Value => 6; }
    `}
  ];
  for (const project of [files,[...files].reverse()]) {
    const item = parse(project).classes.find(c=>c.name==='Item');
    assert.equal(item.base,'Root');
    assert.equal(item.baseLexical?.sourcePath ?? item.sourcePath,'Derived.cs');
    assert.ok(item.bases.includes('Tag'));
    const instance = new CSharpInterpreter().create(project,'Work.Test');
    try { assert.equal(instance.invoke('Run'),11); }
    finally { instance.dispose(); }
  }
});

test('contextual keywords and verbatim identifiers work as constructor names', () => {
  for (const token of ['partial','async','record','union','scoped','safe','@file','@class','@event',
    '@required','@closed','@extension','@partial','@async','@record','@union']) {
    const [type] = parse(`class ${token} {
      public ${token}() : this("ok") {}
      public ${token}(string s) {}
    }`).classes;
    assert.deepEqual(type.methods.map(m=>m.name),[type.name,type.name],token);
    assert.equal(type.methods[0].initializer.target,'this');
    assert.deepEqual(type.methods[1].params,['s']);
    assert.deepEqual(type.methods[1].modifiers,['public']);
  }
});

test('partial constructors distinguish the modifier, owner and tuple result', () => {
  const [type] = parse(`
    partial class async {
      public partial async();
      public partial async() {}
      public async([Marker(nameof(async))] int x, int y = default(int)) : this() {}
      public async (int X, int Y) Read() => (0, 0);
    }
  `).classes;
  assert.equal(type.methods.length,3);
  const [empty,pair,read] = type.methods;
  assert.ok(empty.partial && empty.body);
  assert.equal(empty.name,'async');
  assert.equal(pair.name,'async');
  assert.deepEqual(pair.params,['x','y']);
  assert.equal(read.name,'Read');
  assert.equal(read.result,'(int,int)');
  assert.ok(read.body.async);
});

test('constructors and destructors reject invalid signatures and initializers', () => {
  for (const source of [
    'class C { public C(int value) where T : class {} }',
    'class C { ~C; }',
    'class C { ~C(int value) {} }',
    'class partial { public partial(string value) : other() {} }',
    'class async { public async(int value) : base {} }',
    'class @file { public @file() => ; }',
    'class record { public record(int value {} }'
  ]) assert.throws(()=>parse(source),SyntaxError,source);
});

test('ref field rebinding and referent writability are independent', () => {
  const [type] = parse(`
    ref struct Storage {
      public ref int Writable;
      public readonly ref int Fixed;
      public ref readonly int View;
      public readonly ref readonly int Frozen;
      public readonly int Count;
      public readonly ref int GetWritable() => ref Writable;
      public ref readonly int GetView() => ref View;
      public readonly ref readonly int GetFrozen() => ref Frozen;
    }
  `).classes;
  assert.deepEqual(type.fields.map(f=>[f.refReturn,f.readonly,f.readonlyReturn]),[
    [true,false,false],
    [true,true,false],
    [true,false,true],
    [true,true,true],
    [false,true,false]
  ]);
  assert.deepEqual(type.fields[3].modifiers,['public','readonly','ref','readonly']);
  assert.deepEqual(type.methods.map(m=>m.readonlyReturn),[false,true,true]);
});

test('ref signatures distinguish contextual type names from nested declarations and extensions', () => {
  const {classes} = parse(`
    namespace record { public struct Item {} }
    public struct @union<T> {}
    public struct @extension<T> {}
    public interface IReader<T> where T : unmanaged, allows ref struct {
      ref readonly record.Item Current { get; }
      ref readonly union<int> this[int i] { get; }
      ref readonly extension<int> Read();
    }
    public ref struct Holder {
      public readonly ref readonly record.Item Field;
      public ref extension<int> Link;
      public ref readonly union<int>[] Items => throw null;
    }
  `);
  const [reader,holder] = classes.slice(-2);
  assert.deepEqual(reader.constraints,[{parameter:'T',types:['unmanaged','allows ref struct']}]);
  assert.deepEqual(reader.fields.map(f=>f.type),['record.Item','union<int>']);
  assert.equal(reader.methods[0].result,'extension<int>');
  assert.ok([...reader.fields,...reader.methods].every(m=>m.refReturn && m.readonlyReturn));
  assert.deepEqual(holder.fields.map(f=>[f.type,f.readonlyReturn]),[
    ['record.Item',true],['extension<int>',false],['union<int>[]',true]
  ]);
  assert.ok(holder.fields[0].readonly);
  assert.ok(holder.fields[1].refReturn);
});

test('required partial properties can have nested tuple and tuple-array types', () => {
  const [settings] = parse(`
    public partial class Settings {
      public required partial (int X, int Y) Origin { get; set; }
      public required partial (string Key, (int Low, int High) Range)[] Limits { get; init; }
    }
    public partial class Settings {
      public required partial (int X, int Y) Origin { get => field; set => field = value; }
      public required partial (string Key, (int Low, int High) Range)[] Limits {
        get => field;
        init => field = value;
      }
    }
  `).classes;
  assert.deepEqual(settings.fields.map(f=>f.type),['(int,int)','(string,(int,int))[]']);
  assert.ok(settings.fields.every(f=>f.required && f.partial && f.get && f.set));
  assert.ok(settings.fields[1].initOnly);
  assert.equal(settings.methods.length,0);
});

test('contextual modifier pairs can still be an alias and a method name', () => {
  const [type] = parse(`
    using async = System.Int32;
    class Example {
      public async partial(int x, int y) => x + y;
      public async safe((int X, int Y) value) { return value.X; }
    }
  `).classes;
  assert.deepEqual(type.methods.map(m=>[m.result,m.name]),[['async','partial'],['async','safe']]);
});

test('record and union can name members after a contextual type alias beside nested declarations', () => {
  const [container,data,choice,named] = parse(`
    using async = System.String;
    partial class Container {
      public async record(int x) => "ok";
      public async union<T>(T value) => "ok";
      public partial record Data(int Number);
      public partial union Choice(int, string);
    }
    partial class Named {
      public partial async record { get; }
      public partial async record => "ok";
      public async union = "ok";
    }
  `).classes;
  assert.deepEqual(container.methods.map(m=>[m.name,m.result,m.generic]),[
    ['record','async',[]],['union','async',['T']]
  ]);
  assert.deepEqual([data,choice].map(t=>[t.kind,t.declaringType,t.partial]),[
    ['record','Container',true],['union','Container',true]
  ]);
  assert.deepEqual(named.fields.map(f=>[f.name,f.type]),[['record','async'],['union','async']]);
  assert.ok(named.fields[0].get);
});

test('extension blocks allow semicolon bodies, trailing semicolons and extern accessor declarations', () => {
  const [type] = parse(`
    static class Extensions {
      extension<T>(T) where T : class;
      extension(string text) {
        public extern int LabelSize { get; }
        public extern ref readonly char Initial { get; }
        public extern char this[int index] { get; set; }
      };
      extension(int) { public static extern int Limit { get; } }
    }
  `).classes;
  assert.equal(type.extensions.length,3);
  assert.deepEqual(type.extensions[0].constraints,[{parameter:'T',types:['class']}]);
  assert.deepEqual(type.methods.map(m=>[m.name,m.params]),[
    ['get_LabelSize',['text']],
    ['get_Initial',['text']],
    ['get_this',['text','index']],
    ['set_this',['text','index','value']],
    ['get_Limit',[]]
  ]);
  assert.ok(type.methods[1].readonlyReturn);
  assert.ok(type.methods.every(m=>m.body === null && m.modifiers.includes('extern')));
  assert.throws(()=>parse('static class E { extension(int) }'),SyntaxError);
});

test('mixed deconstruction preserves grouped, ref-return and nested assignment targets', () => {
  const [type] = parse(`
    class Example {
      int x, y;
      ref int Slot() => ref x;
      void Bind(bool first) {
        ((x), int a) = (1, 2);
        ((Slot(), int b), int c) = ((3, 4), 5);
        ((first ? ref x : ref y), int d) = (6, 7);
        (int e, (y, _), var (f, (g, h))) = (8, (9, 10), (11, (12, 13)));
      }
    }
  `).classes;
  const [grouped,nested,choice,mixed] = type.methods[1].body.items;
  assert.equal(grouped.items[1].expr.left.name,'x');
  assert.equal(nested.items[1].names[1].name,'b');
  assert.equal(nested.items[2].expr.left.callee.name,'Slot');
  assert.equal(choice.items[1].expr.left.kind,'conditional');
  assert.equal(choice.items[1].expr.left.yes.op,'ref');
  assert.deepEqual(mixed.items.at(-1).names.map(x=>x.name),['g','h']);
});

test('unsafe deconstruction keeps pointer syntax separate from ordinary members', () => {
  const [type] = parse(`
    unsafe struct Pair {
      public int X;
      void Bind(int* x, Pair* p) {
        (*x, int a) = (1, 2);
        (p->X, int b) = (3, 4);
      }
    }
  `).classes;
  const [dereference,member] = type.methods[0].body.items;
  assert.equal(dereference.items[1].expr.left.op,'*');
  assert.equal(member.items[1].expr.left.kind,'pointer');
});

test('for initializers mix deconstruction declarations and expressions in source order', () => {
  const [type] = parse(`
    class Example {
      void Bind() {
        int x;
        for (x = 0, (int i, x) = (1, 5), var (a, b) = (2, 3); i < x; i++) {}
      }
    }
  `).classes;
  const init = type.methods[0].body.items[1].init;
  assert.deepEqual(init.items.map(step=>step.kind),['expr','declarations','var']);
  assert.equal(init.items[1].items[0].names[0].name,'i');
  assert.deepEqual(init.items[2].names.map(x=>x.name),['a','b']);
  for (const statement of [
    '(1, int n) = (2, 3);',
    '((x ? y : z), int n) = (2, 3);',
    'var (one) = (1, 2);',
    'for (; true; (int n, x) = (1, 2)) {}',
    'for (x = 1, int i = 0; i < 2; i++) {}'
  ]) assert.throws(()=>parse('class Bad { void M() {' + statement + '} }'),SyntaxError,statement);
});
