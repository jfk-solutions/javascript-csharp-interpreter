using Pick = ParityLookup.Left.Item;
using ParityLookup.Left;

namespace ParityLookup.Scope
{
    using Pick = global::ParityLookup.Right.Item;
    using Branch = global::ParityLookup.Right;
    using NumberBox = global::ParityLookup.Left.Box<int>;
    using NestedBox = global::ParityLookup.Left.Box<int>.Nested<long>;
    using static global::ParityLookup.Right.Functions;

    public class NamespaceLookup
    {
        public int LocalNamespace() => Item.Code;
        public int LocalConstruction() => new Item().Read();
        public int AliasShadowsOuter() => Pick.Code;
        public int AliasConstructed() => new Pick().Read();
        public int NamespaceAlias() => Branch.Item.Code;
        public int AliasQualifier() => Branch::Item.Code;
        public int AliasQualifierWithLocal()
        {
            int Branch = 12;
            return Branch + Branch::Item.Code;
        }
        public int RelativeNamespace() => Left.Item.Code;
        public int RelativeQualified() => ParityLookup.Left.Item.Code;
        public int RootQualifier() => global::ParityLookup.Left.Item.Code;
        public int RootConstruction() => new global::ParityLookup.Left.Item().Read();
        public int ImportedStatic() => Add(Base);
        public int ImportedNested() => new Token().Value;
        public string ClosedAlias() => new NumberBox().Name();
        public string NestedAlias() => new NestedBox().Name();
        public string NestedThroughAlias() => new NumberBox.Nested<string>().Name();
        public int ValueShadowsAlias()
        {
            var Pick = new Item();
            return Pick.Read();
        }
    }

    public class Item
    {
        public const int Code = 3;
        public int Read() => Code;
    }
}

namespace ParityLookup.Left
{
    // Imported at file scope, outside the narrower using static directive.
    public class Token { public int Value => 91; }

    public class Item
    {
        public const int Code = 1;
        public int Read() => Code;
    }

    public class Box<T>
    {
        public string Name() => typeof(T).Name;
        public class Nested<U>
        {
            public string Name() => typeof(T).Name + "/" + typeof(U).Name;
        }
    }
}

namespace ParityLookup.Right
{
    public class Item
    {
        public const int Code = 2;
        public int Read() => Code;
    }

    public static class Functions
    {
        public const int Base = 8;
        public static int Add(int n) => n + 4;
        public class Token { public int Value => 6; }
    }
}

// A relative lookup of ParityLookup.Left.Item inside Scope would bind here.
namespace ParityLookup.Scope.ParityLookup.Left
{
    public class Item
    {
        public const int Code = 99;
        public int Read() => Code;
    }
}
