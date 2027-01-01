import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/parser.js';

test('a writable nameof expression binds as a ref call, including field-backed accessors', () => {
  const source = `
    class C {
      int[] items = [1];
      ref int nameof(int n) => ref items[n];
      int Slot { get; set { nameof(field) += value; field = 0; } }
      void Set(out int value) { value = 5; }
      void Add(ref int value) { value++; }
      void Update(int i) {
        (nameof(i)) = 7;
        ref int n = ref nameof(i);
        ++(nameof(i));
        nameof(i)++;
        Set(out nameof(i));
        Add(ref nameof(i));
      }
    }`;
  for (const runtime of [false,true]) {
    const cls = parse(source,undefined,runtime).classes[0];
    const setter = cls.fields.find(f=>f.name==='Slot').set.items[0].expr;
    assert.equal(setter.left.kind,'call');
    assert.equal(setter.left.args[0].name,'field');
    const [set,alias,pre,post,output,input] = cls.methods.find(m=>m.name==='Update').body.items;
    for (const call of [set.expr.left,alias.init.arg,pre.expr.arg,post.expr.arg,
      output.expr.args[0],input.expr.args[0]]) {
      assert.equal(call.kind,'call');
      assert.equal(call.callee.name,'nameof');
      assert.equal(call.args[0].name,'i');
    }
  }
  assert.deepEqual(parse('class C { string M() => nameof(C); }').classes[0].methods[0].body.expr,
    {kind:'literal',value:'C'});
});

test('caller information preserves source spelling and individual chained call sites', () => {
  const [type] = parse(`using System.Runtime.CompilerServices;
class C {
  C Run(int n) =>
    new C()
      .Test(number: /*before*/ checked((@n + /*keep*/ 0x0_F)) /*after*/)
      .Next(ref @n, out int answer);
  C Test(int number, [CallerArgumentExpression("number")] string text = "",
      [CallerLineNumber] int line = 0) => this;
  C Next(ref int n, out int value) { value = n; return this; }
}`,undefined,true).classes;
  const next = type.methods[0].body.expr;
  const testCall = next.callee.target;
  const created = testCall.callee.target;
  assert.deepEqual(next.args.map(arg => arg.callerText), ['@n','int answer']);
  assert.equal(testCall.args[0].callerText, '@n + /*keep*/ 0x0_F');
  assert.equal(created.callerText, 'new C()');
  assert.equal(testCall.callerText, 'new C()\n      .Test(number: /*before*/ checked((@n + /*keep*/ 0x0_F)) /*after*/)');
  assert.deepEqual([created,testCall,next].map(node => node.callerLocation.line), [4,5,6]);
});

test('caller argument source distinguishes grouping, internal parentheses and conditional access', () => {
  const [type] = parse(`using System.Runtime.CompilerServices;
class C {
  C Value => this;
  C Read(int n, [CallerArgumentExpression("n")] string text = "") => this;
  C Run(C item, int n) => (item!)?.Value.Read(((n + 1) * 2)!).Read((n));
  int At(int[] list, int n) => list[checked(n + 1)];
}`,undefined,true).classes;
  const last = type.methods.find(method => method.name === 'Run').body.expr;
  const first = last.callee.target;
  assert.equal(last.args[0].callerText,'n');
  assert.equal(first.args[0].callerText,'(n + 1) * 2');
  assert.equal(first.callee.target.callerText,'.Value');
  assert.equal(last.callee.target.callerText,'.Value.Read(((n + 1) * 2)!)');
  const index = type.methods.find(method => method.name === 'At').body.expr;
  assert.equal(index.target.callerText,'list');
  assert.equal(index.args[0].callerText,'n + 1');
});

test('nullable arrays in compound patterns do not consume a previous collection arm',()=>{
  for (const pattern of ['not string?[] x','not not string?[] { Length: 0 }','not int?[,]',
      'not null and string?[] { Length: 0 }','null or int?[] { Length: 0 }']) {
    const [type] = parse(`class C { int[] Choose(bool outer, bool inner, object data) =>
      outer ? inner ? [1] : data is ${pattern} ? [2] : [3] : []; }`).classes;
    const branch = type.methods[0].body.expr.yes;
    assert.equal(branch.kind,'conditional',pattern);
    assert.equal(branch.yes.kind,'array',pattern);
    assert.equal(branch.no.test.kind,'is',pattern);
  }
});

test('nullable array patterns leave the surrounding collection conditional intact',()=>{
  for (const pattern of ['int?[] x','int?[] { Length: 1 }','int?[,] x',
      'int?[] and not null','string?[] x','int?[]?[] x']) {
    const source = `class C { int[] M(bool flag,bool go,object o,int[] a,int[] b)
      => flag ? go ? [] : o is ${pattern} ? a : b : [2]; }`;
    assert.doesNotThrow(()=>parse(source),pattern);
  }
});

test('lambda parameter names require escaping reserved words',()=>{
  for (const word of ['bool','int','void','base','checked','explicit','event','virtual']) {
    for (const head of [word,'('+word+')','(int '+word+')']) {
      const source = name=>'class C { object M() => '+name+' => 1; }';
      assert.throws(()=>parse(source(head)),SyntaxError);
      const position = head.lastIndexOf(word);
      assert.doesNotThrow(()=>parse(source(head.slice(0,position)+'@'+head.slice(position))));
    }
  }
});

test('braced initializers require a declaration or an initializer context',()=>{
  assert.doesNotThrow(()=>parse(`
    class C {
      int[,] grid = { {1,2}, {3,4} };
      int[] Items { get; } = { 1, 2 };
      object M() => new C { Items = { [0] = 4 } };
    }`));
  for (const expression of ['({0})','F({1,2})','$"{({0})}"','x = { 0 }'])
    assert.throws(()=>parse('class C { object M() => '+expression+'; }'),SyntaxError);
});

test('classes, methods, casts and host references', () => {
  const {classes} = parse(String.raw`
    #region imports
    using A.B;
    using Alias = A.B;
    #endregion
    namespace A.B {
      [Marker] public class C : Parent {
        protected new Item Node => (Item)base.Node;
        private Timer timer;
        [Operation("test")] public override void Begin() {
          /* comment */ var label = Owner as Label;
          label.Text = Owner.Get<A.Folder>("a\nb").Name;
          timer = new Timer(Begin, 2.5e2);
          timer?.Dispose();
        }
      }
    }`);
  const [c] = classes;
  assert.equal(c.base,'Parent');
  assert.equal(c.fields[0].init.arg.target.name,'base');
  assert.equal(c.fields[1].init,null);
  const items = c.methods[0].body.items;
  assert.equal(items[0].init.arg.name,'Owner');
  assert.equal(items[1].expr.right.target.args[0].value,'a\nb');
  assert.equal(items[2].expr.right.args[1].value,250);
  assert.equal(items[3].expr.callee.optional,true);
});

test('operator precedence, comparisons and statement control flow', () => {
  const [m] = parse('namespace X; class T { static int F(int a,int b) { while (a < b) a += 1; if (!ok) return 0; else return a > 0 ? 1 + b * a : -1; } }').classes[0].methods;
  assert.ok(m.static);
  assert.deepEqual(m.params,['a','b']);
  const [loop,branch] = m.body.items;
  assert.equal(loop.test.op,'<');
  assert.equal(loop.body.expr.op,'+=');
  assert.equal(branch.no.expr.yes.right.op,'*');
  assert.equal(branch.no.expr.no.op,'-');
});

