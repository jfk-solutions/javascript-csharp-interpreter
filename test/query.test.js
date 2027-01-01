import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { parse } from '../src/parser.js';
import { decimal, decimalKey, decimalText } from '../src/decimal.js';

async function run(query, ...args) {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      object Run(int[] a, int[] b) => (${query}).ToArray();
    }`);
  try { return instance.invoke('Run',args[0] ?? [],args[1] ?? []); }
  finally { instance.dispose(); }
}

test('a conditional outside a query does not consume optional indexes within its clauses',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      int[] Read(bool active,int[][] rows,int[] other) =>
        (active ? from row in rows
                  let n = row?[0]
                  where row?[0] > 0
                  orderby row?[0] descending
                  select n ?? 0 : other).ToArray();
      int[] First(bool active,int[][] rows,int[] other) =>
        (active ? from n in rows?[0] ?? other select n : other).ToArray();
    }`);
  try {
    assert.deepEqual(instance.invoke('Read',true,[[2],null,[5],[0]],[8]),[5,2]);
    assert.deepEqual(instance.invoke('Read',false,null,[8]),[8]);
    assert.deepEqual(instance.invoke('First',true,null,[8]),[8]);
    assert.deepEqual(instance.invoke('First',true,[[1,2]],[8]),[1,2]);
  } finally { instance.dispose(); }
});

test('query boundaries retain collection conditionals, continuations and indexed keys',()=>{
  const cases = [
    'from n in a join row in rows on n equals row?[0] select n',
    'from row in rows join n in a on row?[0] equals n select n',
    'from row in rows group row?[0] by 1 into g select g.Count()',
    'from row in rows from n in rows?[0] ?? a select n',
    'from row in rows orderby go ? [1] : a, row?[0] select row.Length',
    'from row in rows select go ? [1] : a into x select x[0]',
    'from row in rows group row by go ? [1] : a into g select g.Key[0]',
    'from row in rows select row?[0] into x select x ?? 0',
  ];
  for (const query of cases) {
    const unit = parse(`class Report {
      object Read(bool active,bool go,int[][] rows,int[] a) => active ? ${query} : a;
    }`);
    const branch = unit.classes[0].methods[0].body.expr;
    assert.equal(branch.kind,'conditional',query);
    assert.equal(branch.yes.kind,'call',query);
    assert.equal(branch.no.name,'a',query);
  }
});

test('escaped range variables remain distinct from the instance receiver',async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      int Offset = 10;
      int[] Run(int[] a) => (from @this in a
                            let @base = @this + this.Offset
                            where @base > 11
                            select @this + @base).ToArray();
    }`);
  try { assert.deepEqual(instance.invoke('Run',[1,2,3]),[14,16]); }
  finally { instance.dispose(); }
});

test('typed range, let, filter, stable multiple orderings and continuation', async () => {
  const rows = await run(`
    from int x in a
    let parity = x % 2
    where x > 0
    orderby parity ascending, x descending
    select x into y
    select y * 10`, [3,0,1,2,4]);
  assert.deepEqual(rows,[40,20,30,10]);
});

test('Single checks cardinality, disposes early and distinguishes null from missing', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    using System.Collections.Generic;
    class Report {
      int closed;
      IEnumerable<int> Stream() {
        try {
          yield return 2;
          yield return 3;
          yield return 4;
          throw new Exception("read past the second match");
        } finally { closed++; }
      }
      int[] Run() {
        int failures = 0;
        try { Stream().SingleOrDefault(n => n % 2 == 0, 7); }
        catch (InvalidOperationException) { failures++; }
        try { Enumerable.Empty<int>().Single(); }
        catch (InvalidOperationException) { failures++; }
        try { new[] {1,2}.Single(x => x > 2); }
        catch (InvalidOperationException) { failures++; }
        return new[] { failures, closed, new[] { 1, 2 }.Single(n => n > 1),
          Enumerable.SingleOrDefault(new int[0]), Enumerable.Empty<int>().SingleOrDefault(8),
          new[] {1}.SingleOrDefault(n => n > 1, 9),
          new string[] { null }.SingleOrDefault("fallback") == null ? 1 : 0 };
      }
    }`);
  try { assert.deepEqual(instance.invoke('Run'), [3, 1, 2, 0, 8, 9, 1]); }
  finally { instance.dispose(); }
});

