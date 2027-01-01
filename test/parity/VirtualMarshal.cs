using System;
using System.Runtime.InteropServices;

public class VirtualMarshal {
    private static byte[] Serialize(object value) {
        int size = Marshal.SizeOf(value);
        var pointer = Marshal.AllocHGlobal(size);
        try {
            Marshal.StructureToPtr(value,pointer,false);
            var bytes = new byte[size];
            Marshal.Copy(pointer,bytes,0,size);
            return bytes;
        } finally { Marshal.FreeHGlobal(pointer); }
    }
    private static T Deserialize<T>(byte[] bytes) where T : struct {
        var pinned = GCHandle.Alloc(bytes,GCHandleType.Pinned);
        try { return (T)Marshal.PtrToStructure(pinned.AddrOfPinnedObject(),typeof(T))!; }
        finally { pinned.Free(); }
    }
    public string Packed() {
        var packet = new WirePacket { Id = 3, Count = 513, Weight = 1.5f, Code = -3, Size = 0xFFEEDDCCBBAA9988UL };
        return Convert.ToHexString(Serialize(packet));
    }
    public string PackedScalars() {
        var value = new WireScalarRecord {
            Tag = 6, Id = Guid.Parse("00112233-4455-6677-8899-aabbccddeeff"), Amount = -123.45m, Marker = 'B'
        };
        var bytes = Serialize(value);
        var copy = Deserialize<WireScalarRecord>(bytes);
        return $"{Convert.ToHexString(bytes)}/{copy.Tag}/{copy.Id}/{copy.Amount == value.Amount}/{copy.Marker}";
    }
    public string BoxedInt32() {
        object boxed = 0x12345678;
        var bytes = Serialize(boxed);
        return $"{Convert.ToHexString(bytes)}/{Deserialize<int>(bytes)}";
    }
    public string Pinned() {
        var packet = Deserialize<WirePacket>(Convert.FromHexString("0301020000C03FFDFFFFFF8899AABBCCDDEEFF"));
        return $"{packet.Id}/{packet.Count}/{packet.Weight}/{packet.Code}/{packet.Size}";
    }
    public string Nested() {
        var data = new WireFrame { Ready = true, Value = new WireHeader { Index = 10, Offset = -23 } };
        var bytes = Serialize(data);
        var copy = Deserialize<WireFrame>(bytes);
        return $"{Convert.ToHexString(bytes)}/{copy.Ready}/{copy.Value.Index}/{copy.Value.Offset}";
    }
    public unsafe string ConstantBuffer() {
        WireConstant record = default;
        record.Body[5] = 123;
        var data = Serialize(record);
        return $"{sizeof(WireConstant)}/{Marshal.SizeOf(record)}/{Convert.ToHexString(data)}";
    }
    public unsafe string FixedBytes() {
        WireFixed value = default;
        value.Tag = 9;
        value.Body[3] = 0x7F;
        value.Count = 0x04030201;
        var copy = value;
        copy.Body[3] = 0x12;
        var bytes = Serialize(value);
        var decoded = Deserialize<WireFixed>(bytes);
        return $"{bytes.Length}/{Convert.ToHexString(bytes)}/{decoded.Body[3]}/{copy.Body[3]}";
    }
    public string InlineBytes() {
        WireInline value = default;
        value[2] = 42;
        var bytes = Serialize(value);
        var decoded = Deserialize<WireInline>(bytes);
        return $"{Convert.ToHexString(bytes)}/{decoded[2]}";
    }
    public int Partial() {
        var ptr = Marshal.AllocHGlobal(4);
        try {
            byte[] data = [0,5,0,254,255,1];
            Marshal.Copy(data,1,ptr,4);
            var result = Marshal.PtrToStructure<WireHeader>(ptr);
            return result.Index+result.Offset;
        } finally { Marshal.FreeHGlobal(ptr); }
    }
}
public static class WireLimits { public const int Blocks = 3; }
[StructLayout(LayoutKind.Sequential, Pack=1)]
public unsafe struct WireConstant {
    public const int Width = 2;
    public fixed byte Body[WireLimits.Blocks * Width];
}
[System.Runtime.CompilerServices.InlineArray(3)]
public struct WireInline {
    private byte first;
}
[StructLayout(LayoutKind.Sequential, Pack=1)]
public unsafe struct WireFixed {
    public ushort Tag;
    public fixed byte Body[8];
    public uint Count;
}
[StructLayout(LayoutKind.Sequential, Pack=1)]
public struct WirePacket {
    public byte Id;
    public ushort Count;
    public float Weight;
    public int Code;
    public ulong Size;
}
[StructLayout(LayoutKind.Sequential, Pack=1)]
public struct WireHeader {
    public ushort Index;
    public short Offset;
}
[StructLayout(LayoutKind.Sequential, Pack=1)]
public struct WireFrame {
    public bool Ready;
    public WireHeader Value;
}
[StructLayout(LayoutKind.Sequential, Pack=1)]
public struct WireScalarRecord {
    public byte Tag;
    public Guid Id;
    public decimal Amount;
    public char Marker;
}
