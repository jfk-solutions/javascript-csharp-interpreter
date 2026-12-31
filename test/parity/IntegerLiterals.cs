public class IntegerLiterals
{
    private string Tag(int value) => "int";
    private string Tag(uint value) => "uint";
    private string Tag(long value) => "long";
    private string Tag(ulong value) => "ulong";
    private string Tag(double value) => "double";

    public long SignedMaximum() => 9_223_372_036_854_775_807L;
    public long SignedMinimum() => -9_223_372_036_854_775_808L;
    public ulong UnsignedMaximum() => 18_446_744_073_709_551_615UL;
    public ulong HighBit() => 0x8000_0000_0000_0000;
    public long Binary() => 0b1_0000_0000_0000_0000_0000_0000_0000_0000_0000_0000_0000_0000_0000_0001L;
    public string DefaultInt() => Tag(42);
    public string DefaultUnsigned() => Tag(2147483648);
    public string DefaultLong() => Tag(4294967296);
    public string DefaultUnsignedLong() => Tag(9223372036854775808);
    public string DecimalMinInt() => Tag(-2147483648);
    public string DecimalMinLong() => Tag(-9223372036854775808);
    public string SmallLong() => Tag(1L);
    public string SmallUnsignedLong() => Tag(1UL);
    public string SmallUnsigned() => Tag(1u);
    public string LongSuffixAtHighBit() => Tag(0x8000_0000_0000_0000L);
    public string UnsignedSuffixAbove32() => Tag(0x1_0000_0000U);
    public string ReverseSuffix() => Tag(0xffLu);
    public string MixedSignedUnsigned() { int n = 1; uint m = 2; return Tag(n + m); }
    public string FractionTag() => Tag(1L / 2.0);
    public string WholeDivisionTag() => Tag(5UL / 2UL);
}