test('Aggregate supports an implicit first element, seed and result projection', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      string Run() {
        int[] empty = {};
        int[] values = { 2, 3, 4 };
        int failures = 0;
        try { empty.Aggregate((a,b) => a+b); }
        catch (InvalidOperationException) { failures++; }
        try { Enumerable.Aggregate<int,int,int>(empty, 1, (a,b) => a+b, null); }
        catch (ArgumentNullException) { failures++; }
        return values.Aggregate((a,b) => a-b) + ":" +
          Enumerable.Aggregate(values, 10, (a,b) => a+b) + ":" +
          values.Aggregate("", (s,n) => s+n, s => s.Length) + ":" +
          empty.Aggregate(42, (a,b) => a+b, n => n+1) + ":" + failures;
      }
    }`);
  try { assert.equal(instance.invoke('Run'), '-5:19:3:43:2'); }
  finally { instance.dispose(); }
});

test('Union and Intersect use first-source order and rebuild sets on each enumeration', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      string Run() {
        string[] left = { "b", "A", "B", "a" };
        string[] right = { "a", "C", "B", "b" };
        var all = left.Union(right, StringComparer.OrdinalIgnoreCase);
        var common = Enumerable.Intersect(left, right, StringComparer.OrdinalIgnoreCase);
        var original = string.Join("", all) + ":" + string.Join("", common);
        left[0] = "D";
        return original + ":" + string.Join("", all) + ":" + string.Join("", common);
      }
      int[] Composite() {
        var left = new[] { new { V = 2.00m }, new { V = 1.0m }, new { V = 2m } };
        var right = new[] { new { V = 2.0m }, new { V = 3m } };
        return new[] { left.Union(right).Count(), left.Intersect(right).Count() };
      }
      int Short() {
        var later = new[] { 1 }.Select(x => x == 1 ? throw new Exception("too late") : x);
        return new[] { 5 }.Union(later).First();
      }
    }`);
  try {
    assert.equal(instance.invoke('Run'), 'bAC:bA:DABC:AB');
    assert.deepEqual(instance.invoke('Composite'), [3, 1]);
    assert.equal(instance.invoke('Short'), 5);
  } finally { instance.dispose(); }
});

test('correlated from, let and group by retain outer variables', async () => {
  const rows = await run(`
    from x in a
    from y in b.Where(z => z > x)
    let n = x + y
    group n by x into g
    select g.Key + g.Sum()`, [1,2], [2,3]);
  assert.deepEqual(rows,[8,7]);
});

test('join and group join preserve outer order and duplicate keys', async () => {
  const args = [[3,2,1], [1,3,3]];
  assert.deepEqual(await run('from x in a join y in b on x equals y select x+y', ...args), [6,6,2]);
  assert.deepEqual(await run('from x in a join y in b on x equals y into ys select ys.Count()', ...args), [2,0,1]);
  assert.deepEqual(await run(`
    from x in a
    join y in b on x equals y into matches
    from y in matches.DefaultIfEmpty(-1)
    select y`, ...args), [3,3,-1,1]);
});

test('type patterns end at the next clause and typed ranges cast each item', async () => {
  assert.deepEqual(await run('from x in a where x is int select x', [1,'2',3]), [1,3]);
  await assert.rejects(run('from int x in a select x', [1,'2',3]), /cast/i);
});

test('from remains contextual and incomplete queries are rejected', () => {
  parse('class C { int Add(int from) => from + 1; }');
  for (const query of ['from x in xs', 'from x in xs where x', 'from x in xs let x = 1 select x']) {
    assert.throws(() => parse('class C { object Run() => ' + query + '; }'), SyntaxError);
  }
});

test('typed ranges keep query words contextual inside qualified names, generics and tuple labels',()=>{
  const check = query => parse('class C { object Run() => ' + query + '; }');
  for (const word of 'from let where join on equals into orderby ascending descending select group by'.split(' ')) {
    for (const form of [
      'from WORD x in a select x',
      'from N.WORD x in a select x',
      'from List<WORD> x in a select x',
      'from (int WORD,int other) x in a select x',
      'from x in a join WORD y in b on x equals y select y',
      'from x in a from WORD y in b select y'
    ]) {
      assert.throws(()=>check(form.replace('WORD',word)),SyntaxError);
      check(form.replace('WORD','@'+word));
    }
  }
  // A failed attempt at parsing the first from must restore the prior mode.
  check('from.select + where');
});

test('range names allow escaped reserved words and non-query contextual identifiers',async ()=>{
  const check = query => parse('class C { object Run() => ' + query + '; }');
  for (const name of ['bool','int','object','string','void','event','virtual','base','__arglist']) {
    assert.throws(()=>check('from '+name+' in a select 1'),SyntaxError);
    assert.throws(()=>check('from x in a let '+name+'=x select x'),SyntaxError);
    assert.throws(()=>check('from x in a select x into '+name+' select 1'),SyntaxError);
    check('from @'+name+' in a select @'+name);
  }
  for (const name of ['nint','dynamic','var','nameof','field','record','when'])
    check('from '+name+' in a select '+name);
  assert.deepEqual(await run('from int @int in a let @where = @int + 1 select @where',[1,2]),[2,3]);
});

test('nested lambdas get their own parameter scope while retaining query keyword rules',async ()=>{
  const check = query => parse('class C { object Run() => ' + query + '; }');
  assert.throws(()=>check('from x in a select b.Select(n => from n in b select n)'),SyntaxError);
  assert.throws(()=>check('from x in a select b.Select(n => from where z in b select z)'),SyntaxError);
  check('from x in a select b.Select((_,_) => from _ in b select _)');
  assert.deepEqual(await run(`
    from x in a
    select b.Select(@where => (from x in b where x >= @where select x).Count()).Sum()
  `,[1,2],[1,3]),[3,3]);
});

