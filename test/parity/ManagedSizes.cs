using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

public class ManagedSizes
{
    public unsafe int Vector() => sizeof(SizeVector);
    public unsafe int Nested() => sizeof(SizePacket);
    public unsafe int Packed() => sizeof(PackedSizePacket);
    public unsafe int Flags() => sizeof(SizeFlags);
    public unsafe int BooleanChar() => sizeof(ManagedChars);
    public unsafe int FixedBuffer() => sizeof(FixedBytes);
    public unsafe int InlineStorage() => sizeof(InlineVectors);
    public unsafe int GenericStorage() => Width<PairStorage<long>>();
    public unsafe int Empty() => sizeof(EmptyStorage);
    public unsafe int Positional() => sizeof(SizeRecord);
    public unsafe int MarshalDifference() => Marshal.SizeOf<ManagedChars>() - sizeof(ManagedChars);
    public unsafe int ExplicitSize() => sizeof(UnionSize);
    public int UnmanagedUnion() => Marshal.SizeOf<UnionSize>();
    public int TaggedSize() => Marshal.SizeOf<TaggedUnion>();
    public int PackedUnionSize() => Marshal.SizeOf<UnalignedUnion>();
    public unsafe int ManagedPackedUnion() => sizeof(UnalignedUnion);
    public int DeclaredSize() => Marshal.SizeOf<DeclaredUnion>();
    public int SequentialOffset() => (int)Marshal.OffsetOf<SizePacket>(nameof(SizePacket.Data));
    public int PackedOffset() => (int)Marshal.OffsetOf(typeof(PackedSizePacket), "Data");
    public int UnionOffset() => (int)Marshal.OffsetOf<UnionSize>("High");
    public int UnionAlias() => (int)Marshal.OffsetOf<UnionSize>("Low");
    public int NestedOffset() => (int)Marshal.OffsetOf<TaggedUnion>("Payload");
    public int UnalignedOffset() => (int)Marshal.OffsetOf<UnalignedUnion>("Value");
    public int NativeCharOffset() => (int)Marshal.OffsetOf<ManagedChars>("Letter");
    public int NativeToInt() => Marshal.OffsetOf<UnionSize>("High").ToInt32();
    public long NativeToLong() => Marshal.OffsetOf<UnalignedUnion>("Value").ToInt64();
    public bool OffsetOverflow()
    {
        nint large = unchecked((nint)2147483648L);
        try { _ = large.ToInt32(); return false; }
        catch (System.OverflowException) { return true; }
    }
    private static unsafe int Width<T>() where T : unmanaged => sizeof(T);
}

public struct SizeVector { public int X, Y; }
public struct SizePacket { public byte Tag; public SizeVector Data; }
[StructLayout(LayoutKind.Sequential, Pack=1)]
public struct PackedSizePacket { public byte Tag; public SizeVector Data; }
public enum SizeFlags : ushort { None, Ready }
public struct ManagedChars { public bool Flag; public char Letter; }
public unsafe struct FixedBytes { public fixed byte Data[13]; }
[InlineArray(3)]
public struct InlineVectors { private SizeVector first; }
public struct PairStorage<T> where T : unmanaged { public T First, Second; }
public struct EmptyStorage { }
public record struct SizeRecord(int X, int Y);
[StructLayout(LayoutKind.Explicit)]
public struct UnionSize
{
    [FieldOffset(2)] public ushort High;
    [FieldOffset(0)] public uint Word;
    [FieldOffset(0)] public ushort Low;
}
public struct TaggedUnion { public byte Tag; public UnionSize Payload; }
[StructLayout(LayoutKind.Explicit, Pack=2)]
public struct UnalignedUnion
{
    [FieldOffset(0)] public byte Type;
    [FieldOffset(3)] public int Value;
}
[StructLayout(LayoutKind.Explicit, Size=11)]
public struct DeclaredUnion { [FieldOffset(2)] public int Value; }
