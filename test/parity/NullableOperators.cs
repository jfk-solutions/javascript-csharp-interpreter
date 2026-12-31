public class NullableOperators
{
    private int? Number(int? input) => input;
    private long? Wide(long? input) => input;
    private decimal? Amount(decimal? input) => input;
    private string Mark(bool? input) => input == null ? "-" : input == true ? "T" : "F";

    public int Addition() => (Number(4) + Number(5)) ?? -1;
    public int MissingLeft() => (Number(null) + 2) ?? -1;
    public int MissingRight() => (4 - Number(null)) ?? -1;
    public bool MissingProduct() => !(Number(null) * Number(0)).HasValue;
    public int Division() => (Number(11) / Number(4)) ?? -1;
    public int SkippedDivision() => (Number(null) / Number(0)) ?? -1;
    public int SkippedOverflow() => checked(Number(int.MaxValue) + Number(null)) ?? -1;
    public int CheckedOverflow() => checked(Number(int.MaxValue) + Number(1)) ?? -1;
    public int UnaryMinus() => -Number(null) ?? 6;
    public int BitwiseComplement() => ~Number(3) ?? 6;
    public int ShiftByNull() => (Number(3) << Number(null)) ?? -1;
    public bool EqualNulls() => Number(null) == Number(null);
    public bool DifferentFromZero() => Number(null) != Number(0);
    public bool LessThanValue() => Number(null) < Number(1);
    public bool GreaterThanNull() => Number(1) > Number(null);
    public bool TwoNullsOrdered() => Number(null) <= Number(null);
    public bool ValueComparison() => Number(7) >= Number(7);
    public bool WideDifference() => Wide(9007199254740993L) - Wide(9007199254740992L) == 1L;
    public bool WideMissing() => (Wide(null) % 4L).HasValue;
    public decimal DecimalProduct() => (Amount(1.20m) * Amount(3.0m)) ?? -1m;
    public decimal DecimalMissing() => (Amount(1.20m) / Amount(null)) ?? -1m;
    public int UnwrapValue() => (Number(3) + Number(4))!.Value;

    public int CompoundValue()
    {
        int? n = 4;
        n += Number(3);
        return n ?? -1;
    }

    public int CompoundMissing()
    {
        int? n = 4;
        n *= Number(null);
        return n ?? -1;
    }

    public int IncrementValue()
    {
        int? n = 4;
        var old = n++;
        return (old * 10 + n) ?? -1;
    }

    public bool DecrementMissing()
    {
        int? n = null;
        var result = --n;
        return !result.HasValue && !n.HasValue;
    }

    public int EvaluateRightSide()
    {
        int calls = 0;
        var result = Number(null) + ++calls;
        return result.HasValue ? -1 : calls;
    }

    public string BooleanNot()
    {
        bool? n = null, t = true, f = false;
        return Mark(!n) + Mark(!t) + Mark(!f);
    }

    public string BooleanAnd()
    {
        bool? n = null, t = true, f = false;
        return Mark(n & n) + Mark(n & t) + Mark(n & f)
             + Mark(t & n) + Mark(t & t) + Mark(t & f)
             + Mark(f & n) + Mark(f & t) + Mark(f & f);
    }

    public string BooleanOr()
    {
        bool? n = null, t = true, f = false;
        return Mark(n | n) + Mark(n | t) + Mark(n | f)
             + Mark(t | n) + Mark(t | t) + Mark(t | f)
             + Mark(f | n) + Mark(f | t) + Mark(f | f);
    }

    public string BooleanXor()
    {
        bool? n = null, t = true, f = false;
        return Mark(n ^ n) + Mark(n ^ t) + Mark(n ^ f)
             + Mark(t ^ n) + Mark(t ^ t) + Mark(t ^ f)
             + Mark(f ^ n) + Mark(f ^ t) + Mark(f ^ f);
    }
}
