using System.Runtime.CompilerServices;
using System.Collections.Generic;
using System.Linq;

public class ModuleAndCollections
{
    static int initial = ModuleSetup.Code;
    public int Startup() => initial;
    private int Size(params HashSet<int> values) => values.Count;
    public int DistinctParams() => Size(1,1,2);
    public int EmptyParams() => Size();
    public int ExistingSet() => Size(new HashSet<int>{1,2,3});
    public int DeconstructPair()
    {
        var (a,b) = new Coordinates(3,4);
        return a+b;
    }
    public bool PairPattern() => new Coordinates(3,4) is (3,4);
    public int IndexedSum() => new[]{2,5,7}.Index().Sum(p=>p.Index*p.Item);
    public int ExplicitRecordProperty() => new Adjusted(5).X;
}

internal static class ModuleSetup
{
    public static int Code = 2;
    [ModuleInitializer] internal static void Begin() => Code += 3;
    [ModuleInitializer] internal static void End() => Code *= 4;
}

public class Coordinates(int x, int y)
{
    public int X => x;
    public int Y => y;
}
public static class CoordinateExtensions
{
    public static void Deconstruct(this Coordinates p, out int x, out int y)
    {
        x = p.X;
        y = p.Y;
    }
}
public record Adjusted(int X)
{
    public int X { get; } = X + 1;
}
