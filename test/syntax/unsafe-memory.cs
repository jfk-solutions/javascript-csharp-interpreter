// Syntax fixture only. No native memory operations are executed.
using System;
using unsafe BytePointer = byte*;

namespace SyntaxCases.Memory;

public unsafe struct Sample
{
    public int Tag;
    public fixed byte Payload[16];
}

public static class BufferExpressions
{
    public static unsafe int Width<T>() where T : unmanaged => sizeof(T);

    public static int Inspect(byte[] buffer, scoped ref readonly int index)
    {
        unsafe
        {
            Sample sample = default;
            Sample* address = &sample;
            Sample** slot = &address;
            (*slot)->Tag = index;
            BytePointer bytes = stackalloc byte[sizeof(int)];
            void* raw = bytes;
            byte* target = (byte*)raw;
            fixed (byte* first = buffer)
            {
                *(target + 1) = first[0];
                address->Payload[0] = *first;
            }
            return address->Tag + target[1];
        }
    }

    public static int Read(scoped Span<int> input)
    {
        Span<int> explicitSize = stackalloc int[3] { 1, 2, 3 };
        Span<int> inferredSize = stackalloc int[] { 4, 5 };
        ReadOnlySpan<int> inferredType = stackalloc[] { 6, 7 };
        scoped ref readonly int first = ref input[0];
        return first + explicitSize[0] + inferredSize[0] + inferredType[0];
    }
}
