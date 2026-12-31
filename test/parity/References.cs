public class References
{
    private ref int Identity(ref int value) => ref value;
    private ref int Choose(bool first, ref int a, ref int b) => ref (first ? ref a : ref b);
    private ref int At(int[] values, int index) { return ref values[index]; }
    private ref readonly int View(int[] values) => ref values[0];
    private void Step(ref int value) { value++; }
    private void Redirect(ref int a, ref int b)
    {
        a++;
        a = ref b;
        a += 2;
    }

    public int WritableLocal()
    {
        int n = 2;
        ref int alias = ref n;
        alias += 3;
        return n;
    }

    public int ReadonlyAlias()
    {
        int n = 3;
        ref readonly int alias = ref n;
        n = 7;
        return alias;
    }

    public int NestedAlias()
    {
        int n = 1;
        ref int a = ref n;
        ref int b = ref a;
        b++;
        return n * 10 + a;
    }

    public int RefReassignment()
    {
        int a = 1, b = 2;
        ref int alias = ref a;
        alias++;
        alias = ref b;
        alias += 3;
        return a * 10 + b;
    }

    public int NestedReassignment()
    {
        int a = 1, b = 2;
        ref int first = ref a;
        ref int second = ref first;
        first = ref b;
        second += 4;
        first++;
        return a * 10 + b;
    }

    public int ParameterReassignment()
    {
        int a = 1, b = 2;
        Redirect(ref a, ref b);
        return a * 10 + b;
    }

    public int ConditionalAlias()
    {
        int a = 1, b = 2;
        bool first = false;
        ref int choice = ref (first ? ref a : ref b);
        choice = 7;
        return a * 10 + b;
    }

    public int ConditionalSideEffects()
    {
        int[] values = { 1, 2 };
        int left = 0, right = 1;
        bool first = true;
        ref int target = ref (first ? ref values[left++] : ref values[right++]);
        target++;
        return values[0] * 100 + left * 10 + right;
    }

    public int ArrayLocation()
    {
        int[] values = { 3, 5 };
        int index = 0;
        ref int alias = ref values[index++];
        alias++;
        alias++;
        return values[0] * 10 + index;
    }

    public int FieldLocation()
    {
        var cell = new ParityCell();
        ref int alias = ref cell.Number;
        alias += 4;
        return cell.Number;
    }

    public int RefField()
    {
        int n = 3;
        var cell = new ParityRefCell(ref n);
        cell.Number++;
        return n;
    }

    public int RefFieldReassignment()
    {
        int a = 2, b = 6;
        var cell = new ParityRefCell(ref a);
        cell.Number = ref b;
        cell.Number++;
        return a * 10 + b;
    }

    public int ReturnParameter()
    {
        int n = 4;
        Identity(ref n) = 8;
        return n;
    }

    public int ReturnConditional()
    {
        int a = 3, b = 6;
        Choose(false, ref a, ref b)++;
        return a * 10 + b;
    }

    public int ReturnArray()
    {
        int[] values = { 3, 4 };
        ref int alias = ref At(values, 1);
        alias++;
        return values[1];
    }

    public int ReturnReadonly()
    {
        int[] values = { 3, 4 };
        ref readonly int alias = ref View(values);
        values[0] = 8;
        return alias;
    }

    public int ReturnAsArgument()
    {
        int[] values = { 3, 4 };
        Step(ref At(values, 0));
        return values[0];
    }

    public int LocalFunction()
    {
        int[] values = { 3, 4 };
        ref int Last() => ref values[1];
        Last() += 2;
        return values[1];
    }

    public int PropertyReturn()
    {
        var cell = new ParityCell();
        cell.Location++;
        return cell.Number;
    }

    public int IndexerReturn()
    {
        var cell = new ParityCell();
        ref int alias = ref cell[1];
        alias += 3;
        return cell[1];
    }

    public int IndexerAssignment()
    {
        var cell = new ParityCell();
        cell[0] = 7;
        return cell[0];
    }
}

public class ParityCell
{
    public int Number = 2;
    private int[] values = { 3, 4 };
    public ref int Location => ref Number;
    public ref int this[int index] => ref values[index];
}

public ref struct ParityRefCell
{
    public ref int Number;
    public ParityRefCell(ref int number) { Number = ref number; }
}