test('unsupported and malformed inputs fail before execution', () => {
  for (const text of ['#if A','throw new Error(;','return "unterminated;','while (true) {','/*','return 1e500;', 'return ' + '!'.repeat(500) + 'true;']) {
    assert.throws(() => parse('class C { void M() {' + text + '} }'),SyntaxError);
  }
  assert.throws(() => parse('class C {} garbage'),SyntaxError);
});

test('null coalescing binds right and only above the conditional operator', () => {
  const code = 'class C { bool M() => a ?? b ?? c ? true : false; }';
  const expr = parse(code).classes[0].methods[0].body.expr;
  assert.equal(expr.kind,'conditional');
  assert.equal(expr.test.op,'??');
  assert.equal(expr.test.right.op,'??');
  assert.throws(() => parse('class C { int M(int a, int a) => a; }'),SyntaxError);
});

test('typed lambdas, optional indexing, generic calls and named arguments', () => {
  const [m] = parse(`class C {
    object M() => F<List<int>>(source: rows?[^1], select: (int x) => x >>> 2, out var result);
  }`).classes[0].methods;
  const call = m.body.expr;
  assert.deepEqual(call.callee.typeArgs,['List<int>']);
  const [source, select, result] = call.args;
  assert.equal(source.argName,'source');
  assert.equal(source.optional,true);
  assert.equal(source.args[0].op,'^');
  assert.deepEqual(select.params,['x']);
  assert.equal(select.body.expr.op,'>>>');
  assert.equal(result.kind,'out');
  assert.equal(result.name,'result');
});

test('list and property patterns, guards, spread, slice and throw expressions', () => {
  const [m] = parse(`class C {
    object M(int[] xs) => xs switch {
      [> 0 and < 10, .. var tail] when tail.Length > 0 => [0, ..tail],
      { Length: > 1 } => xs[1..^1],
      _ => throw new Exception(nameof(xs)),
    };
  }`).classes[0].methods;
  const [a,b,c] = m.body.expr.arms;
  assert.equal(a.pattern.items[0].kind,'and');
  assert.equal(a.pattern.items[1].binding,'tail');
  assert.equal(a.guard.op,'>');
  assert.equal(a.expr.items[1].op,'..');
  assert.equal(b.pattern.properties[0].key,'Length');
  assert.equal(b.expr.args[0].kind,'range');
  assert.equal(c.expr.expr.args[0].value,'xs');
});

test('array creation accepts nullable array elements before sized or initialized ranks',()=>{
  const methods = parse(`
    class C {
      int[]?[] Sized(int n) => new int[]?[n];
      string?[]?[] Strings() => new string?[]?[] { null, ["x"] };
      int[]?[,] Grid() => new int[]?[,] { { null } };
      (int,int)[]?[] Rows() => new (int,int)[]?[] { null };
      int[][]?[] Nested() => new int[][]?[] { null };
      int? Length() => new int[2][]?.Length;
    }
  `).classes[0].methods.map(m=>m.body.expr);
  assert.deepEqual(methods.slice(0,5).map(e=>e.name),
    ['int[]?[]','string?[]?[]','int[]?[,]','(int,int)[]?[]','int[][]?[]']);
  assert.equal(methods[0].sizes[0].name,'n');
  assert.equal(methods[1].init[1].items[0].value,'x');
  assert.equal(methods[5].optional,true);
  assert.equal(methods[5].target.name,'int[][]');
});

test('collection expressions can start either conditional branch', () => {
  const [m] = parse('class C { int[] M(bool b) => b ? [1] : []; }').classes[0].methods;
  assert.equal(m.body.expr.yes.items[0].value,1);
  assert.deepEqual(m.body.expr.no.items,[]);
});

test('switch, list and slice patterns retain undesignated array and generic types', () => {
  const [values, lists] = parse(`class C {
    public object Payload;
    int Values(object x) => x switch {
      int?[] => 1,
      System.Collections.Generic.List<int> => 2,
      C { Payload: (int[] or string[]) } => 3,
      _ => 0
    };
    bool Lists(object[] xs) => xs is [int[], .. object[]] or [.. [string[], _]];
  }`).classes[0].methods.map(m => m.body.expr);
  assert.equal(values.arms[0].pattern.name, 'int?[]');
  assert.equal(values.arms[1].pattern.kind, 'type');
  assert.equal(values.arms[1].pattern.name, 'System.Collections.Generic.List<int>');
  const alternatives = values.arms[2].pattern.properties[0].pattern;
  assert.equal(alternatives.left.name, 'int[]');
  assert.equal(alternatives.right.name, 'string[]');
  assert.equal(lists.pattern.left.items[0].name, 'int[]');
  assert.equal(lists.pattern.left.items[1].pattern.name, 'object[]');
  assert.equal(lists.pattern.right.items[0].pattern.items[0].name, 'string[]');
});

test('constant patterns keep arithmetic after names, casts and grouped operands', () => {
  const [product, shift, checked, choices] = parse(`class C {
    const int Mask = 4;
    bool Product(int x) => x is Mask * 2 + 1;
    bool Shift(int x) => x is (C.Mask + 1) >> 1;
    bool Checked(int x) => x is checked(Mask * 2) + 1;
    int Choices(int x) => x switch {
      ((1 + 2) * 3) - 1 => 1,
      unchecked((byte)300) => 2,
      _ => 0
    };
  }`).classes[0].methods.map(m => m.body.expr);
  assert.equal(product.pattern.expr.left.op, '*');
  assert.equal(product.pattern.expr.op, '+');
  assert.equal(shift.pattern.expr.op, '>>');
  assert.equal(shift.pattern.expr.left.op, '+');
  assert.equal(checked.pattern.expr.left.op, 'checked');
  assert.equal(choices.arms[0].pattern.expr.left.op, '*');
  assert.equal(choices.arms[1].pattern.expr.op, 'unchecked');
});

test('bitwise constants in nested patterns stop at combinators and outer boolean operators', () => {
  const [grouped, list, arms] = parse(`class C {
    const int A = 1, B = 2;
    bool Grouped(int x, bool flag) => x is (A | B) && flag;
    bool List(int[] xs) => xs is [A | B or 0, .. [A & B]];
    int Arms(int x) => x switch { A | B => 3, (B ^ A) + 1 => 4, _ => 0 };
  }`).classes[0].methods.map(m => m.body.expr);
  assert.equal(grouped.op, '&&');
  assert.equal(grouped.left.pattern.expr.op, '|');
  assert.equal(list.pattern.items[0].kind, 'or');
  assert.equal(list.pattern.items[0].left.expr.op, '|');
  assert.equal(list.pattern.items[1].pattern.items[0].expr.op, '&');
  assert.equal(arms.arms[0].pattern.expr.op, '|');
  assert.equal(arms.arms[1].pattern.expr.left.op, '^');
});

