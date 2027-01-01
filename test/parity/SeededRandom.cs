using System;

public class SeededRandom
{
    public long First() => new Random(0).NextInt64();
    public long MinSeed() => new Random(int.MinValue).NextInt64();
    public long MaxSeed() => new Random(int.MaxValue).NextInt64();
    public long UpperBound() => new Random(13).NextInt64(97L);
    public long WideBound() => new Random(16).NextInt64(9007199254740993L);
    public long SignedRange() => new Random(-71).NextInt64(-200L, 70L);
    public long FullRange() => new Random(42).NextInt64(long.MinValue, long.MaxValue);
    public long LowEnd() => new Random(5).NextInt64(long.MinValue, long.MinValue + 17);
    public long HighEnd() => new Random(3).NextInt64(long.MaxValue - 7, long.MaxValue);

    public string DegenerateBounds()
    {
        var rng = new Random(71);
        return $"{rng.NextInt64(0)}:{rng.NextInt64(1)}:{rng.NextInt64(-9, -9)}:{rng.Next()}";
    }

    public string Bytes()
    {
        var data = new byte[17];
        new Random(1234).NextBytes(data);
        return Convert.ToHexString(data);
    }

    public string SpanSlice()
    {
        Span<byte> data = stackalloc byte[13];
        data.Fill(171);
        new Random(-3).NextBytes(data.Slice(1, 11));
        return Convert.ToHexString(data);
    }

    public long EmptyBuffers()
    {
        var rng = new Random(321);
        rng.NextBytes(Array.Empty<byte>());
        Span<byte> data = stackalloc byte[0];
        rng.NextBytes(data);
        return rng.NextInt64();
    }

    public string MixedSequence()
    {
        var rng = new Random(19);
        var data = new byte[7];
        int first = rng.Next();
        long second = rng.NextInt64(-10000000000L, 10000000000L);
        rng.NextBytes(data);
        int third = rng.Next(-21, 21);
        return $"{first}/{second}/{Convert.ToHexString(data)}/{third}/{rng.NextInt64()}";
    }

    public bool Reproducible()
    {
        var left = new Random(33);
        var right = new Random(33);
        byte[] a = new byte[12], b = new byte[12];
        for (int i = 0; i < 8; i++)
        {
            if (left.NextInt64() != right.NextInt64()) return false;
            left.NextBytes(a);
            right.NextBytes(b);
            if (Convert.ToHexString(a) != Convert.ToHexString(b)) return false;
        }
        return true;
    }
}