test('nested queries capture range variables, and each continuation introduces a fresh scope', async () => {
  const rows = await run(`
    from x in a
    let bound = x + 1
    select (from y in b where y >= bound select y - x).Sum() into x
    group x by x % 2 into totals
    orderby totals.Key
    select totals.Sum() into @select
    select @select + 10`, [1,2,3], [2,3,4]);
  assert.deepEqual(rows,[16,14]);
  assert.deepEqual(await run('from x in (from x in a select x + 1) select x', [1,2]),[2,3]);
});

test('reject duplicate range variables, including nested queries and grouped joins', () => {
  for (const query of [
    'from x in a select (from x in b select x)',
    'from x in a join x in b on x equals x into matches select x',
    'from x in a join y in b on x equals y into x select x',
    'from x in a select (from y in b select y into x select x)',
    'from where in a select where',
  ]) {
    assert.throws(() => parse('class C { object Run() => ' + query + '; }'),SyntaxError);
  }
});

test('typed joins support group continuations, repeated orderings and direct projection', async () => {
  const rows = await run(`
    from x in a
    join int y in b on x equals y into y
    orderby x descending
    orderby y.Count() ascending
    from int z in y.DefaultIfEmpty(-1)
    select x * 10 + z`, [2,3,4,1], [1,2,1]);
  assert.deepEqual(rows,[39,29,22,11,11]);
  await assert.rejects(run('from x in a join int y in b on x equals y select y',[1],['1']), /cast/i);
});

test('query construction defers selectors and repeated enumeration sees source and closure mutations', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      int calls;
      int Read(int n) { calls++; return n; }
      int[] Run(int[] a) {
        int factor = 1;
        var q = from n in a let result = Read(n) * factor where result > 0 select result;
        int before = calls;
        factor = 2;
        int first = q.Sum();
        a[0] = 4;
        factor = 3;
        int second = q.Sum();
        return new[] { before, first, second, calls };
      }
    }`);
  try { assert.deepEqual(instance.invoke('Run',[1,2]),[0,6,18,4]); }
  finally { instance.dispose(); }
});

test('Take short-circuits the query before a later selector can fail', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      int Read(int n) => n > 0 ? n : throw new Exception("past limit");
      int Run(int[] a) => (from n in a where n != 0 select Read(n)).Take(1).Sum();
    }`);
  try { assert.equal(instance.invoke('Run',[0,4,-1]),4); }
  finally { instance.dispose(); }
});

test('lowering uses direct query provider overloads and preserves a bare projection', () => {
  function lower(query) {
    const unit = parse('class C { object Run() => ' + query + '; }');
    return unit.classes[0].methods[0].body.expr;
  }
  assert.equal(lower('from x in xs select x').callee.name,'Select');
  assert.equal(lower('from x in xs where x > 0 select x').callee.name,'Where');
  assert.equal(lower('from x in xs group x by x % 2').args.length,1);
  assert.equal(lower('from x in xs group x + 1 by x % 2').args.length,2);
  const projection = lower('from x in xs from y in ys select x + y');
  assert.equal(projection.callee.name,'SelectMany');
  assert.deepEqual(projection.args[1].params,['x','y']);
});

