using System;

public class ConditionalOperators
{
    private int trace;

    private ParityTruth Visit(int state, int digit)
    {
        trace = trace * 10 + digit;
        return new ParityTruth(state);
    }

    private int And(int left, int right)
    {
        trace = 0;
        var result = Visit(left, 1) && Visit(right, 2);
        return trace * 10 + result.State;
    }

    private int Or(int left, int right)
    {
        trace = 0;
        var result = Visit(left, 1) || Visit(right, 2);
        return trace * 10 + result.State;
    }

    public int FalseAndSkips() => And(-1, 1);
    public int TrueAndEvaluates() => And(1, -1);
    public int UnknownAndEvaluates() => And(0, 1);
    public int UnknownAndFalse() => And(0, -1);
    public int TrueOrSkips() => Or(1, -1);
    public int FalseOrEvaluates() => Or(-1, 1);
    public int UnknownOrEvaluates() => Or(0, -1);
    public int UnknownOrTrue() => Or(0, 1);

    public int EagerAnd()
    {
        trace = 0;
        var result = Visit(-1, 1) & Visit(1, 2);
        return trace * 10 + result.State;
    }

    public int EagerOr()
    {
        trace = 0;
        var result = Visit(1, 1) | Visit(-1, 2);
        return trace * 10 + result.State;
    }

    public int CheckedChain()
    {
        trace = 0;
        var result = checked(Visit(0, 1) && Visit(-1, 2) && Visit(1, 3));
        return trace * 10 + result.State;
    }

    public int MixedChain()
    {
        trace = 0;
        var result = Visit(-1, 1) && Visit(0, 2) || Visit(1, 3);
        return trace * 10 + result.State;
    }

    public bool TrueCondition()
    {
        if (new ParityTruth(1)) return true;
        return false;
    }

    public int UnknownCondition() => new ParityTruth(0) ? 1 : 2;
    public int FalseCondition() => new ParityTruth(-1) ? 1 : 2;

    public int ImplicitIf()
    {
        if (new ParityFlag(false)) return 1;
        return 2;
    }

    public int ImplicitWhile()
    {
        int n = 0;
        while (new ParityFlag(n < 3))
        {
            if (++n > 4) break;
        }
        return n;
    }

    public int ImplicitConditional() => new ParityFlag(false) ? 1 : 2;

    public int ImplicitFilter()
    {
        try { throw new Exception(); }
        catch (Exception) when (new ParityFlag(false)) { return 1; }
        catch (Exception) when (new ParityFlag(true)) { return 2; }
        catch (Exception) { return 3; }
    }

    public int ImplicitGuard()
    {
        int value = 5;
        return value switch
        {
            5 when new ParityFlag(false) => 1,
            5 when new ParityFlag(true) => 2,
            _ => 3
        };
    }

    public bool ImplicitShortCircuit()
    {
        int n = 0;
        bool result = new ParityFlag(false) && ++n > 0;
        return !result && n == 0;
    }
}

public readonly struct ParityTruth
{
    public readonly int State;
    public ParityTruth(int state) { State = state; }
    public static bool operator true(ParityTruth value) => value.State > 0;
    public static bool operator false(ParityTruth value) => value.State < 0;
    public static ParityTruth operator &(ParityTruth left, ParityTruth right) =>
        left.State < right.State ? left : right;
    public static ParityTruth operator |(ParityTruth left, ParityTruth right) =>
        left.State > right.State ? left : right;
}

public readonly struct ParityFlag
{
    private readonly bool enabled;
    public ParityFlag(bool enabled) { this.enabled = enabled; }
    public static implicit operator bool(ParityFlag flag) => flag.enabled;
}
