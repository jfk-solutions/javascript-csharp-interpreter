// Keep boundary operands in locals so both runtimes perform the operation.
public class IntegerArithmetic
{
    public long AbsMinimum() { long n = long.MinValue; return System.Math.Abs(n); }
    public long AbsWide() => System.Math.Abs(-9007199254740993L);
    public long ClampWide() => System.Math.Clamp(long.MaxValue, 0L, 9007199254740993L);
    public ulong UnsignedMaximum() => System.Math.Max(ulong.MaxValue, ulong.MaxValue - 1);
    public long SignedMinimum() => System.Math.Min(-9007199254740993L, -9007199254740992L);
    public int SignWide() => System.Math.Sign(long.MinValue);
    public long ReturnWidth() => System.Math.Min(1L, 2L) << 40;
    public int IntModuloMinimum() { int n = int.MinValue; return unchecked(n % -1); }
    public long BeyondDoublePrecision() { long n = 9007199254740992L; return n + 1; }
    public ulong UnsignedProduct() { ulong n = 4294967295UL; return n * n; }
    public long SignedProduct() { long n = 3037000499L; return checked(n * n); }
    public long MixedProduct() { int n = -2147483647; uint m = 4294967295U; return n * m; }
    public long SignedWrap() { long n = long.MaxValue; return unchecked(n + 1L); }
    public long SignedUnderflow() { long n = long.MinValue; return unchecked(n - 1); }
    public ulong UnsignedWrap() { ulong n = ulong.MaxValue; return unchecked(n + 1UL); }
    public ulong UnsignedUnderflow() { ulong n = 0UL; return unchecked(n - 1UL); }
    public long NegateMinimum() { long n = long.MinValue; return unchecked(-n); }
    public long MultiplyWrap() { long n = long.MaxValue; return unchecked(n * n); }
    public long CheckedAdd() { long n = long.MaxValue; return checked(n + 1); }
    public long CheckedSubtract() { long n = long.MinValue; return checked(n - 1); }
    public long CheckedMultiply() { long n = 3037000500L; return checked(n * n); }
    public long CheckedNegation() { long n = long.MinValue; return checked(-n); }
    public ulong CheckedUnsignedAdd() { ulong n = ulong.MaxValue; return checked(n + 1UL); }
    public ulong CheckedUnsignedSubtract() { ulong n = 0; checked { return --n; } }
    public ulong CheckedUnsignedProduct() { ulong n = 4294967296UL; return checked(n * n); }
    public long Increment() { long n = long.MaxValue; unchecked { ++n; } return n; }
    public long CheckedIncrement() { long n = long.MaxValue; checked { n++; } return n; }
    public ulong CompoundMultiply() { ulong n = ulong.MaxValue; unchecked { n *= 2UL; } return n; }
    public long Divide() { long n = -9007199254740995L; return n / 3; }
    public long Remainder() { long n = -9007199254740995L; return n % 3; }
    public ulong UnsignedDivide() { ulong n = ulong.MaxValue; return n / 7UL; }
    public ulong UnsignedRemainder() { ulong n = ulong.MaxValue; return n % 7UL; }
    public long DivideByZero() { long zero = 0; return 3L / zero; }
    public ulong ModuloByZero() { ulong zero = 0; return 3UL % zero; }
    public long DivideMinimum() { long n = long.MinValue; return unchecked(n / -1L); }
    public long ModuloMinimum() { long n = long.MinValue; return unchecked(n % -1L); }
    public long SignedShift() { long n = long.MinValue; return n >> 37; }
    public long LogicalShift() { long n = long.MinValue; return n >>> 1; }
    public ulong UnsignedShift() { ulong n = ulong.MaxValue; return n >> 1; }
    public long LargeShiftCount() { long n = 5L; return n << 105; }
    public ulong NegativeShiftCount() { ulong n = 1UL; return n << -1; }
    public ulong CompoundShift() { ulong n = 3UL; n <<= 60; return n; }
    public long Invert() { long n = 1L << 46; return ~n; }
    public ulong Bitwise() {
        ulong mask = 0xFFFF_0000_0000_00FFUL;
        ulong n = 0xBEEF_1234_5678_9ABCUL;
        return (n & mask) ^ (1UL << 39) | 1UL;
    }
}
