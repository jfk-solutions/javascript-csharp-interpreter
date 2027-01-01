import test from 'node:test';
import assert from 'node:assert/strict';
import { library, loadNamespaces } from '../src/clr/index.js';
import { CSharpInterpreter, createReference } from '../src/index.js';

const tick = () => {};

test('Dictionary key and value views reflect updates, keep comparer semantics and reject writes',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    using System.Collections.Generic;
    class Example {
      object Run() {
        var d = new Dictionary<string,int>(StringComparer.OrdinalIgnoreCase);
        var keys = d.Keys;
        var values = d.Values;
        var query = values.Where(n => n > 1);
        d.Add("A",1);
        d["a"] = 2;
        d.Add("B",3);
        var found = keys.Contains("a") && values.Contains(2) && !values.Contains(1);
        var sum = query.Sum();
        d.Remove("a");
        var copy = new int[2];
        values.CopyTo(copy,1);
        var key = keys.Single();
        ICollection<int> collection = values;
        int rejected = 0;
        try { collection.Add(4); } catch (NotSupportedException) { rejected++; }
        try { collection.Remove(3); } catch (NotSupportedException) { rejected++; }
        try { collection.Clear(); } catch (NotSupportedException) { rejected++; }
        d.Clear();
        return new object[]{object.ReferenceEquals(d.Keys,keys),object.ReferenceEquals(d.Values,values),
          found,sum,copy,key,collection.IsReadOnly,rejected,keys.Count,values.Count,query.Count()};
      }
    }`);
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Run'),[true,true,true,5,[0,3],"B",true,3,0,0,0]);
});

test('Dictionary views preserve boxed slots on enumeration and CopyTo and invalidate iterators on insert',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    using System.Linq;
    class Example {
      object Run() {
        var d = new Dictionary<object,object>();
        var keys = d.Keys;
        var values = d.Values;
        d.Add(1,2L);
        d.Add(1L,2U);
        var array = new object[2];
        values.CopyTo(array,0);
        var e = values.GetEnumerator();
        e.MoveNext();
        string first = e.Current.GetType().Name;
        d.Add(1U,3);
        bool invalidated = false;
        try { e.MoveNext(); } catch (InvalidOperationException) { invalidated = true; }
        return new object[]{first,invalidated,array[0].GetType().Name,array[1].GetType().Name,
          keys.OfType<long>().Count(),keys.Contains(1L),!keys.Contains(1UL),values.Contains(2U),!values.Contains(2)};
      }
    }`);
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Run'),['Int64',true,'Int64','UInt32',1,true,true,true,true]);
});

test('Dictionary pair imports, explicit enumerators and read-only copies retain boxed CLR values',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Probe {
      string Copy() {
        var source = new[]{KeyValuePair.Create<string,object>("X",1L),KeyValuePair.Create<string,object>("Y",1U)};
        var d = new Dictionary<string,object>(source,StringComparer.OrdinalIgnoreCase);
        var e = d.GetEnumerator();
        e.MoveNext();
        var copy = new Dictionary<string,object>(d.AsReadOnly(),StringComparer.OrdinalIgnoreCase);
        return d["x"].GetType().Name + "/" + e.Current.Value.GetType().Name + "/" + copy["y"].GetType().Name;
      }
      bool Comparer() {
        var d = new Dictionary<string,int>(StringComparer.OrdinalIgnoreCase) {{"A",1}};
        var b = new Dictionary<string,int>(d,d.Comparer);
        return b.ContainsKey("a") && b.Comparer.Equals("key","KEY") && !new Dictionary<string,int>(b).ContainsKey("a");
      }
      bool Duplicates() {
        var d = new Dictionary<string,int> {{"A",1},{"a",2}};
        try { var b = new Dictionary<string,int>(d,StringComparer.OrdinalIgnoreCase); }
        catch (ArgumentException) { return d.Count == 2; }
        return false;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Copy'),'Int64/Int64/UInt32');
  assert.equal(instance.invoke('Comparer'),true);
  assert.equal(instance.invoke('Duplicates'),true);
});

test('collection builders select the inherited generic iteration type before spreading values',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections;
    using System.Collections.Generic;
    using System.Runtime.CompilerServices;
    public class Base<T> : IEnumerable<T> {
      public T[] Items;
      public Base(T[] items) { Items = items; }
      public IEnumerator<T> GetEnumerator() { foreach(var item in Items) yield return item; }
      IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }
    [CollectionBuilder(typeof(Factory),nameof(Factory.Create))]
    public class Bag : Base<int> {
      public Bag(int[] items):base(items) {}
    }
    public static class Factory {
      public static Bag Create(ReadOnlySpan<int> values) => new Bag(values.ToArray());
      public static Bag Create(ReadOnlySpan<string> values) => throw new InvalidOperationException();
    }
    class Probe {
      public int Run() {
        Bag a = [1,2];
        Bag b = [0,..a,3];
        return b.Items.Length*100+b.Items[1]*10+b.Items[2];
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),412);
});

test('collection builder resolves inherited IEnumerable without invoking explicit enumerators',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections;
    using System.Collections.Generic;
    using System.Runtime.CompilerServices;
    public interface IItems<T> : IEnumerable<T> {}
    [CollectionBuilder(typeof(Factory),nameof(Factory.Create))]
    public class Bag : IItems<int> {
      public int Count;
      IEnumerator<int> IEnumerable<int>.GetEnumerator() => throw new Exception("enumerated");
      IEnumerator IEnumerable.GetEnumerator() => throw new Exception("enumerated");
    }
    public static class Factory {
      public static Bag Create(ReadOnlySpan<string> values) => throw new InvalidOperationException();
      public static Bag Create(ReadOnlySpan<int> values) => new Bag {Count = values.Length};
    }
    class Probe {
      public int Run() {
        Bag a = [1,2,3];
        return a.Count;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),3);
});

test('List range imports retain deferred box types and invalid operations throw CLR exceptions', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    using System.Linq;
    class Probe {
     public string Run(){
       var source = new object[]{ 1L, 1U, 1D };
       var query = source.Where(x=>true);
       var a = new List<object>(query);
       a.AddRange(query);
       a.InsertRange(1,query);
       return string.Join(",",a.ConvertAll(x=>x.GetType().Name));
     }
     public int Invalid(){
       var a = new List<int>() {1,2};
       int n=0;
       try { a.Insert(3,0); } catch(ArgumentOutOfRangeException){ n++; }
       try { a.RemoveAt(-1); } catch(ArgumentOutOfRangeException){ n++; }
       try { a.CopyTo(null); } catch(ArgumentNullException){ n++; }
       try { a.CopyTo(new int[1]); } catch(ArgumentException){ n++; }
       try { a.CopyTo(new int[3],-1); } catch(ArgumentOutOfRangeException){ n++; }
       return n;
     }
    }
  `, 'Probe');
  assert.equal(instance.invoke('Run'),'Int64,Int64,UInt32,Double,UInt32,Double,Int64,UInt32,Double');
  assert.equal(instance.invoke('Invalid'),5);
});

test('expression array access and params-index calls preserve distinct .NET node shapes',async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Probe {
      string Shape() {
        var a = Expression.Parameter(typeof(int[]),"a");
        var i = Expression.Constant(1);
        var binary = Expression.ArrayIndex(a,i);
        var call = Expression.ArrayIndex(a,new[]{i});
        var access = Expression.ArrayAccess(a,i);
        if (!(binary is BinaryExpression) || !(call is MethodCallExpression) ||
            !(access is IndexExpression) || access.Indexer != null) return "node";
        if (call.Object != a || access.Object != a || call.Arguments.Count != 1 ||
            access.Arguments[0] != i || call.Method.Name != "Get" ||
            call.Method.DeclaringType != typeof(int[]) || call.Method.ReturnType != typeof(int) ||
            call.Method.GetParameters()[0].ParameterType != typeof(int)) return "metadata";
        return binary.ToString() + "/" + call.ToString() + "/" + access.ToString();
      }
      int Access() {
        var a = Expression.Parameter(typeof(int[,]),"m");
        Expression[] indices = {Expression.Constant(1),Expression.Constant(0)};
        var access = Expression.ArrayAccess(a,indices);
        indices[0] = Expression.Constant(0);
        return Expression.Lambda<Func<int[,],int>>(access,a).Compile()(new int[,] {{1,2},{3,4}});
      }
      int Calls() {
        var a = Expression.Parameter(typeof(int[,]),"m");
        var row = Expression.Constant(1);
        var get = Expression.ArrayIndex(a,row,Expression.Constant(1));
        var matrix = Expression.Lambda<Func<int[,],int>>(get,a).Compile();
        var b = Expression.Parameter(typeof(int[]),"v");
        var read = Expression.ArrayIndex(b,new[]{row});
        var vector = Expression.Lambda<Func<int[],int>>(read,b).Compile();
        return matrix(new int[,] {{1,2},{3,4}}) + vector(new[]{5,6});
      }
      string Replace() {
        var a = Expression.Parameter(typeof(int[]),"v");
        var i = Expression.Constant(1);
        var get = Expression.ArrayIndex(a,new[]{i});
        var access = Expression.ArrayAccess(a,i);
        Expression[] replacements = { Expression.Constant(0) };
        return get.Update(a,replacements).ToString() + "/" + access.Update(a,replacements).ToString();
      }
      int Invalid() {
        var a = Expression.Parameter(typeof(int[,]),"m");
        var i = Expression.Constant(1);
        int n = 0;
        try { Expression.ArrayAccess(a,i); } catch (ArgumentException) { n++; }
        try { Expression.ArrayIndex(a,i); } catch (ArgumentException) { n++; }
        try { Expression.ArrayAccess(a,i,Expression.Constant(1L)); } catch (ArgumentException) { n++; }
        try { Expression.ArrayIndex(a,i,Expression.Constant(true)); } catch (ArgumentException) { n++; }
        try { Expression.ArrayLength(a); } catch (ArgumentException) { n++; }
        return n;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Shape'),'a[1]/a.Get(1)/a[1]');
  assert.equal(instance.invoke('Invalid'),5);
  assert.equal(instance.invoke('Access'),3);
  assert.equal(instance.invoke('Replace'),'v.Get(0)/v[0]');
  assert.equal(instance.invoke('Calls'),10);
});

test('expression array factories snapshot params and preserve binary, unary and array metadata',async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Probe {
      int[] Create() {
        var x = Expression.Parameter(typeof(int),"x");
        Expression[] items = { Expression.Constant(1), x };
        var body = Expression.NewArrayInit(typeof(int),items);
        items[0] = Expression.Constant(90);
        if (!(body is NewArrayExpression) || body.Expressions.Count != 2 || body.Type != typeof(int[]))
          return new int[0];
        return Expression.Lambda<Func<int,int[]>>(body,x).Compile()(5);
      }
      int Access() {
        var a = Expression.NewArrayBounds(typeof(int),Expression.Constant(4));
        var n = Expression.ArrayLength(a);
        var index = Expression.ArrayIndex(a,Expression.Constant(3));
        if (!(index is BinaryExpression) || index.Left != a || index.Type != typeof(int)) return -1;
        if (!(n is UnaryExpression) || n.Operand != a || n.Type != typeof(int)) return -2;
        return Expression.Lambda<Func<int>>(Expression.Add(index,n)).Compile()();
      }
    }`, 'Probe');
  assert.deepEqual(instance.invoke('Create'),[1,5]);
  assert.equal(instance.invoke('Access'),4);
});

