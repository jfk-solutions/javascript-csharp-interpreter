using System.Runtime.CompilerServices;

public class InterpolationHandlers
{
    public string Prefix = "log";
    private static string Inspect(ParityTextHandler text) => text.Trace;
    private static string Pick(string text) => "string:" + text;
    private static string Pick(ParityTextHandler text) => "handler:" + text.Trace;
    private static ParityTextHandler Make(int n) => $"n={n}";

    public string TypedLocal()
    {
        ParityTextHandler text = $"a{2}b{3}c";
        return text.Trace;
    }

    public string Argument() => Inspect($"sum={1 + 2}");
    public string ConstructorArgument() => new HandlerLog($"x={2}").Message;
    public string Empty() => Inspect($"");
    public string Escapes() => Inspect($"{{🚀}}\n{4}!");
    public string FormattedOverloads() => Inspect($"{5}{"abc"}{7L}");
    public string Alignment() => Inspect($"{3,-6}");
    public string Format() => Inspect($"{31:X2}");
    public string AlignmentAndFormat() => Inspect($"{8,5:D3}");
    public string Returned() => Make(9).Trace;
    public string StringOrHandler() => Pick($"x={3}") + "|" + Pick($"fixed");

    private static string Until(ParityStopHandler text) => text.Trace;
    public string PreferGate() => Until($"ok{1}!");

    public string StopLiteral()
    {
        int n = 0;
        string trace = Until($"stop{++n}tail");
        return trace + "/" + n;
    }

    public string StopFormatted()
    {
        int n = 0;
        string trace = Until($"head{++n}{0}tail{++n}");
        return trace + "/" + n;
    }

    private string Write(int level, [InterpolatedStringHandlerArgument("", "level")] ParityLogHandler text)
        => "int:" + text.Trace;
    private string Write(string level, [InterpolatedStringHandlerArgument("", "level")] ParityLogHandler text)
        => "string:" + text.Trace;

    public string Disabled()
    {
        int n = 0;
        string trace = Write(0, $"off{++n}");
        return trace + "/" + n;
    }

    public string Enabled() => Write(2, $"on{4}");
    public string NamedLevel() => Write(level: "info", text: $"value={6}");
}

[InterpolatedStringHandler]
public struct ParityTextHandler
{
    public string Trace;
    public ParityTextHandler(int literalLength, int formattedCount)
        => Trace = literalLength + "/" + formattedCount;
    public void AppendLiteral(string text) => Trace += "[" + text + "]";
    public void AppendFormatted(int value) => Trace += "I(" + value + ")";
    public void AppendFormatted<T>(T value) => Trace += "G(" + value + ")";
    public void AppendFormatted(int value, int alignment) => Trace += "A(" + value + "," + alignment + ")";
    public void AppendFormatted(int value, string format) => Trace += "F(" + value + "," + format + ")";
    public void AppendFormatted(int value, int alignment, string format)
        => Trace += "B(" + value + "," + alignment + "," + format + ")";
}

public class HandlerLog
{
    public string Message;
    public HandlerLog(ParityTextHandler text) => Message = text.Trace;
}

[InterpolatedStringHandler]
public struct ParityStopHandler
{
    public string Trace;
    public ParityStopHandler(int literalLength, int formattedCount) => Trace = "plain";
    public ParityStopHandler(int literalLength, int formattedCount, out bool enabled)
    {
        Trace = "gate";
        enabled = true;
    }
    public bool AppendLiteral(string text)
    {
        Trace += "[" + text + "]";
        return text != "stop";
    }
    public bool AppendFormatted(int value)
    {
        Trace += "(" + value + ")";
        return value != 0;
    }
}

[InterpolatedStringHandler]
public struct ParityLogHandler
{
    public string Trace;
    public ParityLogHandler(int literalLength, int formattedCount, InterpolationHandlers receiver,
        int level, out bool enabled)
    {
        Trace = receiver.Prefix + "/" + level + "/" + literalLength + "/" + formattedCount;
        enabled = level > 0;
    }
    public ParityLogHandler(int literalLength, int formattedCount, InterpolationHandlers receiver, string level)
        => Trace = receiver.Prefix + "/" + level;
    public void AppendLiteral(string text) => Trace += "[" + text + "]";
    public void AppendFormatted(int value) => Trace += "(" + value + ")";
}
