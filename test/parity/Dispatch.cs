public class Dispatch
{
    private int ReadBase(DispatchBase value) => value.Hidden();
    private DispatchBase MakeBase() => new DispatchChild();

    public int OverrideThroughBase()
    {
        DispatchBase item = new DispatchChild();
        return item.Virtual();
    }

    public int OverrideThroughChild() => new DispatchChild().Virtual();
    public int VirtualFromBaseBody() => new DispatchChild().CallVirtual();
    public int BaseMethod() => new DispatchChild().CallBase();
    public int BaseHiddenMethod() => new DispatchChild().CallBaseHidden();
    public int HiddenThroughChild() => new DispatchChild().Hidden();
    public int HiddenThroughParameter() => ReadBase(new DispatchChild());
    public int HiddenThroughReturn() => MakeBase().Hidden();
    public int HiddenThroughCast() => ((DispatchBase)new DispatchChild()).Hidden();
    public int HiddenFromBaseBody() => new DispatchChild().CallHidden();

    public int HiddenThroughBase()
    {
        DispatchBase item = new DispatchChild();
        return item.Hidden();
    }

    public int DistinctVirtualSlots()
    {
        var item = new DispatchLeaf();
        DispatchChild child = item;
        DispatchBase parent = item;
        return child.Slot() * 10 + parent.Slot();
    }

    public int InheritedOverload() => new DispatchChild().Pick(2);
    public int ChildOverload() => new DispatchChild().Pick("abc");
    public int DerivedCandidateFirst() => new DispatchChild().Choose("s");
    public int BaseCandidateFirst() => MakeBase().Choose("s");
    public int StaticHiding() => DispatchBase.Code() * 10 + DispatchChild.Code();
    public int StaticFromBaseBody() => DispatchChild.InheritedCode();

    public int VirtualProperty()
    {
        DispatchBase item = new DispatchChild();
        return item.Score;
    }

    public int VirtualSetter()
    {
        DispatchBase item = new DispatchChild();
        item.Score = 5;
        return item.Storage;
    }

    public int BaseProperty() => new DispatchChild().BaseScore();
    public int HiddenProperty() => MakeBase().Label;

    public int InterfaceOverride()
    {
        IDispatchValue item = new DispatchChild();
        return item.Virtual();
    }

    public int InterfaceDefault()
    {
        IDispatchValue item = new DispatchChild();
        return item.Compute();
    }

    public int InterfaceDefaultProperty()
    {
        IDispatchValue item = new DispatchChild();
        return item.Total;
    }

    public int ExplicitImplementation()
    {
        IDispatchLeft item = new DispatchBoth();
        return item.Read();
    }

    public int ExplicitCast() => ((IDispatchRight)new DispatchBoth()).Read();
    public int PublicImplementation() => new DispatchBoth().Read();

    public int ExplicitProperty()
    {
        IDispatchRight item = new DispatchBoth();
        return item.Value;
    }
}

public interface IDispatchValue
{
    int Virtual();
    int Compute() => Virtual() + 10;
    int Total => Virtual() + 20;
}

public class DispatchBase : IDispatchValue
{
    public int Storage = 1;
    public virtual int Score { get => Storage; set => Storage = value; }
    public int Label => 3;
    public virtual int Virtual() => 2;
    public virtual int Slot() => 1;
    public int Hidden() => 4;
    public int CallVirtual() => Virtual();
    public int CallHidden() => Hidden();
    public int Pick(int value) => 1;
    public int Choose(string value) => 3;
    public static int Code() => 2;
    public static int InheritedCode() => Code();
}

public class DispatchChild : DispatchBase
{
    public override int Score { get => Storage + 2; set => Storage = value + 1; }
    public new int Label => 7;
    public override int Virtual() => 5;
    public new virtual int Slot() => 2;
    public new int Hidden() => 6;
    public int CallBase() => base.Virtual();
    public int CallBaseHidden() => base.Hidden();
    public int BaseScore() => base.Score;
    public int Pick(string value) => 2;
    public int Choose(object value) => 4;
    public new static int Code() => 8;
}

public class DispatchLeaf : DispatchChild
{
    public override int Slot() => 3;
}

public interface IDispatchLeft
{
    int Read();
}

public interface IDispatchRight
{
    int Read();
    int Value { get; }
}

public class DispatchBoth : IDispatchLeft, IDispatchRight
{
    public int Read() => 1;
    int IDispatchLeft.Read() => 2;
    int IDispatchRight.Read() => 3;
    int IDispatchRight.Value => 4;
}
