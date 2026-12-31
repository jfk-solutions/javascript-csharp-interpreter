namespace SyntaxCases;

public record Reading(int Code, string Label);

public static class QueryPatterns
{
    public static string Describe(object input) => input switch
    {
        null => "absent",
        bool => "flag",
        int n when n is (>= 1 and <= 9) or 42 => "small or special",
        string { Length: > 0 } text => text,
        Reading(Code: < 0, Label: var label) { Label.Length: > 1 } => label,
        Reading { Code: not 0 } reading => reading.Label,
        _ => "other"
    };

    public static int Measure(int[] values)
    {
        switch (values)
        {
            case [var start, .. var middle, var end] when start < end:
                return middle.Length;
            case [0, .. { Length: > 2 }]:
                return -1;
            case [_, ..]:
                return 1;
            default:
                return 0;
        }
    }

    public static int Sum((int, (int, int)) point)
    {
        if (point is var (x, (_, z)))
            return x + z;
        return 0;
    }
}
