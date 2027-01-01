using System;
using System.Collections.Generic;
using System.Linq;

public class NullCallbacks
{
    private int[] empty = Array.Empty<int>();

    public void Any() => empty.Any(null!);
    public void Count() => empty.Count((Func<int, bool>)null!);
    public void LongCount() => empty.LongCount(null!);
    public void All() => empty.All(null!);
    public void First() => empty.First(null!);
    public void Last() => empty.Last(null!);
    public void Single() => empty.Single(null!);

    // The operator must reject a missing delegate before enumeration starts.
    public void Select() => empty.Select((Func<int, int>)null!);
    public void SelectMany() => empty.SelectMany((Func<int, IEnumerable<int>>)null!);
    public void Where() => empty.Where((Func<int, bool>)null!);
    public void OrderBy() => empty.OrderBy((Func<int, int>)null!);
    public void ThenBy() => empty.OrderBy(x => x).ThenBy((Func<int, int>)null!);
}
