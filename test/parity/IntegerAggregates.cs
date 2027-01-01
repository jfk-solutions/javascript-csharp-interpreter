using System;
using System.Linq;

public class IntegerAggregates
{
    public int EmptySum() => Array.Empty<int>().Sum();
    public int SignedSum() => new[] { -30, 8, 11, -7, 46 }.Sum();
    public int PositiveOverflow() => new[] { int.MaxValue, 1, -1 }.Sum();
    public int NegativeOverflow() => new[] { int.MinValue, -1, 1 }.Sum();
    public int ReorderedSum() => new[] { int.MaxValue, -1, 1 }.Sum();
    public int UncheckedSumStillThrows() => unchecked(new[] { int.MaxValue, 2 }.Sum());
    public int CheckedAfterSum() => checked(new[] { int.MaxValue - 1, 1 }.Sum() + 1);
    public int CheckedSelector() => new[] { 1, int.MaxValue }.Sum(n => checked(n + 1));
    public int UncheckedSelector() => new[] { int.MaxValue }.Sum(n => unchecked(n + 1));
    public long WidenedSelector() => new[] { int.MaxValue, 2 }.Sum(n => (long)n);
    public long WideCancellation() => new long[] { 9007199254740993L, -9007199254740992L, 7L }.Sum();
    public long WideOverflow() => new long[] { long.MaxValue, 1, -1 }.Sum();
    public long WideUnderflow() => Enumerable.Sum(new long[] { long.MinValue, -1, 1 });
    public long WideRetained() => new long[] { long.MaxValue, -5, 2 }.Sum();

    public double AverageUsesLong() => new[] { int.MaxValue, int.MaxValue - 1 }.Average();
    public double AverageSigned() => Enumerable.Average(new[] { -12, 3, 5, 2 });
    public double AverageWideOverflow() => new long[] { long.MaxValue, 1 }.Average();
    public double AverageWideCancellation() => new long[] { 9007199254740993L, -9007199254740992L }.Average();
    public double AverageSelector() => new[] { 1, 2, 4, 9 }.Average(n => n * n);
    public bool AverageEmpty()
    {
        try { _ = Array.Empty<int>().Average(); }
        catch (InvalidOperationException) { return true; }
        return false;
    }

    public int NullSum() => new int?[] { null, null }.Sum() ?? -1;
    public int NullableOverflow() => new int?[] { int.MaxValue, null, 2 }.Sum() ?? 0;
    public long NullableLongSum() => new long?[] { null, 9007199254740993L, 17 }.Sum() ?? 0;
    public bool NullAverage() => new long?[] { null, null }.Average() == null;
    public double NullableAverage() => new int?[] { 7, null, 2, null }.Average() ?? -1;
    public double NullableSelector() => new[] { 0, 3, 0, 8 }.Average(n => n == 0 ? (int?)null : n) ?? -1;

    public int FilteredProjection() => Enumerable.Range(-4, 10).Where(n => (n & 1) != 0).Sum(n => n * 3);
    public double FilteredAverage() => Enumerable.Range(1, 10).Where(n => n % 3 == 0).Average(n => 2 * n - 1);
    public int FilteredOverflow() => new[] { int.MaxValue, -8, 2 }.Where(n => n > 0).Sum();
    public int FilterBeforeCheckedSelector() =>
        new[] { int.MaxValue, -3, 5 }.Where(n => n < 10).Sum(n => checked(n + 2));

    public int[] CapturedThreshold()
    {
        int threshold = 1, scale = 2;
        var source = Enumerable.Range(0, 6).Where(n => n >= threshold).Select(n => n * scale);
        int before = source.Sum();
        threshold = 3;
        scale = -4;
        return [before, source.Sum()];
    }

    public int[] SelectorOverflowOrder()
    {
        int visited = 0;
        try
        {
            _ = new[] { int.MaxValue, 1, -1 }.Sum(n => { visited++; return n; });
        }
        catch (OverflowException) { return [1, visited]; }
        return [0, visited];
    }

    public int[] PredicateOrder()
    {
        int trace = 0;
        int total = Enumerable.Range(1, 4)
            .Where(n => { trace = trace * 10 + n; return n % 2 == 0; })
            .Sum(n => { trace = trace * 10 + 9; return n; });
        return [total, trace];
    }
}