test('typed query sources and explicit projections select the correct provider overloads',t=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    public class Provider {
      public string Trace="";
      public Provider Cast<T>() { Trace+="Cast"+typeof(T).Name;return this; }
      public Provider Select(Func<int,int> f) {Trace+="Select";return this;}
      public Provider Where(Func<int,bool> f){Trace+="Where";return this;}
      public Provider GroupBy(Func<int,int> key){Trace+="Key";return this;}
      public Provider GroupBy(Func<int,int> key,Func<int,int> project){Trace+="Element";return this;}
      public Provider Join(Provider other,Func<int,int> left,Func<int,int> right, Func<int,int,int> select) {
        Trace+="Join"+other.Trace;return this;
      }
      public Provider OrderBy(Func<int,int> key){Trace+="Order";return this;}
    }
    class Sample {
      public string Cast() => (from int x in new Provider() select x).Trace;
      public string CastWhere() => (from int x in new Provider() where x>0 select x).Trace;
      public string Paren() => (from x in new Provider() where x>0 select (x)).Trace;
      public string Continuation() => (from x in new Provider() where x>0 select x into y select y).Trace;
      public string ContinuationWhere() => (from x in new Provider() select x into y where y>0 select y).Trace;
      public string ParenthesizedGroup() => (from x in new Provider() group (x) by x).Trace;
      public string Escaped() => (from x in new Provider() where x>0 select @x).Trace;
      public string Bang() => (from x in new Provider() where x>0 select x!).Trace;
      public string Joined() => (from int x in new Provider() join int y in new Provider() on x equals y select x+y).Trace;
      public string Ordered() => (from x in new Provider() orderby x select x).Trace;
    }`,'Sample');
  t.after(()=>instance.dispose());
  for (const [method,trace] of [
    ['Cast','CastInt32Select'],['CastWhere','CastInt32Where'],['Joined','CastInt32JoinCastInt32'],
    ['Paren','WhereSelect'],['Bang','WhereSelect'],['ParenthesizedGroup','Element'],
    ['Continuation','WhereSelect'],['ContinuationWhere','SelectWhere'],
    ['Escaped','Where'],['Ordered','Order']
  ]) assert.equal(instance.invoke(method),trace,method);
});

test('query continuation preserves caller syntax and conditional access stops at the source',t=>{
  const instance = new CSharpInterpreter().create(`using System;
using System.Runtime.CompilerServices;
class Provider { public Provider Child; public string Log = ""; }
static class Extensions {
  public static Provider Select(this Provider source,Func<int,int> projection,
    [CallerLineNumber] int line = 0,
    [CallerArgumentExpression("source")] string receiver = "",
    [CallerArgumentExpression("projection")] string body = "") {
    if (source == null) return new Provider { Log = "null source" };
    source.Log += line+"|"+receiver+"|"+body+";";
    return source;
  }
}
class Sample {
  public string Continue() => (from x in new Provider()
    select (x + 1) into x
    select x * 2).Log;
  public string Conditional() {
    Provider value = null;
    return (from x in value?.Child select x).Log;
  }
}`,'Sample');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Continue'),'16|from x in new Provider()|(x + 1);17|select (x + 1)|x * 2;');
  assert.equal(instance.invoke('Conditional'),'null source');
});

test('group and join keys use named anonymous fields and positional tuple components', async () => {
  const grouped = await run(`
    from n in a group n by new { Values = (n % 2, n % 3), Kind = "n" }
    into g orderby g.Key.Values.Item1 select g.Sum()`, [1,2,7,8]);
  assert.deepEqual(grouped,[10,8]);
  const joined = await run(`
    from x in a join y in b on (Left: x, Other: x + 1) equals (Right: y, Next: y + 1)
    select x + y`, [2,3], [3,2,3]);
  assert.deepEqual(joined,[4,6,6]);
  const distinct = await run(`
    from n in (from x in a select new { A = x % 2, B = x % 2 }).Distinct()
    select n.A`, [1,2,3,4]);
  assert.deepEqual(distinct,[1,0]);
});

test('ordinary arrays and host objects keep identity as keys, without reading host fields', async () => {
  const x = {get Value() {throw Error('must not inspect host fields');}};
  const y = {get Value() {throw Error('must not inspect host fields');}};
  const input = [x,y,x,[1,2],[1,2]];
  assert.deepEqual(await run('from n in a group n by new { n } into g select g.Count()',input),[2,1,1,1]);
});

test('ElementAt and Last support filters, explicit defaults and script catch', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      int[] Run(int[] a) {
        int failures = 0;
        try { a.ElementAt(a.Length); } catch (ArgumentOutOfRangeException) { failures++; }
        try { a.Last(x => x < 0); } catch (InvalidOperationException) { failures++; }
        return new[] { a.Where(n => n > 0).ElementAt(1), a.Last(), a.Last(x => x % 2 == 0),
                      a.LastOrDefault(x => x < 0, -2), failures };
      }
    }`);
  try { assert.deepEqual(instance.invoke('Run',[1,4,3]),[4,3,4,-2,2]); }
  finally { instance.dispose(); }
});

test('ToDictionary preserves projected values and detects duplicate composite keys', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      int Run(int[] a) {
        var dict = a.ToDictionary(n => (n, n + 1), n => n * n);
        return dict[(3,4)];
      }
      object Duplicate(int[] a) => a.ToDictionary(x => new { Parity = x % 2 });
    }`);
  try {
    assert.equal(instance.invoke('Run',[1,2,3]),9);
    assert.throws(() => instance.invoke('Duplicate',[1,3]), /Duplicate/);
  } finally { instance.dispose(); }
});

test('ordering and dictionary overloads take StringComparer and preserve original spelling', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      string Run(string[] a) {
        var lookup = a.ToDictionary(x => x, StringComparer.InvariantCultureIgnoreCase);
        return lookup["a"] + a.OrderBy(x => x, StringComparer.OrdinalIgnoreCase).Last();
      }
    }`);
  try { assert.equal(instance.invoke('Run',['A','b','Z']),'AZ'); }
  finally { instance.dispose(); }
});

test('qualified calls and using static share LINQ semantics including known default types', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    using static System.Linq.Enumerable;
    class Report {
      int[] Run(int[] a) => new[] {
        Enumerable.ElementAt(a, 1),
        Last(a),
        Enumerable.Empty<int>().FirstOrDefault(),
        a.Where(n => n < 0).LastOrDefault(),
        Enumerable.Range(1,2).ElementAtOrDefault(8),
        Enumerable.Cast<int>(a).Sum()
      };
    }`);
  try { assert.deepEqual(instance.invoke('Run',[1,3,2]),[3,2,0,0,0,6]); }
  finally { instance.dispose(); }
});

test('typed LINQ materialization preserves runtime array types and empty sequence defaults', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      bool Types() {
        var list = Enumerable.Range(1,3).ToList();
        object values = Enumerable.ToArray(list);
        object instanceValues = list.ToArray();
        return values is int[] && !(values is string[]) && !(instanceValues is string[]);
      }
      int[] Defaults() => new[] {
        Enumerable.Repeat<int>(123, 0).FirstOrDefault(),
        Enumerable.Select<string, int>(new string[0], s => s.Length).FirstOrDefault(),
        new int[0].Where(x => x > 0).OrderBy(x => x).ToList().LastOrDefault(),
        new int[0].FirstOrDefault(x => x > 0, 7)
      };
    }`);
  try {
    assert.equal(instance.invoke('Types'),true);
    assert.deepEqual(instance.invoke('Defaults'),[0,0,0,7]);
  } finally { instance.dispose(); }
});

