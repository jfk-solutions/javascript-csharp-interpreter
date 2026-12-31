using System;
using System.Runtime.CompilerServices;

public class CallerInfo
{
    private string Member([CallerMemberName] string name = "") => name;
    private int Line([CallerLineNumber] int line = 0) => line;
    private string File([CallerFilePath] string file = "") => file;
    private string Text<T>(T value, [CallerArgumentExpression("value")] string source = "") => source;
    private string Pair(int left = 0, int right = 0,
        [CallerArgumentExpression(nameof(left))] string first = "-",
        [CallerArgumentExpression(nameof(right))] string second = "-") => first + "/" + second;

    public string Method() => Member();
    public string DirectOverride() => Member("manual");
    public string GenericCall() => Text<long>(1L + 2);

    private string property = "";
    private string Location
    {
        get => Member();
        set => property = Member();
    }

    public string Getter() => Location;
    public string Setter()
    {
        Location = "new";
        return property;
    }

    public string Constructor() => new CallerInfoHelper().Name;
    public string ConstructorArgument() => new CallerInfoHelper().Site;

    public string LocalFunction()
    {
        string Inner() => Member();
        return Inner();
    }

    public string Lambda()
    {
        Func<string> read = () => Member();
        return read();
    }

    public int SingleLine() => Line();
    public int Multiline() =>
        Line(
        );
    public int ExplicitLine() => Line(23);
    public bool SourcePath() => File().Replace('\\', '/').EndsWith("/test/parity/CallerInfo.cs");

    public string Parenthesized() => Text((2 + 3) * 4);
    public string StringLiteral() => Text("a\nb");
    public string InteriorTrivia() => Text( 2  /* retain */  +  3 );
    public string NamedArguments() => Pair(right: 3 + 4, left: (1 + 2));
    public string OmittedArgument() => Pair(right: 8 * 2);
    public string ExplicitText() => Text(5 * 2, "manual");
    public string ExtensionReceiver() => (2 + 3).SourceText();
    public string BaseInitializer() => new DerivedStamp(4).Note;
    public string PrimaryInitializer() => new PrimaryStamp(5).Note;
    public string ThisInitializer() => new ChainedStamp().Note;
    public string FieldInitializer() => new FieldStamp().Name;
    public string StaticInitializer() => FieldStamp.Static;
    public string IndexerCaller() => new FieldStamp()[3];
    public string Interpolated() => $"text={Text(3 + 1)}, member={Member()}";
    public string EscapedIdentifier()
    {
        int @default = 7;
        return Text(@default + 3);
    }
    public string OperatorName() => new StampOperator() + 1;
    public string ConversionName() => (string)new StampOperator();
    public string CheckedOperatorName() => checked(new StampOperator() + 1);
    public string UnaryOperatorName() => -new StampOperator();
    public string AssignmentName()
    {
        var value = new StampOperator();
        value += 5;
        return value.Log;
    }
    public string DelegateCall()
    {
        CallerCallback callback = (n, member, text) => member + "/" + text;
        return callback(1 + 2);
    }
    public string DelegateInvoke()
    {
        CallerCallback callback = (n, member, text) => member + "/" + text;
        return callback.Invoke(3 + 4);
    }
    public string NaturalLambda()
    {
        var who = ([CallerMemberName] string caller = "-") => caller;
        return who();
    }
}

public delegate string CallerCallback(int x, [CallerMemberName] string member = "-",
    [CallerArgumentExpression("x")] string text = "-");

public class StampOperator
{
    public string Log;
    public void operator +=(int n) => Log = Name();
    static string Name([CallerMemberName] string member = "-") => member;
    public static string operator +(StampOperator s, int n) => Name();
    public static string operator checked +(StampOperator s, int n) => Name();
    public static string operator -(StampOperator s) => Name();
    public static explicit operator string(StampOperator s) => Name();
}

public class BaseStamp
{
    public string Note;
    public BaseStamp(int x, [CallerMemberName] string caller = "-",
        [CallerArgumentExpression("x")] string text = "-") => Note = caller + "/" + text;
}

public class DerivedStamp : BaseStamp
{
    public DerivedStamp(int n) : base(n + 1) { }
}

public class PrimaryStamp(int n) : BaseStamp(n * 2);

public class ChainedStamp
{
    public string Note;
    public ChainedStamp() : this(2 * 3) { }
    public ChainedStamp(int x, [CallerMemberName] string caller = "-",
        [CallerArgumentExpression("x")] string text = "-") => Note = caller + "/" + text;
}

public class FieldStamp
{
    private static string Who([CallerMemberName] string caller = "-") => caller;
    public string Name = Who();
    public static string Static;
    static FieldStamp() { Static = Who(); }
    public string this[int i] => Who();
}

public class CallerInfoHelper
{
    public string Name;
    public string Site;
    public CallerInfoHelper([CallerMemberName] string site = "")
    {
        Name = Member();
        Site = site;
    }

    private string Member([CallerMemberName] string name = "") => name;
}

public static class CallerInfoExtensions
{
    public static string SourceText(this int number,
        [CallerArgumentExpression("number")] string expression = "") => expression;
}