test('stack allocation and pointer operations stay distinct from safe member access', () => {
  const [m] = parse(`class C {
    void M() {
      var buffer = stackalloc int[4];
      var data = stackalloc[] { 1, 2, 3 };
      var ptr = &data[0];
      *ptr = 5;
      var next = ((Node*)ptr)->Next;
    }
  }`).classes[0].methods;
  const [buffer, data, ptr, set, next] = m.body.items;
  assert.equal(buffer.init.kind,'stackalloc');
  assert.equal(buffer.init.sizes[0].value,4);
  assert.equal(data.init.init.length,3);
  assert.equal(ptr.init.op,'&');
  assert.equal(set.expr.left.op,'*');
  assert.equal(next.init.kind,'pointer');
  assert.equal(next.init.target.name,'Node*');
  for (const bad of ['stackalloc int[]','stackalloc[2]','stackalloc int[1,2]','p->']) {
    assert.throws(() => parse('class C { object M() => ' + bad + '; }'),SyntaxError);
  }
});

test('attributes, explicit return types, optional and params lambda parameters', () => {
  const [m] = parse(`class C {
    void M() {
      var f = [Marker] static int ([Parameter] int n = 2, params int[] values) => checked(n + values.Length);
      var g = (ref x, in y) => ref (x > y ? ref x : ref y);
      var h = (int x) => x > 0 ? unchecked(x + 1) : throw new Exception();
    }
  }`).classes[0].methods;
  const [f,g,h] = m.body.items.map(item => item.init);
  assert.equal(f.static,true);
  assert.equal(f.result,'int');
  assert.equal(f.attributes[0].name,'Marker');
  assert.equal(f.parameterAttributes[0][0].name,'Parameter');
  assert.deepEqual(f.parameterAttributes[1],[]);
  assert.equal(f.defaults[0].value,2);
  assert.equal(f.variadic,true);
  assert.equal(f.body.expr.op,'checked');
  assert.deepEqual(g.modifiers,['ref','in']);
  assert.equal(g.body.expr.op,'ref');
  assert.equal(g.body.expr.arg.yes.op,'ref');
  assert.equal(h.body.expr.yes.op,'unchecked');
  assert.equal(h.body.expr.no.kind,'throw');
});

test('open generics in nameof and typeof, collection constructor arguments', () => {
  const [m] = parse(`class C {
    void M() {
      var name = nameof(System.Collections.Generic.Dictionary<,>);
      var listType = typeof(List<>);
      List<int> values = [with(capacity: 20), 1, ..other];
    }
  }`).classes[0].methods;
  const [name,listType,values] = m.body.items.map(item => item.init);
  assert.equal(name.value,'Dictionary');
  assert.equal(listType.name,'List<>');
  assert.equal(values.constructorArgs[0].argName,'capacity');
  assert.equal(values.constructorArgs[0].value,20);
  assert.equal(values.items[1].op,'..');
  assert.throws(() => parse('class C { List<int> M() => [1, with(10)]; }'),SyntaxError);
});

test('named positional and recursive patterns and nested generic names', () => {
  const [m] = parse(`class C {
    object M(object value) => value switch {
      Point(X: > 0, Y: 0) { Visible: true } p => nameof(Dictionary<string, System.Collections.Generic.List<int>>),
      var (x, (_, y)) => x + y,
      _ => null
    };
  }`).classes[0].methods;
  const [point,tuple] = m.body.expr.arms;
  assert.equal(point.pattern.left.items[0].label,'X');
  assert.equal(point.pattern.right.binding,'p');
  assert.equal(point.expr.value,'Dictionary');
  assert.equal(tuple.pattern.items[1].items[1].binding,'y');
});

test('tuple types in arrays, collection initializers and contextual identifiers', () => {
  const [m] = parse(`class C {
    void M(object item) {
      var pairs = new (string Name, int Value)[] { ("x", 1) };
      var more = Array.Empty<(int,double)>();
      int[][] rows = new int[][] { [1], [] };
      if (item is Group group) group? .Run();
      var match = code is (byte)'M' or (byte)'L';
    }
  }`).classes[0].methods;
  const [pairs,more,rows,branch,match] = m.body.items;
  assert.equal(pairs.init.name,'(string,int)[]');
  assert.deepEqual(more.init.types,['(int,double)']);
  assert.equal(rows.init.init[1].items.length,0);
  assert.equal(branch.test.pattern.binding,'group');
  assert.equal(match.init.pattern.left.expr.kind,'cast');
});

test('method groups followed by relational operators split adjacent generic closers only as needed',()=>{
  const methods = parse(`
    using System;
    class C {
      public static bool operator <(Func<int> f,C x) => true;
      public static bool operator >(Func<int> f,C x) => true;
      public static bool operator <=(Func<int> f,C x) => true;
      public static bool operator >=(Func<int> f,C x) => true;
      int G<T>() => 1;
      bool A<T>(C x) => G<T> < x;
      bool B<T>(C x) => G<T> <= x;
      bool D<T>(C x) => G<T> >= x;
      bool E<T>(C x) => G<T>>=x;
      bool F<T>(C x) => G<System.Collections.Generic.List<T>>>=x;
      bool H<T>(C x) => G<(T X,T Y)>>=x;
      void Shift(int n) { n >>= 2; n >>>= 1; }
    }
  `).classes[0].methods;
  const comparisons = methods.slice(5,-1).map(m=>m.body.expr);
  assert.deepEqual(comparisons.map(e=>e.op),['<','<=','>=','>=','>=','>=']);
  assert.deepEqual(comparisons.map(e=>e.left.typeArgs[0]),
    ['T','T','T','T','System.Collections.Generic.List<T>','(T,T)']);
  assert.deepEqual(methods.at(-1).body.items.map(x=>x.expr.op),['>>=','>>>=']);
});

test('with as a value after a comparison does not imply a generic method group',()=>{
  const methods = parse(`
    class C {
      bool Compare(bool a,bool b) => a && b;
      bool M(int a,int b,int c,int with) => Compare(a < b,c > with);
      bool N(int a,int b,int c,int with) => Compare(a < b,c > with + 1);
    }
  `).classes[0].methods;
  for (const method of methods.slice(1)) {
    const args = method.body.expr.args;
    assert.deepEqual(args.map(a=>a.op),['<','>']);
  }
  assert.equal(methods[1].body.expr.args[1].right.name,'with');
});

test('generic method groups before delimiters, and comparisons with the same prefix', () => {
  const [m] = parse(`class C {
    void M() {
      Func<int,int> f = choose ? A::Tools.Convert<int> : global::Tools.Convert<int>;
      Func<int,int>[] a = [Map<int>];
      Func<int,int>[] b = new Func<int,int>[] { Map<int> };
      var c = a < b && b > c;
      var d = Compare(left < middle, right > end);
    }
  }`).classes[0].methods;
  const [f,a,b,c,d] = m.body.items.map(item => item.init);
  assert.equal(f.yes.target.alias,true);
  assert.equal(f.yes.target.target.name,'A');
  assert.deepEqual(f.yes.typeArgs,['int']);
  assert.equal(f.no.target.name,'Tools');
  assert.equal(f.no.target.global,true);
  assert.deepEqual(a.items[0].typeArgs,['int']);
  assert.deepEqual(b.init[0].typeArgs,['int']);
  assert.equal(c.left.op,'<');
  assert.equal(c.right.op,'>');
  assert.deepEqual(d.args.map(arg => arg.op),['<','>']);
});

