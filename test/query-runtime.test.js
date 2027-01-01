import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { markBox, boxedAt } from '../src/runtime/boxing.js';

async function report(body,...args) {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    using System.Collections.Generic;
    class Report { ${body} }
  `);
  try { return instance.invoke('Run',...args); }
  finally { instance.dispose(); }
}

test('a later entry cannot call a disposed producer’s host selector through deferred or indexed LINQ',async t=>{
  const session=await new CSharpInterpreter().createSessionAsync(`
    using System.Collections.Generic;
    using System.Linq;
    class Example {
      public IEnumerable<int> Project() => new[]{1,2,3}.Select(Sel);
      public IEnumerable<int> Range() => Enumerable.Range(1,3);
      public int[] Snapshot() => Project().ToArray();
      public int At(IEnumerable<int> rows) => rows.ElementAt(1);
      public int Sum(IEnumerable<int> rows) => rows.Sum();
    }`);
  t.after(()=>session.dispose());
  let visits=0;
  const producer=session.createWithBindings({globals:{Sel(x){visits++;return x+10;}}});
  const consumer=session.create();
  const query=producer.invoke('Project');
  const range=producer.invoke('Range');
  const materialized=producer.invoke('Snapshot');
  assert.equal(consumer.invoke('At',query),12);
  assert.equal(visits,4);
  producer.dispose();
  assert.throws(()=>consumer.invoke('At',query),/disposed/i);
  assert.throws(()=>consumer.invoke('Sum',query),/disposed/i);
  assert.equal(visits,4);
  assert.equal(consumer.invoke('Sum',materialized),36);
  assert.equal(consumer.invoke('Sum',range),6);
});

test('typed secondary from retains the source text for SelectMany through a continuation',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    using System.Runtime.CompilerServices;
    public class Provider {
      public string Log="";
      public Provider Cast<T>() => this;
      public Provider SelectMany(Func<int,Provider> many,Func<int,int,int> select,
        [CallerArgumentExpression("many")] string what="", [CallerArgumentExpression("select")] string body="") {
        Log+=what+"|"+body+";"; return this;
      }
      public Provider Select(Func<int,int> getter, [CallerArgumentExpression("getter")] string body="") {
        Log+=body; return this;
      }
    }
    class Sample {
      public string Run() {
        var inner = new Provider();
        return (from x in new Provider()
                from int y in (inner)
                select x + y into q
                select q * 2).Log;
      }
    }
  `,'Sample');
  try { assert.equal(instance.invoke('Run'),'(inner)|x + y;q * 2'); }
  finally { instance.dispose(); }
});

test('orderby compares nested tuple keys positionally before applying the next clause',async ()=>{
  assert.deepEqual(await report(`
    int[] Run() {
      var numbers = new[]{15,3,7,22,12,2,9,5};
      var rows = from n in numbers
                 let tier = n % 3
                 let rank = n < 6 ? (int?)null : n % 5
                 orderby (tier,(rank,n % 2)) descending, n ascending
                 select n;
      return rows.ToArray();
    }`),[5,2,7,22,9,12,15,3]);
});

test('tuple ordering is stable across equal keys and preserves the first MinBy and MaxBy matches',async ()=>{
  assert.deepEqual(await report(`
    int[] Run() {
      var data = new[]{15,3,7,22,12,2,9,5};
      var sorted = from n in data orderby (Tier:n % 3,Odd:n % 2) select n;
      return sorted.Append(data.MinBy(n=>(n % 3,n % 2)))
                   .Append(data.MaxBy(n=>(n % 3,n % 2))).ToArray();
    }`),[12,15,3,9,22,7,2,5,12,5]);
});

test('tuple ordering rejects nested host values without invoking conversion hooks',async ()=>{
  let touched = false;
  const host = {
    get Item1(){ touched = true; throw new Error('member'); },
    valueOf(){ touched = true; throw new Error('conversion'); },
    toString(){ touched = true; throw new Error('conversion'); },
  };
  await assert.rejects(report(`
    int[] Run(object data) =>
      (from n in new[]{2,1} orderby (0,data) select n).ToArray();`,host),/ordering key/);
  assert.equal(touched,false);
});

