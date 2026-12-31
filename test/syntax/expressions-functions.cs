using System;
using System.Threading.Tasks;

namespace Syntax.Expressions;

public class Functions
{
    public delegate ref int Pick(ref int a, ref int b);
    public delegate void Increment(ref int value);

    static T Identity<T>(T value) => value;
    static ref int Select(bool first, ref int a, ref int b) => ref (first ? ref a : ref b);

    static void Copy(scoped ref int target, in int source, out int old)
    {
        old = target;
        target = source;
    }

    public static int Transform(int n, int scale)
    {
        Func<int, int> absolute = x => x >= 0 ? x : -x;
        Func<int, int> scaled = (int x) => { return x * scale; };
        Func<int, int> prior = delegate(int x) { return x - 1; };
        Action ignore = delegate { };
        Func<int, int> selected = n > 0 ? Identity<int> : absolute;
        var plus = static int (int x, int by = 1) => checked(x + by);
        var size = static (params int[] items) => items.Length;
        var label = [System.Diagnostics.DebuggerStepThrough] static string (int x) => x.ToString();
        Increment adjust = (ref x) => x++;
        Pick smaller = static ref int (ref int a, ref int b) => ref (a < b ? ref a : ref b);
        ref int item = ref smaller(ref n, ref scale);
        ref readonly int view = ref item;
        scoped ref int alias = ref item;
        item = ref Select(true, ref n, ref scale);
        Copy(target: ref item, source: in scale, old: out int saved);
        adjust(ref item);
        int.TryParse(label(saved), out var parsed);
        int.TryParse("0", out _);
        ignore.Invoke();
        return selected(plus(scaled(prior(parsed)))) + size(item, view, alias);
    }

    public static async Task<int> ReadAsync(int value)
    {
        Func<int, Task<int>> read = async x => await Task.FromResult(x);
        Func<Task<int>> fetch = async () => { return await read(value); };
        return await fetch();
    }

    public static Type Inspect(int value)
    {
        TypedReference location = __makeref(value);
        var copy = __refvalue(location, int);
        Save(copy, __arglist(value, copy));
        return __reftype(location);
    }

    private static void Save(int n, __arglist)
    {
        var tail = new ArgIterator(__arglist);
    }
}
