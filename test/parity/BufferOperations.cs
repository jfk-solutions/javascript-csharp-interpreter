using System;
using System.Buffers;
using System.Buffers.Binary;
using System.Numerics;

public class BufferOperations
{
    public int[] MixedByteOrder()
    {
        Span<byte> bytes = stackalloc byte[6];
        BinaryPrimitives.WriteUInt16BigEndian(bytes, 0xabcd);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[2..], -2);
        ReadOnlySpan<byte> view = bytes;
        return new int[] {
            BinaryPrimitives.ReadUInt16LittleEndian(view),
            BinaryPrimitives.ReadInt16BigEndian(view),
            BinaryPrimitives.ReadInt32BigEndian(view[2..])
        };
    }

    public ulong UnsignedRoundTrip()
    {
        byte[] bytes = new byte[8];
        BinaryPrimitives.WriteUInt64BigEndian(bytes, 0xfedcba9876543210UL);
        return BinaryPrimitives.ReadUInt64LittleEndian(bytes);
    }

    public long SignedRoundTrip()
    {
        Span<byte> data = stackalloc byte[8];
        BinaryPrimitives.WriteInt64LittleEndian(data, long.MinValue + 17);
        return BinaryPrimitives.ReadInt64LittleEndian(data);
    }

    public bool ShortReadAndWrite()
    {
        Span<byte> data = [1, 2, 3];
        bool read = BinaryPrimitives.TryReadUInt32LittleEndian(data, out uint value);
        bool wrote = BinaryPrimitives.TryWriteInt32BigEndian(data, -1);
        return !read && !wrote && value == 0 && data[0] == 1 && data[1] == 2 && data[2] == 3;
    }

    public bool FloatBits()
    {
        Span<byte> data = stackalloc byte[12];
        BinaryPrimitives.WriteSingleBigEndian(data, -2.5f);
        BinaryPrimitives.WriteDoubleLittleEndian(data[4..], 0.125);
        return BinaryPrimitives.ReadUInt32BigEndian(data) == 0xc0200000U
            && BinaryPrimitives.ReadDoubleLittleEndian(data[4..]) == 0.125
            && data[10] == 192 && data[11] == 63;
    }

    public int[] ReverseScalars() => new int[] {
        BinaryPrimitives.ReverseEndianness((short)0x0180),
        BinaryPrimitives.ReverseEndianness((ushort)0x0180),
        BinaryPrimitives.ReverseEndianness(0x10203040)
    };

    public int[] ReverseOverlapping()
    {
        Span<int> values = [1, 2, 3, 4];
        BinaryPrimitives.ReverseEndianness(values[..3], values[1..]);
        return values.ToArray();
    }

    public int[] ZeroBits() => new int[] {
        BitOperations.LeadingZeroCount(0U), BitOperations.TrailingZeroCount(0UL),
        BitOperations.PopCount(0U), BitOperations.Log2(0UL)
    };

    public int[] HighBits() => new int[] {
        BitOperations.LeadingZeroCount(0x8000000000000001UL),
        BitOperations.Log2(0x8000000000000001UL),
        BitOperations.PopCount(0xffff00000000000fUL),
        BitOperations.TrailingZeroCount(-24),
        BitOperations.TrailingZeroCount(long.MinValue)
    };

    public bool Powers() => BitOperations.IsPow2(1U) && !BitOperations.IsPow2(0U)
        && !BitOperations.IsPow2(-8) && !BitOperations.IsPow2(long.MinValue)
        && BitOperations.IsPow2(1UL << 63);

    public bool RoundUpOverflow() => BitOperations.RoundUpToPowerOf2(0x80000001U) == 0
        && BitOperations.RoundUpToPowerOf2(0UL) == 0
        && BitOperations.RoundUpToPowerOf2((1UL << 62) + 1) == 1UL << 63;

    public uint Rotate32() => BitOperations.RotateLeft(0x81234567U, -5);
    public ulong Rotate64() => BitOperations.RotateRight(0x8000000000000001UL, 65);

    public uint CrcWidths()
    {
        uint crc = BitOperations.Crc32C(0x12345678U, (byte)0xab);
        crc = BitOperations.Crc32C(crc, (ushort)0xabcd);
        crc = BitOperations.Crc32C(crc, 0xabcdef01U);
        return BitOperations.Crc32C(crc, 0xfedcba9876543210UL);
    }

    public bool SharedPool()
    {
        var pool = ArrayPool<byte>.Shared;
        byte[] bytes = pool.Rent(17);
        try
        {
            return bytes.Length >= 17 && object.ReferenceEquals(pool, ArrayPool<byte>.Shared);
        }
        finally { pool.Return(bytes, true); }
    }

    public bool IndependentRentals()
    {
        var pool = ArrayPool<int>.Create(64, 2);
        int[] first = pool.Rent(12);
        int[] second = pool.Rent(12);
        try
        {
            first[11] = 17;
            second[11] = 23;
            return first[11] == 17 && second[11] == 23;
        }
        finally
        {
            pool.Return(first);
            pool.Return(second);
        }
    }

    public bool NegativeRent()
    {
        try { ArrayPool<int>.Shared.Rent(-1); return false; }
        catch (ArgumentOutOfRangeException) { return true; }
    }

    public uint PooledWindow()
    {
        var pool = ArrayPool<byte>.Create();
        byte[] data = pool.Rent(6);
        try
        {
            Span<byte> window = data.AsSpan(1, 4);
            BinaryPrimitives.WriteUInt32BigEndian(window, 0x12345678U);
            return BitOperations.RotateLeft(BinaryPrimitives.ReadUInt32LittleEndian(window), 8);
        }
        finally { pool.Return(data); }
    }
}
