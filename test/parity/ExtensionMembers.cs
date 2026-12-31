using System;
using System.Collections.Generic;

public class ExtensionMembers
{
    public int PrimitiveStatic() => int.Dozen;
    public int PrimitiveQualified() => System.Int32.Dozen;
    public int GenericFrameworkType() => List<int>.SingleItem(7)[0];
    public string GenericFrameworkQualified() => System.Collections.Generic.List<string>.SingleItem("hello")[0];
    public int StaticSetter()
    {
        ParityUnits.Limit = 10;
        ParityUnits.Limit += 2;
        return ParityUnits.Limit;
    }
    public int MultiIndex() => new ParityUnits(5)[2, 3];
    public string NamedArguments() => new ParityUnits(4).Describe(right: ">", left: "<");
    public int StaticProperty() => ParityUnits.One.Count;
    public int StaticMethod() => ParityUnits.FromPairs(4).Count;
    public int InstanceProperty() => new ParityUnits(5).DoubleCount;
    public int InstanceMethod() => new ParityUnits(4).Scale(3);
    public int LegacyMethod() => new ParityUnits(3).PlusOne();
    public int LegacyStaticCall() => ParityUnitExtensions.PlusOne(new ParityUnits(6));
    public int UnaryMinus() => (-new ParityUnits(4)).Count;
    public int BinaryAddition() => (new ParityUnits(3) + new ParityUnits(4)).Count;
    public int BinaryMixedRight() => (new ParityUnits(5) * 2).Count;
    public int BinaryMixedLeft() => (3 * new ParityUnits(4)).Count;
    public int CheckedAddition() => checked((new ParityUnits(5) + new ParityUnits(4)).Count);
    public int CheckedOverflow() => checked((new ParityUnits(int.MaxValue) + new ParityUnits(1)).Count);
    public int GenericProperty() => new ParityEnvelope<int>(7).Content;
    public string GenericMethod() => new ParityEnvelope<string>("hi").Unpack();
    public int GenericStaticMethod() => ParityEnvelope<int>.Wrap(9).Item;
    public int GenericArray() => new int[] { 4, 8, 3 }.LastItem;
    public string LegacyGeneric() => new ParityEnvelope<string>("old").Extract();
    public int ExtensionIndexer() => new ParityUnits(3)[2];

    public int RefInt()
    {
        int n = 3;
        n.Increase(4);
        return n;
    }

    public int RefProperty()
    {
        int n = 1;
        n.Following = 8;
        return n;
    }

    public int RefArrayElement()
    {
        int[] values = { 2, 4 };
        int index = 0;
        values[index++].Increase(5);
        return values[0] * 10 + index;
    }

    public int RefStruct()
    {
        var units = new ParityUnits(3);
        units.Grow();
        return units.Count;
    }

    public int RefStructReplacement()
    {
        var units = new ParityUnits(2);
        units.Replace(7);
        return units.Count;
    }

    public int LegacyRef()
    {
        int n = 3;
        n.Triple();
        return n;
    }

    public int LegacyRefStructArray()
    {
        var units = new ParityUnits[] { new ParityUnits(6) };
        units[0].Reset();
        return units[0].Count;
    }
}

public struct ParityUnits
{
    public int Count;
    public ParityUnits(int count) { Count = count; }
}

public class ParityEnvelope<T>
{
    public T Item;
    public ParityEnvelope(T item) { Item = item; }
}

public static class ParityUnitExtensions
{
    public static int PlusOne(this ParityUnits units) => units.Count + 1;
    public static T Extract<T>(this ParityEnvelope<T> envelope) => envelope.Item;
    public static void Triple(this ref int number) => number *= 3;
    public static void Reset(this ref ParityUnits units) => units = new ParityUnits(0);

    extension(ParityUnits)
    {
        public static int Limit { get => limit; set => limit = value; }
        public static ParityUnits One => new ParityUnits(1);
        public static ParityUnits FromPairs(int pairs) => new ParityUnits(pairs * 2);
        public static ParityUnits operator -(ParityUnits units) => new ParityUnits(-units.Count);
        public static ParityUnits operator +(ParityUnits a, ParityUnits b) => new ParityUnits(a.Count + b.Count);
        public static ParityUnits operator checked +(ParityUnits a, ParityUnits b) => new ParityUnits(checked(a.Count + b.Count + 1));
        public static ParityUnits operator *(ParityUnits a, int b) => new ParityUnits(a.Count * b);
        public static ParityUnits operator *(int a, ParityUnits b) => new ParityUnits(a * b.Count);
    }

    extension(ParityUnits units)
    {
        public int this[int row, int column] => row * units.Count + column;
        public string Describe(string left, string right) => left + units.Count + right;
        public int DoubleCount => units.Count * 2;
        public int Scale(int scale) => units.Count * scale;
        public int this[int offset] => units.Count + offset;
    }

    extension(ref ParityUnits units)
    {
        public void Grow() => units.Count++;
        public void Replace(int count) => units = new ParityUnits(count);
    }

    extension(ref int number)
    {
        public void Increase(int step) => number += step;
        public int Following
        {
            get => number + 1;
            set => number = value - 1;
        }
    }

    extension<T>(ParityEnvelope<T> envelope)
    {
        public T Content => envelope.Item;
        public T Unpack() => envelope.Item;
        public static ParityEnvelope<T> Wrap(T item) => new ParityEnvelope<T>(item);
    }

    extension<T>(T[] items)
    {
        public T LastItem => items[items.Length - 1];
    }

    private static int limit;
    extension(int)
    {
        public static int Dozen => 12;
    }
    extension<T>(List<T>)
    {
        public static List<T> SingleItem(T value) => new List<T> { value };
    }
}
