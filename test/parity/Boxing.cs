using System;
using System.Linq;

public class Boxing
{
    // Equal magnitudes deliberately distinguish type information from the
    // scalar representation shared by several numeric types in JavaScript.
    private object[] Numbers() => new object[] { 2, 2L, 2U, 2UL };

    public string Initializer()
    {
        object[] items = { (byte)2, (short)2, 2L, 2U, 2UL };
        return $"{items[0].GetType().Name},{items[1].GetType().Name},{items[2].GetType().Name},{items[3].GetType().Name},{items[4].GetType().Name}";
    }

    public bool CollectionExpression()
    {
        object[] values = [1f, 1d, 1m, 'a', "a"];
        return values is [float, double, decimal, char, string];
    }

    public bool BoxedLocal()
    {
        object value = 2L;
        object[] items = { value };
        return items[0] is long && items[0] is not int;
    }

    public string IndexedRead()
    {
        object[] items = Numbers();
        var value = items[1];
        return value.GetType().Name;
    }

    public string Overwrite()
    {
        object[] items = Numbers();
        items[1] = 'a';
        string before = items[1].GetType().Name;
        items[1] = "a";
        return before + "/" + items[1].GetType().Name;
    }

    public bool IndexedAssignment()
    {
        var items = Numbers();
        items[0] = items[3];
        items[3] = 2;
        return items[0] is ulong && items[3] is int;
    }

    public bool ConstantPattern()
    {
        object[] items = { 2L };
        return items is [2];
    }

    public bool TypePattern() => Numbers() is [int, long, uint, ulong];

    public string RangeSlice()
    {
        var items = Numbers();
        var middle = items[1..^1];
        items[1] = 0;
        return middle[0].GetType().Name + "/" + middle[1].GetType().Name;
    }

    public bool ListPatternSlice() => Numbers() is [_, .. var middle, _] && middle is [long, uint];

    public string Enumeration()
    {
        string result = "";
        foreach (object value in Numbers())
            result += value.GetType().Name + "/";
        return result;
    }

    public int ForeachPattern()
    {
        int mask = 0;
        foreach (var value in Numbers())
            mask = mask * 2 + (value is long ? 1 : 0);
        return mask;
    }

    public bool Copy()
    {
        var target = new object[] { 0, 0, 0 };
        Array.Copy(Numbers(), 1, target, 0, 2);
        return target is [long, uint, int];
    }

    public bool Overlap()
    {
        var items = Numbers();
        Array.Copy(items, 0, items, 1, 3);
        return items is [int, int, long, uint];
    }

    public bool Clone()
    {
        var items = Numbers();
        var copy = (object[])items.Clone();
        items[2] = 0;
        return copy is [int, long, uint, ulong] && items[2] is int;
    }

    public bool Reverse()
    {
        var items = Numbers();
        Array.Reverse(items);
        return items is [ulong, uint, long, int];
    }

    public int[] OfType()
    {
        var items = Numbers();
        return new int[] { items.OfType<int>().Count(), items.OfType<long>().Count(),
            items.OfType<uint>().Count(), items.OfType<ulong>().Count() };
    }

    public int OfTypeChar()
    {
        object[] items = { 'x', "x", 'y' };
        return items.OfType<char>().Count();
    }

    public long CastLong()
    {
        object[] items = { 1L, 2L };
        return items.Cast<long>().Sum();
    }

    public bool RejectCast()
    {
        object[] items = { 2L };
        try { items.Cast<int>().First(); return false; }
        catch (InvalidCastException) { return true; }
    }

    private object label = 'A';
    private object Label { get => label; set => label = value; }
    private object Count { get; set; } = 1U;
    private static object Echo(object x) => x;

    public string Properties()
    {
        var target = new Boxing { Label = 7L };
        object Local(object item) => Echo(item);
        var before = target.Count.GetType().Name;
        target.Count = Local(target.Label);
        return before + "/" + target.Count.GetType().Name;
    }

    public string Coalesce()
    {
        object[] items = { null!, 2UL };
        object first = items[0] ??= items[1];
        object second = items[0] ??= 'A';
        return first.GetType().Name + "/" + second.GetType().Name;
    }

    private static void Replace(ref object slot, out object previous)
    {
        previous = slot;
        slot = 2U;
    }

    public bool References()
    {
        object[] items = { 2L };
        Replace(ref items[0], out object previous);
        return previous is long && items[0] is uint;
    }

    public bool Rebind()
    {
        object[] items = { 2L, 2 };
        ref object current = ref items[0];
        ref object old = ref current;
        current = ref items[1];
        old = 3U;
        return items[0] is uint && current is int;
    }

    public string Spread()
    {
        object[] items = [.. Numbers(), "a"[0], "a"];
        return string.Join(",", items.Select(x => x.GetType().Name));
    }

    public int NarrowAfterUnbox() => (int)(long)Numbers()[1];
    public int InvalidUnbox() => (int)Numbers()[1];
    public int NullUnbox() { object value = null!; return (int)value; }

    private static string Pick(object x) => "object";
    private static string Pick(long x) => "long";

    public string Predicates()
    {
        var source = Numbers();
        var typed = source.Where(x => x is long);
        object item = typed.Single();
        return $"{item.GetType().Name}/{source.Count(x => x is uint)}/{source.All(x => x is int)}/{source.Any(x => x is ulong)}";
    }

    public string Terminals()
    {
        var source = Numbers();
        object a = source.First(x => x is uint);
        object b = Enumerable.Last(source);
        object c = source.ElementAt(1);
        object d = source.Single(x => x is int);
        return $"{a.GetType().Name}/{b.GetType().Name}/{c.GetType().Name}/{d.GetType().Name}";
    }

    public string StaticLambdaType()
    {
        var source = Numbers();
        return string.Join(",", source.Select(x => Pick(x)));
    }

    public string Ordering()
    {
        var source = Numbers();
        return string.Join(",", source.OrderBy(x => x.GetType().Name).Select(x => x.GetType().Name));
    }
}