test('compiled expression selectors retain delegate parameter types and captured cells across LINQ queries',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    using System.Linq.Expressions;
    class Report {
      string Name<T>(T value) => typeof(T).Name;
      string[] Run() {
        string prefix = "A";
        string[] data = new[]{"x","y"};
        Expression<Func<object,bool>> allowed = x => Name(x) == "Object" && prefix == "B";
        Expression<Func<object,string>> project = x => prefix + Name(x);
        Expression<Func<object,string[]>> expand = x => new[]{Name(x)};
        Expression<Func<object,object,string>> combine = (x,y) => prefix + Name(x) + Name(y) + y;
        var select = project.Compile();
        var rows = data.Where(allowed.Compile()).Select(select);
        var pairs = data.Zip(data,combine.Compile(true));
        var many = data.SelectMany(expand.Compile(),combine.Compile());
        var grouped = data.CountBy(select);
        var empty = rows.Count();
        prefix = "B";
        string first = rows.First();
        string paired = pairs.First();
        string key = grouped.Single().Key;
        prefix = "C";
        return new[]{empty.ToString(),first,paired,key,many.First(),rows.Count().ToString(),
          data.Select(select).First(),data.Select(x => Name(x)).First()};
      }
    }
  `,'Report');
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Run'),['0','BObject','BObjectObjectx','BObject','CObjectObjectObject','0','CObject','String']);
});

test('TryGetNonEnumeratedCount tracks live sizes without invoking selectors, predicates or Count getters',async ()=>{
  const data = [1,2,3];
  Object.defineProperty(data,'Count',{get(){ throw new Error('host Count'); }});
  assert.deepEqual(await report(`
    int calls;
    string Name<T>(T value) => typeof(T).Name;
    int Size(IEnumerable<int> rows) => rows.TryGetNonEnumeratedCount(out var n) ? n : -1;
    int[] Run(int[] a) {
      var b = a.ToList();
      var q = b.Skip(1).Take(3).Concat(Enumerable.Repeat(0,2));
      var before = Size(q);
      b.Add(4);
      var failed = Enumerable.TryGetNonEnumeratedCount(a.Where(i=>++calls>0),out int n);
      return new[]{Size(a),before,Size(q),Size(Enumerable.Range(1,int.MaxValue)),Size(a.Select(i=>++calls)),
        Size(a.OrderBy(i=>++calls)),failed ? -1 : n,calls,(int)a.LongCount(i=>i>1),
        Name(a.LongCount())=="Int64" ? 1 : 0,
        Enumerable.Range(1,int.MaxValue).Append(1).LongCount()==2147483648L ? 1 : 0};
    }`,data),[3,4,5,2147483647,3,3,0,0,2,1,1]);
});

test('Select on a live list answers size probes cheaply and still evaluates Count projections',async ()=>{
  assert.equal(await report(`
    int reads;
    string Run() {
      var list = new List<int> {1,2,3,4,5};
      var q = list.Select(x=>{reads++; return x*2;});
      var initial = q.Any();
      q.TryGetNonEnumeratedCount(out var n);
      list.Add(7);
      q.TryGetNonEnumeratedCount(out var m);
      int last = q.Last();
      int tail = q.TakeLast(2).First();
      var two = q.Skip(1).Take(2).Count();
      return $"{initial}/{n}/{m}/{last}/{tail}/{two}/{reads}";
    }`),'True/5/6/14/10/2/4');
});

test('ordered Count evaluates the projection but only LongCount needs the ordering keys',async ()=>{
  assert.equal(await report(`
    string Run() {
      int[] src={1,2,3};
      int reads=0,keys=0;
      var q=src.Select(x=>{reads++;return x;}).OrderBy(x=>{keys++;return x;});
      string counts=$"{q.Any()}:{reads}:{keys}/{q.Count()}:{reads}:{keys}/{q.LongCount()}:{reads}:{keys}";
      keys=0;
      var ord=src.OrderBy(x=>{keys++;return x;});
      return counts+$"/{ord.LongCount()}:{keys}";
    }`),'True:0:0/3:3:0/3:6:3/3:3');
});

test('Select with an index parameter remains a streaming operation',async ()=>{
  assert.equal(await report(`
    int reads;
    string Run() {
      int[] a = {1,2,3,4,5};
      var indexed = a.Select((x,i)=>{reads++; return x+i;});
      bool known = indexed.TryGetNonEnumeratedCount(out var n);
      int value = indexed.ElementAt(2);
      return $"{known}/{value}/{reads}";
    }`),'False/5/3');
});

test('indexable projections preserve boxed element types, live values and constant-time Range access',async ()=>{
  assert.equal(await report(`
    int reads;
    string Run() {
      object[] items = {1L,'a',5.0};
      var q = items.Select(x=>x);
      string s = $"{q.ElementAt(1) is char}/{q.Last() is double}/{q.Take(1).Last() is long}";
      items[1] = 7L;
      s += $"/{q.ElementAt(1) is long}/{q.Select(x=>x).Skip(1).First() is long}";
      var seq = Enumerable.Range(1,100000000).Select(x=>{reads++;return x*2;});
      return s+$"/{seq.Last()}/{seq.Skip(500000).ElementAt(20)}/{reads}";
    }`),'True/True/True/True/True/200000000/1000042/2');
});

test('Take ranges and ElementAt from end handle generated sources, bounds and streaming suffixes',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    IEnumerable<int> Stream() {
      for (int n=1;n<=6;n++) { ++calls; yield return n; }
    }
    int[] Run() {
      var large = Enumerable.Range(1,int.MaxValue);
      int first = Stream().Take(1..^2).First();
      int seen = calls;
      var middle = Stream().Take(^4..^1).ToArray();
      return new[]{first,seen,middle.Sum(),Stream().Take(^3..5).Sum(),
        large.Take(^2..).First(),large.ElementAt(^1),large.ElementAtOrDefault(^0),
        Stream().ElementAt(^2),Stream().ElementAtOrDefault(^10),
        Stream().Take(^2147483647..2).Sum(),Stream().Take(3..1).Count(),
        large.ElementAt(Index.FromStart(4)),Stream().Take(new Range(1,Index.FromEnd(2))).Sum()};
    }`),[2,4,12,9,2147483646,2147483647,0,5,0,3,0,5,9]);
});

test('Append, Prepend and Reverse preserve boxes and defer reads without changing the source',async ()=>{
  assert.deepEqual(await report(`
    string[] Run() {
      var source = new object[]{ 1, "x" };
      var rows = source.Append(2L).Prepend('a').Reverse();
      string before = string.Join(",",rows);
      source[0] = 9;
      var data = rows.ToArray();
      var count = rows.TryGetNonEnumeratedCount(out var n) ? n : -1;
      return new[]{before,string.Join(",",rows),string.Join(",",source),
        (data[0] is long).ToString(),(data[3] is char).ToString(),count.ToString()};
    }`),['2,x,1,a','2,x,9,a','9,x','True','True','4']);
});

test('Zip keeps tuple labels, projection types and the shortest input across enumerations',async ()=>{
  assert.deepEqual(await report(`
    string Name<T>(T value) => typeof(T).Name;
    string[] Run() {
      var first = new long[]{1,2};
      var second = new uint[]{3,4,5};
      var third = new[] {"z"};
      var pairs = first.Zip(second);
      var triple = Enumerable.Zip(first,second,third);
      var names = first.Zip(second,(a,b)=>Name(a)+Name(b));
      var row = triple.Single();
      var (x,y) = pairs.Last();
      first[0] = 9;
      return new[]{ names.First(),Name(row.First)+Name(row.Second)+row.Third,
        x.ToString()+y.ToString(),pairs.First().First.ToString(),triple.Single().First.ToString() };
    }`),['Int64UInt32','Int64UInt32z','24','9','9']);
});

test('Zip and SequenceEqual advance only required iterators and unwind on early exit',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    string closed = "";
    IEnumerable<int> Read(string id,int n) {
      try { for(int i=1;i<=n;i++) { calls++; yield return i; } }
      finally { closed += id; }
    }
    string[] Run() {
      var z = Read("A",3).Zip(Read("B",2),Read("C",1));
      string before = calls.ToString();
      var first = z.First();
      string one = closed+calls;
      int count = z.Count();
      string all = closed+calls;
      bool same = Read("L",3).SequenceEqual(Read("R",1));
      return new[]{before,one,count.ToString(),all,same.ToString(),closed+calls};
    }`),['0','CBA3','1','CBACBA8','False','CBACBARL11']);
});

test('SequenceEqual supports string and script comparers and distinct boxed numeric types',async ()=>{
  assert.deepEqual(await report(`
    class Parity : IEqualityComparer<int> {
      public bool Equals(int x,int y) {
        if (x==9) throw new Exception();
        return (x & 1) == (y & 1);
      }
      public int GetHashCode(int x) => throw new Exception();
    }
    bool[] Run() => new[]{
      new[]{"A"}.SequenceEqual(new[]{"a"},StringComparer.OrdinalIgnoreCase),
      Enumerable.SequenceEqual(new int[]{1,2},new int[]{3,4},new Parity()),
      new object[]{1}.SequenceEqual(new object[]{1L}),
      Enumerable.Empty<int>().SequenceEqual(new int[0]),
      new[]{9}.SequenceEqual(new[]{1,2},new Parity()),
      new[]{1,2}.SequenceEqual(new[]{1,3})
    };`),[true,true,false,true,false,false]);
});

test('ToDictionary accepts tuple and KeyValuePair sources with optional comparers',async ()=>{
  assert.deepEqual(await report(`
    int[] Run() {
      var one = new[]{("A",1),("B",2)}.ToDictionary(StringComparer.OrdinalIgnoreCase);
      var two = Enumerable.ToDictionary(new[]{KeyValuePair.Create("key",99)});
      var three = new[]{"x","y"}.Zip(new[]{7,8}).ToDictionary();
      var four = one.ToDictionary();
      int caught = 0;
      try { new[]{("A",1),("a",2)}.ToDictionary(StringComparer.OrdinalIgnoreCase); }
      catch(ArgumentException) { caught++; }
      return new[]{one["a"],two["key"],three["y"],four["B"],caught};
    }`),[1,99,8,2,1]);
  let touched = false;
  const fake = {get Key(){ touched = true; },get Value(){ touched = true; }};
  await assert.rejects(report('object Run(object[] data) => data.ToDictionary();',[fake]),/key-value pairs/);
  assert.equal(touched,false);
});

test('query and fluent selectors keep the same long overload as a direct call',async ()=>{
  const output = await report(`
    string Name<T>(T value) => typeof(T).Name;
    string Pick(int n) => "int";
    string Pick(long n) => "long";
    long Lift(int n) => n;
    string[] Run(long[] rows) {
      long direct = 1;
      var first = from n in rows where Pick(n) == "long" select Name(n) + Pick(n);
      var second = from x in new int[] {1}
                   let n = Lift(x)
                   let other = (long)x
                   where Pick(n) == "long" && Pick(other) == "long" && Pick(x) == "int"
                   select Name(n) + Pick(other);
      return new[] { Name(direct) + Pick(direct), first.First(), second.First(),
        rows.Select(n => Name(n) + Pick(n)).First() };
    }`,[1]);
  assert.deepEqual(output,Array(4).fill('Int64long'));
});

test('nullable query values retain their declared type even when null',async ()=>{
  const output = await report(`
    string Name<T>(T value) => typeof(T).Name;
    string Pick(long n) => "long";
    string Pick(long? n) => "nullable";
    string[] Run() =>
      (from n in new long?[] {1,null} let copy = n select Name(copy) + Pick(copy)).ToArray();`);
  assert.deepEqual(output,Array(2).fill('Nullable`1nullable'));
});

