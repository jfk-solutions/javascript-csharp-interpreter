// Syntax fixture only. Function pointers are never called by the test runner.
using unsafe Callback = delegate* unmanaged[Cdecl, SuppressGCTransition]<int, int>;

namespace SyntaxCases.Callbacks;

public unsafe readonly ref struct DispatchTable
{
    public readonly delegate*<void> Reset;
    public readonly delegate* managed<in int, out int, void> Copy;
    public readonly delegate* managed<ref int, ref int> Borrow;
    public readonly delegate*<ref readonly int, ref readonly int> Inspect;
    public readonly delegate* unmanaged<void*, nuint, void> Visit;
    public readonly delegate* unmanaged[Stdcall]<byte*, byte*> Convert;
    public readonly delegate*<delegate*<int, int>, int, int> Forward;
    public readonly Callback Transform;

    private static int Double(int value) => value * 2;

    public int Apply(int value)
    {
        delegate*<int, int> twice = &Double;
        return Forward(twice, value);
    }
}
