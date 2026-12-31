public class DecimalArithmetic
{
    // Keep arithmetic out of the compiler's constant folding pass.
    private decimal D(decimal value) => value;

    public decimal Sum() => D(0.1m) + 0.2m;
    public decimal MixedScale() => D(2.40m) + 1.0060m;
    public decimal Negative() => D(-2.50m) - 0.075m;
    public decimal Cancel() => D(1729.0000m) - 1729m;
    public decimal FullPrecision() => D(9007199254740993m) + 0.000000000001m;
    public decimal IntegerPromotion() => D(1.50m) + 9007199254740993L;
    public decimal UnsignedPromotion() => D(0.5m) + 18446744073709551615UL;
    public decimal Product() => D(1.20m) * -3.00m;
    public decimal WideProduct() => D(12345678901234m) * 98765432109876m;
    public decimal ReducedProduct() => D(1.234567890123456789m) * 7.6543210987654321m;
    public decimal TinyProduct() => D(1E-28m) * 0.1m;
    public decimal UnderflowScale() => D(1E-28m) * -3E-28m;
    public decimal ZeroWideProduct() => D(0.000m) * 4294967296m;
    public bool NegativeCancellation() => decimal.IsNegative(D(1.0m) - 1m);
    public bool NegativeScaledZero() => decimal.IsNegative(D(0m) - 0.000m);
    public decimal HalfEvenDown() => D(5E-28m) * 0.5m;
    public decimal HalfEvenUp() => D(7E-28m) * 0.5m;
    public decimal DivideExactly() => D(12.00m) / 3m;
    public decimal DivideScaled() => D(12.000m) / 3.0m;
    public decimal DivideFractions() => D(0.0600m) / 0.008m;
    public decimal DivideTerminating() => D(1m) / 128m;
    public decimal DivideRecurring() => D(1m) / 3m;
    public decimal DivideRoundUp() => D(-2m) / 3m;
    public decimal DivideLarge() => D(decimal.MaxValue) / 10m;
    public decimal DivideNegativeScale() => D(1m) / 0.00000010m;
    public decimal DivideRoundedCarry() => D(decimal.MaxValue) / 2m;
    public decimal DivideTiny() => D(1E-28m) / 2m;
    public decimal DivideZero() => D(0.000m) / 1.2m;
    public decimal DivideByZero() => D(1m) / D(0m);
    public decimal Remainder() => D(-10.500m) % 3.25m;
    public decimal RemainderNegativeDivisor() => D(11m) % -1.20m;
    public decimal RemainderSmaller() => D(1.0m) % 2.000m;
    public decimal RemainderExact() => D(-2m) % 0.25m;
    public decimal RemainderByZero() => D(1m) % D(0m);
    public decimal Maximum() => decimal.MaxValue;
    public decimal Minimum() => decimal.MinValue;
    public decimal NegateMinimum() => -D(decimal.MinValue);
    public decimal NearMaximum() => D(decimal.MaxValue) - 0.5m;
    public decimal RoundAtMaximum() => D(decimal.MaxValue) + 0.4m;
    public decimal OverflowAdd() => checked(D(decimal.MaxValue) + 0.5m);
    public decimal OverflowSubtract() => unchecked(D(decimal.MinValue) - 1m);
    public decimal OverflowMultiply() => unchecked(D(decimal.MaxValue) * 2m);
    public decimal OverflowDivide() => D(decimal.MaxValue) / 0.1m;
    public decimal Compound() { decimal n = 3.00m; n += 1; n /= 8m; return n; }
    public decimal Increment() { decimal n = 0.5000m; return ++n; }
    public bool EqualDifferentScale() => D(10m) == 10.0000m;
    public bool UnequalLowDigits() => D(1.0000000000000000000000000001m) != 1m;
    public bool NegativeComparison() => D(-9007199254740993m) < -9007199254740992L;
    public bool AboveUInt64() => D(18446744073709551615.01m) > ulong.MaxValue;
}