test('global qualification survives local shadowing, generic roots and escaped aliases',()=>{
  const unit = parse(`
    using @global = Data;
    namespace Data { static class Api { public static int N=4; } }
    static class Tools<T> { public static int Value=5; }
    class C {
      string Run() {
        int Tools=2, Data=3;
        return $"{(global::Tools<int>.Value)}:{(global::Data.Api.N)}:{(@global::Api.N)}:{Tools}:{Data}";
      }
    }
  `);
  const body = unit.classes.find(c=>c.name==='C').methods[0].body;
  const [generic,path,alias,local,other] = body.items.at(-1).expr.parts.filter(x=>x.expr).map(x=>x.expr);
  assert.deepEqual(generic.target,{kind:'name',name:'Tools',global:true,typeArgs:['int']});
  assert.deepEqual(path.target.target,{kind:'name',name:'Data',global:true});
  assert.equal(path.target.global,undefined);
  assert.equal(alias.target.alias,true);
  assert.deepEqual(alias.target.target,{kind:'name',name:'global',aliasRoot:true});
  assert.deepEqual(local,{kind:'name',name:'Tools'});
  assert.deepEqual(other,{kind:'name',name:'Data'});
});

test('nested initializers are distinct from collection expressions', () => {
  const [m] = parse(`class C {
    State M() => new State {
      Child = { Rows = { 1, 2 }, Counts = { ["a"] = 4 } },
      Rows = [1, 2],
      Map = { ["key"] = { Name = "x" } }
    };
  }`).classes[0].methods;
  const [child,rows,map] = m.body.expr.init.map(item => item.right);
  assert.equal(child.initializer,true);
  assert.equal(child.items[0].right.initializer,true);
  assert.equal(child.items[1].right.items[0].left.kind,'index');
  assert.equal(rows.initializer,undefined);
  assert.equal(map.items[0].right.items[0].right.value,'x');
  assert.throws(() => parse('class C { Map M() => new() { [] = 1 }; }'),SyntaxError);
});

test('slice patterns support recursion, nested property tests and a single rest', () => {
  const [m] = parse(`class C {
    bool M(object o) => o is { Child.Values: [1, .. [> 2, .. var tail], 9] };
  }`).classes[0].methods;
  const [property] = m.body.expr.pattern.properties;
  assert.equal(property.key,'Child.Values');
  const slice = property.pattern.items[1];
  assert.equal(slice.pattern.kind,'list');
  assert.equal(slice.pattern.items[1].binding,'tail');
  assert.throws(() => parse('class C { bool M() => x is [.., 1, ..]; }'),SyntaxError);
});

test('casts on type expressions and null suppression after grouping', () => {
  const [m] = parse(`class C {
    void M(object value) {
      var id = (NodeId)typeof(Widget).GetFields()[0].GetValue(null);
      var size = (uint)sizeof(double);
      var text = (value)!.ToString();
    }
  }`).classes[0].methods;
  const [id,size,text] = m.body.items.map(item => item.init);
  assert.equal(id.kind,'cast');
  assert.equal(id.arg.kind,'call');
  assert.equal(size.arg.kind,'sizeof');
  assert.equal(text.callee.target.name,'value');
});

test('character and integral literal types remain available for overload resolution', () => {
  const [m] = parse(`class C {
    object M() => F('x', "x", 1u, 42L, 3ul, 0xFFLU, 0b1101u, 0xffff_ffff);
  }`).classes[0].methods;
  assert.deepEqual(m.body.expr.args.map(arg => arg.numericType),
    ['char',undefined,'uint','long','ulong','ulong','uint','uint']);
});

test('integer literals retain exact CLR values and suffix rules through UInt64.MaxValue', () => {
  const [m] = parse('class C { object M() => F(' + [
    '2147483647', '2_147_483_648', '4294967295', '4_294_967_296', '4294967296u',
    '0x1f_ffff_ffff_ffffL', '9007199254740992L', '9_007_199_254_740_993',
    '9223372036854775807', '9223372036854775808', '9223372036854775808l',
    '18_446_744_073_709_551_615', '18446744073709551615L', '18446744073709551615U',
    '0X_0000_FFFF_FFFF_FFFF_FFFFlU', '0B_' + '1'.repeat(64) + 'Ul',
    '0xDEAD_BEEF', '0b_0101uL', '0x00000000000000000000001', '0.5f', '1e18', '5M',
  ].join(',') + '); }').classes[0].methods;
  const max = 18446744073709551615n;
  assert.deepEqual(m.body.expr.args.map(a => [a.numericType, a.value]), [
    [undefined, 2147483647], ['uint', 2147483648], ['uint', 4294967295],
    ['long', 4294967296], ['ulong', 4294967296], ['long', Number.MAX_SAFE_INTEGER],
    ['long', 9007199254740992n], ['long', 9007199254740993n],
    ['long', 9223372036854775807n], ['ulong', 9223372036854775808n], ['ulong', 9223372036854775808n],
    ['ulong', max], ['ulong', max], ['ulong', max], ['ulong', max], ['ulong', max],
    ['uint', 0xdeadbeef], ['ulong', 5], [undefined, 1], ['float', 0.5], ['double', 1e18], ['decimal', 5],
  ]);
});

test('the signed minimum rule applies only to immediate literals with eligible suffixes', () => {
  const [m] = parse('class C { object M() => F(' + [
    '-2147483648', '-0x8000_0000', '-0b1' + '0'.repeat(31),
    '-9223372036854775808', '- /* gap */ 9_223_372_036_854_775_808L',
    '-0x8000_0000_0000_0000l', '-0b1' + '0'.repeat(63),
    '-2147483648U', '-2147483648L', '-(2147483648)', '-2147483648!',
    '-9223372036854775808UL', '-(9223372036854775808L)',
  ].join(',') + '); }').classes[0].methods;
  const args = m.body.expr.args;
  for (const arg of args.slice(0, 3))
    assert.deepEqual(arg, {kind:'literal', numericType:'int', value:-2147483648});
  for (const arg of args.slice(3, 7))
    assert.deepEqual(arg, {kind:'literal', numericType:'long', value:-9223372036854775808n});
  assert.deepEqual(args.slice(7).map(a => [a.op, a.arg.numericType]), [
    ['-', 'uint'], ['-', 'long'], ['-', 'uint'], ['-', 'uint'], ['-', 'ulong'], ['-', 'ulong'],
  ]);
});

test('overflowing integers fail at the literal before any lossy conversion', () => {
  const start = 'class C { object M() => ';
  for (const token of ['18446744073709551616', '18_446_744_073_709_551_616uL',
    '0x1_0000_0000_0000_0000', '0b1' + '0'.repeat(64), '9'.repeat(50000)]) {
    assert.throws(() => parse(start + token + '; }'), {
      name:'SyntaxError', message:'Integer literal out of range at offset ' + start.length,
    });
  }
});

