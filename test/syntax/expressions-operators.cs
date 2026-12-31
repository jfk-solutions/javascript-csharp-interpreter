#nullable enable
namespace Syntax.Expressions;

public class Operators
{
    public int Revision { get; set => field = value >= 0 ? value : throw new System.ArgumentException(); }

    public int Adjust(int x, int y, bool flag)
    {
        int n = (+x + -y) * (y - x) / 2 % 7;
        int mask = (~x & y) ^ (x | y);
        n = (mask << 3) | (x >> 2) | (y >>> 1);
        n += x;
        n -= y;
        n *= 2;
        n /= 3;
        n %= 7;
        n &= 255;
        n |= 4;
        n ^= mask;
        n <<= 1;
        n >>= 2;
        n >>>= 1;
        int old = n++ + n--;
        int next = ++n - --n;
        bool inside = x >= 0 && x < 10 || y > 1 && y <= 3;
        bool changed = (old != next) ^ (inside == flag);
        bool active = (changed & true) | (!flag & false);
        this.Revision = active ? checked(next + 1) : unchecked((int)0xffff_ffffu);
        return n;
    }

    public int? Update(Operators? target, int[]? rows, object? item)
    {
        var known = item is Operators;
        var prior = item as Operators;
        target ??= prior;
        target?.Revision = rows?[0] ?? 0;
        rows?[0] += target?.Revision ?? 1;
        var text = target?.ToString()?.Trim();
        _ = known ? prior!.Revision : default(int);
        return text is null ? default : target?.Revision;
    }
}

public class Detail : Operators
{
    public override string ToString() => base.ToString() + ":" + Revision;
}

public record Measure(int Value);
public record SensorMeasure(int Value, string Unit) : Measure(Value)
{
    public string Description => Value switch
    {
        0 => "zero",
        < 0 => "negative",
        _ => "positive"
    };
}