test('expression array factories reject invalid types without evaluating expressions',async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Probe {
      int Invalid() {
        int n = 0;
        var a = Expression.Parameter(typeof(int[]),"a");
        var i = Expression.Constant(1);
        try { Expression.ArrayLength(i); } catch (ArgumentException) { n++; }
        try { Expression.ArrayIndex(a,Expression.Constant(1L)); } catch (ArgumentException) { n++; }
        try { Expression.NewArrayBounds(typeof(int)); } catch (ArgumentException) { n++; }
        try { Expression.NewArrayBounds(typeof(int),Expression.Constant(false)); } catch (ArgumentException) { n++; }
        try { Expression.NewArrayInit(typeof(long),i); } catch (InvalidOperationException) { n++; }
        try { Expression.NewArrayInit(typeof(object),i); } catch (InvalidOperationException) { n++; }
        return n;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Invalid'),6);
});

test('Index and Range keys use value equality before any positional indexing', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    using System.Linq;
    class Probe {
      public bool Run() {
        Dictionary<Index,int> d = new() { [^2] = 3, [2] = 5 };
        d[Index.FromEnd(2)]++;
        if (!d.ContainsKey(^2) || d.Count != 2 || d[^2] != 4 || d[new Index(2)] != 5) return false;
        if (!d.Remove(2) || d.ContainsKey(Index.FromStart(2))) return false;
        Dictionary<Range,int> ranges = new() { [1..^2] = 8, [1..2] = 4 };
        ranges[new Range(Index.FromStart(1),Index.FromEnd(2))]++;
        if (ranges.Count != 2 || ranges[1..^2] != 9 || ranges[1..2] != 4) return false;
        Dictionary<object,int> boxes = new() { [2] = 1, [Index.FromStart(2)] = 2, [^2] = 3 };
        if (boxes.Count != 3 || boxes[new Index(2)] != 2 || boxes[Index.FromEnd(2)] != 3) return false;
        HashSet<Index> keys = new() { ^2, ^2, 2, Index.FromStart(2) };
        var lookup = new Index[] { ^2, ^2 }.ToLookup(i => i);
        return keys.Count == 2 && keys.Contains(2) && lookup[^2].Count() == 2;
      }
    }`,'Probe');
  assert.equal(instance.invoke('Run'),true);
});

test('HashSet capacity, iterator invalidation and SortedSet views match .NET 11', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Probe {
     public static string Run() {
       var h = new HashSet<long>(4) { 1, 3 };
       string text = h.Capacity + "/" + h.EnsureCapacity(20);
       h.TrimExcess(3);
       h.TryGetValue(3,out var item);
       text += "/" + h.Capacity + "/" + item.GetType().Name;
       var e = h.GetEnumerator();
       e.MoveNext();
       h.Remove(e.Current);
       text += "/" + e.MoveNext();
       h.Add(2);
       try {e.MoveNext();} catch (InvalidOperationException) { text += "/invalid"; }
       return text;
     }
     public static string Ordered() {
       var s = new SortedSet<string>(StringComparer.OrdinalIgnoreCase) {"D","a","B","b","C"};
       var v = s.GetViewBetween("b","d");
       v.Remove("D");
       s.Add("ca");
       v.TryGetValue("b",out var stored);
       string text = s.Count + "/" + v.Count + "/" + v.Min + "/" + v.Max + "/" + stored;
       foreach (var item in v.Reverse()) text += item;
       try { v.Add("E"); } catch (ArgumentOutOfRangeException) { text += "/range"; }
       v.Clear();
       return text + "/" + s.Min + "/" + s.Count;
     }
     public static string MathSet() {
       var set = new SortedSet<int>{8,1,3,7,9,2,4,0,6,5};
       var sub = set.GetViewBetween(2,7);
       sub.SymmetricExceptWith(new[] {3,3,4});
       sub.IntersectWith(new[]{7,2,6});
       set.UnionWith(new[]{9,4});
       sub.Remove(2);
       string text = "";
       foreach (int i in set) text += i;
       int[] target = new int[4];
       sub.CopyTo(target,1,2);
       return text + "/" + sub.IsProperSubsetOf(set) + "/" + sub.SetEquals(new[]{7,4,6,6}) + "/" + target[1] + target[2];
     }
    }
  `, 'Probe');
  assert.equal(instance.invoke('Run'), '7/23/3/Int64/True/invalid');
  assert.equal(instance.invoke('Ordered'), '4/3/B/ca/BcaCB/range/a/1');
  assert.equal(instance.invoke('MathSet'), '0146789/True/True/46');
});

test('SortedSet respects script order, bounds, struct copies and step limits', async () => {
  let probes = 0;
  const Fake = {get Compare() { probes++; return () => 0; }};
  const source = `
    using System;
    using System.Linq;
    using System.Collections.Generic;
    struct Cell { public int N; }
    class Desc : IComparer<Cell> { public int Compare(Cell a, Cell b) => b.N - a.N; }
    class Probe {
      string Run() {
        var cell = new Cell { N=3 };
        var s = new SortedSet<Cell>(new Desc()) { cell, new Cell{N=8} };
        cell.N = 1;
        s.Add(cell);
        var first = s.Min;
        first.N = 5;
        s.RemoveWhere(x => x.N == 1);
        return s.Count + "/" + s.Min.N + "/" + s.Max.N + "/" + s.Comparer.Compare(s.Min,s.Max);
      }
      bool Invalid() {
        SortedSet<int> s = [2,3,1];
        var e = s.GetViewBetween(1,2).GetEnumerator();
        s.Add(4);
        try { e.MoveNext(); } catch (InvalidOperationException) { return true; }
        return false;
      }
      int[] Sort(int[] items) {
        var s = new SortedSet<int>(items);
        s.RemoveWhere(n => n % 3 == 0);
        return s.GetViewBetween(21,167).ToArray();
      }
      void Untrusted() { new SortedSet<int>(Fake); }
      bool Reuse() {
        var first = new HashSet<int>() { 4 };
        var second = new HashSet<int>(first.Comparer) { 4 };
        return second.SetEquals(first) && first.Comparer.Equals(4,4);
      }
    }`;
  const instance = await new CSharpInterpreter({globals:{Fake}}).createAsync(source, 'Probe');
  assert.equal(instance.invoke('Run'), '2/8/3/-5');
  assert.equal(instance.invoke('Invalid'), true);
  assert.equal(instance.invoke('Reuse'), true);
  const items = Array.from({length:400},(_,i)=>i*59%199);
  const expected = [...new Set(items)].filter(i=>i >= 21 && i <= 167 && i%3).sort((a,b)=>a-b);
  assert.deepEqual(instance.invoke('Sort',items),expected);
  assert.throws(() => instance.invoke('Untrusted'),/Unsupported sorted set comparer/);
  assert.equal(probes,0);
  const limited = await new CSharpInterpreter({maxSteps:300}).createAsync(source,'Probe');
  assert.throws(() => limited.invoke('Sort',items),/Step limit/);
});

