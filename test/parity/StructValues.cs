public class StructValues
{
    public bool FieldEquality() => new ParityCounter(4).Equals(new ParityCounter(4));
    public bool FieldInequality() => new ParityCounter(4).Equals(new ParityCounter(3));
    public bool BoxedEquality() => object.Equals(new ParityCounter(4), new ParityCounter(4));
    public bool NumericWidths() => object.Equals(1, 1L);
    public bool SeparateBoxes() {
        var counter = new ParityCounter(4);
        // The two implicit boxing operations are the behavior under test.
#pragma warning disable CA2013
        return object.ReferenceEquals(counter, counter);
#pragma warning restore CA2013
    }
    public bool BoxAssignment() {
        object one = new ParityCounter(2);
        object two;
        two = one;
        return object.ReferenceEquals(one, two);
    }
    public bool FreshBoxes() {
        var value = new ParityCounter(2);
        object one = value;
        object two = value;
        return object.ReferenceEquals(one, two);
    }
    public bool SharedBox() {
        object one = new ParityCounter(2);
        object two = one;
        return object.ReferenceEquals(one, two);
    }
    public bool StructRecord() {
        ParityRow row = new ParityRow(7, "blue");
        var copy = row;
        copy.Number = 8;
        return row == new ParityRow(7, "blue") && copy != row;
    }
    public bool RefRecord() {
        var one = new ParityTicket(new ParityCounter(4));
        var two = one with { };
        return one == two && !object.ReferenceEquals(one, two);
    }
    public bool NestedRecord() =>
        new ParityTicket(new ParityCounter(3)) == new ParityTicket(new ParityCounter(3));
    public bool BoxedRecord() {
        object one = new ParityTicket(new ParityCounter(3));
        object two = new ParityTicket(new ParityCounter(3));
        return one == two;
    }
    private readonly ParityCounter stored = new ParityCounter(7);
    private ParityCounter Property { get; set; } = new ParityCounter(9);
    private int ReadOnly(in ParityCounter counter) {
        counter.Increment();
        return counter.Number;
    }
    public int ReadonlyParameter() => ReadOnly(new ParityCounter(4));
    public int ReadonlyField() {
        stored.Increment();
        return stored.Number;
    }
    public int PropertyRead() {
        Property.Increment();
        return Property.Number;
    }
    private void Advance(ParityCounter counter) => counter.Increment();
    private void AdvanceRef(ref ParityCounter counter) => counter.Increment();
    private void Create(out ParityCounter counter) => counter = new ParityCounter(7);
    private ParityCounter Read(ParityOwner owner) => owner.Counter;

    public int LocalInitializer()
    {
        var first = new ParityCounter(2);
        var second = first;
        second.Number = 9;
        return first.Number;
    }

    public int LocalAssignment()
    {
        var first = new ParityCounter(2);
        ParityCounter second;
        second = first;
        first.Increment();
        return second.Number;
    }

    public int NestedStruct()
    {
        var first = new ParityPair();
        first.Counter = new ParityCounter(3);
        var second = first;
        second.Counter.Increment();
        return first.Counter.Number * 10 + second.Counter.Number;
    }

    public int FieldWrite()
    {
        var owner = new ParityOwner();
        var source = new ParityCounter(4);
        owner.Counter = source;
        source.Increment();
        return owner.Counter.Number;
    }

    public int FieldRead()
    {
        var owner = new ParityOwner();
        var copy = owner.Counter;
        copy.Increment();
        return owner.Counter.Number;
    }

    public int ValueParameter()
    {
        var value = new ParityCounter(3);
        Advance(value);
        return value.Number;
    }

    public int RefParameter()
    {
        var value = new ParityCounter(3);
        AdvanceRef(ref value);
        return value.Number;
    }

    public int OutParameter()
    {
        Create(out var value);
        return value.Number;
    }

    public int MethodReturn()
    {
        var owner = new ParityOwner();
        Read(owner).Increment();
        return owner.Counter.Number;
    }

    public int Boxing()
    {
        var value = new ParityCounter(3);
        object boxed = value;
        value.Increment();
        return ((ParityCounter)boxed).Number;
    }

    public int Unboxing()
    {
        object boxed = new ParityCounter(3);
        var copy = (ParityCounter)boxed;
        copy.Increment();
        return ((ParityCounter)boxed).Number;
    }

    public int SharedReferenceField()
    {
        var first = new ParityLink(new ParityOwner());
        var second = first;
        second.Owner.Counter.Increment();
        return first.Owner.Counter.Number;
    }

    public int ReplacedReferenceField()
    {
        var first = new ParityLink(new ParityOwner());
        var second = first;
        second.Owner = new ParityOwner();
        second.Owner.Counter.Increment();
        return first.Owner.Counter.Number;
    }

    public int ArrayInitializer()
    {
        var value = new ParityCounter(5);
        var array = new ParityCounter[] { value, value };
        array[1].Increment();
        return array[0].Number * 10 + array[1].Number;
    }

    public int ArrayWrite()
    {
        var value = new ParityCounter(5);
        var array = new ParityCounter[1];
        array[0] = value;
        value.Increment();
        return array[0].Number;
    }

    public int ArrayRead()
    {
        var array = new ParityCounter[] { new ParityCounter(5) };
        var copy = array[0];
        copy.Increment();
        return array[0].Number;
    }

    public int ArrayDefaults()
    {
        var array = new ParityCounter[2];
        array[0].Increment();
        return array[0].Number * 10 + array[1].Number;
    }

    public int DefaultValue()
    {
        ParityCounter value = default;
        return value.Number;
    }
}

public struct ParityCounter
{
    public int Number;
    public ParityCounter(int number) { Number = number; }
    public void Increment() { Number++; }
}

public record struct ParityRow(int Number, string Color);
public record ParityTicket(ParityCounter Counter);

public struct ParityPair
{
    public ParityCounter Counter;
}

public class ParityOwner
{
    public ParityCounter Counter = new ParityCounter(6);
}

public struct ParityLink
{
    public ParityOwner Owner;
    public ParityLink(ParityOwner owner) { Owner = owner; }
}