test('join and multiple from clauses keep independent types in a transparent row',async ()=>{
  const output = await report(`
    string Name<T>(T value) => typeof(T).Name;
    string[] Run() {
      var outer = new long[]{1};
      var inner = new uint[]{1U};
      var pairs = from x in outer from y in inner let a = x select Name(a) + Name(y);
      var matched = from x in outer join y in inner on x equals (long)y
                    let b = y select Name(x) + Name(b);
      return new[] {pairs.First(),matched.First()};
    }`);
  assert.deepEqual(output,['Int64UInt32','Int64UInt32']);
});

test('let and where run once per visited item and grouping is rebuilt on enumeration',async () => {
  const output = await report(`
    int calls;
    int Visit(int x) { calls++; return x * 2; }
    int[] Run(int[] a) {
      int floor = 0;
      var selected = from n in a let value = Visit(n) where value > floor select value;
      var groups = from value in selected group value by value % 4 into g select g.Sum();
      int before = calls;
      int first = selected.First();
      int afterFirst = calls;
      int sum = groups.First();
      int afterGroup = calls;
      floor = 6;
      int again = groups.Sum();
      return new[] { before, first, afterFirst, sum, afterGroup, again, calls };
    }`,[0,1,2,3,4]);
  assert.deepEqual(output,[0,2,2,8,7,8,12]);
});

test('empty inner joins release the outer iterator without evaluating unnecessary keys',async () => {
  const output = await report(`
    int reads, keys, closed;
    IEnumerable<int> Source() {
      try { reads++; yield return 2; reads++; yield return 3; }
      finally { closed++; }
    }
    string Key(int x) { keys++; return x.ToString(); }
    int[] Run(string[] b) {
      var joined = from x in Source() join y in b on Key(x) equals y select x;
      int before = reads;
      return new[] { before, joined.Count(), reads, keys, closed };
    }`,[null,null]);
  assert.deepEqual(output,[0,0,1,0,1]);
});

test('group joins keep unmatched outer items and typed DefaultIfEmpty values',async () => {
  const output = await report(`
    int[] Run(int[] a,int[] b) =>
      (from x in a join y in b on x equals y into matches
       from y in matches.DefaultIfEmpty() select y).ToArray();
  `,[2,4,1],[2,2,1]);
  assert.deepEqual(output,[2,2,0,1]);
});

test('null keys form a group but do not match in joins',async () => {
  const output = await report(`
    int[] Run(string[] keys) {
      var grouped = from key in keys group key by key into g select g.Count();
      var matches = from x in keys join y in keys on x equals y into ys select ys.Count();
      return grouped.Concat(matches).ToArray();
    }`,[null,'A',null]);
  assert.deepEqual(output,[2,1,0,1,0]);
});

test('joins validate a null inner source immediately but do not start an unused iterator',async () => {
  const output = await report(`
    int reads;
    IEnumerable<int> Inner() { reads++; yield return 2; }
    int[] Run(int[] a, int[] missing) {
      int errors = 0;
      try { var invalid = from x in a join y in missing on x equals y select y; }
      catch (ArgumentNullException) { errors++; }
      var query = from x in a join y in Inner() on x equals y select y;
      return new[] { errors, query.Count(), reads };
    }`,[],null);
  assert.deepEqual(output,[1,0,0]);
});

test('string comparers preserve original casing and outer join order',async () => {
  const output = await report(`
    object[] Run(string[] a, string[] b) {
      var c = StringComparer.OrdinalIgnoreCase;
      return new object[] {
        a.Distinct(c).ToArray(),
        a.Except(b,c).ToArray(),
        a.Contains("X",c),
        a.Contains("X",StringComparer.Ordinal),
        a.Join(b, x => x, y => y, (x,y) => x + y, c).ToArray(),
        a.GroupJoin(b, x => x, y => y, (x,ys) => ys.Count(), c).ToArray()
      };
    }`,['x','Xx','xx','A',null,'x'],['a','A','XX',null]);
  assert.deepEqual(output,[['x','Xx','A',null],['x'],true,false,
    ['XxXX','xxXX','Aa','AA'],[0,1,1,2,0,0]]);
});

test('List and HashSet select the comparer-aware Contains extension regardless of import order',async () => {
  for (const imports of ['using System.Collections.Generic; using System.Linq;',
                         'using System.Linq; using System.Collections.Generic;']) {
    const instance = await new CSharpInterpreter().createAsync(`
      using System;
      ${imports}
      class Report {
        bool[] Run() {
          var c = StringComparer.OrdinalIgnoreCase;
          var values = new List<string> { "ABC" };
          var set = new HashSet<string>(c) { "ABC" };
          return new[] { values.Contains("abc"), values.Contains("abc",c),
                         set.Contains("abc"), set.Contains("abc",null),
                         Enumerable.Contains(values,"abc",c) };
        }
      }`);
    try { assert.deepEqual(instance.invoke('Run'),[false,true,true,false,true]); }
    finally { instance.dispose(); }
  }
});

