#nullable enable
using System;
using System.Diagnostics.CodeAnalysis;
using System.Runtime.CompilerServices;
using unsafe BytePointer = byte*;
using unsafe Callback = delegate* unmanaged[Cdecl]<int*, int>;

namespace Syntax.Parameters;

public unsafe struct Packet
{
    public fixed byte Header[8], Body[64];
    public BytePointer Address;
    public Callback Decode;
    public delegate* managed<in int, ref int, void> Forward;
    public delegate* unmanaged[Cdecl, SuppressGCTransition]<byte*, int, void> Copy;
    public delegate*<ref readonly int, int> Inspect;
}

public ref struct Cursor
{
    private ref int position;
    public Cursor(ref int start) => position = ref start;
    public readonly ref int Position => ref position;
}

public static class Methods
{
    public static extern void Trace(string message, __arglist);
    public static void Copy(scoped ref int destination, scoped in int source) => destination = source;
    public static int Read(scoped ref readonly int value) => value;
    public static void Add(params int[] values) { }
    public static void Append(params ReadOnlySpan<string> labels) { }
    public static void Check(bool success, [CallerArgumentExpression("success")] string? expression = null) { }

    [return: NotNullIfNotNull(nameof(text))]
    public static string? Trim([param: AllowNull] string text) => text?.Trim();
    public static bool TryRead(string? source, [NotNullWhen(true)] out string? result)
    {
        result = source;
        return result != null;
    }
}
