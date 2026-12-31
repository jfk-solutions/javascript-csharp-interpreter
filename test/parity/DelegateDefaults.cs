public class DelegateDefaults
{
    private int Digits(int a = 1, int b = 2) => a * 10 + b;
    private int Required(int left, int right) => left * 10 + right;

    public int MethodAndDelegate()
    {
        ParityDigits pack = Digits;
        return Digits() * 100 + pack();
    }

    public int RequiredTarget()
    {
        ParityDigits pack = Required;
        return pack(9);
    }

    public int SameTargetDifferentDefaults()
    {
        ParityDigits first = Digits;
        ParityOtherDigits second = Digits;
        return first() * 100 + second();
    }

    public int InvokeNamed()
    {
        ParityDigits pack = Digits;
        return pack.Invoke(units: 8);
    }

    public int NamedEvaluationOrder()
    {
        ParityDigits pack = Required;
        int i = 1;
        return pack(units: i++, tens: i++);
    }

    public int InvokeTypedLambda()
    {
        // The delegate signature supplies defaults even for explicit Invoke.
#pragma warning disable CS9099
        ParityDigits pack = (int x = 1, int y = 2) => x * 10 + y;
#pragma warning restore CS9099
        return pack.Invoke(tens: 3);
    }

    public int AnonymousMethod()
    {
        ParityDigits pack = delegate(int x, int y) { return x * 10 + y; };
        return pack(units: 9);
    }

    private int Run(ParityDigits callback) => callback(units: 4);

    public int PassedMethodGroup() => Run(Digits);

    public int PassedLambda()
    {
        int extra = 3;
        return Run((x, y) => x * 10 + y + extra);
    }

    public int Multicast()
    {
        int seen = 0;
        ParityDigits pack = (x, y) => seen = x * 10 + y;
        pack += (x, y) => y * 10 + x;
        int last = pack();
        return seen * 100 + last;
    }

    private string Label(string? text = "target") => text ?? "empty";

    public string NullDefault()
    {
        ParityLabel label = Label;
        return Label() + "/" + label.Invoke() + "/" + label("ok");
    }

    private int Collect(int start, int[] items)
    {
        foreach (int item in items) start = start * 10 + item;
        return start;
    }

    public int EmptyParams()
    {
        ParityBatch batch = Collect;
        return batch();
    }

    public int ExpandedParams()
    {
        ParityBatch batch = Collect;
        return batch(2, 3, 5, 7);
    }

    public int NamedArray()
    {
        ParityBatch batch = Collect;
        return batch.Invoke(values: new[] { 1, 2 });
    }

    public int ArrayIdentity()
    {
        ParityBatch batch = (n, items) => items[0] += n;
        int[] shared = [4];
        batch(3, shared);
        return shared[0];
    }

    public int TypedLambdaParams()
    {
        ParityBatch batch = (int n, params int[] items) => n * 10 + items.Length;
        return batch.Invoke(3, 4, 5);
    }

    public int ReferenceDefault()
    {
        ParityStep advance = (ref int n, int step) => n += step;
        int value = 3;
        advance.Invoke(ref value);
        return value;
    }

    public string GenericDefault()
    {
        ParityRepeat<string> echo = (value, count) => count + ":" + value;
        return echo("ok");
    }
}

public delegate int ParityDigits(int tens = 6, int units = 7);
public delegate int ParityOtherDigits(int tens = 8, int units = 9);
public delegate string ParityLabel(string? value = null);
public delegate int ParityBatch(int seed = 4, params int[] values);
public delegate int ParityStep(ref int value, int amount = 5);
public delegate string ParityRepeat<T>(T value, int count = 2);
