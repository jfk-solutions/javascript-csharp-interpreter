public class Patterns
{
    private record Point(int X, int Y);
    private class Probe
    {
        public int Reads;
        public Point Position { get { Reads++; return new Point(2, 3); } }
        public int Count => 4;
        public int this[int index] { get { Reads++; return index + 1; } }
        public string Slice(int start, int count) => "abcd".Substring(start, count);
    }

    public int SharedPropertyPrefix()
    {
        var probe = new Probe();
        return probe is { Position.X: 2, Position.Y: 3 } ? probe.Reads : -1;
    }

    public int DiscardProperty()
    {
        var probe = new Probe();
        return probe is { Position: _ } ? probe.Reads : -1;
    }

    public int DiscardIndex()
    {
        var probe = new Probe();
        return probe is [_, 2, .., _] ? probe.Reads : -1;
    }

    public int DiscardNestedProperty()
    {
        var probe = new Probe();
        return probe is { Position.X: _ } ? probe.Reads : -1;
    }

    public int IndexAlternatives()
    {
        var probe = new Probe();
        return probe is [2, ..] or [1, ..] ? probe.Reads : -1;
    }

    public int PropertyAlternatives()
    {
        var probe = new Probe();
        return probe is { Position.X: 1 } or { Position.Y: 3 } ? probe.Reads : -1;
    }

    public string CustomSlice()
    {
        var probe = new Probe();
        return probe is [1, .. var middle, 4] ? middle : "none";
    }

    public string StringSlice()
    {
        string value = "A12Z";
        return value is ['A', .. { Length: 2 } digits, 'Z'] ? digits : "none";
    }

    public int NestedList()
    {
        int[] values = [1, 2, 3, 4, 5];
        return values is [1, .. [2, var x, 4], 5] ? x : -1;
    }

    public int EmptySlice()
    {
        int[] values = [4, 5];
        return values is [4, .. var tail, 5] ? tail.Length : -1;
    }

    public int PositionalAndProperty()
    {
        object item = new Point(3, 4);
        return item is Point(X: > 0, Y: var y) { X: var x } point ? x + y + point.X : -1;
    }

    public int RecursiveSwitch()
    {
        Point?[] points = [new Point(5, 6), null, new Point(8, 9)];
        return points switch
        {
            [Point(var a, _), null, { Y: var b }] when b > a => b - a,
            _ => -1
        };
    }

    public bool NullIntermediate()
    {
        string?[] values = [null];
        return values is [{ Length: > 0 }];
    }

    public bool RelationalNarrowing()
    {
        object value = 2L;
        return value is long and > 1 and < 3;
    }

    public bool BoxedConstant()
    {
        object value = 2L;
        return value is 2;
    }

    public bool BoxedCharacter()
    {
        object value = 'a';
        return value is "a";
    }

    public bool BoxedString()
    {
        object value = "a";
        return value is 'a';
    }

    public int NestedTuple()
    {
        var item = (1, (2, 3));
        return item is (1, (var x, > 2)) ? x : -1;
    }
}
