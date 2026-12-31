public class DecimalConversions
{
    private decimal D(decimal value) => value;

    public decimal FromLong() { long n = long.MinValue; return (decimal)n; }
    public decimal FromUnsigned() { ulong n = ulong.MaxValue; return (decimal)n; }
    public decimal FromDouble() { double n = 0.125; return (decimal)n; }
    public long ToLong() => checked((long)D(-9223372036854775808.9m));
    public ulong ToUnsigned() => checked((ulong)D(18446744073709551615.9m));
    public int ToInt() => (int)D(-4.99m);
    public uint ToUInt() => (uint)D(-0.99m);
    public byte ToByte() => checked((byte)D(255.99m));
    public sbyte ToSByte() => checked((sbyte)D(-128.99m));
    public int OverflowInt() => checked((int)D(2147483648m));
    public uint OverflowUInt() => unchecked((uint)D(-1m));
    public long OverflowLong() => unchecked((long)D(9223372036854775808m));
    public ulong OverflowUnsigned() => checked((ulong)D(18446744073709551616m));
    public byte OverflowByte() => unchecked((byte)D(256m));
    public double ToDouble() => (double)D(-12.125m);
    public decimal FromBits() => new decimal(123400, 0, 0, true, 4);
    public int[] BitsScaled() => decimal.GetBits(123.4500m);
    public int[] BitsWide() => decimal.GetBits(-123456789012345678901234.5678m);
    public int[] BitsMaximum() => decimal.GetBits(decimal.MaxValue);
    public int[] BitsTiny() => decimal.GetBits(1E-28m);
    public int[] BitsNegativeZero() => decimal.GetBits(-0.00m);
    public int[] BitsQuotient() => decimal.GetBits(D(5.000m) / 2.0m);
    public int[] BitsRemainder() => decimal.GetBits(D(-2m) % 0.25m);
}
