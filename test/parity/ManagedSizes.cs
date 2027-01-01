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