test('PriorityQueue copies structs, preserves boxed ranges, bounds iteration and rejects host comparers', async () => {
  let probes = 0;
  const Fake = {get Compare() { probes++; return () => 0; }};
  const instance = await new CSharpInterpreter({globals:{Fake},maxSteps:300}).createAsync(`
    using System;
    using System.Collections.Generic;
    struct Sample { public int Value; }
    class Probe {
      int Copy() {
        var q = new PriorityQueue<Sample,int>();
        Sample s = new Sample { Value = 7 };
        q.Enqueue(s,0);
        s.Value++;
        var p = q.Peek();
        p.Value++;
        return q.Dequeue().Value;
      }
      string Range() {
        var q = new PriorityQueue<object,int>();
        q.EnqueueRange(new object[]{ 1L, 1U }, 4);
        q.Remove(1U,out var item,out var priority);
        return item.GetType().Name + "/" + q.Dequeue().GetType().Name;
      }
      void Budget(int[] items) { new PriorityQueue<int,int>().EnqueueRange(items,0); }
      void Untrusted() { new PriorityQueue<int,int>(Fake); }
      bool Mutate() {
        var q = new PriorityQueue<int,int>();
        q.Enqueue(1,1);
        try { foreach (var item in q.UnorderedItems) q.Clear(); }
        catch (InvalidOperationException) { return true; }
        return false;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Copy'), 7);
  assert.equal(instance.invoke('Range'), 'UInt32/Int64');
  assert.equal(instance.invoke('Mutate'), true);
  assert.throws(() => instance.invoke('Budget',Array(400).fill(1)), /Step limit/);
  assert.throws(() => instance.invoke('Untrusted'), /Unsupported priority comparer/);
  assert.equal(probes,0);
});

test('PriorityQueue heap operations, typed outputs and empty defaults', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Probe {
      string Run() {
        var q = new PriorityQueue<object,long>();
        q.Enqueue(1L, 3L);
        q.Enqueue(2U, -1L);
        q.TryPeek(out var x, out var p);
        string text = x.GetType().Name + "/" + p.GetType().Name + "/" + q.Peek().GetType().Name;
        q.TryDequeue(out var first, out var rank);
        text += "/" + first + "/" + rank + "/" + q.Dequeue().GetType().Name;
        if (!q.TryDequeue(out x, out p) && x == null && p == 0) text += "/empty";
        try { q.Dequeue(); } catch (InvalidOperationException) { text += "/caught"; }
        return text;
      }
      bool Order() {
        var q = new PriorityQueue<int,int>(3);
        for(int i = 0; i < 101; i++) q.Enqueue(i, (53*i)%101);
        int next = 0;
        while (q.TryDequeue(out var value, out var priority))
          if (priority != next++ || priority != (value*53)%101) return false;
        return next == 101;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Run'), 'UInt32/Int64/UInt32/2/-1/Int64/empty/caught');
  assert.equal(instance.invoke('Order'), true);
});

test('PriorityQueue tuple ranges, replacement, removal, custom ordering and views', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Desc : IComparer<int> { public int Compare(int a, int b) => b - a; }
    class Probe {
      string Run() {
        var q = new PriorityQueue<string,int>(new[]{ ("a", 1), ("b", 2) }, new Desc());
        var items = q.UnorderedItems;
        q.EnqueueRange(new[]{ ("c", 3), ("d", 4) });
        q.EnqueueRange(new[]{"e"},5);
        string text = items.Count + "/" + q.EnqueueDequeue("f",6) + q.EnqueueDequeue("x",0);
        text += q.DequeueEnqueue("y",-1);
        q.Remove("B",out var found,out var rank,StringComparer.OrdinalIgnoreCase);
        text += found + rank;
        int sum = 0;
        foreach (var pair in items) sum += pair.Priority;
        while (q.Count > 0) text += q.Dequeue();
        return text + "/" + sum;
      }
      int Capacity() {
        var q = new PriorityQueue<int,int>();
        q.EnsureCapacity(20);
        q.Enqueue(1,1);
        q.TrimExcess();
        q.Clear();
        return q.Capacity;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Run'), '5/fedb2caxy/3');
  assert.equal(instance.invoke('Capacity'), 1);
});

test('boxed DayOfWeek keys from constants and calendars stay distinct from int', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Probe {
      public string Run() {
        var days = new Dictionary<object,string>();
        days.Add(0, "zero");
        days.Add(DayOfWeek.Sunday, "sun");
        return days[0] + days[new DateTime(2023,1,1).DayOfWeek] +
          days[new DateOnly(2023,1,1).DayOfWeek];
      }
    }`, 'Probe');
  try { assert.equal(instance.invoke('Run'), 'zerosunsun'); }
  finally { instance.dispose(); }
});
const imports = ['System.Collections.Generic', 'System.Linq', 'System.Text'];
const modules = await loadNamespaces({usings: imports.map(name => ({ name }))}, '');
const runtime = library({ tick, isType: (value, type) => typeof value === type }, modules);
const get = (value, key) => runtime.member(value, key).get();
const call = (value, key, ...args) => runtime.member(value, key, {call: true}).get()(...args);

test('List<object> uses per-slot CLR types for equal scalar values and search overloads', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Probe {
      int[] Search() {
        var items = new List<object> { 1L, 1, (byte)1, 1d };
        object number = 1L;
        items.Add(number);
        if (!items.Contains(number) || items.Contains(1f)) return null;
        return new[] { items.IndexOf(1L), items.IndexOf(1), items.IndexOf((byte)1),
          items.IndexOf(1d), items.LastIndexOf(number), items.IndexOf((short)1) };
      }
      string Read() {
        List<object> items = [1L, 1, 1d];
        var view = items.AsReadOnly();
        items[1] = (byte)1;
        items.Insert(1,1f);
        var it = items.GetEnumerator();
        it.MoveNext();
        string result = it.Current.GetType().Name + "/" + view[2].GetType().Name + "/";
        foreach (var item in view) result += item.GetType().Name;
        items.Clear();
        items.Add(1);
        return result + "/" + view[0].GetType().Name;
      }
    }`, 'Probe');
  assert.deepEqual(instance.invoke('Search'),[0,1,2,3,4,-1]);
  assert.equal(instance.invoke('Read'),'Int64/Byte/Int64SingleByteDouble/Int32');
});

test('List<object> keeps metadata with values across range edits and array transfers', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Probe {
      string Run() {
        var a = new List<object>(new object[] { 1L, 1, 1d });
        a.InsertRange(1,a);
        a.RemoveAt(0);
        a.RemoveRange(2,1);
        if (!a.Remove(1L) || a.Contains(1L)) return "remove";
        a.AddRange(new object[] { (byte)1, 1f });
        a.Reverse();
        var copy = a.GetRange(0,4);
        var values = new object[4];
        copy.CopyTo(values);
        string text = "";
        foreach (var item in values) text += item.GetType().Name;
        return text + "/" + copy.ToArray()[2].GetType().Name;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Run'),'SingleByteDoubleInt32/Double');
});

test('List<object> predicate callbacks, converters and sorting see each boxed type', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Probe {
      string Run() {
        var a = new List<object> { 2L, 3d, (byte)1, 4L };
        var first = a.Find(x => x is double);
        var last = a.FindLast(x => x is long);
        var longs = a.FindAll(x => x is long);
        var copy = a.ConvertAll<object>(x => x);
        if (longs.Count != 2 || !longs.TrueForAll(x => x is long) || longs[0] is not long) return "filter";
        copy.RemoveAll(x => x is double);
        copy.Sort((x,y) => x.GetType().Name.CompareTo(y.GetType().Name));
        string result = "";
        copy.ForEach(x => result += x.GetType().Name);
        return first.GetType().Name + "/" + last.GetType().Name + "/" + result;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Run'),'Double/Int64/ByteInt64Int64');
});

test('LinkedList nodes preserve identity through removal and insertion at either end', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    using System.Collections.Generic;
    class Example {
      int[] Run() {
        var items = new LinkedList<int>(new[] {2, 4});
        var three = items.AddAfter(items.First, 3);
        var one = new LinkedListNode<int>(1);
        items.AddBefore(three.Previous, one);
        var five = items.AddLast(5);
        items.Remove(one);
        if (one.List != null || one.Next != null || one.Previous != null) return null;
        items.AddFirst(one);
        if (one != items.First || five != items.Last || three.List != items) return null;
        if (items.First() != 1 || items.Last() != 5 || items.Count() != 5) return null;
        three.Value = 7;
        items.RemoveFirst();
        items.RemoveLast();
        var output = new int[items.Count + 2];
        items.CopyTo(output, 1);
        return output;
      }
    }`);
  assert.deepEqual(instance.invoke('Run'), [0, 2, 7, 4, 0]);
});

