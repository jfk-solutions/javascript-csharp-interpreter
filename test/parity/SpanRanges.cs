using System;
using System.Collections.Generic;
using System.Linq;

public class SpanRanges
{
    public string RangeText() { Range x = 1..^2; Index y = ^3; return $"{x} {y}"; }
    public string SpanText() { ReadOnlySpan<char> x = "world"; return x.Slice(1, 3).ToString(); }
    public int SpanCh() { ReadOnlySpan<char> x = "world"; return x.ToArray().Length; }
    public string SpanCopy() { Span<int> x = [1, 2, 3]; x[..2].CopyTo(x[1..]); return string.Join(",", x.ToArray()); }
    public int SpanRef() { Span<int> x = [1, 2, 3]; foreach (ref int n in x) n *= 3; return x[1]; }
    public int GenericSpan() { return GetLast(new[] { 2, 3, 6 }); }
    static T GetLast<T>(ReadOnlySpan<T> span) => span[^1];
    public bool IndexEquality() { Dictionary<Index, int> d = new() { [^2] = 3 }; return d.ContainsKey(^2); }
    public int LinqIndex() { var v = Enumerable.Range(1, 20); return v.ElementAt(^3); }
    public int ArrayLoop() { int[] a = [1, 2]; foreach (ref var x in a.AsSpan()) x += 1; return a[1]; }
    public int ParamsSpan() { int[] a = [1, 2, 3]; return Total(a); }
    static int Total(params ReadOnlySpan<int> values) => values.Length;
    public int LinqRange() => Enumerable.Range(1, 20).Take(1..^1).Sum();
    public bool ShortTarget() { Span<int> values = [1, 2, 3]; return !values.TryCopyTo(values[1..]) && values[1] == 2; }
    public int GenericMethod() { Func<int, int> f = Number; return f(3); }
    static T Number<T>(T i) => i;
}