test('decimal literals preserve the invariant spelling independently of their approximate value', () => {
  const [m] = parse('class C { object M() => F(' + [
    '9_007_199_254_740_993.00M', '.050_0E+00_2m', '000_042m', '1e-2M',
    '79228162514264337593543950335.49m', '-1.250m', '1.25d',
  ].join(',') + '); }').classes[0].methods;
  const args = m.body.expr.args;
  assert.deepEqual(args.slice(0, 5).map(a => [a.numericType, a.decimalText, a.value]), [
    ['decimal', '9007199254740993.00', 9007199254740992],
    ['decimal', '.0500E+002', 5],
    ['decimal', '000042', 42],
    ['decimal', '1e-2', 0.01],
    ['decimal', '79228162514264337593543950335.49', Number('79228162514264337593543950335')],
  ]);
  assert.equal(args[5].op, '-');
  assert.equal(args[5].arg.decimalText, '1.250');
  assert.equal(args[6].decimalText, undefined);
});

test('decimal literal rounding and overflow follow Roslyn at scale 28 and the 96-bit limit', () => {
  const parseValue = token => parse('class C { decimal M() => ' + token + '; }')
    .classes[0].methods[0].body.expr.value;
  const cases = [
    ['5e-29m', 0], ['5.0000000000000000001e-29m', 1e-28],
    ['15e-29M', 2e-28], ['25e-29m', 2e-28], ['35e-29m', 4e-28],
    ['0e9999999999999999999m', 0], ['1e-9999999999999999999m', 0],
    ['7922816251426433759354395033.55m', Number('7922816251426433759354395034')],
    ['1' + '0'.repeat(50000) + 'e-50000m', 1],
  ];
  for (const [token, expected] of cases) assert.equal(parseValue(token), expected);
  for (const token of ['79228162514264337593543950335.5m', '79228162514264337593543950336M',
    '1e29m', '1e9999999999999999999m', '9'.repeat(50000) + 'm']) {
    assert.throws(() => parseValue(token), /Decimal literal out of range/);
  }
});

test('contextual keywords in lambdas, declarations and constant patterns', () => {
  const methods = parse(`class C {
    int Sum(int nameof, int await) => nameof + await;
    int Local(object value) => value is int and ? and : 0;
    int Match(object value) => value is int when ? when : 0;
    bool Known(string text) => text is nameof(Sum) or nameof(Match);
    object Factory() => global::System.Func<int> () => () => 1;
    object Increment() => async => async + 1;
  }`).classes[0].methods.map(m => m.body.expr);
  const [sum,local,match,known,factory,increment] = methods;
  assert.equal(sum.left.name,'nameof');
  assert.equal(sum.right.name,'await');
  assert.equal(local.test.pattern.binding,'and');
  assert.equal(match.test.pattern.binding,'when');
  assert.equal(known.pattern.left.expr.value,'Sum');
  assert.equal(known.pattern.right.expr.value,'Match');
  assert.equal(factory.result,'System.Func<int>');
  assert.equal(factory.body.expr.kind,'lambda');
  assert.equal(increment.async,false);
  assert.deepEqual(increment.params,['async']);
});

test('nullable as-casts, unary operands and enum constants in patterns', () => {
  const items = parse(`class C {
    object M(object input, int n) {
      var first = input as int? ?? 0;
      var values = input as int?[];
      var minus = (long?)-n;
      var next = (byte)++n;
      var known = input is (DayOfWeek)1 or (DayOfWeek)2;
      return input is (int X, int Y)[] points ? points.Length : 0;
    }
  }`).classes[0].methods[0].body.items;
  assert.equal(items[0].init.left.name,'int?');
  assert.equal(items[1].init.name,'int?[]');
  assert.equal(items[2].init.arg.op,'-');
  assert.equal(items[3].init.arg.op,'++');
  assert.equal(items[4].init.pattern.right.expr.name,'DayOfWeek');
  assert.equal(items[5].expr.test.pattern.name,'(int,int)[]');
  assert.equal(items[5].expr.test.pattern.binding,'points');
});

test('target typed collections, nested conditionals and nullable array element types', () => {
  const [a,b,c,d,e,f] = parse(`class C {
    int[] Nested(bool x, bool y) => x ? y ? [1] : [2] : [3];
    int? Read(bool x, int[] rows) => x ? rows?[0] : null;
    object Cast() => (List<int>)[1, 2];
    object Empty() => (List<int>)[];
    object Shape() => new int[2][][,];
    bool Test(object x) => x is List<int?>?[] values;
  }`).classes[0].methods.map(m => m.body.expr);
  assert.equal(a.yes.yes.items[0].value,1);
  assert.equal(a.yes.no.items[0].value,2);
  assert.equal(b.yes.optional,true);
  assert.equal(c.kind,'cast');
  assert.equal(c.arg.items.length,2);
  assert.equal(d.arg.items.length,0);
  assert.equal(e.name,'int[][][,]');
  assert.equal(f.pattern.name,'List<int?>?[]');
});

test('nested collection conditionals ignore nullable constructors and spaced access in later arms',()=>{
  const methods = parse(`
    class C {
      int[] A(bool flag,bool go,int[] a,int[] b) =>
        flag ? go ? [] : new int?(1) is 1 ? a : b : [2];
      int[] B(bool flag,bool go,int[] a,int[] b) =>
        flag ? go ? [1] : new (int,int)?((1,2)) is null ? a : b : [2];
      int[] D(bool flag,bool go,int[] a,int[] b) =>
        flag ? go ? [] : new int[]?[2] is [] ? a : b : [2];
      int[] E(bool flag,bool go,int[] a,int[] b) =>
        flag ? go ? [1] : a ? /* access */ .Length == 0 ? a : b : [2];
    }
  `).classes[0].methods.map(m=>m.body.expr);
  for (const result of methods) {
    assert.equal(result.yes.kind,'conditional');
    assert.equal(result.yes.yes.kind,'array');
    assert.equal(result.yes.no.kind,'conditional');
    assert.equal(result.no.items[0].value,2);
  }
  assert.equal(methods[3].yes.no.test.left.optional,true);
});

test('optional indexing inside conditional arms binds before casts, prefix operators, await and throw',()=>{
  const [values,task] = parse(`
    class C {
      object A(bool flag,int[] a,Exception[] ex) => new {
        Negative = flag ? -a?[0] : null,
        Pair = (Plus:flag ? +a?[0] : null, Bits:flag ? ~a?[0] : null),
        Number = flag ? (int?)a?[0] : null,
        Failure = flag ? throw ex?[0] : 1
      };
      async Task<int?> B(bool flag,Task<int>[] tasks) => flag ? await tasks?[0] : 1;
    }
  `).classes[0].methods.map(m=>m.body.expr);
  const [negative,pair,cast,fail] = values.init.map(item=>item.right);
  for (const item of [negative,...pair.items,cast,task]) {
    assert.equal(item.yes.arg.kind,'index');
    assert.equal(item.yes.arg.optional,true);
  }
  assert.equal(fail.yes.kind,'throw');
  assert.equal(fail.yes.expr.optional,true);
});

test('ref wraps a conditional location or chained reassignment without grouping',()=>{
  const [pick,alias] = parse(`
    class C {
      ref int Pick(bool flag,ref int a,ref int b) => ref flag ? ref a : ref b;
      void Alias(ref int a,ref int b) { ref int r = ref a = ref b; }
    }
  `).classes[0].methods;
  assert.equal(pick.body.expr.op,'ref');
  assert.equal(pick.body.expr.arg.kind,'conditional');
  assert.equal(pick.body.expr.arg.no.op,'ref');
  const init = alias.body.items[0].init;
  assert.equal(init.op,'ref');
  assert.equal(init.arg.kind,'assign');
  assert.equal(init.arg.right.op,'ref');
});

