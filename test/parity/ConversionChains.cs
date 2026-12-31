public class ConversionChains
{
    private long Read(ChainBridge value) => value.Raw;
    private string Route(ChainBridge value) => "bridge";
    private string Route(object value) => "object";
    private string Prefer(int value) => "int";
    private string Prefer(ChainBridge value) => "bridge";

    public long WidenBefore()
    {
        int input = 12;
        ChainBridge result = input;
        return result.Raw;
    }

    public long WidenBeforeArgument()
    {
        uint input = 4;
        return Read(input);
    }

    public double WidenAfter()
    {
        double result = new ChainBridge(15);
        return result;
    }

    public int NarrowBefore()
    {
        long input = 4294967301L;
        return unchecked((ChainNarrow)input).Raw;
    }

    public int NarrowAfter()
    {
        var input = new ChainBridge(4294967301L);
        return unchecked((int)input);
    }

    public int CheckedNarrowAfter()
    {
        var input = new ChainBridge(4294967301L);
        return checked((int)input);
    }

    public long LiftedBefore()
    {
        int? input = 41;
        ChainBridge? result = input;
        return result?.Raw ?? -1;
    }

    public double LiftedAfter()
    {
        ChainBridge? input = new ChainBridge(20);
        double? result = input;
        return result ?? -1;
    }

    public bool LiftedNull()
    {
        int? input = null;
        ChainBridge? result = input;
        double? output = result;
        return result is null && output is null;
    }

    public bool ExplicitLiftedNull()
    {
        int? input = null;
        ChainNarrow? result = (ChainNarrow?)input;
        return result is null;
    }

    public int ExplicitLiftedValue()
    {
        int? input = 5;
        ChainNarrow? result = (ChainNarrow?)input;
        return result?.Raw ?? -1;
    }

    public int NullableParameter()
    {
        int? input = null;
        ChainOptional result = input;
        return result.Raw;
    }

    public int NullReference()
    {
        string? input = null;
        ChainOptional result = input;
        return result.Raw;
    }

    public string BestInput()
    {
        int input = 3;
        ChainChoice result = input;
        return result.Kind;
    }

    public string ExactInput()
    {
        ChainChoice result = 3.5;
        return result.Kind;
    }

    public double BestOutput()
    {
        double result = new ChainOutputs();
        return result;
    }

    public int ExactOutput()
    {
        int result = new ChainOutputs();
        return result;
    }

    public string SpecificOverload() => Route(1);
    public string ExactOverload() => Prefer(1);
    public string OtherOverload() => Route("text");

    public int InheritedOperator()
    {
        int result = new ChainDerived();
        return result;
    }

    public string DerivedInput()
    {
        ChainDestination result = new ChainDerived();
        return result.Kind;
    }

    public string DeclaredBaseInput()
    {
        ChainBase input = new ChainDerived();
        ChainDestination result = input;
        return result.Kind;
    }

    public string ReferenceAfter()
    {
        ChainBase result = new ChainFactory();
        return result.GetType().Name;
    }
}

public readonly struct ChainBridge
{
    public readonly long Raw;
    public ChainBridge(long raw) { Raw = raw; }
    public static implicit operator ChainBridge(long value) => new ChainBridge(value + 10);
    public static implicit operator long(ChainBridge value) => value.Raw + 20;
}

public readonly struct ChainNarrow
{
    public readonly int Raw;
    public ChainNarrow(int raw) { Raw = raw; }
    public static explicit operator ChainNarrow(int value) => new ChainNarrow(value + 30);
}

public readonly struct ChainOptional
{
    public readonly int Raw;
    public ChainOptional(int raw) { Raw = raw; }
    public static implicit operator ChainOptional(int? value) => new ChainOptional(value ?? 40);
    public static implicit operator ChainOptional(string? value) => new ChainOptional(value?.Length ?? 50);
}

public readonly struct ChainChoice
{
    public readonly string Kind;
    public ChainChoice(string kind) { Kind = kind; }
    public static implicit operator ChainChoice(long value) => new ChainChoice("long");
    public static implicit operator ChainChoice(double value) => new ChainChoice("double");
}

public readonly struct ChainOutputs
{
    public static implicit operator int(ChainOutputs value) => 60;
    public static implicit operator long(ChainOutputs value) => 70L;
}

public class ChainBase
{
    public static implicit operator int(ChainBase value) => 80;
}

public class ChainDerived : ChainBase { }

public readonly struct ChainDestination
{
    public readonly string Kind;
    public ChainDestination(string kind) { Kind = kind; }
    public static implicit operator ChainDestination(ChainBase value) => new ChainDestination("base");
    public static implicit operator ChainDestination(ChainDerived value) => new ChainDestination("derived");
}

public class ChainFactory
{
    public static implicit operator ChainDerived(ChainFactory value) => new ChainDerived();
}