test('script equality comparers handle hash collisions and rebuild lookups for each enumeration',async () => {
  const output = await report(`
    class SameRemainder : IEqualityComparer<int> {
      public int Divisor = 3;
      public int HashCalls = 0;
      public bool Equals(int x, int y) => x % Divisor == y % Divisor;
      public int GetHashCode(int value) { HashCalls++; return 0; }
    }
    object[] Run(int[] a, int[] b) {
      var c = new SameRemainder();
      var q = a.Distinct(c);
      bool contains = a.Contains(5,c);
      int before = c.HashCalls;
      var distinct = q.ToArray();
      var except = a.Except(b,c).ToArray();
      var joined = a.Join(b, x => x, y => y, (x,y) => x+y, c).ToArray();
      var counts = a.GroupJoin(b, x => x, y => y, (x,ys) => ys.Count(), c).ToArray();
      c.Divisor = 2;
      return new object[] { contains, before, distinct, except, joined, counts, q.ToArray() };
    }`,[1,2,3,4],[4,7,6]);
  assert.deepEqual(output,[true,0,[1,2,3],[2],[5,8,9,8,11],[2,0,1,2],[1,2]]);
});

test('unsupported comparer objects fail before enumeration without invoking host properties',async () => {
  const comparer = {
    get Equals() { throw new Error('Host comparer was inspected'); },
    get GetHashCode() { throw new Error('Host comparer was inspected'); }
  };
  for (const call of ['Distinct(c)','Contains(1,c)','Except(a,c)',
                      'Join(a,x=>x,y=>y,(x,y)=>x,c)','GroupJoin(a,x=>x,y=>y,(x,ys)=>x,c)']) {
    await assert.rejects(report('object Run(int[] a, object c) => a.' + call + ';',[],comparer),
      /Unsupported equality comparer/);
  }
});

test('GroupBy buffers per enumeration and only invokes requested result selectors',async ()=>{
  assert.deepEqual(await report(`
    int keys, projections, results;
    string Key(string value) { keys++; return value; }
    int Project(string value) { projections++; return value.Length; }
    string Result(string k, IEnumerable<int> group) { results++; return k + group.Sum(); }
    object Run() {
      var data = new[] { "a","b","A" };
      var groups = data.GroupBy(Key, Project, Result, StringComparer.OrdinalIgnoreCase);
      int before = keys;
      var first = groups.First();
      int after = results;
      data[1] = "A";
      return new object[] { before, first, after, groups.Single(), keys, projections, results };
    }
  `),[0,'a2',1,'a3',6,6,2]);
});

test('GroupBy selects element and result overloads with optional comparer',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      var data = new[] { "a","A","b" };
      var cmp = StringComparer.OrdinalIgnoreCase;
      var a = data.GroupBy(x => x, cmp);
      var b = data.GroupBy(x => x, x => x.Length, cmp);
      var c = data.GroupBy(x => x, (key,g) => key + g.Count(), cmp);
      var d = Enumerable.GroupBy(data, x => x.Length, (key,g) => g.Count());
      return new object[] { a.Count(), a.First().Key, b.First().Sum(), c.First(), c.Last(), d.Single() };
    }
  `),[2,'a',2,'a2','b1',3]);
});

test('null grouping selectors fail at construction, while null comparers select default equality',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    int Key(int n) { calls++; return n; }
    int[] Run() {
      var source = new[] {2,2,3};
      int errors = 0;
      Func<int,int> missing = null;
      try { var q = source.GroupBy(Key, missing); }
      catch (ArgumentNullException) { errors++; }
      try { var q = source.ToLookup(Key, (Func<int,int>)null); }
      catch (ArgumentNullException) { errors++; }
      try { var q = Enumerable.GroupBy(source, Key, x => x, (Func<int,IEnumerable<int>,int>)null); }
      catch (ArgumentNullException) { errors++; }
      try { var q = Enumerable.ToLookup<int,int,int>(source, Key, null); }
      catch (ArgumentNullException) { errors++; }
      IEqualityComparer<int> comparer = null;
      var groups = source.GroupBy(Key, x => x, comparer);
      int before = calls;
      var lookup = source.ToLookup(Key, comparer);
      return new[] {errors, before, calls, lookup[2].Count(), groups.Count(), calls};
    }
  `),[4,0,3,2,2,6]);
});

test('empty groups retain method group element and result types without executing selectors',async ()=>{
  assert.deepEqual(await report(`
    int Key(int n) => n;
    long Project(int n) => n;
    long Result(int key, IEnumerable<int> group) => key * 100 + group.Count();
    string[] Run() {
      var source = new int[0];
      var groups = source.GroupBy(Key, Result);
      var lookup = source.ToLookup(Key, Project);
      return new[] {groups.ToArray().GetType().Name, lookup[1].ToArray().GetType().Name};
    }
  `),['Int64[]','Int64[]']);
});

test('ToLookup snapshots eagerly, keeps first keys and returns typed empty groups',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    string Key(string s) { calls++; return s; }
    object Run() {
      var data = new[] { "A","a","b","Count","__proto__" };
      var lookup = Enumerable.ToLookup<string,string,long>(data,Key,x => (long)x.Length,StringComparer.OrdinalIgnoreCase);
      var before = calls;
      data[0] = "b";
      return new object[] { before, lookup.Count, lookup.Count(), lookup.First().Key, lookup.Contains("B"),
        lookup.Contains("c"), lookup["a"].Sum(), lookup["Count"].Single(), lookup["__proto__"].Single(),
        lookup["missing"].DefaultIfEmpty().Single(), lookup.Select(g => g.Count()).Sum(), calls,
        lookup is ILookup<string,long>, lookup.First() is IGrouping<string,long> };
    }
  `),[5,4,4,'A',true,false,2,5,9,0,5,5,true,true]);
});

test('ToLookup supports null and structural keys as data',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      var data = new string[] { null, "a", null, "A" };
      var lookup = data.ToLookup(s => s, StringComparer.OrdinalIgnoreCase);
      var byPair = new[] {1,2,3}.ToLookup(i => (i % 2, "key"), i => i*2);
      var plain = new[] {1,2}.ToLookup(i => i);
      return new object[] { lookup.Contains(null), lookup[null].Count(), lookup["a"].Last(),
        byPair[(1,"key")].Sum(), byPair.Contains((0,"key")), plain[4].Any(), plain[1].Single() };
    }
  `),[true,2,'A',8,true,false,1]);
});

test('CountBy and AggregateBy distinguish boxed keys and supply typed key and source arguments',async ()=>{
  assert.deepEqual(await report(`
    int[] Run(){
      object[] data = {3L,3,3L,'x',"x",3U};
      var counts = data.CountBy(x=>x);
      var totals = data.AggregateBy(x=>x,k=>k is long?10:1,(acc,item)=>acc+(item is long?3:2));
      return new[] {counts.Count(),counts.First().Key is long ? 1:0,counts.First().Value,
        totals.Count(),totals.First().Value,totals.Last().Key is uint ? 1:0};
    }`),[5,1,2,5,16,1]);
});

test('keyed aggregates retain the first representative and independent accumulator boxes with script comparers',async ()=>{
  assert.deepEqual(await report(`
    class Kinds : IEqualityComparer<object> {
      public int GetHashCode(object value) => 0;
      public new bool Equals(object? x,object? y) => (x is long)==(y is long);
    }
    int[] Run(){
      object[] rows = {2L,2,4L,5U};
      var counts = rows.CountBy(x=>x,new Kinds());
      object seed = 0L;
      var last = Enumerable.AggregateBy<object,object,object>(rows,x=>x,seed,
        (acc,x)=>acc is long ? x : (object)"seen",new Kinds());
      return new[]{counts.Count(),counts.First().Value,counts.First().Key is long ? 1:0,
        counts.Last().Key is int ? 1:0,last.First().Value is long ? 1:0,last.Last().Value is string ? 1:0};
    }`),[2,2,1,1,1,1]);
});