test('collection conditionals can continue with members, indexing, operators or a switch', () => {
  const methods = parse(`class C {
    object A() => flag ? [1][0] : other;
    object B() => flag ? [1].Select<int,int>(x => x) : [];
    object Cc() => flag ? [] ?? value as int?[] : [];
    object D() => outer ? flag ? [1] switch { _ => [2] } : [] : [3];
    object E() => outer ? rows?[0] ?? fallback : [3];
    object F() => outer ? rows?[0].Select<int,int>(x => x) : [3];
  }`).classes[0].methods.map(m => m.body.expr);
  for (const expr of methods) assert.equal(expr.kind,'conditional');
  const [a,b,c,d,e,f] = methods;
  assert.equal(a.yes.target.kind,'array');
  assert.equal(a.yes.optional,false);
  assert.equal(b.yes.callee.target.kind,'array');
  assert.deepEqual(b.yes.types,['int','int']);
  assert.equal(c.yes.left.kind,'array');
  assert.equal(c.yes.right.name,'int?[]');
  assert.equal(d.yes.yes.arg.kind,'array');
  assert.equal(e.yes.left.optional,true);
  assert.equal(f.yes.callee.target.optional,true);
  // Keep the existing guard syntax when a case label supplies the final colon.
  const [guard] = parse(`class C {
    void Check(object value) {
      switch (value) {
        case int[] xs when xs?[0] == 1: break;
        case bool b when b ? [1] is int[] : false: break;
      }
    }
  }`).classes[0].methods[0].body.items;
  assert.equal(guard.sections[0].labels[0].guard.left.optional,true);
  assert.equal(guard.sections[1].labels[0].guard.yes.arg.kind,'array');
});

test('is and as distinguish nullable types from conditional collection and unary operands', () => {
  const [a,b,c,d,e,f] = parse(`class C {
    int[] A(object x) => x is int ? [] : [1];
    int[] B(object x) => x is int?[] ? [] : [1];
    int[] Cc(object x) => x is (int a, int b) ? [] : [1];
    object D() => x as T?[] ? -y : z;
    object E() => x as T ? typeof(T) : null;
    object F() => x as T ? *p : y;
  }`).classes[0].methods.map(m => m.body.expr);
  assert.equal(a.test.pattern.name,'int');
  assert.equal(a.yes.kind,'array');
  assert.equal(b.test.pattern.name,'int?[]');
  assert.equal(c.test.pattern.kind,'positional');
  assert.equal(d.test.name,'T?[]');
  assert.equal(d.yes.op,'-');
  assert.equal(e.yes.kind,'typeof');
  assert.equal(f.yes.op,'*');
});

test('casts distinguish contextual names, tuples and generic operands from grouped values', () => {
  const [a,b,c,d,e,f,g,h,i,j,k] = parse(`class C {
    object A() => ((A a, B b))[item];
    object B() => (global::Value)-n;
    object Cc() => (@int)-n;
    object D() => (nint)-n;
    object E() => (F<int>)-n;
    object Ff() => (F<int>)[1];
    object G() => (T)unsafe(x);
    object H() => (System.Func<int>)delegate { return 1; };
    object I() => (rows)[0];
    object J() => (global::Value<int>)++n;
    object K() => (D)static async delegate { await Work(); };
  }`).classes[0].methods.map(m => m.body.expr);
  assert.equal(a.name,'(A,B)');
  assert.equal(a.arg.kind,'array');
  assert.equal(b.arg.op,'-');
  for (const expr of [c,d,e]) assert.equal(expr.op,'-');
  assert.deepEqual(e.left.typeArgs,['int']);
  assert.equal(f.arg.kind,'array');
  assert.equal(g.arg.op,'unsafe');
  assert.equal(h.arg.kind,'lambda');
  assert.equal(i.kind,'index');
  assert.equal(j.arg.op,'++');
  assert.equal(k.arg.static,true);
  assert.equal(k.arg.async,true);
});

test('generic argument lists and open ranges can precede more expression operators', () => {
  const [a,b,c,d,e,f,g,h] = parse(`class C {
    object A() => F<int>!();
    object B() => F<T>[0];
    object Cc() => F<T[]> + y;
    object D() => F<A,B?> + y;
    object E() => a < b > -c;
    object Ff() => flag ? 1.. : ..;
    object G() => 1.. switch { _ => 2 };
    object H() => 1.. == value;
  }`).classes[0].methods.map(m => m.body.expr);
  assert.deepEqual(a.types,['int']);
  assert.deepEqual(b.target.typeArgs,['T']);
  assert.deepEqual(c.left.typeArgs,['T[]']);
  assert.deepEqual(d.left.typeArgs,['A','B?']);
  assert.equal(e.op,'>');
  assert.equal(e.left.op,'<');
  assert.equal(f.yes.right,null);
  assert.equal(f.no.left,null);
  assert.equal(g.arg.kind,'range');
  assert.equal(h.left.right,null);
});

test('nullable return annotations after lambda attributes do not turn a conditional into indexing',()=>{
  const methods = parse(`
    class C {
      Func<int,int?> A(bool ok) => ok ? [Obsolete] int? (int x) => x : null;
      Func<int,int?> B(bool ok) => ok ? [Obsolete] static int? (int x) => x : static int? (int x) => null;
      int? Read(int[][] rows, int i) => rows?[i][0];
    }
  `).classes[0].methods.map(m=>m.body.expr);
  for (const expression of methods.slice(0,2)) {
    assert.equal(expression.kind,'conditional');
    assert.equal(expression.yes.kind,'lambda');
    assert.equal(expression.yes.result,'int?');
    assert.equal(expression.yes.attributes[0].name,'Obsolete');
  }
  assert.equal(methods[1].yes.static,true);
  assert.equal(methods[1].no.result,'int?');
  assert.equal(methods[2].target.optional,true);
});

test('nullable tuple constructors retain named arguments and ordinary target-typed creation',()=>{
  const methods = parse(`
    class C {
      (int,int)? A()=>new (int,int)?((1,2));
      (int,int)? B()=>new (int A,int B)?(value:(A:1,B:2));
      (int,int)? C1()=>new (int A,int B)? { };
      (int,int)? D()=>new (int,int)?();
      Pair E(int x,int y)=>new(x,y) { Extra = 3 };
    }
  `,undefined,true).classes[0].methods.map(m=>m.body.expr);
  assert.equal(methods[0].name,'(int,int)?');
  assert.equal(methods[0].args[0].kind,'tuple');
  assert.equal(methods[1].name,'(int A,int B)?');
  assert.equal(methods[1].args[0].argName,'value');
  assert.deepEqual(methods[1].args[0].items.map(i=>i.argName),['A','B']);
  assert.deepEqual(methods[2].init,[]);
  assert.equal(methods[3].name,'(int,int)?');
  assert.equal(methods[4].name,'');
  assert.deepEqual(methods[4].args.map(a=>a.name),['x','y']);
});

