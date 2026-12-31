#define PARITY_TRACE_ON_C81D
#undef PARITY_TRACE_OFF_C81D
using System;
using System.Diagnostics;
using TraceGuard = System.Diagnostics.ConditionalAttribute;

public class ConditionalCalls
{
    private int InvokeGeneric<T>(T value)
    {
        int n = 0;
        Disabled(++n);
        Enabled(++n);
        return n;
    }

    public int GenericBody() => InvokeGeneric(10);

    public int GenericClass() => new ConditionalContainer<int>().Run();

    public int OmittedExtension()
    {
        state = 0;
        Target().WriteIfEnabled(Next());
        return state;
    }

    public int OrdinaryExtensionOverload()
    {
        state = 0;
        Target().WriteIfEnabled((long)Next());
        return state;
    }
    private int state;
    private int Next() => ++state;
    private ConditionalCalls Target()
    {
        state = state * 10 + 3;
        return this;
    }

    [Conditional("PARITY_TRACE_ON_C81D")]
    private void Enabled(int n) => state = state * 10 + n;

    [Conditional("PARITY_TRACE_OFF_C81D")]
    private void Disabled(int n) => state = state * 10 + n;

    public int Defined()
    {
        state = 0;
        Enabled(Next());
        return state;
    }

    public int Undefined()
    {
        state = 7;
        Disabled(Next());
        return state;
    }

    public int ReceiverSkipped()
    {
        state = 0;
        Target().Disabled(Next());
        return state;
    }

    public int ReceiverOnce()
    {
        state = 0;
        Target().Enabled(Next());
        return state;
    }

    private int ThrowingArgument() => throw new InvalidOperationException();
    public int NoArgumentException()
    {
        state = 5;
        Disabled(ThrowingArgument());
        return state;
    }

    [Conditional("PARITY_TRACE_OFF_C81D"), Conditional("PARITY_TRACE_ON_C81D")]
    private void Either(int n) => state += n;

    [Conditional("PARITY_TRACE_OFF_C81D")]
    [Conditional("PARITY_TRACE_ABSENT_C81D")]
    private void Neither(int n) => state += n;

    public int MultipleOneDefined()
    {
        state = 1;
        Either(8);
        return state;
    }

    public int MultipleNoneDefined()
    {
        state = 1;
        Neither(Next());
        return state;
    }

    [TraceGuard("PARITY_TRACE_OFF_C81D")]
    private void ViaAlias(int n) => state = n;

    [global::System.Diagnostics.ConditionalAttribute("PARITY_TRACE_OFF_C81D")]
    private void Qualified(int n) => state = n;

    [ConditionalAttribute("parity_trace_on_c81d")]
    private void Lowercase(int n) => state = n;

    public int Alias()
    {
        state = 2;
        ViaAlias(Next());
        return state;
    }

    public int QualifiedAttribute()
    {
        state = 3;
        Qualified(Next());
        return state;
    }

    public int CaseSensitive()
    {
        state = 4;
        Lowercase(Next());
        return state;
    }

    [Conditional("PARITY_TRACE_OFF_C81D")]
    private void Select(int n) => state = 100 + n;
    private void Select(long n) => state = 200 + (int)n;

    public int BestOverloadOmitted()
    {
        state = 0;
        Select(Next());
        return state;
    }

    public int OrdinaryOverload()
    {
        state = 0;
        Select(6L);
        return state;
    }

    [Conditional("PARITY_TRACE_OFF_C81D")]
    private void Generic<T>(T value) => state = -1;

    public int ClosedGeneric()
    {
        state = 1;
        Generic<int>(Next());
        return state;
    }

    [Conditional("PARITY_TRACE_OFF_C81D")]
    private void List(int first, params int[] rest) => state = first + rest.Length;

    public int ExpandedArguments()
    {
        state = 0;
        List(Next(), Next(), Next());
        return state;
    }

    [Conditional("PARITY_TRACE_OFF_C81D")]
    private void Pair(int left, int right) => state = left * 10 + right;

    public int NamedArguments()
    {
        state = 0;
        Pair(right: Next(), left: Next());
        return state;
    }

    public int LocalDisabled()
    {
        [Conditional("PARITY_TRACE_OFF_C81D")]
        static void Add(ref int target, int amount) => target += amount;
        int total = 4;
        int n = 0;
        Add(ref total, ++n);
        return total * 10 + n;
    }

    public int LocalEnabled()
    {
        [Conditional("PARITY_TRACE_ON_C81D")]
        static void Add(ref int target, int amount) => target += amount;
        int total = 4;
        int n = 0;
        Add(ref total, ++n);
        return total * 10 + n;
    }

    public int VirtualViaBase()
    {
        ConditionalTraceBase target = new ConditionalTraceChild();
        int n = 0;
        target.Omit(++n);
        target.Keep(++n);
        return target.Total * 10 + n;
    }

    public int VirtualViaChild()
    {
        var target = new ConditionalTraceChild();
        int n = 0;
        target.Omit(++n);
        target.Keep(++n);
        return target.Total * 10 + n;
    }

    public int EmbeddedStatement()
    {
        state = 0;
        if (Next() > 0) Disabled(Next());
        else Enabled(Next());
        return state;
    }
}

internal class ConditionalTraceBase
{
    internal int Total;

    [Conditional("PARITY_TRACE_OFF_C81D")]
    internal virtual void Omit(int n) => Total += n;

    [Conditional("PARITY_TRACE_ON_C81D")]
    internal virtual void Keep(int n) => Total += n;
}

internal class ConditionalTraceChild : ConditionalTraceBase
{
    internal override void Omit(int n) => Total += 10 * n;
    internal override void Keep(int n) => Total += 20 * n;
}

internal static class ConditionalCallExtensions
{
    [Conditional("PARITY_TRACE_OFF_C81D")]
    internal static void WriteIfEnabled(this ConditionalCalls receiver, int value) { }
    internal static void WriteIfEnabled(this ConditionalCalls receiver, long value) { }
}

internal class ConditionalContainer<T>
{
    [Conditional("PARITY_TRACE_OFF_C81D")] void Off(int n) { }
    [Conditional("PARITY_TRACE_ON_C81D")] void On(int n) { }
    internal int Run()
    {
        int n = 0;
        Off(++n);
        On(++n);
        return n;
    }
}