test('LinkedList preserves the element type for LINQ defaults on an empty list', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Linq;
    class Example {
      object Run() {
        var items = new LinkedList<int>();
        return items.FirstOrDefault();
      }
    }`);
  assert.equal(instance.invoke('Run'), 0);
});

test('LinkedList finds repeated values and invalidates enumerators on structural changes', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Example {
      int Run() {
        var items = new LinkedList<string>(new[] {"x", "y", "x"});
        var other = new LinkedList<string>();
        var head = items.Find("x");
        var tail = items.FindLast("x");
        if (head == tail || !items.Contains("y") || items.Find("z") != null) return -1;
        int failures = 0;
        try { other.AddFirst(head); } catch (InvalidOperationException) { failures++; }
        try { other.Remove(tail); } catch (InvalidOperationException) { failures++; }
        try { other.RemoveFirst(); } catch (InvalidOperationException) { failures++; }
        try { items.AddAfter(null, "bad"); } catch (ArgumentNullException) { failures++; }
        var it = items.GetEnumerator();
        it.MoveNext();
        if (!items.Remove("x") || items.Remove("bad")) return -2;
        try { it.MoveNext(); } catch (InvalidOperationException) { failures++; }
        if (items.First.Previous != null || head.List != null) return -3;
        items.Clear();
        if (tail.List != null || tail.Previous != null || items.Last != null) return -4;
        other.AddLast(tail);
        return failures * 10 + other.Count;
      }
    }`);
  assert.equal(instance.invoke('Run'), 51);
});

test('LinkedList traversal observes step limits and copies structs without exposing host handles', async () => {
  const code = `
    using System.Collections.Generic;
    struct Point { public int X; public void Move() { X++; } }
    class Example {
      int Read() {
        var point = new Point { X = 3 };
        var cells = new LinkedList<Point>();
        var node = cells.AddLast(point);
        point.X++;
        node.Value.Move();
        return cells.Find(new Point { X = 3 }).Value.X;
      }
      bool Search(int[] values) => new LinkedList<int>(values).Contains(-1);
      void Inject() {
        var cells = new LinkedList<int>();
        cells.AddAfter(Fake, 4);
      }
    }`;
  const Fake = {get List() { assert.fail('Unexpected host node access'); }};
  const instance = await new CSharpInterpreter({globals: {Fake}, maxSteps:200}).createAsync(code, 'Example');
  assert.equal(instance.invoke('Read'), 3);
  assert.throws(() => instance.invoke('Search', Array(150).fill(1)), /Step limit/);
  assert.throws(() => instance.invoke('Inject'), /does not belong/);
});

test('List capacity grows independently of count and survives removals until trimmed', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Example {
      int[] Run() {
        var a = new List<int>(2) { 1, 2 };
        int initial = a.Capacity;
        a.Insert(1, 5);
        int grown = a.Capacity;
        int reserved = a.EnsureCapacity(13);
        a.RemoveRange(1, 2);
        int afterRemove = a.Capacity;
        a.TrimExcess();
        int trimmed = a.Capacity;
        a.Capacity = 2;
        a.AddRange(new[] { 2, 3, 4, 5, 6 });
        var matches = a.FindAll(x => x % 2 == 0);
        return new[] { initial, grown, reserved, afterRemove, trimmed, a.Count, a.Capacity,
          a.GetRange(0, 3).Capacity, matches.Capacity, matches.Find(x => x < 0) };
      }
    }`);
  assert.deepEqual(instance.invoke('Run'), [2, 4, 13, 13, 1, 6, 6, 3, 4, 0]);
});

test('List logical capacity validates inputs without reserving host memory', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Example {
      int Run() {
        var a = new List<int>();
        int failures = 0;
        try { new List<int>(-1); } catch (ArgumentOutOfRangeException) { failures++; }
        try { a.EnsureCapacity(-1); } catch (ArgumentOutOfRangeException) { failures++; }
        try { a.FindAll(null); } catch (ArgumentNullException) { failures++; }
        try { a.ForEach(null); } catch (ArgumentNullException) { failures++; }
        a.EnsureCapacity(100000000);
        a.Add(2);
        try { a.Capacity = 0; } catch (ArgumentOutOfRangeException) { failures++; }
        if (a.Capacity != 100000000) return -1;
        a.Clear();
        a.TrimExcess();
        return failures * 10 + a.Capacity;
      }
    }`);
  assert.equal(instance.invoke('Run'), 50);
});

test('List enumerators detect mutations and allow independent capacity changes', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Example {
      int Run() {
        var items = new List<int> { 2, 3 };
        var it = items.GetEnumerator();
        items.EnsureCapacity(12);
        int total = 0;
        while (it.MoveNext()) total += it.Current;
        it.Dispose();
        var another = items.AsReadOnly().GetEnumerator();
        items[0] = 4;
        try { another.MoveNext(); } catch (InvalidOperationException) { total += 10; }
        try { items.ForEach(i => items.Remove(i)); } catch (InvalidOperationException) { total += 20; }
        return total;
      }
    }`);
  assert.equal(instance.invoke('Run'), 35);
});

test('List range insertion snapshots its own source and copies sliced storage', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Example {
      int[] Run() {
        var items = new List<int> { 1, 2, 3 };
        items.InsertRange(1, items);
        var subset = items.GetRange(1, 4);
        items.RemoveRange(1, 4);
        subset.Reverse(1, 3);
        items.InsertRange(1, subset.Slice(1, 2));
        var output = new int[6];
        items.CopyTo(0, output, 1, 4);
        return output;
      }
    }`);
  assert.deepEqual(instance.invoke('Run'), [0, 1, 2, 3, 3, 0]);
});

test('List ConvertAll preserves computed and nullable types even when the source is empty', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Example {
      string Pick(int n) => "int";
      string Pick(long n) => "long";
      string Pick(long? n) => "nullable";
      string Pick(List<long> n) => "longs";
      string Pick(List<long?> n) => "nullables";
      string Run() {
        int calls = 0;
        Converter<long,long?> nullable = x => { calls++; return x; };
        var empty = new List<long>();
        var longer = empty.ConvertAll(x => x + 1L);
        var optional = empty.ConvertAll(nullable);
        var none = optional.FindAll(x => true);
        if (calls != 0 || longer.Find(x => true) != 0L || none.FindLast(x => true) != null) return "default";
        var source = new List<long> { 2L };
        var numbers = source.ConvertAll(x => x + 1L);
        if (numbers[0] != 3L) return "wrong value";
        return Pick(longer) + "/" + Pick(numbers[0]) + "/" + Pick(longer.Find(x => false))
          + "/" + Pick(none) + "/" + Pick(none.FindLast(x => false));
      }
    }`);
  assert.equal(instance.invoke('Run'), 'longs/long/long/nullables/nullable');
});

test('List callbacks select overloads by declared object type and retain per-element boxes', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Example {
      string Pick(object x) => "object";
      string Pick(long x) => "long";
      string Run() {
        var items = new List<object> { 2L, 2U };
        var kept = items.FindAll(x => Pick(x) == "object");
        if (kept.Count != 2 || kept.Find(x => x is uint) is not uint) return "filter";
        var selected = items.Find(x => Pick(x) == "object" && x is long);
        var converted = items.ConvertAll(x => Pick(x));
        var changed = items.ConvertAll<object>(x => x is long ? (object)'a' : (object)"a");
        return Pick(selected) + "/" + selected.GetType().Name + "/" + converted[0] + "/"
          + changed[0].GetType().Name + "/" + changed[1].GetType().Name;
      }
    }`);
  assert.equal(instance.invoke('Run'), 'object/Int64/object/Char/String');
});

test('List search overloads respect starting indices and count in both directions', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Example {
      int[] Run() {
        List<int> v = [1, 2, 3, 2, 4, 2];
        return new[] { v.IndexOf(2, 2, 2), v.LastIndexOf(2, 4), v.LastIndexOf(2, 4, 1),
          v.FindIndex(2, x => x == 2), v.FindIndex(3, 0, x => true),
          v.FindLastIndex(x => x == 2), v.FindLastIndex(2, 2, x => x == 2),
          v.FindLast(x => x > 2), v.FindLast(x => x > 10),
          new List<int>().FindLastIndex(x => true) };
      }
    }`);
  assert.deepEqual(instance.invoke('Run'), [3, 3, -1, 3, -1, 5, 1, 4, 0, -1]);
});

test('BinarySearch returns a matching index or complemented insertion point', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Descending : IComparer<int> {
      public int Compare(int a, int b) => b - a;
    }
    class Example {
      int[] Run() {
        var descending = new Descending();
        var v = new List<int> { 0, 2, 8, 4, 9 };
        var words = new List<string> { "aa", "BB", "cc" };
        v.Sort(1, 3, descending);
        return new[] { v.BinarySearch(1, 3, 4, descending), v.BinarySearch(1, 3, 6, descending),
          new List<int>().BinarySearch(1), words.BinarySearch("bb", StringComparer.OrdinalIgnoreCase) };
      }
    }`, 'Example');
  assert.deepEqual(instance.invoke('Run'), [2, ~2, -1, 1]);
});

