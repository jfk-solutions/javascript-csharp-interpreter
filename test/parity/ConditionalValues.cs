public class ConditionalValues
{
    private static string Pick(int n) => "int";
    private static string Pick(int? n) => "int?";
    private static string Pick(long n) => "long";
    private static string Pick(long? n) => "long?";

    public bool PresentAssignment()
    {
        var box = new ParityConditionalBox();
        var result = box?.Number = 3;
        return result.HasValue && result.Value == 3 && box!.Number == 3;
    }

    public bool MissingAssignment()
    {
        ParityConditionalBox? box = null;
        int calls = 0;
        var result = box?.Number = ++calls;
        return !result.HasValue && calls == 0;
    }

    public int[] PresentIndex()
    {
        var box = new ParityConditionalBox();
        int i = 0;
        var result = box?[i++] = 3;
        return new[] { result ?? -1, box![0], i };
    }

    public int[] MissingIndex()
    {
        ParityConditionalBox? box = null;
        int i = 0;
        var result = box?[i++] = ++i;
        return new[] { result ?? -1, i };
    }

    public int[] NestedArray()
    {
        var box = new ParityConditionalBox();
        var result = box?.Items[1] += 3;
        return new[] { result ?? -1, box!.Items[1] };
    }

    public string ConditionalAssignmentType()
    {
        var box = new ParityConditionalBox();
        return Pick(box?.Number = 4);
    }

    public string MissingOverload()
    {
        ParityConditionalBox? box = null;
        return Pick(box?.Echo(1L));
    }

    public string PresentOverload()
    {
        var box = new ParityConditionalBox();
        return Pick(box?.Echo(1L));
    }

    public double CoalesceDivision()
    {
        int? n = 1;
        return (n ?? 3.0) / 2;
    }

    public string CoalesceWideNullable()
    {
        int? n = 1;
        return Pick(n ?? (long?)3);
    }

    public string CoalesceNull()
    {
        int? n = 1;
        return Pick(n ?? null);
    }

    public string CoalesceWide()
    {
        int? n = 1;
        return Pick(n ?? 3L);
    }

    public string CoalesceMissingWide()
    {
        int? n = null;
        return Pick(n ?? 3L);
    }

    public string AssignNullable()
    {
        int? n = 1;
        return Pick(n ??= (int?)3);
    }

    public string AssignMissingNullable()
    {
        int? n = null;
        return Pick(n ??= (int?)3);
    }

    public string AssignValue()
    {
        int? n = 1;
        return Pick(n ??= 3);
    }

    public string AssignMissingValue()
    {
        int? n = null;
        return Pick(n ??= 3);
    }

    public int[] CoalesceEffects()
    {
        int calls = 0;
        int? n = null;
        int a = n ??= ++calls;
        int b = n ??= ++calls;
        int c = n ?? ++calls;
        return new[] { a, b, c, calls };
    }

    private static int Branches(int n)
    {
        int count = 0;
        if (n != 0 && 12 / n > 1 && ++count > 0) count += 10;
        if (n == 0 || 12 / n > 2 || ++count > 0) count += 100;
        return count;
    }

    public int[] ShortCircuit() => new[] { Branches(0), Branches(3), Branches(6), Branches(8) };

    public int[] ConditionalArms()
    {
        int value = 0;
        int first = value == 0 ? (value += 3) : (value += 100);
        int second = value == 0 ? (value += 200) : (value *= 2);
        return new[] { first, second, value };
    }
}

public class ParityConditionalBox
{
    public int Number { get; set; }
    public int[] Items = new[] { 5, 7 };
    public int this[int index] { get => Items[index]; set => Items[index] = value; }
    public int Echo(int n) => n;
    public long Echo(long n) => n;
}
