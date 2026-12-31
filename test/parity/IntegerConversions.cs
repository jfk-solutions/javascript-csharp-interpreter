public class IntegerConversions
{
    public long SignExtend() { int n = -123; return (long)n; }
    public ulong ZeroExtend() { uint n = uint.MaxValue; return (ulong)n; }
    public ulong ReinterpretNegative() { long n = -2; return unchecked((ulong)n); }
    public long ReinterpretHighBit() { ulong n = 1UL << 63; return unchecked((long)n); }
    public long CheckedFromUnsigned() { ulong n = ulong.MaxValue; return checked((long)n); }
    public ulong CheckedFromSigned() { long n = -1; return checked((ulong)n); }
    public int NarrowSigned() { ulong n = 0xFEDC_BA98_8765_4321UL; return unchecked((int)n); }
    public uint NarrowUnsigned() { long n = long.MinValue + 37; return unchecked((uint)n); }
    public byte NarrowByte() { long n = long.MaxValue - 1; return unchecked((byte)n); }
    public short NarrowShort() { ulong n = ulong.MaxValue; return unchecked((short)n); }
    public int CheckedNarrow() { long n = 2147483648L; return checked((int)n); }
    public ulong NativeUnsigned() { nuint n = 17; return (ulong)n; }
    public long NativeSigned() { nint n = -23; return (long)n; }
    public long ToNativeAndBack() { long n = -2147483647L; return (long)(nint)n; }
    public ulong ToNativeUnsignedAndBack() { ulong n = 4294967295UL; return (ulong)(nuint)n; }
    public long TruncateNegative() { double n = -17.875; return (long)n; }
    public ulong TruncatePositive() { double n = 17.875; return (ulong)n; }
    public double FloatingDivision() { long n = 21; return n / 4.0; }
    public double FloatingDividend() { ulong n = 8; return 17.0 / n; }
    public double CastBeforeDivide() { long n = -19; return (double)n / 4; }
    public double CastAfterDivide() { long n = -19; return (double)(n / 4); }
}
