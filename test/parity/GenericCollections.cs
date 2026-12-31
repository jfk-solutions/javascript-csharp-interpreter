using System;
using System.Collections.Generic;

public class GenericCollections
{
    private string ArrayInfo<T>(T[] values) => typeof(T).Name + ":" + values.Length;
    private T First<T>(List<T> values) => values[0];
    private int DistinctCount<T>(HashSet<T> values) => values.Count;
    private string SequenceInfo<T>(IEnumerable<T> values)
    {
        int count = 0;
        foreach (T value in values) count++;
        return typeof(T).Name + ":" + count;
    }

    private T Last<T>(IReadOnlyList<T> values) => values[values.Count - 1];
    private string SpanInfo<T>(Span<T> values) => typeof(T).Name + ":" + values.Length;
    private T Middle<T>(ReadOnlySpan<T> values) => values[values.Length / 2];
    private T Jagged<T>(T[][] rows) => rows[1][0];
    private T Lists<T>(List<T>[] rows) => rows[0][1];
    private int RowSize<T>(IEnumerable<T[]> rows)
    {
        int total = 0;
        foreach (T[] row in rows) total += row.Length;
        return total;
    }

    private string Pack<T>(params T[] items) => typeof(T).Name + ":" + items.Length;
    private string Pair<T>(T[] left, T[] right) => typeof(T).Name + ":" + (left.Length + right.Length);

    public string ArrayLiteral() => ArrayInfo([1, 2, 3]);
    public string NumericWidening() => ArrayInfo([1, 2L, 3]);
    public string ListLiteral() => First(["red", "green"]);
    public int SetLiteral() => DistinctCount([2, 3, 2, 5]);
    public string SequenceLiteral() => SequenceInfo([true, false]);
    public string ReadOnlyList() => Last(["first", "last"]);
    public string WritableSpan() => SpanInfo(['x', 'y', 'z']);
    public int ReadOnlySpan() => Middle([1, 5, 9]);
    public int JaggedArray() => Jagged([[2, 4], [6]]);
    public string ArrayOfLists() => Lists([["a", "b"], ["c"]]);
    public int SequenceOfArrays() => RowSize([[1, 2], [], [3]]);
    public string SingleParamsLiteral() => Pack(["a", "b", "c"]);
    public string EmptyFirstArgument() => Pair([], [7, 9]);
    public string StringSpread() => ArrayInfo([.."abc"]);

    public string ArraySpread()
    {
        int[] values = [8, 9];
        return ArrayInfo([..values]);
    }

    public string EmptyListSpread()
    {
        List<string> names = [];
        return ArrayInfo([..names]);
    }

    public string MixedSpread()
    {
        int[] values = [3, 5];
        return ArrayInfo([1L, ..values, 7]);
    }

    public int SpanSpread()
    {
        ReadOnlySpan<int> values = [2, 4, 6];
        return Middle([1, ..values, 8]);
    }
}