test('LINQ checks integer bounds, null unboxing and null arguments at the proper time', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      int Run() {
        int checks = 0;
        try { Enumerable.Range(int.MaxValue,2); }
        catch (ArgumentOutOfRangeException) { checks++; }
        try { new int[] { int.MaxValue, 1 }.Sum(); }
        catch (OverflowException) { checks++; }
        try { new[] { Int32.MaxValue, 1 }.Sum(); }
        catch (OverflowException) { checks++; }
        var cast = new object[] { 1, null }.Cast<int>();
        checks += cast.First();
        try { cast.Last(); }
        catch (NullReferenceException) { checks++; }
        try { Enumerable.Count<int>(null); }
        catch (ArgumentNullException) { checks++; }
        return checks;
      }
    }`);
  try { assert.equal(instance.invoke('Run'),6); }
  finally { instance.dispose(); }
});

test('numeric aggregates handle nullable inputs, NaN and empty sequences', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      object[] Measure(double?[] values) =>
        new object[] { values.Average(), values.Min(), values.Max(), values.Sum() };
      double[] Bounds(double[] values) => new[] { values.Min(), values.Max() };
    }`);
  try {
    assert.deepEqual(instance.invoke('Measure',[2,null,4]),[3,2,4,6]);
    assert.deepEqual(instance.invoke('Measure',[null]),[null,null,null,0]);
    assert.deepEqual(instance.invoke('Bounds',[NaN,2,4,NaN]),[NaN,4]);
  } finally { instance.dispose(); }
});

test('indexed projection groups records, filters by type and short-circuits predicates', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      int[] Run(object[] readings) {
        var rows = readings.OfType<int>().Select((n,i) => new { Value = n, Index = i }).ToList();
        var latest = rows.FirstOrDefault(x => x.Value > 100, rows.Last());
        var counts = rows.GroupBy(x => x.Index % 2).OrderByDescending(g => g.Key)
                         .Select(g => g.Count(x => x.Value > 0));
        return counts.Concat(new[] { latest.Index, rows.Any() && rows.All(x => x.Value != 0) ? 1 : 0 })
                     .ToArray();
      }
    }`);
  try { assert.deepEqual(instance.invoke('Run',[10,'x',-2,null,5,4,8]),[1,3,4,1]); }
  finally { instance.dispose(); }
});

test('Int64 and UInt64 totals widen before the unsafe addition and compact exact small results', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      object[] Measure(long[] a, ulong[] b, long?[] c) => new object[] {
        a.Sum(), b.Sum(), c.Sum(), c.Average(), a.Average(), a.Max(), b.Min()
      };
      long Total(long[] a) => a.Sum();
      object[] Project(long[] a) => new object[] {
        a.Sum(x => x), a.Select(x => (long)x).Sum(), a.GroupBy(x => 1).First().Sum()
      };
    }`);
  try {
    const edge = Number.MAX_SAFE_INTEGER;
    const x = 9007199254740993n;
    assert.deepEqual(instance.invoke('Measure',[edge,2],[x,2],[x,null,-edge]),
      [x,x+2n,2,1,Number(x)/2,edge,2]);
    assert.equal(instance.invoke('Total',[x,-edge]),2);
    assert.equal(instance.invoke('Total',[edge,2,-edge]),2);
    assert.deepEqual(instance.invoke('Project',[edge,2]),[x,x,x]);
  } finally { instance.dispose(); }
});

test('Int64 and UInt64 ordering retains adjacent values, stable ties and exact extrema', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      object[] Ordered(long[] a, ulong[] b) => new object[] {
        a.OrderBy(n => n).ToArray(), b.OrderByDescending(n => n).ToArray(),
        a.Min(), b.Max(), a.Distinct().Count(), b.GroupBy(x => x).Count()
      };
    }`);
  try {
    const min = -(1n << 63n), max = (1n << 64n)-1n;
    assert.deepEqual(instance.invoke('Ordered',[1,min+1n,min,1n],[max-1n,3,max,max-1n]),
      [[min,min+1n,1,1],[max,max-1n,max-1n,3],min,max,3,3]);
  } finally { instance.dispose(); }
});

test('64-bit aggregations throw on intermediate overflow, including Average and projected values', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      int Check(long[] a, ulong[] b) {
        int failures = 0;
        try { a.Sum(); } catch (OverflowException) { failures++; }
        try { a.Average(); } catch (OverflowException) { failures++; }
        try { b.Select(x => x).Sum(); } catch (OverflowException) { failures++; }
        try { b.Sum(x => x); } catch (OverflowException) { failures++; }
        return failures;
      }
    }`);
  try {
    const high = (1n << 63n)-1n;
    assert.equal(instance.invoke('Check',[high,1,-1],[high+1n,high,1]),4);
    assert.equal(instance.invoke('Check',[-high-1n,-1,1],[high+1n,high+1n]),4);
  } finally { instance.dispose(); }
});