test('CountBy buffers a fresh sequence in first-key order and yields typed pairs',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    string Key(string s) { calls++; return s; }
    object Run() {
      var source = new[] { "a","b","A","B" };
      var counts = Enumerable.CountBy<string,string>(source,Key,StringComparer.OrdinalIgnoreCase);
      int before = calls;
      var first = counts.First();
      int after = calls;
      source[1] = "A";
      var (key,count) = counts.First();
      return new object[] { before, first.Key, first.Value, after, key, count, calls,
        first is KeyValuePair<string,int>, counts.Last().Key };
    }
  `),[0,'a',2,4,'a',3,8,true,'B']);
});

test('AggregateBy runs a key-dependent seed once per equivalence class and interleaves reductions',async ()=>{
  assert.deepEqual(await report(`
    string log = "";
    int Start(string key) { log += key; return 10; }
    int Add(int n,string word) { log += word; return n + word.Length; }
    object Run() {
      var source = new[] { "a1","B2","A3" };
      var totals = source.AggregateBy(x => x.Substring(0,1), Start, Add, StringComparer.OrdinalIgnoreCase);
      var before = log;
      var pairs = totals.ToArray();
      var fixedSeed = Enumerable.AggregateBy(new[] {1,2,3}, x => x % 2, 20L, (n,x) => n+x);
      return new object[] { before,log,pairs.First().Key,pairs.First().Value,pairs.Last().Value,
        fixedSeed.First().Value,fixedSeed.Last().Value,fixedSeed.First() is KeyValuePair<int,long> };
    }
  `),['','aa1BB2A3','a',14,12,24,22,true]);
});

test('keyed aggregates support structural keys and reject null keys during enumeration',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      var groups = new[] {1,2,3}.CountBy(n => (n%2, "x"));
      var invalid = new string[] { null }.AggregateBy(x => x, 0, (n,x) => n+1);
      bool caught = false;
      try { invalid.First(); } catch (ArgumentNullException) { caught = true; }
      return new object[] { groups.First().Value,groups.Count(),caught,
        Enumerable.Empty<int>().CountBy(x => x).Any() };
    }
  `),[2,2,true,false]);
});

test('keyed aggregates support deconstruction with only System.Linq imported',async ()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      string Run() {
        var (key,value) = new[] { "x","x" }.CountBy(x => x).Single();
        return key + value;
      }
    }
  `);
  try { assert.equal(instance.invoke('Run'),'x2'); }
  finally { instance.dispose(); }
});

test('join method groups bind declared source types on both sides, including grouped arguments',async ()=>{
  assert.deepEqual(await report(`
    string Key(long v) => "L";
    string Key(int v) => "I";
    string Name(long x,long y) => "LL";
    string Name(int x,int y) => "II";
    string Group(long x,IEnumerable<long> items) => "L"+items.Count();
    string Group(int x,IEnumerable<long> items) => "I"+items.Count();
    string[] Run(){
      var a = new long[]{1,2};
      var b = new long[]{1,2};
      return new[]{
        a.Join(b,Key,y=>"L",(x,y)=>x).Count().ToString(),
        a.Join(b,x=>1,y=>1,Name).First(),
        a.GroupJoin(b,x=>1,y=>1,Group).First(),
        a.LeftJoin(b,x=>1,y=>1,Name).First(),
        a.RightJoin(b,x=>1,y=>1,Name).First()};
    }`),['4','LL','L2','LL','LL']);
});

test('outer join method groups keep argument order and typed defaults without invoking empty projections',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    long Project(long a,uint b) { calls++; return a*10+b; }
    int Project(int a,int b) => -1;
    string Name<T>(T value) => typeof(T).Name;
    string[] Run() {
      var a = new long[]{1,2};
      var b = new uint[]{2,3};
      var empty = a.Join(b,x=>0,y=>1,Project);
      var left = a.LeftJoin(b,x=>x,y=>(long)y,Project);
      var right = Enumerable.RightJoin(a,b,x=>x,y=>(long)y,Project);
      return new[]{Name(empty.FirstOrDefault()),calls.ToString(),
        string.Join(",",left),string.Join(",",right),calls.ToString()};
    }`),['Int64','0','10,22','22,3','4']);
});

test('joins use the same boxed key type on the driving and buffered sides',async ()=>{
  assert.deepEqual(await report(`
    string[] Run(){
      object[] boxes={2,2L,2U};
      long[] numbers={2L};
      var left = boxes.LeftJoin(numbers,x=>x,y=>y,(x,y)=>y);
      var right = numbers.RightJoin(boxes,x=>x,y=>y,(x,y)=>x);
      var leftHit = numbers.LeftJoin(boxes,x=>x,y=>y,(x,y)=>y.GetType().Name);
      var rightHit = boxes.RightJoin(numbers,x=>x,y=>y,(x,y)=>x.GetType().Name);
      var explicitHit = Enumerable.LeftJoin<long,object,object,string>(numbers,boxes,x=>x,y=>y,
        (x,y)=>y.GetType().Name);
      var grouped = from x in boxes let k=x join n in numbers on k equals n into matches
                    select matches.Count() into count select count;
      var joined = from n in numbers join x in boxes on n equals x select x.GetType().Name;
      return new[]{string.Join("-",left),string.Join("-",right),leftHit.Single(),rightHit.Single(),
        explicitHit.Single(),string.Join("-",grouped),joined.Single()};
    }
  `),['0-2-0','0-2-0','Int64','Int64','Int64','0-1-0','Int64']);
});

test('outer joins preserve driving order, duplicate matches and original selector arguments',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      var a = new string[] { "A","a","b",null };
      var b = new string[] { "a","C","A",null };
      var cmp = StringComparer.OrdinalIgnoreCase;
      var l = a.LeftJoin(b,x => x,x => x,(x,y) => (x ?? "-") + (y ?? "?"),cmp);
      var r = Enumerable.RightJoin(a,b,x => x,x => x,(x,y) => (x ?? "-") + (y ?? "?"),cmp);
      return new object[] { l.ToArray(),r.ToArray() };
    }
  `),[['Aa','AA','aa','aA','b?','-?'],['Aa','aa','-C','AA','aA','-?']]);
});

test('outer joins delay buffering, skip unused sources and supply value-type defaults',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    int Key(int n) { calls++; return n; }
    object Run() {
      var a = new[] { 1,2 };
      var b = new[] { 2,3 };
      var empty = Enumerable.Empty<int>();
      var left = a.LeftJoin(b,x => x,Key,(x,y) => x*10+y);
      var right = a.RightJoin(b,Key,y => y,(x,y) => x*10+y);
      var skipped = a.RightJoin(empty,Key,y => y,(x,y) => x+y).Any();
      var before = calls;
      var first = left.First();
      var after = calls;
      var output = right.ToArray();
      b[0] = 1;
      return new object[] { skipped,before,first,after,output,left.ToArray(),
        a.LeftJoin(empty,x => x,y => y,(x,y) => y).First() };
    }
  `),[false,0,10,2,[22,3],[11,20],0]);
});