test('List operations enforce budgets, do not inspect unknown comparers and reject invalid ranges', async () => {
  const source = `
    using System;
    using System.Collections.Generic;
    class Example {
      int Search(int[] values) {
        var list = new List<int>(values);
        return list.FindLastIndex(item => false);
      }
      int Invalid() {
        var list = new List<int> { 2, 3 };
        int failures = 0;
        try { list.RemoveRange(1,2); } catch (ArgumentException) { failures++; }
        try { list.FindLastIndex(0,2,n=>true); } catch (ArgumentOutOfRangeException) { failures++; }
        try { list.InsertRange(0,null); } catch (ArgumentNullException) { failures++; }
        try { list.GetRange(-1,1); } catch (ArgumentOutOfRangeException) { failures++; }
        return failures * 10 + list.Count;
      }
    }`;
  const instance = await new CSharpInterpreter().createAsync(source);
  assert.equal(instance.invoke('Invalid'), 42);
  const limited = await new CSharpInterpreter({maxSteps:150}).createAsync(source);
  assert.throws(() => limited.invoke('Search', Array(90).fill(1)), /Step limit/);
  const unknown = {get Compare() { assert.fail('Unexpected host comparer access'); }};
  assert.throws(() => call(runtime.classes.List([2]), 'BinarySearch', 2, unknown), /Unsupported list comparer/);
});

test('ToHashSet projects and snapshots distinct values, including qualified calls', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    class Report {
      string Run() {
        string[] labels = { "A", "a", "Z" };
        var known = labels.Select(label => label).ToHashSet(StringComparer.OrdinalIgnoreCase);
        labels[0] = "changed";
        var added = Enumerable.ToHashSet<string>(new[] { "A", "B", "B" });
        var diff = added.Except(known).ToList();
        return known.Count + ":" + known.Contains("z") + ":" + diff.Single();
      }
      int Empty() => Enumerable.Empty<int>().ToHashSet().FirstOrDefault();
    }`);
  assert.equal(instance.invoke('Run'), '2:True:B');
  assert.equal(instance.invoke('Empty'), 0);
});

test('materialized sets and dictionaries keep script equality after deletion and collisions', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Linq;
    class SameParity : IEqualityComparer<int> {
      public bool Equals(int x, int y) => x % 2 == y % 2;
      public int GetHashCode(int x) => 0;
    }
    class Report {
      int[] Run() {
        var comparer = new SameParity();
        var set = new[] { 1, 3, 4, 6 }.ToHashSet(comparer);
        set.Remove(9);
        set.Add(7);
        var dict = new Dictionary<int, int>(comparer);
        dict[1] = 8;
        dict[3] = 9;
        var result = new[] { set.Count, set.Single(n => n % 2 == 1), dict.Count, dict[5] };
        dict.Clear();
        dict[11] = 2;
        return result.Concat(dict.Keys).ToArray();
      }
    }`, 'Report');
  assert.deepEqual(instance.invoke('Run'), [2, 7, 1, 9, 11]);
});

test('Stack.ElementAt and SortedList.Values.CopyTo respect collection order', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Linq;
    class Report {
      readonly Stack<int> history = new();
      int[] Run() {
        var rows = new SortedList<uint, int>();
        rows.Add(3, 6);
        rows.Add(1, 2);
        rows.Add(2, 4);
        var buffer = new int[rows.Count];
        rows.Values.CopyTo(buffer, 0);
        foreach (var item in buffer) history.Push(item);
        int top = history.ElementAt(0);
        history.Pop();
        return new[] { top, history.ElementAt(0), history.ElementAt(1) };
      }
    }`);
  assert.deepEqual(instance.invoke('Run'), [6, 4, 2]);
});

test('list insertion, indexing, callbacks and materialization copy struct storage', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Linq;
    struct Point { public int X; public void Move() { X++; } }
    class Run {
      int[] Compare() {
        var point = new Point { X = 1 };
        var values = new List<Point>();
        values.Add(point);
        point.X = 2;
        values.Insert(0, point);
        point.X = 3;
        values.AddRange(new Point[] { point });
        values[0] = point;
        point.X = 4;
        values[0].Move();
        values.ForEach(p => p.Move());
        var copy = values.ToArray();
        copy[1].Move();
        var projected = values.Where(p => p.X > 0).ToList();
        projected[0].Move();
        return new int[] { point.X, values[0].X, values[1].X, values[2].X,
          copy[1].X, values.IndexOf(new Point { X = 1 }) };
      }
    }`, 'Run');
  assert.deepEqual(instance.invoke('Compare'), [4, 3, 1, 3, 2, 1]);
});

test('generic and concurrent queues and stacks isolate structs on insertion and peek', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Collections.Concurrent;
    struct Count { public int N; public void Bump() { N++; } }
    class Run {
      int[] Compare() {
        var item = new Count { N = 5 };
        var queue = new Queue<Count>();
        var stack = new Stack<Count>();
        var jobs = new ConcurrentQueue<Count>();
        queue.Enqueue(item);
        stack.Push(item);
        jobs.Enqueue(item);
        item.N = 7;
        queue.Enqueue(item);
        stack.Push(item);
        item.N = 10;
        queue.Peek().Bump();
        stack.Peek().Bump();
        jobs.TryDequeue(out var first);
        return new int[] { queue.Dequeue().N, queue.Dequeue().N, stack.Pop().N, stack.Pop().N, first.N };
      }
    }`, 'Run');
  assert.deepEqual(instance.invoke('Compare'), [5, 7, 7, 5, 5]);
});

test('struct keys compare by stored fields and dictionary values are copied', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    struct Point { public int X; public void Move() { X++; } }
    struct Cell { public Point Position; }
    class Run {
      int[] Compare() {
        var point = new Point { X = 1 };
        var key = new Cell { Position = point };
        var set = new HashSet<Cell>();
        var table = new Dictionary<Cell, Point>();
        set.Add(key);
        table.Add(key, point);
        key.Position = new Point { X = 4 };
        point.X = 7;
        var first = new Cell { Position = new Point { X = 1 } };
        table[first].Move();
        table.TryGetValue(first, out var output);
        output.X++;
        table[key] = point;
        point.X++;
        return new int[] { table[first].X, output.X, table[key].X, table.Count,
          set.Contains(first) ? 1 : 0, set.Contains(key) ? 1 : 0, set.Remove(first) ? 1 : 0 };
      }
    }`, 'Run');
  assert.deepEqual(instance.invoke('Compare'), [1, 2, 7, 2, 1, 0, 1]);
});

test('collections retain identity of script classes and opaque host values', async () => {
  const host = { Name: 'host' };
  const instance = await new CSharpInterpreter({globals: { Host: host }}).createAsync(`
    using System.Collections.Generic;
    class Box { public int N; }
    class Run {
      object Identity() {
        var values = new List<Box>();
        var box = new Box();
        values.Add(box);
        values[0].N = 9;
        var map = new Dictionary<Box, object>();
        map[box] = Host;
        var queue = new Queue<object>();
        queue.Enqueue(map[values[0]]);
        return box.N == 9 ? queue.Peek() : null;
      }
    }`, 'Run');
  assert.equal(instance.invoke('Identity'), host);
});

