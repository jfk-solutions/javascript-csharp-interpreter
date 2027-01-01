using System;
using System.Collections.Generic;
using System.Linq;

public class ProjectionTerminals
{
    private int trace;

    private IEnumerable<int> Query()
    {
        trace = 0;
        return new[] { 1, 2, 3, 4 }.Select(n =>
        {
            trace = trace * 10 + n;
            return n * 10;
        });
    }

    public int[] Any()
    {
        var q = Query();
        return new[] { q.Any() ? 1 : 0, trace };
    }

    public int[] Count()
    {
        var q = Query();
        return new[] { q.Count(), trace };
    }

    public int[] KnownCount()
    {
        var q = Query();
        bool found = q.TryGetNonEnumeratedCount(out int count);
        return new[] { found ? 1 : 0, count, trace };
    }

    public int[] Last()
    {
        var q = Query();
        return new[] { q.Last(), trace };
    }

    public int[] ElementAt()
    {
        var q = Query();
        return new[] { q.ElementAt(2), trace };
    }

    public int[] SkipFirst()
    {
        var q = Query();
        return new[] { q.Skip(2).First(), trace };
    }

    public int[] TakeLastFirst()
    {
        var q = Query();
        return new[] { q.TakeLast(1).First(), trace };
    }

    public int[] AnyPredicate()
    {
        var q = Query();
        return new[] { q.Any(n => n == 20) ? 1 : 0, trace };
    }

    public int[] OrderByAny()
    {
        int keys = 0;
        var ordered = new[] { 4, 1, 7 }.OrderBy(n => { keys++; return n; });
        return new[] { ordered.Any() ? 1 : 0, keys };
    }

    public string MinText() => new string?[] { "b", null, "a" }.Min() ?? "-";
    public string MaxText() => new string?[] { "b", null, "a" }.Max() ?? "-";
    public bool MinEmptyText() => Array.Empty<string>().Min() == null;
    public bool MaxEmptyText() => Array.Empty<string>().Max() == null;
    public string MinChar() => new[] { 'b', 'c', 'a' }.Min().ToString();
    public string MaxChar() => new[] { 'b', 'c', 'a' }.Max().ToString();
    public string MaxTextSelector() => new[] { 1, 2 }.Max(n => n.ToString()) ?? "-";
    public string MinTextSelector() => new[] { 2, 10 }.Min(n => n.ToString()) ?? "-";
}
