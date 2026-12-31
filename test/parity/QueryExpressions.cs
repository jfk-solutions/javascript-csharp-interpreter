using System.Linq;

public class QueryExpressions
{
    private int[] Source() => new int[] { 4, 1, 3, 5, 2, 1 };
    private int[] Keys() => new int[] { 2, 1, 4, 2 };

    public int[] Projection() =>
        (from n in Source() select n * n).ToArray();

    public int[] TypedRange()
    {
        object[] values = { 2, 5, 7 };
        return (from int n in values where n > 2 select n).ToArray();
    }

    public int[] LetAndWhere() =>
        (from n in Source()
         let square = n * n
         where square > 5
         let next = square + n
         where next < 30
         select next).ToArray();

    public int[] StableOrdering() =>
        (from n in Source()
         orderby n % 2 descending
         select n).ToArray();

    public int[] MultipleKeys() =>
        (from n in Source()
         orderby n % 2 ascending, n descending
         select n).ToArray();

    public int[] RepeatedOrdering() =>
        (from n in Source()
         orderby n descending
         orderby n % 2
         select n).ToArray();

    public int[] CrossProduct() =>
        (from a in Keys()
         from b in Source()
         where b > a
         select a * 10 + b).ToArray();

    public int[] CorrelatedRange() =>
        (from a in Keys()
         let next = a + 1
         from b in new int[] { a, next }
         select next * 10 + b).ToArray();

    public int[] InnerJoin() =>
        (from a in Source()
         join b in Keys() on a equals b
         select a * 10 + b).ToArray();

    public int[] CompositeJoin() =>
        (from a in Source()
         join b in Keys()
         on new { R = a % 2, Q = a / 2 } equals new { R = b % 2, Q = b / 2 }
         select a + b).ToArray();

    public int[] GroupJoin() =>
        (from a in Source()
         join b in Keys() on a equals b into matches
         select a * 10 + matches.Count()).ToArray();

    public int[] LeftJoin() =>
        (from a in Source()
         join b in Keys() on a equals b into matches
         from b in matches.DefaultIfEmpty(-1)
         select a * 10 + b).ToArray();

    public int[] GroupOrder() =>
        (from n in Source()
         group n by n % 3 into g
         select g.Key * 10 + g.First()).ToArray();

    public int[] GroupProjection() =>
        (from n in Source()
         group n * n by n % 3 into g
         let total = g.Sum()
         where total > 10
         orderby total descending
         select g.Key * 100 + total).ToArray();

    public int[] SelectContinuation() =>
        (from n in Source()
         select new { Original = n, Square = n * n } into pair
         where pair.Square >= 4
         orderby pair.Original
         select pair.Square).ToArray();

    public int[] MultipleContinuations() =>
        (from n in Source()
         select n + 1 into next
         group next by next % 2 into g
         select g.Count() into size
         orderby size
         select size).ToArray();

    public int[] NestedQuery() =>
        (from n in Source()
         let smaller = from key in Keys() where key < n select key
         select smaller.Sum()).ToArray();

    public int[] RepeatedEnumeration()
    {
        var source = Keys();
        int offset = 1;
        var query = from n in source select n + offset;
        int before = query.Sum();
        source[0] = 8;
        offset = 2;
        return new int[] { before, query.Sum() };
    }

    public int ShortCircuit()
    {
        var query = from n in new int[] { 2, 0 } select 10 / n;
        return query.First();
    }
}