test('immutable updates preserve prior snapshots, comparer and generic metadata after Clear', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    using System.Collections.Immutable;
    class Example {
      string Pick(long x) => "long";
      string Pick(int x) => "int";
      string Run() {
        var source = ImmutableDictionary.CreateRange<string,long>(
          StringComparer.OrdinalIgnoreCase, new KeyValuePair<string,long>[0]);
        var first = source.Add("Key", 1L);
        var second = first.SetItem("KEY", 2L).SetItem("other", 3L);
        var third = second.Remove("kEy");
        var empty = third.Clear();
        if (source.Count != 0 || first.Count != 1 || second.Count != 2 || third.Count != 1 || empty.Count != 0)
          return "mutated";
        if (!object.ReferenceEquals(first.Add("KEY",1L),first) ||
            !object.ReferenceEquals(first.SetItem("key",1L),first) ||
            !object.ReferenceEquals(first.Remove("unknown"),first) ||
            !object.ReferenceEquals(empty.Clear(),empty)) return "identity";
        var again = empty.Add("FINAL",4L);
        if (again["final"] != 4L || third.ContainsKey("KEy")) return "comparer";
        if (!third.TryGetValue("OTHER", out long number)) return "lookup";
        try { first.Add("key", 8L); return "duplicate"; } catch (ArgumentException) {}
        try { first.Remove(null); return "null"; } catch (ArgumentNullException) {}
        return $"{first["key"]} {second["key"]} {number} {Pick(empty.GetValueOrDefault("none"))} {Pick(again["final"])}";
      }
    }`);
  assert.equal(instance.invoke('Run'), '1 2 3 long long');
});

test('immutable updates retain host key identity and boxed values without sharing mutable storage', async () => {
  const instance = await new CSharpInterpreter({globals:{key:{},other:{}}}).createAsync(`
    using System.Collections.Generic;
    using System.Collections.Immutable;
    class Example {
      bool Run() {
        var empty = ImmutableDictionary.CreateRange<object,object>(new KeyValuePair<object,object>[0]);
        var first = empty.Add(key,2L);
        var second = first.Add(other,2U);
        var updated = second.SetItem(key,2U);
        return first[key] is long && !first.ContainsKey(other) && second[key] is long &&
          updated[key] is uint && updated.Remove(key)[other] is uint;
      }
    }`);
  assert.equal(instance.invoke('Run'), true);
});

test('immutable updates copy struct fields, preserve custom equality and charge the step budget', async () => {
  const source = `
    using System.Collections.Generic;
    using System.Collections.Immutable;
    struct Cell { public int N; }
    class Units : IEqualityComparer<int> {
      public bool Equals(int x, int y) => x % 10 == y % 10;
      public int GetHashCode(int x) => x % 10;
    }
    class Example {
      int Run() {
        var cell = new Cell { N = 1 };
        var original = ImmutableDictionary.CreateRange<int,Cell>(new Units(), new KeyValuePair<int,Cell>[0]).Add(1,cell);
        cell.N = 2;
        var replaced = original.SetItem(11,cell);
        var copy = replaced[21];
        copy.N = 4;
        return original[11].N * 10 + replaced[1].N;
      }
      int Grow() {
        var d = ImmutableDictionary.CreateRange<int,int>(new KeyValuePair<int,int>[0]);
        for (int i = 0; i < 80; i++) d = d.Add(i,i);
        return d.Count;
      }
    }`;
  const instance = await new CSharpInterpreter().createAsync(source, 'Example');
  assert.equal(instance.invoke('Run'), 12);
  assert.equal(instance.invoke('Grow'), 80);
  const limited = await new CSharpInterpreter({maxSteps:3000}).createAsync(source, 'Example');
  assert.throws(() => limited.invoke('Grow'), /Step limit/);
});

test('immutable indexers treat host objects and reserved names as data keys only', async () => {
  const k = {toString() { assert.fail('Unexpected key conversion'); }};
  const instance = await new CSharpInterpreter({globals:{k, other:{}}}).createAsync(`
    using System.Collections.Generic;
    using System.Collections.Immutable;
    class Example {
      string Read() {
        var map = ImmutableDictionary.CreateRange([KeyValuePair.Create(k,"v")]);
        if (map.ContainsKey(other)) return "wrong identity";
        return map.GetValueOrDefault(k) + map[k];
      }
      string Reserved() {
        var map = ImmutableDictionary.CreateRange([KeyValuePair.Create("constructor","ok")]);
        return map["constructor"];
      }
      void Write() {
        var map = ImmutableDictionary.CreateRange([KeyValuePair.Create(k,"v")]);
        map[k] = "changed";
      }
      object Unsafe() => other[k];
    }`);
  assert.equal(instance.invoke('Read'), 'vv');
  assert.equal(instance.invoke('Reserved'), 'ok');
  assert.throws(() => instance.invoke('Write'), /read.only|assign|writ/i);
  assert.throws(() => instance.invoke('Unsafe'), /Unavailable member/);
});

test('HashSet<object> separates equal-valued boxed elements in methods, copies and enumeration', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Example {
      string Run() {
        object two = 2L;
        var s = new HashSet<object> { 2, two, 2U, 2UL, 2d, 'x', "x", null };
        if (s.Count != 8 || s.Add(2L) || s.Contains((byte)2)) return "count";
        if (!s.TryGetValue(2UL, out object match) || match is not ulong) return "lookup";
        if (!s.Remove(two) || s.Contains(2L) || !s.Contains(2)) return "remove";
        if (!s.Remove(null) || !s.Add(two)) return "reinsert";
        var snapshot = new object[s.Count];
        s.CopyTo(snapshot);
        var copy = new HashSet<object>(snapshot);
        s.Clear();
        if (s.Count != 0 || !copy.Contains(two) || copy.Count != 7) return "copy";
        string names = "";
        foreach (object n in copy) names += n.GetType().Name;
        string explicitNames = "";
        var e = copy.GetEnumerator();
        while (e.MoveNext()) explicitNames += e.Current.GetType().Name;
        if (explicitNames != names) return "iterator";
        return names;
      }
    }`);
  assert.equal(instance.invoke('Run'), 'Int32UInt32UInt64DoubleCharStringInt64');
});

test('boxed set types pass through lazy query iteration and materialization', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Linq;
    class Example {
      string Run() {
        var source = new HashSet<object> { 2, 2L, 2U, 2d };
        var selected = source.Select(value => value);
        string names = "";
        foreach (var item in selected) names += item.GetType().Name;
        var result = selected.ToHashSet();
        if (result.Count != 4 || !result.Remove(2L) || !result.Contains(2U)) return "materialization";
        return names;
      }
    }`);
  assert.equal(instance.invoke('Run'), 'Int32Int64UInt32Double');
});

test('boxed set operations preserve primitive types in array and set sources', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Example {
      bool Run() {
        var a = new HashSet<object>(new object[] { 1, 1L, 1U });
        var b = new HashSet<object>(a);
        b.ExceptWith(new object[] { 1L });
        if (!a.IsProperSupersetOf(b) || b.Overlaps(new object[] {1L})) return false;
        b.UnionWith(new object[] { 1L, 1d });
        b.SymmetricExceptWith(new object[] { 1d, 1d, 1UL });
        if (!b.SetEquals(new object[] {1,1L,1U,1UL})) return false;
        b.IntersectWith(a);
        return b.RemoveWhere(x => x is long) == 1 && b.SetEquals(new object[] {1U,1});
      }
    }`);
  assert.equal(instance.invoke('Run'), true);
});

test('boxed set equality honors custom comparers and iteration is bounded', async () => {
  const source = `
    using System;
    using System.Collections.Generic;
    class Same : IEqualityComparer<object> {
      public int GetHashCode(object key) => 0;
      public bool Equals(object left, object right) => true;
    }
    class Example {
      bool Custom() {
        var set = new HashSet<object>(new Same()) { 1L };
        if (set.Add(2) || !set.Contains("x")) return false;
        return set.TryGetValue(2U,out var actual) && actual is long && set.Remove(3);
      }
      bool Changed() {
        var set = new HashSet<object> { 1 };
        var e = set.GetEnumerator();
        set.Add(1L);
        try { e.MoveNext(); } catch (InvalidOperationException) { return true; }
        return false;
      }
      int Scan(object[] values) => new HashSet<object>(values).Count;
    }`;
  const instance = await new CSharpInterpreter({maxSteps:200}).createAsync(source, 'Example');
  assert.equal(instance.invoke('Custom'), true);
  assert.equal(instance.invoke('Changed'), true);
  assert.throws(() => instance.invoke('Scan',Array(400).fill(1)), /Step limit/);
});

test('CollectionExtensions static operations preserve comparers, defaults, and inferred out types', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Example {
      string Pick(long x) => "long";
      string Pick(int x) => "int";
      string Run() {
        IDictionary<string,long> d = new Dictionary<string,long>(StringComparer.OrdinalIgnoreCase);
        if (!CollectionExtensions.TryAdd(d,"Tag",4L)) return "add";
        if (CollectionExtensions.TryAdd<string,long>(d,"tag",7L)) return "duplicate";
        if (!CollectionExtensions.Remove(d,"TAG",out var found)) return "remove";
        if (CollectionExtensions.Remove<string,long>(d,"tag",out var missing)) return "stale";
        return $"{Pick(found)}={found}/{Pick(missing)}={missing}/{d.Count}";
      }
    }`);
  assert.equal(instance.invoke('Run'), 'long=4/long=0/0');
});

test('CollectionExtensions static operations preserve boxes and fail safely on invalid targets', async () => {
  const hostile = {get TryAdd() { assert.fail('Unexpected host member probe'); }};
  const instance = await new CSharpInterpreter({globals:{hostile}}).createAsync(`
    using System;
    using System.Collections.Generic;
    class Example {
      bool Run() {
        var d = new Dictionary<object,object>();
        CollectionExtensions.TryAdd(d,1L,2U);
        CollectionExtensions.TryAdd(d,1,2L);
        if (CollectionExtensions.GetValueOrDefault(d,1L) is not uint) return false;
        if (!CollectionExtensions.Remove(d,1,out var found) || found is not long) return false;
        if (CollectionExtensions.Remove(d,1,out found) || found != null) return false;
        int failures = 0;
        try { CollectionExtensions.TryAdd<object,object>(null,1,2); } catch (ArgumentNullException) { failures++; }
        try { CollectionExtensions.Remove<object,object>(null,1,out var x); } catch (ArgumentNullException) { failures++; }
        try { CollectionExtensions.GetValueOrDefault<object,object>(null,1); } catch (ArgumentNullException) { failures++; }
        return failures == 3 && d.Count == 1;
      }
      void Host() => CollectionExtensions.TryAdd(hostile,1,2);
    }`);
  assert.equal(instance.invoke('Run'), true);
  assert.throws(() => instance.invoke('Host'), /Expected dictionary/);
});

test('CollectionExtensions read-only views retain live sources and support immutable lookup', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    using System.Collections.Immutable;
    class Example {
      string Pick(long x) => "long";
      string Pick(int x) => "int";
      string Run() {
        var d = new Dictionary<string,long>(StringComparer.OrdinalIgnoreCase);
        var readOnly = CollectionExtensions.AsReadOnly(d);
        var second = d.AsReadOnly();
        d["Tag"] = 4L;
        if (!readOnly.TryGetValue("tag", out var x) || second.Count != 1) return "live";
        if (CollectionExtensions.GetValueOrDefault(readOnly,"TAG") != 4L) return "comparer";
        var immutable = ImmutableDictionary.CreateRange<string,long>(new KeyValuePair<string,long>[0]);
        var fallback = CollectionExtensions.GetValueOrDefault(immutable,"missing",2L);
        var missing = CollectionExtensions.GetValueOrDefault(immutable,"missing");
        var list = new List<int>();
        var view = CollectionExtensions.AsReadOnly(list);
        list.Add(3);
        if (view.Count != 1 || view[0] != 3) return "list";
        try { CollectionExtensions.TryAdd(readOnly,"extra",3L); return "mutable"; }
        catch (NotSupportedException) {}
        return $"{Pick(x)}={readOnly["tag"]}/{Pick(fallback)}={fallback}/{Pick(missing)}={missing}";
      }
      void Write() {
        var d = new Dictionary<int,string>();
        var view = d.AsReadOnly();
        view[1] = "forbidden";
      }
    }`);
  assert.equal(instance.invoke('Run'), 'long=4/long=2/long=0');
  assert.throws(() => instance.invoke('Write'), /read.only|assign|writ/i);
});

