public class Tuples
{
    private (int X, int Y) origin = (2, 3);
    private (int Left, int Right) Pair(int n) => (n, n + 1);
    private int Read((int A, int B) pair) => pair.A * 10 + pair.B;
    private void Change((int A, int B) pair) { pair.A = 9; }
    private void ChangeRef(ref (int A, int B) pair) { pair.B = 8; }

    public int LiteralNames()
    {
        var value = (X: 2, Y: 5);
        return value.X * 10 + value.Y;
    }

    public int InferredNames()
    {
        int width = 3, height = 7;
        var size = (width, height);
        return size.width * size.height;
    }

    public int DeclaredNames()
    {
        (int X, int Y) point = (2, 4);
        return point.X + point.Y;
    }

    public int RenamedAssignment()
    {
        var source = (X: 4, Y: 2);
        (int A, int B) target = source;
        return target.A * 10 + target.B;
    }

    public int PositionAndName()
    {
        var value = (X: 1, Y: 3);
        value.Item1 = 7;
        value.Y++;
        return value.X * 10 + value.Item2;
    }

    public int LocalCopy()
    {
        var first = (X: 3, Y: 4);
        var second = first;
        second.X++;
        return first.X * 10 + second.X;
    }

    public int FieldNames() => origin.X * 10 + origin.Y;
    public int ReturnedNames() => Pair(4).Right;
    public int ParameterNames() => Read((3, 5));
    public int RenamedParameter() => Read(Pair(5));

    public int ValueParameter()
    {
        var pair = (A: 1, B: 2);
        Change(pair);
        return pair.A;
    }

    public int RefParameter()
    {
        var pair = (A: 1, B: 2);
        ChangeRef(ref pair);
        return pair.B;
    }

    public int NamedArray()
    {
        (int X, int Y)[] points = { (1, 2), (3, 4) };
        points[1].Y++;
        return points[0].X * 10 + points[1].Y;
    }

    public int ArrayCopy()
    {
        var pair = (X: 2, Y: 5);
        var points = new[] { pair, pair };
        points[0].X = 7;
        return points[1].X;
    }

    public int ArrayAssignment()
    {
        var points = new (int X, int Y)[2];
        points[0] = Pair(5);
        return points[0].Y + points[1].X;
    }

    public int DeconstructReturn()
    {
        var (left, right) = Pair(3);
        return left * 10 + right;
    }

    public int Swap()
    {
        int a = 1, b = 2;
        (a, b) = (b, a);
        return a * 10 + b;
    }

    public int NestedDeconstruction()
    {
        var (a, (_, b)) = (6, Pair(2));
        return a * 10 + b;
    }

    public int ForeachDeconstruction()
    {
        var pairs = new[] { Pair(1), Pair(2) };
        int sum = 0;
        foreach (var (left, right) in pairs) sum += left * right;
        return sum;
    }

    public int NestedNames()
    {
        (int Key, (int X, int Y) Point) entry = (1, (4, 5));
        return entry.Key + entry.Point.X * entry.Point.Y;
    }

    public int DefaultTuple()
    {
        (int X, int Y) value = default;
        return value.X + value.Y;
    }

    public bool PositionalEquality()
    {
        var other = (X: 3, Y: 4);
        return Pair(3) == other && Pair(2) != other;
    }
}