test('a conditional lambda branch is distinct from an explicitly nullable result', () => {
  const [cls] = parse(`class C {
    static System.Func<string?> F = string? () => null;
    static System.Func<int>? Choose(bool ok) => ok ? () => 1 : null;
    static System.Func<int>? Nested(bool x, bool y) => x ? y ? () => 1 : null : () => 2;
    static System.Func<string?>? Typed(bool x) => x ? string? () => null : null;
    static System.Func<int,int>? WithBlock(bool x) => x ? (int n) => { return n + 1; } : null;
    System.Func<int>?[][] Slots = [[null]];
    void Set(C? x, bool ready) { x?.Slots?[0]?[0] ??= ready ? () => 1 : () => 2; }
  }`).classes;
  assert.equal(cls.fields[0].init.result,'string?');
  const [choose,nested,typed,block,set] = cls.methods.map(m => m.body.expr ?? m.body.items[0].expr);
  assert.equal(choose.kind,'conditional');
  assert.equal(choose.test.name,'ok');
  assert.equal(choose.yes.kind,'lambda');
  assert.equal(choose.yes.result,null);
  assert.equal(choose.no.value,null);
  assert.equal(nested.yes.kind,'conditional');
  assert.equal(nested.yes.test.name,'y');
  assert.equal(nested.no.body.expr.value,2);
  assert.equal(typed.yes.result,'string?');
  assert.deepEqual(block.yes.types,['int']);
  assert.equal(block.yes.body.kind,'block');
  assert.equal(set.right.kind,'conditional');
  assert.equal(set.right.no.body.expr.value,2);
});

test('explicit lambda return types named async keep their type arguments and suffixes',()=>{
  const methods = parse(`
    class @async<T> {}
    class @async { public class Nested {} }
    class C {
      void M() {
        var a = static async<int> () => null;
        var b = async? () => null;
        var c = async[] () => [];
        var d = [Obsolete] async.Nested () => null;
        var e = static async () => await Task.FromResult(1);
        var f = [return: Marker("result")] static ref readonly int ([Input] ref readonly int p) => ref p;
      }
    }
  `).classes.find(c=>c.name==='C').methods;
  const items = methods[0].body.items.map(x=>x.init);
  assert.deepEqual(items.slice(0,4).map(x=>x.result),['async<int>','async?','async[]','async.Nested']);
  assert.ok(items.slice(0,4).every(x=>!x.async));
  assert.equal(items[4].async,true);
  const last = items[5];
  assert.equal(last.attributes[0].target,'return');
  assert.equal(last.attributes[0].args[0].value,'result');
  assert.equal(last.result,'ref readonly int');
  assert.deepEqual(last.readonly,[true]);
  assert.deepEqual(last.modifiers,['ref']);
  assert.equal(last.body.expr.op,'ref');
});

test('tuple array property patterns and single positional patterns retain captures',()=>{
  const methods = parse(`
    record P(int X);
    class C {
      bool A(object o) => o is (int a,string? y)[] { Length: > 0 } s;
      bool B(P t) => t is (X: var x) p;
      bool C1(P t) => t is (X: int x) { X: > 0 };
      bool D(P t) => t is (var x) { X: > 0 };
      bool E(P t) => t is (var x) p;
      bool F(P t) => t is (X: var x);
      bool G(P t) => t is (var x);
      bool H(P t) => t switch { (X: > 0) p => p.X > 0, _ => false };
    }
  `).classes.find(c=>c.name==='C').methods;
  const [a,b,c,d,e,f,g,h] = methods.map(m=>m.body.expr.pattern ?? m.body.expr.arms[0].pattern);
  assert.equal(a.kind,'property');
  assert.equal(a.name,'(int,string?)[]');
  assert.equal(a.binding,'s');
  for (const pattern of [b,e,f,h]) assert.equal(pattern.kind,'positional');
  for (const pattern of [b,e,h]) assert.equal(pattern.binding,'p');
  for (const pattern of [b,f,h]) assert.equal(pattern.items[0].label,'X');
  for (const pattern of [c,d]) {
    assert.equal(pattern.left.kind,'positional');
    assert.equal(pattern.right.kind,'property');
  }
  assert.equal(g.kind,'var');
});

test('anonymous delegates distinguish omitted parameters from explicit empty signatures',()=>{
  const methods = parse(`
    class C {
      Action<int> A() => delegate { };
      Action B() => delegate() { };
      Action<int> D() => static delegate { };
      Func<int, Task> E() => static async delegate { await Work(); };
      Action<int> F() => delegate(int x) { };
      Action G() => () => { };
    }
  `).classes[0].methods.map(m=>m.body.expr);
  assert.deepEqual(methods.map(m=>!!m.omittedParameters),[true,false,true,true,false,false]);
  assert.deepEqual(methods[4].params,['x']);
});

test('switch guards and combinators distinguish a constant named var from escaped captures',()=>{
  const [a,b,c,d] = parse(`
    class C {
      const int var = 2;
      int M(int x,bool enabled) => x switch {
        var when enabled => 9,
        var @when when @when < 0 => -1,
        3 or var when !enabled => 7,
        var and > 0 => 6,
        _ => 0
      };
    }
  `).classes[0].methods[0].body.expr.arms;
  assert.equal(a.pattern.kind,'constant');
  assert.equal(a.pattern.expr.name,'var');
  assert.equal(a.guard.name,'enabled');
  assert.equal(b.pattern.kind,'var');
  assert.equal(b.pattern.binding,'when');
  assert.equal(c.pattern.right.expr.name,'var');
  assert.equal(c.guard.op,'!');
  assert.equal(d.pattern.left.expr.name,'var');
});

test('lambda parameter modifiers and pointer results preserve the declared types', () => {
  const unit = parse(`
    delegate int Read(params System.ReadOnlySpan<int> i);
    unsafe delegate int* Select(int* x);
    unsafe class C {
      Read R = (params scoped System.ReadOnlySpan<int> n) => n.Length;
      Select F = int* (int* x) => x;
      object Other = delegate*<void> (delegate*<void> p) => p;
      object Named = (@scoped) => @scoped;
    }
  `);
  const [read,select,other,named] = unit.classes.find(c => c.name === 'C').fields.map(field => field.init);
  assert.equal(read.variadic,true);
  assert.deepEqual(read.scoped,[true]);
  assert.deepEqual(read.modifiers,['params']);
  assert.deepEqual(read.types,['System.ReadOnlySpan<int>']);
  assert.equal(select.result,'int*');
  assert.deepEqual(select.types,['int*']);
  assert.equal(other.result,'delegate*<void>');
  assert.deepEqual(other.types,['delegate*<void>']);
  assert.deepEqual(named.params,['scoped']);
  assert.deepEqual(named.scoped,[false]);
});

test('typed query sources, joins and continuations preserve parenthesized expressions', () => {
  const [method] = parse(`class Query {
    object M() =>
      from (int Id, string Name) p in (rows)
      join global::Model.Item<string?>[] e in (others)
          on (p.Id) equals (e.Length) into matches
      select (p,matches) into pair
      select pair;
  }`).classes[0].methods;
  const projection = method.body.expr;
  assert.equal(projection.callee.name,'Select');
  assert.deepEqual(projection.args[0].params,['pair']);
  const join = projection.callee.target;
  assert.equal(join.callee.name,'GroupJoin');
  assert.deepEqual(join.callee.target.callee.typeArgs,['(int,string)']);
  assert.deepEqual(join.args[0].callee.typeArgs,['Model.Item<string?>[]']);
  assert.equal(join.args[1].body.expr.name,'Id');
  assert.equal(join.args[2].body.expr.name,'Length');
  assert.deepEqual(join.args[3].params,['p','matches']);
});

