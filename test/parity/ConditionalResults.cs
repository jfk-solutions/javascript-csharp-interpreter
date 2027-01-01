public class ConditionalResults
{
    private bool choose = true;
    private long Other => throw new System.InvalidOperationException();

    private static string Pick(int n) => "int";
    private static string Pick(long n) => "long";
    private static string Pick(uint n) => "uint";
    private static string Pick(byte n) => "byte";
    private static string Pick(int? n) => "nullable";
    private static string Pick(ParityResultParent n) => "parent";
    private static string Pick(ParityResultChild n) => "child";

    public string WideGetter() => Pick(choose ? 1 : Other);
    public string NullableArm() => Pick(choose ? 1 : (int?)2);
    public string UnsignedArm() => Pick(choose ? 1 : 2U);
    public string BaseArm() => Pick(choose ? new ParityResultChild() : new ParityResultParent());
    public double FloatingDivision() => (choose ? 1 : 2.0) / 2;
    public decimal DecimalDivision() => (choose ? 3 : 2m) / 2m;

    public string ByteArm()
    {
        byte n = 3;
        return Pick(choose ? 1 : n);
    }

    public string BoxedDouble()
    {
        object item = choose ? 1 : 2.0;
        return item.GetType().Name;
    }

    public bool InferredNullable()
    {
        var value = choose ? 1 : (int?)null;
        return value.HasValue;
    }

    public long DefaultWide()
    {
        long value = choose ? default : 2;
        return value;
    }

    public bool DefaultNullable()
    {
        int? value = choose ? default : 2;
        return value.HasValue;
    }

    public bool DefaultObject()
    {
        object value = choose ? default : 1;
        return value == null;
    }
}

public class ParityResultParent { }
public class ParityResultChild : ParityResultParent { }