test('OfType and Cast preserve namespace identities inside closed CLR collections',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    using System.Collections.Generic;
    namespace A { class Item {} enum State { Ready } }
    namespace B { class Item {} enum State { Ready } }
    class Probe {
      int[] Counts() {
        var items = new object[] {
          new List<A.Item>(), new List<B.Item>(),
          new Dictionary<A.State,string>(), new Dictionary<B.State,string>(),
          new HashSet<A.Item>(), new HashSet<B.Item>()
        };
        return new[] {
          items.OfType<List<A.Item>>().Count(),
          items.OfType<System.Collections.Generic.List<B.Item>>().Count(),
          items.OfType<Dictionary<A.State,System.String>>().Count(),
          items.OfType<Dictionary<A.State,string?>>().Count(),
          items.OfType<Dictionary<A.State?,string>>().Count(),
          items.OfType<HashSet<B.Item>>().Count(),
          items.OfType<IEnumerable<A.Item>>().Count(),
          items.OfType<IDictionary<B.State,string>>().Count(),
          items.OfType<IReadOnlyList<B.Item>>().Count()
        };
      }
      bool Nested() {
        object item = new List<Dictionary<A.State,string>>();
        try { new object[]{item}.Cast<List<Dictionary<B.State,string>>>().First(); }
        catch (InvalidCastException) {
          return item is List<Dictionary<A.State,string>> && item is not List<Dictionary<B.State,string>>;
        }
        return false;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Counts'),[1,1,1,1,0,1,2,1,1]);
  assert.equal(instance.invoke('Nested'),true);
});

test('generic type filters keep host allowlists exact even on array-backed objects',async t=>{
  const item = [];
  const instance = await new CSharpInterpreter({
    globals:{Items:[item]},hostTypes:new WeakMap([[item,['List<int>']]])
  }).createAsync(`
    using System.Linq;
    using System.Collections.Generic;
    class Probe {
      int[] Run() => new[] { Items.OfType<List<int>>().Count(), Items.OfType<List<string>>().Count(),
                            Items.OfType<IEnumerable<int>>().Count() };
    }`);
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Run'),[1,0,0]);
});

test('OfType and Cast distinguish equal boxed primitives and reject widening on unbox',async ()=>{
  const data = [2,2,2,2,2,2,null];
  ['int','long','uint','ulong','double','float'].forEach((type,i) => markBox(data,i,type));
  assert.deepEqual(await report(`
    object Run(object[] data) {
      var wrong = data.Cast<long>();
      bool rejected = false;
      try { wrong.First(); } catch (InvalidCastException) { rejected = true; }
      return new object[] { data.OfType<long>().Count(), Enumerable.OfType<ulong>(data).Count(),
        data.OfType<double>().Count(),data.OfType<float>().Count(),data.OfType<int>().Count(),
        data.OfType<uint>().Count(), data.OfType<object>().Count(),rejected,
        data.Skip(1).Take(1).Cast<long>().Single(),data.Skip(6).Cast<int?>().Single() };
    }
  `,data),[1,1,1,1,1,1,6,true,2,null]);
});

test('materialization retains individual primitive types through filters, ordering and concatenation',async ()=>{
  const data = [1,3,2,1];
  ['int','long','uint','ulong'].forEach((type,i) => markBox(data,i,type));
  const result = await report(`
    object[] Run(object[] source) {
      var a = source.Where(x=>true).Select(x=>x).OrderByDescending(x=>x).ToArray();
      var b = a.Skip(1).Take(2).Concat(a.Take(1)).ToList();
      return Enumerable.ToArray(b.Cast<object>());
    }
  `,data);
  assert.deepEqual(result,[2,1,3]);
  assert.deepEqual(result.map((_,i)=>boxedAt(result,i)),['uint','int','long']);
});

test('boxing a typed sequence preserves its actual source type across object materialization',async ()=>{
  assert.deepEqual(await report(`
    int[] Run() {
      var boxed = new long[] {1,2}.Cast<object>().ToArray();
      return new[] { boxed.OfType<int>().Count(),boxed.OfType<long>().Count(),
        new int[] {1}.OfType<long>().Count(),new long[] {1}.OfType<int>().Count() };
    }
  `),[0,2,0,0]);
});

test('boxed chars and strings remain different across chunks, nested sequences and groups',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      object[] values = new object[] { 'x', "x", 'x', "x", 'x' };
      var flat = values.Chunk(2).SelectMany(chunk => chunk);
      var group = flat.GroupBy(value => 0).Single();
      var tail = flat.SkipLast(1).TakeLast(2).ToArray();
      return new object[] { values.OfType<char>().Count(), values.OfType<string>().Count(),
        group.OfType<char>().Count(), group.OfType<string>().Count(),
        tail.OfType<char>().Count(), tail.OfType<string>().Count() };
    }
  `),[3,2,3,2,1,1]);
});

test('transparent let rows preserve independent boxed types through where and select',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      object[] values = { 7,7L,7U,7UL };
      var first = from x in values let y = x let z = y
                  where x is long && y is long && z is long select z;
      var all = (from x in values let y = x select y).ToArray();
      var chars = from x in new object[] { 'a',"a" }
                  let y = x where y is char select x;
      return new object[] { first.Count(), first.Single() is long, all is [int,long,uint,ulong],
        chars.Single() is char, chars.OfType<string>().Count() };
    }
  `),[1,true,true,true,0]);
});

test('multiple ranges, joins and continuations retain each boxed source type',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      object[] left = { 2L,2 }, right = { 2U,2UL };
      var cross = from x in left from y in right let z = y
                  where x is long && y is ulong select z;
      var matches = from x in left join y in right on 1 equals 1
                    where x is int && y is uint select y;
      var projected = from x in left let y = x select y into z
                      where z is long select z;
      var grouped = from x in left let y = x group y by 0;
      return new object[] { cross.Single() is ulong, matches.Single() is uint,
        projected.Single() is long, grouped.Single().OfType<int>().Count() };
    }
  `),[true,true,true,1]);
});

test('anonymous projections preserve declared and boxed fields through continuations and reordering',async ()=>{
  assert.deepEqual(await report(`
    int evaluations;
    object Visit(object value) { evaluations++; return value; }
    object Run() {
      object[] rows = { 7,7L,7U };
      var selected = from x in rows let item = new { Original=x, Copy=Visit(x) }
                     where item.Original is long || item.Copy is uint
                     orderby item.Copy is uint descending
                     select new { item.Copy } into y select y.Copy;
      var before = evaluations;
      var first = selected.ToArray();
      rows[1] = 7;
      return new object[] { before, first is [uint,long], selected.Single() is uint, evaluations };
    }
  `),[0,true,true,6]);
});

test('boxed group and join keys use the actual primitive type and keep the first representative',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      object[] rows = { 1L,1,1L,'a',"a" };
      var grouped = from x in rows let y = x group new { Value=y } by y into g
                    orderby g.Count() descending
                    select new { g.Key, Element=g.First().Value, Size=g.Count() };
      var joined = from x in rows join y in rows on x equals y
                   where y is long select new { x,y };
      var keys = rows.GroupBy(x => x,(key,g) => key).ToArray();
      return new object[] { grouped.Count(),grouped.First().Key is long,
        grouped.First().Element is long,grouped.First().Size,joined.Count(),
        joined.All(p => p.x is long && p.y is long),keys is [long,int,char,string] };
    }
  `),[4,true,true,2,4,true,true]);
});