test('decimal aggregation retains exact digits, including nullable and empty cases', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      object[] Measure(decimal?[] a) => new object[] {
        a.Sum(), a.Average(), a.Min(), a.Max(), a.Select(x => x).Sum()
      };
      decimal Average(int[] source) => source.Average(x => (decimal)x);
      decimal Empty() => Enumerable.Empty<decimal>().Sum();
      decimal? StaticAverage(decimal?[] a) => Enumerable.Average(a);
    }`);
  try {
    const a = decimal("9007199254740993.01"), b = decimal("9007199254740993.03");
    const result = instance.invoke('Measure',[a,null,b]);
    assert.deepEqual(result.map(decimalKey),[
      '18014398509481986.04','9007199254740993.02','9007199254740993.01',
      '9007199254740993.03','18014398509481986.04'
    ]);
    assert.deepEqual(instance.invoke('Measure',[null]).map(x => x == null ? x : decimalKey(x)),
      ['0',null,null,null,'0']);
    assert.equal(decimalKey(instance.invoke('Average',[1,0,0])),'0.3333333333333333333333333333');
    assert.equal(decimalKey(instance.invoke('Empty')),'0');
    assert.equal(instance.invoke('StaticAverage',[null]),null);
  } finally { instance.dispose(); }
});

test('decimal keys compare numerically, retain the first scale and preserve stable ordering', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      decimal[] Order(decimal[] a) => a.OrderBy(x => x).ToArray();
      decimal[] Keys(decimal[] a) => a.GroupBy(x => x).Select(g => g.Key).ToArray();
      int[] Match(decimal[] a, decimal[] b) => new[] {
        a.Distinct().Count(), a.Except(b).Count(), a.Contains(b.First()) ? 1 : 0,
        (from x in a join y in b on x equals y select x).Count()
      };
    }`);
  try {
    const a = ['9007199254740993.02','10.00','2','10.0','9007199254740993.01'].map(decimal);
    assert.deepEqual(instance.invoke('Order',a).map(decimalText),
      ['2','10.00','10.0','9007199254740993.01','9007199254740993.02']);
    assert.deepEqual(instance.invoke('Keys',a).map(decimalText),
      ['9007199254740993.02','10.00','2','9007199254740993.01']);
    assert.deepEqual(instance.invoke('Match',a,[decimal('10')]),[4,3,1,2]);
  } finally { instance.dispose(); }
});

test('decimal Sum and Average both check intermediate overflow', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      int Run(decimal[] values) {
        int failures = 0;
        try { values.Sum(); } catch (OverflowException) { failures++; }
        try { values.Average(); } catch (OverflowException) { failures++; }
        return failures;
      }
    }`);
  try {
    const max = decimal('79228162514264337593543950335');
    assert.equal(instance.invoke('Run',[max,decimal(1),decimal(-1)]),2);
  } finally { instance.dispose(); }
});

test('LINQ compares nested struct fields by value and class fields by identity', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Station { public int Id; }
    struct Port { public int Number; }
    struct Address {
      public Station Station;
      public Port Port;
      public int Computed => throw new System.Exception("not a stored field");
    }
    class Report {
      Address At(Station station, int n) =>
        new Address { Station = station, Port = new Port { Number = n } };
      int[] Run() {
        var s = new Station { Id = 1 };
        var t = new Station { Id = 1 };
        var a = new[] { At(s,2), At(s,2), At(s,3), At(t,2) };
        var b = new[] { At(s,2), At(t,2) };
        var join = from x in a join y in b on x equals y select x;
        var lookup = a.Distinct().ToDictionary(x => x, x => x.Port.Number);
        return new[] { a.Distinct().Count(), a.Except(b).Count(), join.Count(),
          a.GroupBy(x => new { Address = x }).Count(), a.Contains(At(s,3)) ? 1 : 0,
          lookup[At(t,2)], a.Select(x => x.Station).Distinct().Count() };
      }
    }`,'Report');
  try { assert.deepEqual(instance.invoke('Run'),[3,1,3,3,1,2,2]); }
  finally { instance.dispose(); }
});

test('materialized query copies struct storage, preserving referenced class instances', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Shared { public int Value; }
    struct Reading { public int Value; public Shared Owner; }
    class Report {
      int[] Run() {
        var items = new[] { new Reading { Value = 2, Owner = new Shared { Value = 3 } } };
        var snapshot = items.ToArray();
        var stored = items.ToList();
        var grouped = items.GroupBy(x => x).First();
        var dictionary = items.ToDictionary(x => x.Value);
        items[0].Value = 9;
        snapshot[0].Owner.Value = 7;
        return new[] { snapshot[0].Value, stored[0].Value, grouped.Key.Value,
          grouped.First().Value, dictionary[2].Value, items[0].Owner.Value };
      }
    }`,'Report');
  try { assert.deepEqual(instance.invoke('Run'),[2,2,2,2,2,7]); }
  finally { instance.dispose(); }
});

test('Repeat and DefaultIfEmpty capture struct defaults before deferred execution', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    struct Cell { public int Value; }
    class Report {
      int[] Run() {
        var c = new Cell { Value = 4 };
        var repeated = Enumerable.Repeat(c,2);
        var fallback = Enumerable.Empty<Cell>().DefaultIfEmpty(c);
        c.Value = 10;
        var copies = repeated.ToArray();
        copies[0].Value = 20;
        return new[] { c.Value, copies[1].Value, fallback.First().Value, repeated.First().Value };
      }
    }`,'Report');
  try { assert.deepEqual(instance.invoke('Run'),[10,4,4,4]); }
  finally { instance.dispose(); }
});

