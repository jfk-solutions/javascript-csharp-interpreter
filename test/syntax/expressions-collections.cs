using System;
using System.Collections.Generic;
using Bcl = System;

namespace Syntax.Expressions;

public record Reading(string Name, int Value);

public class Samples
{
    public List<int> Counts { get; } = new();
    public Dictionary<int, Reading> Channels { get; } = new();

    public object Describe(int[] source, int index)
    {
        int[] digits = { 1, 2, 3 };
        var pair = new[] { index, source.Length };
        int[,] matrix = new int[2, 2] { { 1, 2 }, { 3, 4 } };
        var square = new[,] { { 1, 2 }, { 3, 4 } };
        int[][] nested = new int[][] { [1], [2, 3] };
        var buffer = new int[index + 1];
        (string Label, double Value)[] measurements = new (string, double)[] { ("A", 3.5) };
        var last = digits[^1];
        var prefix = source[..index];
        var suffix = source[index..];
        var middle = source[1..^1];
        var copy = source[..];
        List<int> all = [with(capacity: source.Length + 1), ..prefix, last, ..suffix];
        var grouped = new Dictionary<int, int> { { 1, 8 }, { 2, 13 } };
        var named = new Dictionary<int, string> { [0] = "off", [1] = "on" };
        Reading first = new("A", matrix[0, 0]);
        var next = first with { Value = square[1, 1] };
        var child = new Samples
        {
            Counts = { 1, 3, 5 },
            Channels = { [0] = first, [1] = next }
        };
        var row = new { next.Name, Total = child.Counts.Count, child };
        var changed = row with { Total = 4 };
        var tuple = (index, Reading: next, Count: all.Count);
        (int start, int end) = (index, index + 1);
        (start, end) = (end, start);
        var (key, _, count) = tuple;
        return new { key, count, changed, Type = typeof(Dictionary<,>), Label = nameof(Dictionary<,>) };
    }

    public object Names()
    {
        Bcl::Collections.Generic.List<string?> names = new();
        global::System.Collections.Generic.Dictionary<string, List<int[]>> table = new();
        var empty = Array.Empty<(int Key, string Label)>();
        return (names, table, empty, sizeof(decimal), typeof(List<int[]>));
    }
}
