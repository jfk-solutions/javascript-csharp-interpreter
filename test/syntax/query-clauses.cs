using System.Collections.Generic;
using System.Linq;

namespace SyntaxCases;

public static class QueryClauses
{
    public static IEnumerable<int> Totals(int[] readings, int[] limits)
    {
        return from int reading in readings
               let bucket = reading / 10
               join int limit in limits on bucket equals limit / 10 into matches
               from bound in matches.DefaultIfEmpty(0)
               where reading > bound
               group reading - bound by bucket into excess
               orderby excess.Count() descending, excess.Key ascending
               select excess.Sum() into total
               where total != 0
               select total;
    }

    public static IEnumerable<(int Value, int Offset)> Offsets(int[] xs, int[] ys)
        => from x in xs
           join y in ys on x % 3 equals y % 3
           let previous = (from other in ys where other < y select other).Count()
           orderby previous, y descending
           select (Value: x, Offset: previous);
}