test('tuple projections preserve boxed element types across copies, renamed fields and reassignment', async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      object[] rows = { 2L,2,'x',"x" };
      var projected = (from x in rows let pair = (Value:x, Id:1U)
                       where pair.Value is long || pair.Value is char
                       orderby pair.Value is char descending select pair).ToArray();
      var original = projected.Last();
      (object Renamed,uint Other) copy = original;
      bool before = copy.Renamed is long;
      copy.Item1 = 2;
      var first = projected.First();
      first.Value = "x";
      return new object[] { projected.Length,before,copy.Renamed is int,original.Value is long,
        original.Id is uint,projected.First().Value is char,first.Item1 is string };
    }
  `),[2,true,true,true,true,true,true]);
});

test('ToLookup indexers and Contains distinguish boxed keys by their original scalar type',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      object[] rows = { 2L,2,2U,2L,"x",'x',null };
      var lookup = rows.ToLookup(x=>x);
      object alias = 2L;
      return new object[] { lookup.Count,lookup[alias].Count(),lookup[2].Count(),lookup[2U].Count(),
        lookup[2UL].Any(),lookup.Contains(alias),lookup.Contains(2U),lookup.Contains(2UL),
        lookup.Contains(null),lookup[null].Count(),lookup["x"].Single() is string,
        lookup['x'].Single() is char,lookup.Select(g=>g.Key).ToArray() is [long,int,uint,string,char,null] };
    }
  `),[6,2,1,1,false,true,true,false,true,1,true,true,true]);
});

test('ToLookup carries key hints from projections and lets explicit comparers define equivalence',async ()=>{
  assert.deepEqual(await report(`
    class Same : IEqualityComparer<object> {
      public int GetHashCode(object value) => 0;
      public bool Equals(object a, object b) => true;
    }
    object Run() {
      object[] values = { 3L,3 };
      var pairs = from x in values select new { Key = x, Label = x is long ? "L" : "I" };
      var byType = pairs.ToLookup(p => p.Key, p => p.Label);
      var merged = values.ToLookup(x => x,new Same());
      var insensitive = new[] { "A","a" }.ToLookup(x => x,StringComparer.OrdinalIgnoreCase);
      return new object[] { byType[3L].Single(),byType[3].Single(),byType.Contains(3U),
        merged.Count,merged.Contains(3U),merged[3U].Count(),merged.First().Key is long,
        insensitive.Contains("a"),insensitive["A"].Count() };
    }
  `),['L','I',false,1,true,2,true,true,2]);
});

test('set operators distinguish mixed boxed numbers, string and char without changing result order',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      object[] a = { 1,1L,1U,1,1d,1f,1L,'x',"x",null };
      object[] b = { 1L,1UL,1f,"x",null,1L };
      var d = a.Distinct();
      var intersection = a.Intersect(b);
      var union = Enumerable.Union(a,b);
      var difference = a.Except(b);
      var result = new object[] {
        d.ToArray() is [int,long,uint,double,float,char,string,null],
        union.ToArray() is [int,long,uint,double,float,char,string,null,ulong],
        intersection.ToArray() is [long,float,string,null],
        difference.ToArray() is [int,uint,double,char],
        a.Where(x => true).ToHashSet().OfType<long>().Count()
      };
      b[0] = 1U;
      return new object[] { result,intersection.ToArray() is [long,uint,float,string,null] };
    }
  `),[[true,true,true,true,1],true]);
});

test('By selectors and explicit boxing preserve the selected key type across both set sources',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      object[] a = {1,1L,1,1U};
      object[] b = {1L,1UL};
      var projected = a.Select(x=>new { Key=x });
      var u = new[]{1}.Cast<object>().Union(new[]{1L}.Cast<object>());
      return new object[] {
        projected.DistinctBy(x=>x.Key).Count(),projected.ExceptBy(b,x=>x.Key).Count(),
        projected.IntersectBy(b,x=>x.Key).Single().Key is long,
        a.UnionBy(b,x=>x).ToArray() is [int,long,uint,ulong],
        u.ToArray() is [int,long],a.ToHashSet().Count,
        a.Except(b).Contains(1L), Enumerable.Contains(a.Intersect(b),1L),
        projected.Select(x => x.Key).ToArray().Distinct().Count()
      };
    }
  `),[3,2,true,true,true,3,false,true,3]);
});

test('custom object comparers receive boxed arguments and may merge otherwise different types',async ()=>{
  assert.deepEqual(await report(`
    class ByWidth : IEqualityComparer<object> {
      public int Longs;
      public int GetHashCode(object value) { if (value is long) Longs++; return 0; }
      public bool Equals(object a,object b) => (a is long) == (b is long);
    }
    object Run() {
      object[] a = {1,1L,2U,2L,3f};
      object[] b = {4L};
      var c = new ByWidth();
      var distinct = a.Distinct(c);
      int before = c.Longs;
      var d = distinct.ToArray();
      int after = c.Longs;
      return new object[] { before,after,d is [int,long],a.Union(b,c).Count(),
        a.Intersect(b,c).Single() is long,a.Except(b,c).Single() is int,
        a.Intersect(b,c).Contains(8L,c),a.Intersect(b,c).Contains(8,c) };
    }
  `),[0,2,true,2,true,true,true,false]);
});

test('set operators charge both inputs to the step limit and stream the first union input',async ()=>{
  const instance = await new CSharpInterpreter({maxSteps:180}).createAsync(`
    using System.Linq;
    using System.Collections.Generic;
    class Report {
      class Collide : IEqualityComparer<object> {
        public int GetHashCode(object item) => 0;
        public bool Equals(object x, object y) => false;
      }
      object First() => new object[]{ 1L }.Union(Enumerable.Range(1,100000000).Cast<object>()).First();
      int Collisions() => Enumerable.Range(1,12).Cast<object>().Distinct(new Collide()).Count();
      int Distinct() => Enumerable.Range(1,100000000).Cast<object>().Distinct().Count();
      int Union() => new object[]{ 1 }.Union(Enumerable.Range(1,100000000).Cast<object>()).Count();
      int Except() => new object[]{ 1L }.Except(Enumerable.Range(1,100000000).Cast<object>()).Count();
      int Intersect() => new object[]{ 1L }.Intersect(Enumerable.Range(1,100000000).Cast<object>()).Count();
    }
  `);
  try {
    assert.equal(instance.invoke('First'),1);
    for (const name of ['Distinct','Union','Except','Intersect','Collisions'])
      assert.throws(()=>instance.invoke(name),/Step limit/);
  } finally { instance.dispose(); }
});