test('LINQ keeps boxed references in object sequences and copies mutable record structs', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    record struct Reading(int Value);
    class Report {
      bool Run() {
        object boxed = new Reading(2);
        object[] source = new object[] { boxed };
        var copy = source.ToArray();
        var repeated = Enumerable.Repeat<object>(boxed,1).ToArray();
        var readings = new[] { new Reading(3), new Reading(3) };
        var records = readings.Distinct().ToArray();
        readings[0].Value = 8;
        return object.ReferenceEquals(boxed, copy[0]) &&
          object.ReferenceEquals(boxed, repeated[0]) &&
          records.Length == 1 && records[0].Value == 3;
      }
    }`,'Report');
  try { assert.equal(instance.invoke('Run'),true); }
  finally { instance.dispose(); }
});

test('Index exposes typed named tuples, deconstruction and empty defaults',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      object[] Run() {
        var values = new long[]{9,8,7};
        var first = values.Index().First();
        var pairs = Enumerable.Index<long>(values).ToArray();
        var (index,item) = pairs[1];
        var empty = Enumerable.Empty<long>().Index().FirstOrDefault();
        return new object[]{first.Index,first.Item,first.Item.GetType().Name,pairs[1].Item,
          pairs[2].Item1,pairs[2].Item2,index,item,empty.Index,empty.Item,empty.Item.GetType().Name,
          values.Index().Select(p=>p.Item+p.Index).ToArray()};
      }
    }`);
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Run'),[0,9,'Int64',8,2,7,1,8,0,0,'Int64',[9,9,9]]);
});

test('Index and Shuffle preserve boxed types across projection and materialization',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      object[] Run() {
        var values = new object[]{3L,3,3U,'a',"a"};
        var pairs = values.Index().ToArray();
        var shuffled = Enumerable.Shuffle(values).ToArray();
        return new object[]{pairs[0].Item.GetType().Name,pairs[2].Item.GetType().Name,
          pairs[3].Item.GetType().Name,shuffled.OfType<long>().Count(),shuffled.OfType<uint>().Count(),
          shuffled.OfType<char>().Count(),values.Index().Select(x=>x.Item).OfType<long>().Count(),
          Enumerable.Empty<long>().Shuffle().FirstOrDefault().GetType().Name};
      }
    }`);
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Run'),['Int64','UInt32','Char',1,1,1,1,'Int64']);
});

test('Index streams and restarts, Shuffle buffers a fresh permutation without mutating its source',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      int calls;
      int Read(int n) { calls++; return n; }
      object[] Run() {
        int[] a = {4,2,2,7};
        var q = a.Select(n=>Read(n)).Shuffle();
        var indexed = a.Select(n=>Read(n)).Index();
        var before = calls;
        var first = indexed.First();
        var after = calls;
        var shuffled = q.Order().ToArray();
        var middle = calls;
        a[0] = 6;
        return new object[]{before,first.Item,after,shuffled,middle,q.Order().ToArray(),calls,a,
          indexed.First().Index,indexed.First().Item,calls};
      }
    }`);
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Run'),[0,4,1,[2,2,4,7],5,[2,2,6,7],9,[6,2,2,7],0,6,11]);
});

test('Chunk allocates typed batches lazily, handles a partial tail and validates size eagerly', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      int calls;
      int Read(int n) { calls++; return n; }
      object[] Run(int[] a) {
        int failures = 0;
        try { a.Chunk(0); } catch (ArgumentOutOfRangeException) { failures++; }
        var q = a.Select(x => (int)Read(x)).Chunk(2);
        int before = calls;
        object first = q.First();
        int after = calls;
        return new object[] { failures, before, after, first is int[], first is string[], q.ToArray(),
                              Enumerable.Chunk(a,int.MaxValue).First(), Enumerable.Empty<int>().Chunk(2).Count() };
      }
    }`);
  try {
    assert.deepEqual(instance.invoke('Run',[1,2,3,4,5]),[1,0,2,true,false,[[1,2],[3,4],[5]],[1,2,3,4,5],0]);
  } finally { instance.dispose(); }
});

test('DistinctBy, UnionBy, IntersectBy and ExceptBy use the correct key and element sources', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      object[] Run(string[] words) {
        var c = StringComparer.OrdinalIgnoreCase;
        var q = words.DistinctBy(x => x.Substring(0,1),c);
        var keys = new[] { "A", "B" };
        var more = new[] { "apple", "Date", "dog" };
        return new object[] { q.ToArray(), q.ToArray(),
          words.IntersectBy(keys, x => x.Substring(0,1), c).ToArray(),
          words.ExceptBy(keys, x => x.Substring(0,1), c).ToArray(),
          words.UnionBy(more, x => x.Substring(0,1), c).ToArray(),
          words.DistinctBy(x => new { x.Length }).Count() };
      }
    }`);
  try {
    const first = ['air','cat','boat'];
    assert.deepEqual(instance.invoke('Run',['air','Ant','cat','boat','Car']),
      [first,first,['air','boat'],['cat'],[...first,'Date'],2]);
  } finally { instance.dispose(); }
});

