namespace Syntax.Arithmetic;

public interface INumber<T> where T : INumber<T>
{
    static abstract T operator +(T left, T right);
    static abstract explicit operator int(T value);
}

public readonly struct Count(int value) : INumber<Count>
{
    public int Value => value;
    static Count INumber<Count>.operator +(Count a, Count b) => new(a.Value + b.Value);
    static explicit INumber<Count>.operator int(Count count) => count.Value;
}

public struct Bits
{
    private int value;
    public Bits(int n) => value = n;

    public static implicit operator Bits(int n) => new(n);
    public static explicit operator byte(Bits n) => (byte)n.value;
    public static explicit operator checked byte(Bits n) => checked((byte)n.value);
    public static Bits operator +(Bits a) => a;
    public static Bits operator -(Bits a) => -a.value;
    public static Bits operator checked -(Bits a) => checked(-a.value);
    public static Bits operator ~(Bits a) => ~a.value;
    public static bool operator !(Bits a) => a.value == 0;
    public static bool operator true(Bits a) => a.value != 0;
    public static bool operator false(Bits a) => a.value == 0;
    public static Bits operator ++(Bits a) => a.value + 1;
    public static Bits operator --(Bits a) => a.value - 1;
    public static Bits operator +(Bits a, Bits b) => a.value + b.value;
    public static Bits operator checked +(Bits a, Bits b) => checked(a.value + b.value);
    public static Bits operator -(Bits a, Bits b) => a.value - b.value;
    public static Bits operator *(Bits a, Bits b) => a.value * b.value;
    public static Bits operator /(Bits a, Bits b) => a.value / b.value;
    public static Bits operator %(Bits a, Bits b) => a.value % b.value;
    public static Bits operator &(Bits a, Bits b) => a.value & b.value;
    public static Bits operator |(Bits a, Bits b) => a.value | b.value;
    public static Bits operator ^(Bits a, Bits b) => a.value ^ b.value;
    public static Bits operator <<(Bits a, int n) => a.value << n;
    public static Bits operator >>(Bits a, int n) => a.value >> n;
    public static Bits operator >>>(Bits a, int n) => a.value >>> n;
    public static bool operator ==(Bits a, Bits b) => a.value == b.value;
    public static bool operator !=(Bits a, Bits b) => a.value != b.value;
    public static bool operator >(Bits a, Bits b) => a.value > b.value;
    public static bool operator <(Bits a, Bits b) => a.value < b.value;
    public static bool operator >=(Bits a, Bits b) => a.value >= b.value;
    public static bool operator <=(Bits a, Bits b) => a.value <= b.value;
    public override bool Equals(object? other) => other is Bits b && this == b;
    public override int GetHashCode() => value;

    public void operator ++() => value++;
    public void operator --() => value--;
    public void operator +=(int n) => value += n;
    public void operator -=(int n) => value -= n;
    public void operator *=(int n) => value *= n;
    public void operator /=(int n) => value /= n;
    public void operator %=(int n) => value %= n;
    public void operator &=(int n) => value &= n;
    public void operator |=(int n) => value |= n;
    public void operator ^=(int n) => value ^= n;
    public void operator <<=(int n) => value <<= n;
    public void operator >>=(int n) => value >>= n;
    public void operator >>>=(int n) => value >>>= n;
}
