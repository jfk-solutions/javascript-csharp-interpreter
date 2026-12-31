using System;
using System.Collections;
using System.Collections.Generic;
using System.Runtime.CompilerServices;

public class CollectionBuilders
{
    private static ParitySeries RangeEdges() => [2, 5, 9];
    private static ParityPacket<string> Labels() => ["left", "right"];
    private static int Middle(ParitySeries values) => values[values.Count / 2];

    private static int Sum(params ParitySeries values)
    {
        int total = 0;
        foreach (int value in values) total += value;
        return total;
    }

    public int Empty()
    {
        ParitySeries values = [];
        return values.Count;
    }

    public int Local()
    {
        ParitySeries values = [6, 8, 3];
        return values.Count * 10 + values[1];
    }

    public int TypedReturn() => RangeEdges()[2];
    public string GenericReturn() => Labels()[1];
    public int TargetTypedArgument() => Middle([3, 5, 7]);
    public int ExpandedParams() => Sum(2, 3, 8);
    public int EmptyParams() => Sum();
    public int ExistingParams() => Sum(RangeEdges());
    public int LiteralParams() => Sum([4, 8]);

    public int ArraySpread()
    {
        int[] middle = [2, 3];
        ParitySeries values = [1, ..middle, 4];
        return values[0] * 1000 + values[1] * 100 + values[2] * 10 + values[3];
    }

    public string BuilderSpread()
    {
        ParityPacket<string> names = ["start", ..Labels(), "end"];
        return names[0] + ":" + names[1] + ":" + names[2] + ":" + names[3];
    }

    public int Nested()
    {
        ParityPacket<ParitySeries> rows = [[2, 3], [5, 7]];
        return rows[0][1] + rows[1][0];
    }

    public int Reassignment()
    {
        ParitySeries values = [1, 2];
        values = [0, ..values, 3];
        return values.Count * 10 + values[2];
    }

    public int Snapshot()
    {
        int[] input = [3, 7];
        ParityPacket<int> values = [..input];
        input[0] = 9;
        return values[0];
    }
}

[CollectionBuilder(typeof(ParitySeriesBuilder), nameof(ParitySeriesBuilder.Build))]
public sealed class ParitySeries : IEnumerable<int>
{
    private readonly int[] items;
    internal ParitySeries(int[] values) { items = values; }
    public int Count => items.Length;
    public int this[int index] => items[index];
    public IEnumerator<int> GetEnumerator()
    {
        foreach (int value in items) yield return value;
    }
    IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
}

public static class ParitySeriesBuilder
{
    public static ParitySeries Build(int[] source) => throw new InvalidOperationException("Array overload");
    public static ParitySeries Build(ReadOnlySpan<int> source) => new ParitySeries(source.ToArray());
}

[CollectionBuilder(typeof(ParityPacketBuilder), "Create")]
public sealed class ParityPacket<T> : IEnumerable<T>
{
    private readonly T[] items;
    internal ParityPacket(T[] values) { items = values; }
    public int Count => items.Length;
    public T this[int index] => items[index];
    public IEnumerator<T> GetEnumerator()
    {
        foreach (T value in items) yield return value;
    }
    IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
}

public static class ParityPacketBuilder
{
    public static ParityPacket<T> Create<T>(ReadOnlySpan<T> source) => new ParityPacket<T>(source.ToArray());
}