test('Dictionary TryGetValue and Remove infer the declared out type on hits and misses', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Example {
      string Pick(int n) => "I";
      string Pick(long n) => "L";
      string Pick(object n) => "O";
      string Run() {
        var typed = new Dictionary<object,long> { {1L,42L} };
        if (!typed.TryGetValue(1L,out var x) || !typed.Remove(1L,out var y)) return "missing";
        if (typed.TryGetValue(1L,out var a) || typed.Remove(1L,out var b)) return "stale";
        var boxes = new Dictionary<object,object> { {1,42L} };
        if (!boxes.TryGetValue(1,out var z) || !boxes.Remove(1,out var w)) return "boxed";
        if (boxes.Remove(1,out var absent) || absent != null) return "default";
        return Pick(x) + Pick(y) + Pick(a) + Pick(b) + Pick(z) + Pick(w) + Pick(absent)
          + "/" + z.GetType().Name + "/" + w.GetType().Name + "/" + (a + b);
      }
    }`);
  assert.equal(instance.invoke('Run'), 'LLLLOOO/Int64/Int64/0');
});

test('Dictionary preserves boxed keys supplied by pair constructors and rejects null keys', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Example {
      string Run() {
        object two = 2L;
        var d = new Dictionary<object,object>(new[] {
          KeyValuePair.Create<object,object>(two, 3U),
          new KeyValuePair<object,object>(2, 3L)
        });
        if (d[2L] is not uint || d[2] is not long) return "types";
        int failures = 0;
        try { d.ContainsKey(null); } catch (ArgumentNullException) { failures++; }
        try { d.Remove(null); } catch (ArgumentNullException) { failures++; }
        try { d.Remove(null, out var unused); } catch (ArgumentNullException) { failures++; }
        try { d.TryGetValue(null, out var other); } catch (ArgumentNullException) { failures++; }
        return $"{failures}/{d.Count}";
      }
    }`);
  assert.equal(instance.invoke('Run'), '4/2');
});

test('boxed comparers hash once per operation and receive exact primitive types in collision buckets', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class ByType : IEqualityComparer<object> {
      public int Calls;
      public int GetHashCode(object value) { Calls++; return 0; }
      public bool Equals(object a, object b) => a.GetType().Name == b.GetType().Name;
    }
    class Example {
      int[] Run() {
        var c = new ByType();
        var d = new Dictionary<object,object>(c);
        d.Add(1,1L);
        d.Add(1L,1U);
        if (d.Count != 2 || d.TryAdd(2L,"duplicate")) return null;
        int inserted = c.Calls;
        c.Calls = 0;
        if (d[2L] is not uint || !d.TryGetValue(2,out var first) || first is not long) return null;
        int reads = c.Calls;
        c.Calls = 0;
        if (!d.Remove(3L,out var old) || old is not uint || d.Count != 1) return null;
        int removed = c.Calls;
        c.Calls = 0;
        d[4L] = 4d;
        if (d.GetValueOrDefault(1L) is not double) return null;
        int replaced = c.Calls;
        c.Calls = 0;
        var s = new HashSet<object>(c) { 1, 1L };
        if (s.Count != 2 || !s.TryGetValue(2L,out var found) || found is not long) return null;
        if (!s.Remove(3L) || s.Count != 1 || s.Contains(1L)) return null;
        int setCalls = c.Calls;
        c.Calls = 0;
        d.Clear();
        s.Clear();
        if (!d.TryAdd(1L,1L) || !s.Add(2L)) return null;
        return new[] { inserted,reads,removed,replaced,setCalls,c.Calls };
      }
    }`, 'Example');
  assert.deepEqual(instance.invoke('Run'), [3,2,1,2,5,2]);
});

test('boxed enum keys and values preserve namespace identity across lists, sets and dictionaries', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using Left;
    namespace Left { public enum State { Ready = 1 } }
    namespace Right { public enum State { Ready = 1 } }
    class Example {
      string Run() {
        var left = Left.State.Ready;
        var right = Right.State.Ready;
        State imported = State.Ready;
        var list = new List<object> { left };
        var set = new HashSet<object> { left };
        var values = new Dictionary<int,object> { {1,left} };
        if (list.Contains(right) || set.Contains(right) || values.ContainsValue(right)) return "collision";
        if (!list.Contains(left) || !set.Add(right) || !values.ContainsValue(left)) return "missing";
        var map = new Dictionary<object,string> { {left,"left"}, {right,"right"}, {1,"number"} };
        if (map[imported] != "left" || !set.Contains(imported) || !list.Contains(imported)) return "alias";
        var copy = new Dictionary<object,string>(map);
        if (!copy.Remove(right,out var removed) || copy.ContainsKey(right)) return "remove";
        if (copy.Count != 2 || !copy.TryGetValue(left,out var found)) return "copy";
        return found + "/" + removed + "/" + copy[1];
      }
    }`, 'Example');
  assert.equal(instance.invoke('Run'), 'left/right/number');
});

test('boxed collection keys normalize CLR aliases and nullable values without collapsing distinct widths', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Example {
      bool Run() {
        System.Int32 one = 1;
        long? wide = 1L;
        var d = new Dictionary<object,string> { { one, "narrow" }, { wide, "wide" } };
        var values = new List<object> { wide };
        var set = new HashSet<object> { one, wide };
        return d[1] == "narrow" && d[1L] == "wide" && set.Count == 2 &&
          set.Contains(1L) && !set.Add(1) && values.Contains(1L) && !values.Contains(one);
      }
    }`);
  assert.equal(instance.invoke('Run'), true);
});

test('Dictionary<object,T> distinguishes equal-valued boxed keys in indexers and methods', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Example {
      string Run() {
        var d = new Dictionary<object,string> { [1] = "i", [1L] = "l" };
        object u = 1U;
        d.Add(u,"u");
        d.Add(1d,"d");
        d['x'] = "c";
        d["x"] = "s";
        if (d.Count != 6 || d.TryAdd(1L,"bad") || d.ContainsKey(1UL)) return "identity";
        if (!d.TryGetValue(1L,out var l) || !d.Remove(1d,out var n)) return "lookup";
        if (!d.Remove('x') || d.ContainsKey('x') || !d.ContainsKey("x")) return "remove";
        d.Add('x',"C");
        string result = d[1] + l + d.GetValueOrDefault(1U) + n + d['x'] +
          CollectionExtensions.GetValueOrDefault(d,"x");
        d.Clear();
        if (!d.TryAdd(1L,"z") || d.ContainsKey(1)) return "clear";
        return result + d[1L];
      }
    }`);
  assert.equal(instance.invoke('Run'), 'iludCsz');
});

