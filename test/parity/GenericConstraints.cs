public class GenericConstraints
{
    private string Reference<T>(T value) where T : class => "class";
    private string Reference(object value) => "object";
    private string Value<T>(T value) where T : struct => "struct";
    private string Value(object value) => "object";
    private int Construct<T>(T value) where T : IParityScore, new() => new T().Score();
    private int Construct(object value) => -1;
    private int Inherited<T>(T value) where T : ParityBase => value.Score();
    private int Inherited(object value) => -1;
    private string Unmanaged<T>(T value) where T : unmanaged => "unmanaged";
    private string Unmanaged(object value) => "object";
    private int Related<T, U>(T value) where U : IParityScore where T : U => value.Score();
    private T Zero<T>() where T : struct => default(T);
    private T CreateValue<T>() where T : new() => new T();
    public int NewInteger() => CreateValue<int>();
    public int NewStruct() => CreateValue<ParityStruct>().Value;
    public int DefaultStruct() => Zero<ParityStruct>().Value;
    public int DefaultArray() {
        var items = new ParityStruct[2];
        items[0].Value = 9;
        return items[1].Value;
    }
    public int NestedStruct() => Zero<ParityNested>().Inner.Value;
    public string NestedUnmanaged() => Unmanaged(new ParityNested());
    public string ManagedField() => Unmanaged(new ParityManaged());
    public string ArrayExtension() => new int[] {1,2}.ItemName();
    public string ScalarExtension() => (1U).ValueName();
    public string ConstrainedProperty() => (1U).Kind;
    private T? Missing<T>() where T : class => default(T);

    public string ClassAccepted() => Reference("hello");
    public string ClassFallback() => Reference(1);
    public string StructAccepted() => Value(3);
    public string StructFallback() => Value("hello");
    public int InterfaceAndConstructor() => Construct(new ParityChild());
    public int ConstructorFallback() => Construct(new ParityArgument(4));
    public int InterfaceFallback() => Construct(new ParityEmpty());
    public int BaseAccepted() => Inherited(new ParityChild());
    public int BaseFallback() => Inherited(new ParityArgument(4));
    public string UnmanagedAccepted() => Unmanaged(4);
    public string UnmanagedFallback() => Unmanaged("hello");
    public int ParameterConstraint() => Related<ParityChild, ParityBase>(new ParityChild());
    public int ValueDefault() => Zero<int>();
    public bool ReferenceDefault() => Missing<ParityChild>() is null;
    public int GenericType() => new ParityFactory<ParityChild>().Create().Score();
    public int LocalFactory()
    {
        static T Create<T>() where T : ParityBase, new() => new T();
        return Create<ParityChild>().Score();
    }
}

public interface IParityScore
{
    int Score();
}

public class ParityBase : IParityScore
{
    public virtual int Score() => 5;
}

public class ParityChild : ParityBase
{
    public override int Score() => 8;
}

public class ParityEmpty { }

public class ParityArgument : IParityScore
{
    private readonly int number;
    public ParityArgument(int number) { this.number = number; }
    public int Score() => number;
}

public class ParityFactory<T> where T : IParityScore, new()
{
    public T Create() => new T();
}

public struct ParityStruct
{
    public int Value;
    public ParityStruct() { Value = 42; }
}

public struct ParityNested { public ParityStruct Inner; }
public struct ParityManaged { public string Text; }

public static class ParityExtensions
{
    public static string ItemName<T>(this T[] items) => typeof(T).Name;
    public static string ValueName<T>(this T item) where T : struct => typeof(T).Name;
    extension<T>(T value) where T : struct
    {
        public string Kind => typeof(T).Name;
    }
}
