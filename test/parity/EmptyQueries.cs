using System;
using System.Linq;

public class EmptyQueries
{
    // Nothing is available to sample. The projected type must come from
    // the C# expressions and the declared types of the range variables.
    public string Identity()
    {
        int[] values = [];
        return (from n in values select n).ToArray().GetType().Name;
    }

    public string Arithmetic()
    {
        int[] values = [];
        return (from n in values select n + 1L).ToArray().GetType().Name;
    }

    public string Let()
    {
        int[] values = [];
        return (from n in values let next = n + 1 let wide = (long)next
                select wide).ToArray().GetType().Name;
    }

    public string Continuation()
    {
        string[] labels = [];
        return (from s in labels select s.Length into size
                orderby size descending select size).ToArray().GetType().Name;
    }

    public string Join()
    {
        int[] left = [1];
        long[] right = [];
        return (from i in left join j in right on (long)i equals j
                select j).ToArray().GetType().Name;
    }

    public int[] GroupJoinDefaults()
    {
        int[] left = [1, 2];
        int[] right = [];
        return (from i in left join j in right on i equals j into matches
                from match in matches.DefaultIfEmpty()
                select match).ToArray();
    }

    public string MultipleFrom()
    {
        int[] left = [];
        string[] right = ["abc"];
        return (from i in left from s in right select s[i]).ToArray().GetType().Name;
    }

    public string GroupKey()
    {
        int[] values = [];
        return (from n in values group n by n % 2 into g
                select g.Key).ToArray().GetType().Name;
    }

    public string GroupElement()
    {
        int[] values = [];
        return (from n in values group (long)n by n into g
                select g.First()).ToArray().GetType().Name;
    }

    public int[] ScalarDefaults()
    {
        int[] values = [];
        var q = from n in values select n * 2;
        return [q.FirstOrDefault(), q.SingleOrDefault(), q.LastOrDefault(),
                q.ElementAtOrDefault(2), q.DefaultIfEmpty().Single()];
    }

    public string Predicate()
    {
        string[] labels = [];
        return (from s in labels select s.Contains("a")).ToArray().GetType().Name;
    }

    public string StringTransform()
    {
        string[] labels = [];
        return (from s in labels select s.Trim().ToUpperInvariant()).ToArray().GetType().Name;
    }

    public string StringPosition()
    {
        string[] labels = [];
        return (from s in labels select s.IndexOf('x')).ToArray().GetType().Name;
    }

    public string MixedNumeric()
    {
        int[] values = [];
        return (from n in values select Math.Sqrt(n)).ToArray().GetType().Name;
    }

    private int calls;
    public string LiftedArithmetic()
    {
        long?[] values = [];
        return (values.Select(n => n + 1L).FirstOrDefault() is null) + "/" +
               values.Select(n => n ?? 1L).ToArray().GetType().Name;
    }

    public string EmptyList()
    {
        var empty = new System.Collections.Generic.List<long?>();
        return empty.ConvertAll(n => n + 1L).ToArray().GetType().Name;
    }

    public string EmptyGroupJoin()
    {
        int[] left = [];
        long[] right = [];
        return (from i in left join n in right on i equals (int)n into matches
                from n in matches.DefaultIfEmpty()
                select n).ToArray().GetType().Name;
    }

    public string CapturedValue()
    {
        int[] values = [];
        long offset = 2L;
        return (from i in values let n = i + offset where n > 3 select n).ToArray().GetType().Name;
    }

    private long Increment(int value) { calls++; return value + 1L; }
    public string NoSpeculativeCalls()
    {
        int[] values = [];
        var projected = (from n in values select Increment(n)).ToArray();
        return projected.GetType().Name + "/" + calls;
    }
}