test('boxed dictionary keys round-trip via snapshots, explicit iterators and foreach', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Example {
      string Run() {
        var d = new Dictionary<object,object> { {2,"a"}, {2L,2U}, {2U,2L} };
        var copy = new Dictionary<object,object>(d);
        if (copy[2L] is not uint || copy[2U] is not long || copy.Count != 3) return "copy";
        string names = "";
        foreach (var pair in d) names += pair.Key.GetType().Name;
        foreach (var key in d.Keys) names += key.GetType().Name;
        var iterator = d.GetEnumerator();
        while (iterator.MoveNext()) names += iterator.Current.Key.GetType().Name;
        return names;
      }
    }`);
  assert.equal(instance.invoke('Run'), 'Int32Int64UInt32'.repeat(3));
});

test('custom object key comparers still control equality and boxed iteration observes limits', async () => {
  const source = `
    using System.Collections.Generic;
    class Same : IEqualityComparer<object> {
      public int GetHashCode(object key) => 0;
      public bool Equals(object left, object right) => true;
    }
    class Example {
      bool Custom() {
        var d = new Dictionary<object,int>(new Same());
        d.Add(1,10);
        return !d.TryAdd(1L,20) && d[1U] == 10 && d.Count == 1;
      }
      int Copy() {
        var d = new Dictionary<object,int>();
        for (int i = 0; i < 10; i++) d.Add((long)i,i);
        int n = 0;
        for (int i = 0; i < 50; i++) n += new Dictionary<object,int>(d).Count;
        return n;
      }
    }`;
  const instance = await new CSharpInterpreter().createAsync(source, 'Example');
  assert.equal(instance.invoke('Custom'), true);
  assert.equal(instance.invoke('Copy'), 500);
  const limited = await new CSharpInterpreter({maxSteps:1500}).createAsync(source, 'Example');
  assert.throws(() => limited.invoke('Copy'), /Step limit/);
});

test('Dictionary retains boxed value types across comparer lookups, out arguments and removal', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Example {
      string Run() {
        var d = new Dictionary<string,object>(StringComparer.OrdinalIgnoreCase);
        d.Add("a",2L);
        d.TryAdd("b",2U);
        d.TryAdd("A",2);
        d["c"] = (short)2;
        if (d.ContainsValue(2) || !d.ContainsValue(2L)) return "contains";
        if (CollectionExtensions.GetValueOrDefault(d,"A") is not long) return "static";
        if (CollectionExtensions.GetValueOrDefault(d,"missing",2UL) is not ulong) return "fallback";
        string output = d["A"].GetType().Name + "/" + d.GetValueOrDefault("C").GetType().Name;
        if (!d.TryGetValue("B",out var b)) return "missing";
        output += "/" + b.GetType().Name;
        d["A"] = 'a';
        if (!d.Remove("a",out object a)) return "not removed";
        output += "/" + a.GetType().Name;
        d["a"] = "a";
        if (d.TryGetValue("z",out a) || a != null) return "stale";
        return output + "/" + d["A"].GetType().Name;
      }
    }`);
  assert.equal(instance.invoke('Run'), 'Int64/Int16/UInt32/Char/String');
});

test('Dictionary reserves logical space and invalidates explicit enumerators on insertion', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Example {
      int Run() {
        var d = new Dictionary<string,int>(8);
        if (d.Capacity < 8 || d.EnsureCapacity(13) < 13) return -1;
        d.Add("a",1);
        d.Add("b",2);
        var e = d.GetEnumerator();
        int total = 0;
        while (e.MoveNext()) total += e.Current.Value;
        e.Dispose();
        var second = d.GetEnumerator();
        d["c"] = 3;
        try { second.MoveNext(); } catch (InvalidOperationException) { total += 10; }
        try { d.TrimExcess(2); } catch (ArgumentOutOfRangeException) { total += 20; }
        try { d.EnsureCapacity(-1); } catch (ArgumentOutOfRangeException) { total += 40; }
        d.TrimExcess();
        return total + d.Capacity;
      }
    }`);
  assert.equal(instance.invoke('Run'), 76);
});

test('List, Dictionary and HashSet support instance methods and out parameters', () => {
  const values = runtime.classes.List([2, 4]);
  call(values, 'AddRange', values);
  call(values, 'RemoveAt', 2);
  assert.deepEqual(values, [2, 4, 4]);
  assert.equal(get(values, 'Count'), 3);
  assert.equal(call(values, 'Count', n => n === 4), 2);
  const map = runtime.classes.Dictionary();
  call(map, 'Add', 'key', 4);
  assert.throws(() => call(map, 'Add', 'key', 1), /Duplicate/);
  const output = createReference('object');
  assert.equal(call(map, 'TryGetValue', 'key', output), true);
  assert.equal(output.get(), 4);
  assert.equal(call(map, 'TryGetValue', 'absent', output), false);
  assert.equal(output.get(), null);
  const set = runtime.classes.HashSet(values);
  assert.equal(call(set, 'Add', 2), false);
  assert.equal(call(set, 'Add', 9), true);
  assert.equal(get(set, 'Count'), 3);
});

test('Array preserves row-major order, checks bounds and copies overlapping slices', () => {
  const matrix = [[0, 1], [2, 3]];
  Object.defineProperty(matrix, Symbol.for('csharp.dimensions'), {value: [2, 2]});
  assert.equal(get(matrix, 'Rank'), 2);
  assert.equal(get(matrix, 'Length'), 4);
  assert.equal(call(matrix, 'GetLength', 1), 2);
  call(matrix, 'SetValue', 10, [0, 1]);
  assert.equal(call(matrix, 'GetValue', 0, 1), 10);
  runtime.globals.Array.Copy(matrix, 0, matrix, 1, 3);
  assert.deepEqual(matrix, [[0, 0], [10, 2]]);
  assert.throws(() => call(matrix, 'SetValue', 2, 'constructor'), RangeError);
  const bytes = new Uint8Array(2);
  runtime.globals.Buffer.BlockCopy([1, 2, 3], 1, bytes, 0, 2);
  assert.deepEqual([...bytes], [2, 3]);
  assert.throws(() => runtime.globals.Array.Copy([1], [], 1), RangeError);
});

test('LINQ projects and groups sequences, with explicit method lookup', () => {
  const input = runtime.globals.Enumerable.Range(1, 4);
  const indexed = call(input, 'Select', (item, i) => item + i);
  assert.deepEqual([...indexed], [1, 3, 5, 7]);
  const groups = call(indexed, 'GroupBy', i => i % 4);
  assert.deepEqual([...groups].map(g => g.Key), [1, 3]);
  assert.deepEqual([...call(groups, 'Select', g => call(g, 'Average'))], [3, 5]);
  assert.deepEqual([...call(input, 'Except', [1, 4])], [2, 3]);
  assert.deepEqual([...call(input, 'Join', [4, 3], x => x, x => x, (x, y) => x + y)], [6, 8]);
  const sorted = call(input, 'OrderBy', i => i % 2);
  assert.deepEqual([...call(sorted, 'ThenByDescending', i => i)], [4, 2, 3, 1]);
  assert.deepEqual([...runtime.member(['x', 2, null], 'OfType', {types: ['string']}).get()()], ['x']);
  assert.equal(runtime.member(input, 'constructor'), undefined);
  assert.equal(runtime.member(input, 'push'), undefined);
  assert.equal(runtime.member({[Symbol.iterator]() { throw Error(); }}, 'Select'), undefined);
});

test('UTF8 and ASCII decoding and bounded StringBuilder', () => {
  const { UTF8, ASCII } = runtime.globals.System.Text.Encoding;
  const bytes = UTF8.GetBytes('XGrüße');
  assert.equal(UTF8.GetString(bytes, 1, bytes.length - 1), 'Grüße');
  assert.equal(ASCII.GetString([65, 200]), 'A?');
  const buffer = runtime.classes.StringBuilder(16);
  buffer.AppendFormat('{0}{1:X2}{0}', '"', 12).Append(';');
  assert.equal(buffer.ToString(), '"0C";');
  buffer.Length = 2;
  assert.equal(buffer.ToString(), '"0');
  assert.throws(() => { buffer.Length = 1048577; }, RangeError);
});

test('sequence methods share execution limits with the interpreter', () => {
  let remaining = 20;
  const limited = library({tick() { if (--remaining < 0) throw Error('Step limit'); }}, modules);
  const many = limited.globals.Enumerable.Repeat(1, 100000000);
  assert.throws(() => Array.from(many), /Step limit/);
});

test('ordered sequences buffer on enumeration, evaluating each sort key once per row', () => {
  const input = [3, 1, 2];
  let visits = 0;
  const ordered = call(input, 'OrderBy', x => { visits++; return x % 2; });
  const sorted = call(ordered, 'ThenByDescending', x => { visits++; return x; });
  assert.equal(visits, 0);
  assert.deepEqual([...sorted], [2, 3, 1]);
  assert.equal(visits, 6);
  input.push(4);
  assert.deepEqual([...sorted], [4, 2, 3, 1]);
  assert.equal(visits, 14);
});

test('key indexes track removal and reject unregistered comparator objects', () => {
  const { Dictionary, HashSet } = runtime.classes;
  const comparer = runtime.globals.StringComparer.OrdinalIgnoreCase;
  const table = Dictionary(comparer);
  call(table, 'Add', 'tag', 1);
  assert.throws(() => call(table, 'Add', 'TAG', 2), /Duplicate/);
  assert.equal(call(table, 'Remove', 'Tag'), true);
  table.set('TAG', 3);
  assert.deepEqual([...get(table, 'Keys')], ['TAG']);
  const unique = HashSet(['A', 'a', 'b'], comparer);
  assert.equal(get(unique, 'Count'), 2);
  call(unique, 'Clear');
  call(unique, 'Add', 'a');
  assert.deepEqual([...unique], ['a']);
  const unknown = { get Compare() { assert.fail('Unexpected host member access'); } };
  assert.throws(() => Dictionary(0, unknown), /Unsupported collection comparer/);
});
