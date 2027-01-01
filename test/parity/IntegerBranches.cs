using System;
using System.Linq;

public class IntegerBranches
{
    private static int Scale(int n) => 11 - (n < 0 ? -n : n) * 3;
    private static int Blend(int n) => (n < 0 ? n + 4 : n - 4) + (n == 0 ? 1 : n * 2);
    private static int Mask(int n) => (n < 0 ? ~n : n) & ((n & 1) == 0 ? 15 : 255);
    private static int Flags(int n) => ((n & 2) != 0 ? 64 : 32) | (n == 0 ? 1 : n ^ 7);
    private static int Shift(int n) => (n < 0 ? -8 : 8) >> (n == 0 ? 32 : 2);
    private static int UnsignedShift(int n) => (n < 0 ? n : -n) >>> (n == 0 ? 0 : 28);
    private static int Classify(int n) => n < 0 ? n < -4 ? -2 : -1 : n > 4 ? 2 : n == 0 ? 0 : 1;
    private static int Decide(int n) => (n < 0 ? n < -2 : n > 2) ? n * 2 : n;
    private static int Guard(int n) => n == 0 ? -1 : 63 / n;
    private static int Denominator(int n) => 95 / (n == 0 ? 1 : n);
    private static int Remainder(int n) => n != 0 ? -23 % n : 10;
    private static int CheckedStep(int n) => checked(n == int.MaxValue ? 0 : n + 1);
    private static int Wrap(int n) => unchecked(n > 0 ? n + 1 : n - 1);
    private static bool Divisible(int n) => n == 0 ? false : 60 % n == 0;
    private static bool Match(int n) => n < 0 ? (n & 1) != 0 : n > 0 && (n & 1) == 0;
    private static int Route(int n) => Match(n) ? Scale(n) : Guard(n);
    private static int ChooseArgument(int n) => Scale(n < 0 ? n + 1 : n - 1);

    public int[] Arithmetic() => [Scale(-4), Scale(0), Scale(9)];
    public int[] BothOperands() => [Blend(-7), Blend(0), Blend(5)];
    public int[] AndMask() => [Mask(-257), Mask(-34), Mask(65), Mask(32)];
    public int[] OrXor() => [Flags(0), Flags(1), Flags(2), Flags(12)];
    public int[] ShiftCount() => [Shift(-2), Shift(0), Shift(4)];
    public int[] LogicalShift() => [UnsignedShift(-1), UnsignedShift(0), UnsignedShift(3)];
    public int[] NestedArms() => [Classify(-5), Classify(-4), Classify(0), Classify(4), Classify(5)];
    public int[] ConditionalCondition() => [Decide(-3), Decide(-2), Decide(2), Decide(3)];
    public int[] GuardedDivision() => [Guard(0), Guard(4), Guard(-4)];
    public int[] ConditionalDivisor() => [Denominator(0), Denominator(4), Denominator(-4)];
    public int[] GuardedRemainder() => [Remainder(0), Remainder(-5), Remainder(5)];
    public int[] SkippedOverflow() => [CheckedStep(int.MaxValue), CheckedStep(2)];
    public int[] UncheckedLimits() => [Wrap(int.MaxValue), Wrap(int.MinValue)];
    public bool BooleanExpression() => !Divisible(0) && Divisible(-4) && !Divisible(7);
    public bool BooleanMethods() => Match(-3) && !Match(-2) && !Match(0) && Match(2);
    public int[] HelperArms() => [Route(-3), Route(0), Route(2), Route(5)];
    public int[] HelperArgument() => [ChooseArgument(-2), ChooseArgument(0), ChooseArgument(4)];

    public int[] SelectBranches() =>
        new[] { -3, 0, 4, -2 }.Select(n => n == 0 ? 42 : 12 / n).ToArray();

    public int[] SelectHelpers() =>
        new[] { -5, -2, 0, 3, 6 }.Select(n => Match(n) ? Scale(n) : Guard(n)).ToArray();

    public int[] SelectCaptured()
    {
        int threshold = 2;
        var result = new[] { 1, 2, 3, 4 }.Select(n => n > threshold ? n + 3 : n - 3);
        threshold = 3;
        return result.ToArray();
    }

    public int[] SelectedEffects()
    {
        int count = 0, n = 2;
        int a = (n++ == 2 ? ++count : count += 10) + n;
        int b = (n++ == 2 ? ++count : count += 10) + n;
        return [a, b, count, n];
    }

    public int SelectedZeroDivision()
    {
        int n = 0;
        return n > 0 ? 1 : 12 / n;
    }

    public int SelectedOverflow()
    {
        int n = int.MaxValue;
        return checked(n > 0 ? n + 1 : 0);
    }
}