test('MinBy and MaxBy keep the first tie and handle nullable keys, comparers and empty sources', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      object[] Run(string[] words) {
        bool failed = false;
        try { Enumerable.Empty<int>().MaxBy(x => x); }
        catch (InvalidOperationException) { failed = true; }
        return new object[] {
          words.MinBy(x => x.Length), words.MaxBy(x => x.Length),
          words.MinBy(x => x, StringComparer.OrdinalIgnoreCase),
          words.MaxBy(x => x == "Z" ? null : x, StringComparer.OrdinalIgnoreCase),
          words.MinBy(x => (string)null), Enumerable.Empty<string>().MinBy(x => x),
          failed, words.Order(StringComparer.OrdinalIgnoreCase).ToArray(),
          new int[] { 4,3,6 }.OrderDescending().ToArray()
        };
      }
    }`);
  try {
    assert.deepEqual(instance.invoke('Run',['Z','a','cat','Dog']),
      ['Z','cat','a','Dog','Z',null,true,['a','cat','Dog','Z'],[6,4,3]]);
  } finally { instance.dispose(); }
});

test('SkipWhile and TakeWhile predicates distinguish equal boxed values of different types', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Probe {
      public string Run() {
        object[] values = {1,1L,1U,"tail"};
        var skipped = values.SkipWhile(x=>x is int);
        var taken = values.TakeWhile((x,i)=>i==0 || x is long);
        object[] letters = {'a',"a",'a'};
        var chars = letters.TakeWhile(x=>x is char).Count();
        return $"{skipped.Count()}/{taken.Count()}/{chars}/{skipped.First() is long}/{taken.Last() is long}";
      }
    }`);
  try { assert.equal(instance.invoke('Run'),'3/2/1/True/True'); }
  finally { instance.dispose(); }
});

test('SkipWhile and TakeWhile retain indexes, short-circuit predicates and restart per enumeration', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      int skipped, taken;
      bool Skip(int i) { skipped++; return i < 2; }
      bool Take(int n) { taken++; return n < 8; }
      int[] Run(int[] source) {
        var q = source.SkipWhile((n,i) => Skip(i)).TakeWhile(n => Take(n));
        return new[] { skipped, taken, q.Sum(), skipped, taken, q.First(), skipped, taken,
          source.TakeWhile((x,i) => i < 3).Count(), source.SkipWhile(x => x > 0).Count() };
      }
    }`);
  try { assert.deepEqual(instance.invoke('Run',[1,3,4,6,8,2]),[0,0,10,3,3,4,6,4,3,0]); }
  finally { instance.dispose(); }
});

test('SkipLast and TakeLast bound the buffer by observed input and respect early termination', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      int calls;
      int Read(int n) { calls++; return n; }
      object[] Run(int[] a) => new object[] {
        a.TakeLast(3).ToArray(), a.SkipLast(3).ToArray(), a.TakeLast(int.MaxValue).ToArray(),
        a.SkipLast(-1).ToArray(), a.Select(x => Read(x)).TakeLast(0).Count(), calls,
        a.Select(x => Read(x)).SkipLast(2).First(), calls
      };
    }`);
  try {
    const a = [1,2,3,4,5];
    // The projected array has a known length. SkipLast can locate its end
    // without evaluating the selector on either skipped element.
    assert.deepEqual(instance.invoke('Run',a),[[3,4,5],[1,2],a,a,0,0,1,1]);
  } finally { instance.dispose(); }
});

test('batching and key selectors share the execution budget without preallocating huge requests', async () => {
  const instance = await new CSharpInterpreter({maxSteps:150}).createAsync(`
    using System.Linq;
    class Report {
      int First() => Enumerable.Range(1,100000000).Chunk(2).First()[0];
      int Indexed() => Enumerable.Range(1,int.MaxValue).Index().First().Item;
      int[] Shuffled() => Enumerable.Range(1,int.MaxValue).Shuffle().ToArray();
      int[] Whole() => Enumerable.Range(1,100000000).Chunk(int.MaxValue).First();
      int Last() => Enumerable.Range(1,100000000).MaxBy(n => n);
      int Keys() => Enumerable.Range(1,100000000).DistinctBy(n => n).Count();
    }`);
  try {
    assert.equal(instance.invoke('First'),1);
    assert.equal(instance.invoke('Indexed'),1);
    for (const method of ['Whole','Last','Keys','Shuffled'])
      assert.throws(() => instance.invoke(method), /Step limit/);
  } finally { instance.dispose(); }
});
