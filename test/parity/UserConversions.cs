public class UserConversions
{
    private ParityCode Make(int number) => number;
    private int Read(ParityCode code) => code.Raw;
    private string Pick(ParityCode code) => "code";
    private string Pick(int number) => "int";
    private string Route(object value) => "object";
    private string Route(ParityCode code) => "code " + code.Raw;

    public int LocalInitializer()
    {
        ParityCode code = 6;
        return code.Raw;
    }

    public int LocalAssignment()
    {
        ParityCode code = new ParityCode(0);
        code = 2;
        return code.Raw;
    }

    public int FieldInitializer() => new ParityBox().Code.Raw;
    public int FieldAssignment()
    {
        var box = new ParityBox();
        box.Code = 4;
        return box.Code.Raw;
    }

    public int ReturnConversion() => Make(5).Raw;
    public int ArgumentConversion() => Read(3);
    public string ExactMatchWins() => Pick(2);
    public string SpecificTargetWins() => Route(1);
    public int ExplicitCast() => (int)new ParityCode(9);
    public int CheckedCast() => checked((int)new ParityCode(9));
    public int CheckedOverflow() => checked((int)new ParityCode(int.MaxValue));

    public int LiftedImplicit()
    {
        int? input = 7;
        ParityCode? code = input;
        return code?.Raw ?? -1;
    }

    public bool LiftedExplicitNull()
    {
        ParityCode? code = null;
        int? result = (int?)code;
        return result == null;
    }
}

public class ParityBox
{
    public ParityCode Code = 8;
}

public readonly struct ParityCode
{
    public readonly int Raw;
    public ParityCode(int raw) { Raw = raw; }
    public static implicit operator ParityCode(int number) => new ParityCode(number + 10);
    public static explicit operator int(ParityCode code) => code.Raw + 1;
    public static explicit operator checked int(ParityCode code) => checked(code.Raw + 2);
}