test('query keywords terminate type tests, nullable casts, open ranges and generic method groups', () => {
  const [join,order,range,select] = parse(`class Query {
    object Join() => from x in xs join y in ys on x is int equals y is int select x;
    object Sort() => from x in xs orderby x is int descending, x as int? ascending select x;
    object Range() => from x in xs select 1.. into range select range;
    object Map() => from x in xs select Convert<int> into convert select convert(1);
  }`).classes[0].methods.map(m => m.body.expr);
  assert.equal(join.args[1].body.expr.pattern.binding,undefined);
  assert.equal(join.args[2].body.expr.pattern.binding,undefined);
  assert.equal(order.callee.target.callee.name,'OrderByDescending');
  assert.equal(order.callee.name,'ThenBy');
  assert.equal(order.args[0].body.expr.name,'int?');
  assert.equal(range.callee.target.args[0].body.expr.right,null);
  assert.deepEqual(select.callee.target.args[0].body.expr.typeArgs,['int']);
});

test('nested queries restore the outer contextual keywords and allow escaped names', () => {
  const [nested,outside] = parse(`class Query {
    object Nested() => from x in (xs)
        let a = from @select in ys where (flag) select (@select)
        group (x) by (a) into grouped select grouped.Key;
    int Outside(int select) => (int)select;
  }`).classes[0].methods.map(m => m.body.expr);
  const group = nested.callee.target;
  const inner = group.callee.target.args[0].body.expr.items[1];
  assert.equal(group.callee.name,'GroupBy');
  assert.equal(inner.callee.name,'Select');
  assert.equal(inner.callee.target.callee.name,'Where');
  assert.deepEqual(inner.args[0].params,['select']);
  assert.equal(outside.kind,'cast');
  assert.equal(outside.arg.name,'select');
});

test('queries preserve conditional access where the final clause ends a true branch', () => {
  const [direct,nested,group,many] = parse(`class Query {
    object Direct() => flag ? from x in a select (x as int[])?[0] : null;
    object Nested() => from x in a select flag ? from y in b select (y as int[])?[0] : null;
    object Group() => flag ? from x in a group x by (x as int[])?[0] : null;
    object Many() => flag ? from x in a from y in b select (y as int[])?[0] : null;
  }`).classes[0].methods.map(m => m.body.expr);
  for (const branch of [direct,nested.args[0].body.expr,group,many]) {
    assert.equal(branch.kind,'conditional');
    assert.equal(branch.no.value,null);
    const key = branch.yes.args.at(-1).body.expr;
    assert.equal(key.kind,'index');
    assert.equal(key.optional,true);
  }
});

test('only the nearest lambda parameters conflict with a nested query', () => {
  const query = expression => parse('class C { object M(int[] a, int[] b) => ' + expression + '; }');
  for (const expression of [
    'from x in a select b.Any(y => (from x in b where x == y select x).Any())',
    'from x in a select ((Func<int>)(() => (from x in b select x).First()))()',
    'from x in a select b.Any(delegate(int y) { return (from x in b select x).Any(); })',
    'from x in a select b.Any(y => a.Any(z => (from y in b select y).Any()))',
    'from x in a select (from y in b select (from x in a select x).Count())',
    'from x in a let z = x select (from x in b select x)',
    'from x in a select b.Any(y => y > 0) && (from y in b select y).Any()'
  ]) assert.doesNotThrow(() => query(expression),expression);
  for (const expression of [
    'from x in a select b.Any(y => (from y in b select y).Any())',
    'from x in a select b.Any(delegate(int y) { return (from y in b select y).Any(); })',
    'from x in a select b.Any(y => (from z in b select z into y select y).Any())',
    'from x in a select b.Any(y => a.Any(z => (from z in b select z).Any()))',
    'from x in a select b.Any(y => y > 0) && (from x in b select x).Any()',
    'b.Any(y => (from x in b let y=x select x).Any())',
    'b.Any(y => (from x in (from y in b select y) select x).Any())'
  ]) assert.throws(() => query(expression),/Duplicate range variable/,expression);
});

test('local functions replace and restore the enclosing query parameter scope', () => {
  const body = code => parse('using System.Linq; class C { object M(int[] a) => a.Select(x => { ' + code + ' }); }');
  assert.doesNotThrow(() => body('object F() => from x in a select x; return F();'));
  assert.doesNotThrow(() => body('object F(int z) { return from x in a select x + z; } return F(x);'));
  assert.throws(() => body('object F(int z) => from z in a select z; return F(x);'),/Duplicate range variable z/);
  assert.throws(() => body('object F() => 1; return from x in a select x;'),/Duplicate range variable x/);
});

test('interpolation retains range conflicts but has its own contextual keywords', () => {
  const query = select => parse('class C { object M() => from x in a select ' + select + '; }');
  assert.throws(() => query('$"{(from x in b select x).Count()}"'),/Duplicate range variable x/);
  assert.throws(() => query('b.Select(y => $"{(from y in b select y).Count()}")'),/Duplicate range variable y/);
  assert.doesNotThrow(() => query('b.Select(y => $"{(from x in b select x).Count()}")'));
  assert.doesNotThrow(() => query('$"{x.select}"'));
});

test('query keywords in identifiers need an escape only within query expressions', () => {
  const query = expression => parse('class C { object M() => ' + expression + '; }');
  for (const expression of [
    'from x in where select x',
    'from x in a select select',
    'from x in a select x.select',
    'from x in a select new { select = x }',
    'from x in a select (where: x, select: x)',
    'from x in a select b.Any(where => where == x)'
  ]) assert.throws(() => query(expression),SyntaxError,expression);
  assert.doesNotThrow(() => query('from @select in a select @select.@where'));
  assert.doesNotThrow(() => query('from x in a select x.\\u0073elect'));
  assert.doesNotThrow(() => query('b.Any(where => where == x.select)'));
});

test('contextual aliases remain return types before generic methods, indexers and operators', () => {
  for (const alias of ['async','partial','safe']) {
    const [type] = parse(`
      using ${alias} = System.Int32;
      class C : I<int> {
        public ${alias} Read<T>() => default;
        public ${alias} this[int i] => i;
        public static ${alias} operator +(C left, C right) => 0;
        ${alias} I<int>.Get() => 1;
        public async System.Threading.Tasks.Task<int> Load() => 2;
      }
      interface I<T> { T Get(); }
    `).classes;
    const [read,add,get,load] = type.methods;
    assert.deepEqual(read.generic,['T']);
    assert.equal(type.fields[0].type,alias);
    assert.equal(add.name,'operator +');
    assert.equal(get.explicitInterface,'I<int>');
    for (const method of [read,add,get]) assert.equal(method.result,alias);
    assert.equal(load.result,'System.Threading.Tasks.Task<int>');
    assert.ok(load.body.async);
  }
});
