using System;
using System.Collections.Generic;

public class NaturalLambdas
{
    public int[] Optional()
    {
        var adjust = (int value = 5, int step = 2) => value * 10 + step;
        return [adjust(), adjust(7), adjust(7, 9)];
    }

    public int NamedOptional()
    {
        // Natural anonymous delegates use generated parameter names.
        var combine = (int x = 1, int y = 2, int z = 3) => 100 * x + 10 * y + z;
        return combine(arg3: 8, arg1: 4);
    }

    public int NamedSingle()
    {
        var increment = (int x = 2) => x + 1;
        return increment(arg: 5);
    }

    public int NamedParams()
    {
        var size = (int start = 10, params int[] xs) => start + xs.Length;
        return size(arg2: new int[] { 1, 2 });
    }

    public int NamedEvaluationOrder()
    {
        var combine = (int x, int y = 2) => 10 * x + y;
        int i = 1;
        return combine(arg2: i++, arg1: i++);
    }

    public int[] DeclaredDelegate()
    {
        // Intentionally different defaults. The call binds the delegate signature.
#pragma warning disable CS9099
        ParityAdjustment adjust = (int x = 1, int y = 2) => 10 * x + y;
#pragma warning restore CS9099
        return [adjust(), adjust(step: 5), adjust(step: 8, start: 4)];
    }

    public int[] TargetTypedDelegate()
    {
        ParityAdjustment adjust = (x, y) => 10 * x + y;
        return [adjust(), adjust(start: 3), adjust(step: 1, start: 2)];
    }

    public string NullDefault()
    {
        var choose = (string? value = null) => value ?? "missing";
        return choose() + "/" + choose("present");
    }

    public int CapturedDefault()
    {
        int total = 5;
        var accumulate = (int n = 2) => total += n;
        accumulate();
        accumulate(3);
        return accumulate();
    }

    public int[] ArrayParams()
    {
        var size = (params int[] xs) => xs.Length;
        int[] values = [1, 2, 3];
        return [size(), size(1, 2), size(values)];
    }

    public int[] FixedAndParams()
    {
        var size = (int start = 1, params int[] xs) => start + xs.Length;
        return [size(), size(2), size(3, 1, 2)];
    }

    public int[] ArrayParamsIdentity()
    {
        var bump = (params int[] items) => ++items[0];
        int[] shared = [4];
        int a = bump(shared);
        int b = bump(8);
        return [a, b, shared[0]];
    }

    public int[] ListParams()
    {
        var count = (params List<int> items) => items.Count;
        var values = new List<int> { 2, 3 };
        return [count(), count(4, 5, 6), count(values)];
    }

    public int[] ListParamsIdentity()
    {
        var add = (params List<int> items) => { items.Add(4); return items.Count; };
        var values = new List<int> { 2, 3 };
        return [add(values), values.Count, add(), add(1)];
    }

    public int[] Reference()
    {
        var adjust = (ref int x, int n = 2) => x += n;
        int value = 5;
        return [adjust(ref value), adjust(ref value, 4), value];
    }

    public int[] NamedReference()
    {
        var adjust = (ref int x, int n = 2) => x += n;
        int value = 5;
        return [adjust(arg2: 4, arg1: ref value), value];
    }

    public int[] Output()
    {
        var split = (int value, out int high, out int low) =>
        {
            high = value / 10;
            low = value % 10;
        };
        split(42, out int tens, out int units);
        return [tens, units];
    }

    public int[] AliasedReference()
    {
        var update = (ref int x, ref int y) => { x += 2; y *= 3; return x; };
        int value = 3;
        return [update(ref value, ref value), value];
    }

    public int[] RefAndOut()
    {
        var update = (ref int input, out int old) => { old = input++; return input; };
        int[] values = [5, 6];
        int i = 0;
        int result = update(ref values[i++], out int old);
        return [result, old, i, values[0]];
    }
}

public delegate int ParityAdjustment(int start = 6, int step = 7);
