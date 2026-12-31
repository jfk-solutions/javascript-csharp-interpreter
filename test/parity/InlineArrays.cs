using System;
using System.Runtime.CompilerServices;

public class InlineArrays
{
    public int[] Spread()
    {
        var buffer = Sequence();
        return [0, ..buffer, 5];
    }

    public int[] AliasesAcrossAssignment()
    {
        var buffer = Sequence();
        ref int first = ref buffer[0];
        ref int last = ref buffer[3];
        Span<int> view = buffer;
        ParityInlineFour next = default;
        next[2] = 9;
        buffer = next;
        int reset = last;
        first = 41;
        last = 43;
        return new[] { reset, view[0], buffer[3], view[2], next[3] };
    }

    public int[] NestedAliases()
    {
        ParityInlineRows rows = default;
        ref int end = ref rows[1][3];
        rows[1] = Sequence();
        int observed = end;
        rows = default;
        end = 7;
        return new[] { observed, rows[1][3] };
    }

    private ParityInlineFour Sequence()
    {
        ParityInlineFour values = default;
        for (int i = 0; i < 4; i++) values[i] = i + 1;
        return values;
    }

    public int[] ZeroInitializers()
    {
        ParityInlineFour first = default;
        var second = new ParityInlineFour();
        return new[] { first[0], first[3], second[0], second[3] };
    }

    public int[] IndexedUpdates()
    {
        var values = Sequence();
        int i = 1;
        values[i++] += 5;
        int previous = values[i]++;
        return new[] { i, previous, values[1], values[2] };
    }

    public int[] FromEnd()
    {
        var values = Sequence();
        int offset = 2;
        values[^offset] = 9;
        return new[] { values[^1], values[2], values[^4] };
    }

    public bool NegativeRead()
    {
        var values = Sequence();
        int index = -1;
        try { _ = values[index]; }
        catch (IndexOutOfRangeException) { return true; }
        return false;
    }

    public bool PastEndWrite()
    {
        var values = Sequence();
        int index = 4;
        try { values[index] = 9; }
        catch (IndexOutOfRangeException) { return values[3] == 4; }
        return false;
    }

    public int[] LocalCopy()
    {
        var values = Sequence();
        var copy = values;
        values[0] = 7;
        copy[3] = 8;
        return new[] { values[0], copy[0], values[3], copy[3] };
    }

    private int ChangeCopy(ParityInlineFour values) => ++values[1];
    private void ChangeOriginal(ref ParityInlineFour values) => values[1] += 5;

    public int[] ParameterPassing()
    {
        var values = Sequence();
        int changed = ChangeCopy(values);
        int original = values[1];
        ChangeOriginal(ref values);
        return new[] { changed, original, values[1] };
    }

    public int[] FirstFieldAlias()
    {
        var values = Sequence();
        values[0] = 8;
        int first = values.ReadFirst();
        values.WriteFirst(5);
        return new[] { first, values[0], values[1] };
    }

    public int[] ElementReference()
    {
        var values = Sequence();
        int index = 1;
        ref int item = ref values[index++];
        item += 7;
        return new[] { index, values[1], values[2] };
    }

    public int[] WritableSpan()
    {
        var values = Sequence();
        Span<int> view = values;
        view[1] = 9;
        values[2] = 8;
        return new[] { view.Length, values[1], view[2] };
    }

    public int[] ReadOnlyView()
    {
        var values = Sequence();
        ReadOnlySpan<int> view = values;
        values[3] = 7;
        return new[] { view.Length, view[0], view[3] };
    }

    public int[] RangeView()
    {
        var values = Sequence();
        var middle = values[1..^1];
        middle[0] = 8;
        values[2] = 7;
        return new[] { middle.Length, values[1], middle[1] };
    }

    public int[] OpenRanges()
    {
        var values = Sequence();
        return new[] { values[..].Length, values[..2].Length, values[3..][0], values[2..2].Length };
    }

    public int ForeachOrder()
    {
        var values = Sequence();
        int result = 0;
        foreach (int value in values) result = result * 10 + value;
        return result;
    }

    public int[] ForeachReference()
    {
        var values = Sequence();
        foreach (ref int value in values) value *= 2;
        return new[] { values[0], values[1], values[2], values[3] };
    }

    public int[] GenericElements()
    {
        ParityInlineTriple<int> values = default;
        values[0] = 3;
        values[^1] = 5;
        return new[] { values[0], values[1], values[2] };
    }

    public int[] StructCopies()
    {
        ParityInlineTriple<ParityInlineCell> cells = default;
        cells[1].Value = 7;
        var copy = cells;
        copy[1].Value++;
        return new[] { cells[0].Value, cells[1].Value, copy[1].Value, copy[2].Value };
    }

    public int[] NestedRows()
    {
        ParityInlineRows rows = default;
        rows[1] = Sequence();
        rows[0][1] = 5;
        var copy = rows;
        copy[1][1] = 8;
        return new[] { rows[0][1], rows[1][1], copy[1][1] };
    }
}

[InlineArray(4)]
public struct ParityInlineFour
{
    private int _element0;
    public int ReadFirst() => _element0;
    public void WriteFirst(int value) => _element0 = value;
}

public static class ParityInlineSizes
{
    public const int Pair = 2;
}

[InlineArray(ParityInlineSizes.Pair + 1)]
public struct ParityInlineTriple<T>
{
    private T _element0;
}

public struct ParityInlineCell
{
    public int Value;
}

[InlineArray(2)]
public struct ParityInlineRows
{
    private ParityInlineFour _element0;
}
