using System.Runtime.CompilerServices;
using Prefer = System.Runtime.CompilerServices.OverloadResolutionPriorityAttribute;

public class PriorityCases
{
    const int First = 1;
    const int Preferred = First + 1;
    [OverloadResolutionPriority(Preferred)] string Pick(long x) => "wide";
    [OverloadResolutionPriority(First)] string Pick(int x) => "exact";
    string Pick(string x) => "string";
    [Prefer(-1)] string Avoid(int x) => "exact";
    string Avoid(long x) => "wide";
    [Prefer(2)] string Same(int x) => "exact";
    [Prefer(2)] string Same(long x) => "wide";
    [Prefer(3)] string Params(params int[] values) => "many";
    string Params(int value) => "one";
    [Prefer(1)] string Infer<T>(T value) => "generic";
    string Infer(int value) => "int";
    public string Higher() => Pick(1);
    public string Lower() => Avoid(1);
    public string Inapplicable() => Pick("one");
    public string EqualPriorities() => Same(1);
    public string Expanded() => Params(1);
    public string Generic() => Infer(1);
    public string Construct() => new PriorityContainer(1).Name;
    public string Index() => new PriorityContainer(1)[1];
    public string Extension() => "a".PreferWide(1);
    public string DifferentGroups() => "a".AcrossGroups(1);
}

public class PriorityContainer
{
    public string Name;
    public PriorityContainer(int x) => Name = "exact";
    [Prefer(1)] public PriorityContainer(long x) => Name = "wide";
    [Prefer(1)] public string this[long x] => "wide";
    public string this[int x] => "exact";
}

public static class FirstGroup
{
    [Prefer(1)] public static string PreferWide(this string text, long x) => "wide";
    public static string PreferWide(this string text, int x) => "exact";
    [Prefer(4)] public static string AcrossGroups(this string text, long x) => "wide";
}

public static class SecondGroup
{
    public static string AcrossGroups(this string text, int x) => "exact";
}