test('group joins retain projected element defaults and enumerate the inner query only once per pass',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    int Visit(int value) { calls++; return value+1; }
    object Run() {
      var source = new[] {1,2,4};
      var inner = from v in source let d=Visit(v) select d;
      var q = from x in source let key=x
              join y in inner on key equals y into g
              from y in g.DefaultIfEmpty()
              orderby y select y;
      int before = calls;
      var first = q.ToArray();
      int after = calls;
      source[1] = 3;
      var second = q.ToArray();
      return new object[] { before,first,after,second,calls };
    }
  `),[0,[0,0,2],3,[0,0,4],6]);
});

test('flattening empty group continuations preserves element types with let and tuple keys',async ()=>{
  assert.deepEqual(await report(`
    string[] Run() {
      var rows = new int[0];
      var flat = from x in rows let v=x+1 group (long)v by x into g from k in g select k;
      var pairs = from x in rows group (long)x by (x,x) into g from k in g select k;
      var existing = from x in new[]{1,2} group (long)x by x into g where false from k in g select k;
      return new[]{flat.ToArray().GetType().Name,pairs.ToArray().GetType().Name,
        existing.ToArray().GetType().Name,flat.FirstOrDefault().GetType().Name};
    }
  `),['Int64[]','Int64[]','Int64[]','Int64']);
});

test('empty group joins infer numeric aggregates without executing the inner selector',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    long Visit(long x) { calls++; return x; }
    string[] Run() {
      var rows = new int[0];
      var inner = new[]{1L,2L}.Select(Visit);
      var totals = from x in rows let v=x+1 join y in inner on v equals (int)y into g select x+g.Sum();
      var means = from x in rows join y in inner on x equals (int)y into g select g.Average();
      var minima = from x in rows join y in inner on x equals (int)y into g select g.Min();
      var maxima = from x in rows join y in inner on x equals (int)y into g select g.Max();
      return new[]{totals.ToArray().GetType().Name,means.ToArray().GetType().Name,
        minima.ToArray().GetType().Name,maxima.ToArray().GetType().Name,calls.ToString()};
    }
  `),['Int64[]','Double[]','Int64[]','Int64[]','0']);
});

test('grouped projections and continuations retain declared defaults after filtering all values',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      var rows = new[] {1,2,4};
      var filtered = from x in rows let y=x*3 select y into z where z>90 select z;
      var groups = from n in rows let z=n+1 group z by 1 into g
                   select g.Where(n => n>99).DefaultIfEmpty().Single();
      var projected = new[]{new { V=1 }}.Select(n=>n.V);
      var outer = from x in rows join y in projected on x equals y into g
                  from y in g.DefaultIfEmpty() select y;
      var nullable = from x in rows join y in new int?[]{ 1,null,4 }
                     on x equals y into g from y in g.DefaultIfEmpty() select y ?? -1;
      return new object[] { filtered.DefaultIfEmpty().Single(),filtered.FirstOrDefault(),
        filtered.LastOrDefault(),filtered.SingleOrDefault(),filtered.ElementAtOrDefault(8),
        filtered.DefaultIfEmpty(9).Single(),groups.Single(),outer.ToArray(),nullable.ToArray() };
    }
  `),[0,0,0,0,0,9,0,[1,0,0],[1,-1,4]]);
});

test('numeric selectors use declared nullable parameters and skip lifted null results',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      int?[] rows = { null,2,null,6 };
      return new object[] { rows.Sum(n=>n+1),rows.Min(n=>n+1),rows.Max(n=>n+1),
        rows.Average(n=>n+1),Enumerable.Average(rows,n=>n+1),
        rows.Sum(n=>n.HasValue?n.Value:0),rows.Min(n=>n.GetValueOrDefault(8)),rows.Max(n=>n??9),
        rows.Sum(n=>n.HasValue?n.Value:(int?)null),new long?[]{null,null}.Average(n=>n*2L) is null,
        new object[]{2L,2}.Sum(x=>x is long?2L:0L) };
    }
  `),[10,3,7,5,5,8,2,9,8,true,2]);
});

test('empty nullable aggregates retain the nullable result type without invoking selectors',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    long? Read(int? n) { calls++; return n; }
    object Run() {
      int?[] rows = [];
      var sum = rows.Sum(n=>Read(n));
      var avg = Enumerable.Average(rows,n=>Read(n));
      return new object[] { sum.HasValue,sum.Value,avg.HasValue,calls,
        rows.Min(x=>x+1).HasValue,rows.Max(x=>x+1).HasValue,rows.Average().HasValue,
        Enumerable.Empty<float?>().Average().HasValue,
        Enumerable.Empty<int>().Sum(n=>n==0?(int?)null:n).HasValue,
        Enumerable.Empty<long?>().Sum(n=>n+1L).HasValue };
    }
  `),[true,0,false,0,false,false,false,false,true,true]);
});

test('Single precision Sum and Average accumulate in Double and round the final result',async ()=>{
  assert.deepEqual(await report(`
    object Run() {
      float?[] values = {1f,null,2f,4f};
      return new object[] { new float[]{0.1f,0.2f}.Sum(),values.Average().Value,
        values.Average().Value.GetType().Name,new[]{1}.Average(n=>(float)n).GetType().Name,
        new[]{1}.Sum(n=>(long)n+1L).GetType().Name,
        new float[]{16777216f,1f,-16777216f}.Sum() };
    }
  `),[Math.fround(0.3),Math.fround(7/3),'Single','Single','Int64',1]);
});

test('sum widens narrow projections and resolves method groups before enumerating',async ()=>{
  assert.deepEqual(await report(`
    int calls;
    long? Read(int n) { calls++; return n; }
    double? Read(long n) { calls++; return n + 0.5; }
    object Run() {
      var rows = new[]{1,2};
      var empty = Enumerable.Empty<int>().Sum(Read);
      var before = calls;
      return new object[] { empty.HasValue,empty.Value.GetType().Name,before,
        new long[]{1}.Sum(Read).Value,rows.Sum(n=>(uint?)n).Value.GetType().Name,
        rows.Sum(n=>(short)n).GetType().Name,rows.Min(n=>(byte)n).GetType().Name,
        rows.Sum(n=>(uint)uint.MaxValue),calls };
    }
  `),[true,'Int64',0,1.5,'Int64','Int32','Byte',8589934590,1]);
});
test('OfType distinguishes boxed enum cases from equally valued ints and other namespaces',async()=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    namespace A { enum State { Ok } }
    namespace B { enum State { Ok } }
    class Probe {
      public int[] Run() {
        var values = new object[]{A.State.Ok,B.State.Ok,0};
        return new int[]{values.OfType<A.State>().Count(),values.OfType<B.State>().Count(),
          values.OfType<int>().Count(),values.OfType<System.Enum>().Count()};
      }
    }`, 'Probe');
  try { assert.deepEqual(script.invoke('Run'),[1,1,1,2]); }
  finally { script.dispose(); }
});
