using System;
using System.Linq;

public class LinqClosures
{
    public int[] BindAtEnumeration()
    {
        int threshold = 20, multiplier = 0;
        var query = Enumerable.Range(-2, 6).Where(n => n >= threshold).Select(n => n * multiplier);
        threshold = -1;
        multiplier = -3;
        return query.ToArray();
    }

    public int[] BetweenElements()
    {
        int threshold = 1, multiplier = 2;
        var query = Enumerable.Range(1, 7).Where(n => n >= threshold).Select(n => n * multiplier);
        using var items = query.GetEnumerator();
        if (!items.MoveNext()) return [];
        int first = items.Current;
        threshold = 5;
        multiplier = 3;
        if (!items.MoveNext()) return [];
        return [first, items.Current];
    }

    public int[] MutablePredicate()
    {
        int threshold = 1;
        Func<int, bool> choose = n => n >= threshold++;
        var result = new[] { 1, 1, 4, 2, 9 }.Where(choose).ToArray();
        return [result.Length, result.Sum(), threshold];
    }

    public int[] MutableSelector()
    {
        int multiplier = 2;
        Func<int, int> scale = n => n * multiplier++;
        var query = new[] { 2, 5, 1 }.Select(scale);
        return [query.Sum(), multiplier, query.Sum(), multiplier];
    }

    public int[] SharedDelegateState()
    {
        int threshold = 0;
        Func<int, bool> include = n => n > threshold;
        Func<int, int> advance = n => threshold = n + 1;
        return Enumerable.Range(1, 6).Where(include).Select(advance).ToArray();
    }

    public int[] ReplaceDelegate()
    {
        int multiplier = 2;
        Func<int, int> project = x => x * multiplier;
        var source = Enumerable.Range(1, 3);
        var original = source.Select(project);
        project = x => x + multiplier;
        multiplier = 5;
        return [original.Sum(), source.Select(project).Sum()];
    }

    public int[] IndexAfterFilter()
    {
        int threshold = 0, multiplier = 10;
        var query = new[] { 4, 7, 8, 11, 12, 14 }
            .Where((n, i) => i >= threshold && (n & 1) == 0)
            .Select((n, i) => n + multiplier * i);
        threshold = 1;
        multiplier = 100;
        return query.ToArray();
    }

    public int[] IndexRestart()
    {
        int offset = 1;
        Func<int, int, int> project = (n, index) => n * index + offset;
        var query = new[] { 3, 5, 7 }.Select(project);
        int first = query.Sum();
        offset = 4;
        return [first, query.Sum()];
    }

    public int[] IndexedPredicate()
    {
        int skip = 1;
        Func<int, int, bool> include = (n, i) => i >= skip && n > i;
        var query = new[] { 9, 8, 2, 6, 4, 7 }.Where(include);
        int first = query.Sum();
        skip = 3;
        return [first, query.Sum()];
    }

    public int[] NestedParameters()
    {
        int factor = 1;
        var query = Enumerable.Range(1, 3)
            .Select(n => Enumerable.Range(0, n).Sum(i => (i + n) * factor));
        factor = 3;
        return query.ToArray();
    }

    public int[] NestedLocal()
    {
        int threshold = 1;
        return new[] { 2, 3, 4 }.Select(n =>
        {
            int scale = n;
            Func<int, int> project = value => value * scale;
            scale++;
            return Enumerable.Range(0, 4).Where(x => x > threshold).Sum(project);
        }).ToArray();
    }

    public int[] EscapedBlock()
    {
        int offset = 1;
        Func<int, int> apply;
        {
            int multiplier = 2;
            apply = n => n * multiplier + offset;
            multiplier = 4;
        }
        offset = -1;
        return Enumerable.Range(1, 3).Select(apply).ToArray();
    }

    private static Func<int, int> Counter(int current) => n => current += n;

    public int[] IndependentClosures()
    {
        var left = Counter(10);
        var right = Counter(100);
        var values = new[] { 1, 2, 3 };
        return [values.Sum(left), values.Sum(right), values.Sum(left)];
    }

    public int[] CheckedCapture()
    {
        int multiplier = 1;
        var query = new[] { 1, int.MaxValue }.Select(n => checked(n * multiplier));
        multiplier = 2;
        return query.ToArray();
    }
}
