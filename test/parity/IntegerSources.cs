using System;
using System.Linq;
using System.Text.Json;

// A count of 40 distinguishes an Int32 shift (count masked to 8) from
// an Int64 shift, even when the operand fits in a single byte.
public class IntegerSources
{
    public long Conditional() { bool flag = true; return (flag ? 1L : 2L) << 40; }
    public long WiderArm() { bool flag = true; return (flag ? 1 : 2L) << 40; }
    public long CoalesceLeft() { long? n = 1; return (n ?? 2) << 40; }
    public long CoalesceRight() { long? n = null; return (n ?? 2) << 40; }
    public long SwitchArm() { int n = 1; return (n switch { 1 => 2L, _ => 0L }) << 40; }
    public long ArrayIndex() => new long[] { 1L }[0] << 40;
    public long Aggregate() => new long[] { 1, 2 }.Sum() << 40;
    public long AggregateStatic() => Enumerable.Sum(new long[] { 1, 2 }) << 40;
    public long AggregateProjection() => new int[] { 1, 2 }.Sum(x => (long)x) << 40;
    public long First() => new long[] { 1, 2 }.First() << 40;
    public long Duration() => TimeSpan.FromTicks(1).Ticks << 40;
    public long Timestamp() => new DateTime(1L).Ticks << 40;
    public long Json() => JsonSerializer.Deserialize<long>("1") << 40;
    public long JsonElement() => JsonDocument.Parse("1").RootElement.GetInt64() << 40;
    public ulong UnsignedElement() => JsonDocument.Parse("1").RootElement.GetUInt64() << 40;
}
