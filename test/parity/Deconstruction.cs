public class Deconstruction
{
    private int trace;

    private int Slot(int index)
    {
        trace = trace * 10 + index + 1;
        return index;
    }

    private ParitySplit Source()
    {
        trace = trace * 10 + 3;
        return new ParitySplit(4);
    }

    public int CustomDeclaration()
    {
        var (x, y) = new ParitySplit(3);
        return x * 10 + y;
    }

    public int TypedDeclaration()
    {
        (int a, int b) = new ParitySplit(2);
        return a * 10 + b;
    }

    public int Discard()
    {
        var (_, right) = new ParitySplit(5);
        return right;
    }

    public int OverloadedArity()
    {
        var (a, b, c) = new ParitySplit(2);
        return a * 100 + b * 10 + c;
    }

    public int ExistingVariables()
    {
        int left = 0, right = 0;
        (left, right) = new ParitySplit(4);
        return left * 10 + right;
    }

    public int MixedVariables()
    {
        int left = 0;
        (left, int right) = new ParitySplit(2);
        return left * 10 + right;
    }

    public int AssignmentOrder()
    {
        trace = 0;
        int[] values = { 0, 0 };
        (values[Slot(0)], values[Slot(1)]) = Source();
        return trace * 100 + values[0] * 10 + values[1];
    }

    public int RepeatedTarget()
    {
        int target = 0;
        (target, target) = new ParitySplit(3);
        return target;
    }

    public int RecordDeclaration()
    {
        var (x, y) = new ParityPoint(2, 5);
        return x * 10 + y;
    }

    public int RecordStructDeclaration()
    {
        var (w, h) = new ParitySize(3, 5);
        return w * h;
    }

    public int NestedRecord()
    {
        var ((x, y), (w, h)) = new ParityBoxShape(new ParityPoint(1, 2), new ParitySize(3, 4));
        return x * 1000 + y * 100 + w * 10 + h;
    }

    public int NestedCustom()
    {
        var (key, (x, y)) = new ParityOuter();
        return key * 100 + x * 10 + y;
    }

    public int ForeachCustom()
    {
        var values = new[] { new ParitySplit(2), new ParitySplit(3) };
        int sum = 0;
        foreach (var (a, b) in values) sum += a * b;
        return sum;
    }

    public int ForeachRecord()
    {
        var sizes = new[] { new ParitySize(2, 3), new ParitySize(3, 4) };
        int sum = 0;
        foreach ((int w, int h) in sizes) sum += w * h;
        return sum;
    }

    public int PatternLabel()
    {
        object item = new ParitySplit(3);
        switch (item)
        {
            case ParitySplit(first: 4, second: var y) when y > 3:
                return y;
            default:
                return -1;
        }
    }

    public int PatternRecord()
    {
        object point = new ParityPoint(2, 6);
        return point is ParityPoint(X: 2, Y: var y) ? y : -1;
    }

    public int PatternNested()
    {
        var shape = new ParityBoxShape(new ParityPoint(1, 2), new ParitySize(3, 4));
        return shape switch
        {
            ParityBoxShape(ParityPoint(1, var y), ParitySize(var w, 4)) => y * w,
            _ => -1
        };
    }

    public int SingleEvaluation()
    {
        var value = new ParitySplit(2);
        var (x, _) = value;
        return value.Calls * 10 + x;
    }

    public int ManualOut()
    {
        var value = new ParitySplit(4);
        value.Deconstruct(out int a, out int b);
        return a * 10 + b;
    }
}

public class ParitySplit
{
    private int seed;
    public int Calls;
    public ParitySplit(int seed) { this.seed = seed; }
    public void Deconstruct(out int first, out int second)
    {
        Calls++;
        first = seed + 1;
        second = seed * 2;
    }
    public void Deconstruct(out int a, out int b, out int c)
    {
        a = seed;
        b = seed + 2;
        c = seed + 4;
    }
}

public class ParityOuter
{
    public void Deconstruct(out int key, out ParitySplit item)
    {
        key = 7;
        item = new ParitySplit(3);
    }
}

public record ParityPoint(int X, int Y);
public readonly record struct ParitySize(int Width, int Height);
public record ParityBoxShape(ParityPoint Origin, ParitySize Size);
