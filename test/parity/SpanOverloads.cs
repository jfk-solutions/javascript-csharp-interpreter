using System;

public class SpanOverloads
{
    private string View(Span<int> values) => "span:" + values.Length;
    private string View(ReadOnlySpan<int> values) => "readonly:" + values.Length;

    public string BothViewsCollection() => View([1, 2]);
    public string BothViewsArray() => View(new int[] { 1, 2, 3 });
    public string MutableIdentity()
    {
        Span<int> values = [4, 5];
        return View(values);
    }
    public string ReadOnlyIdentity()
    {
        ReadOnlySpan<int> values = [6];
        return View(values);
    }

    private string Mutable(int[] values) => "array:" + values.Length;
    private string Mutable(Span<int> values) => "span:" + values.Length;

    public string MutableCollection() => Mutable([10, 20]);
    public string MutableArray() => Mutable(new[] { 1, 2 });
    public string ExplicitMutable() => Mutable((Span<int>)new[] { 3, 5, 7 });

    private string Read(ReadOnlySpan<int> values) => "readonly:" + values.Length;
    private string Read(int[] values) => "array:" + values.Length;

    public string ReadCollection() => Read([8, 9]);
    public string ReadEmpty() => Read([]);
    public string ReadArray() => Read((int[])[1, 2, 3]);
    public string ReadSpread()
    {
        int[] middle = [2, 3];
        return Read([1, ..middle, 4]);
    }

    private string Pack(params int[] values) => "array:" + values.Length;
    private string Pack(params ReadOnlySpan<int> values) => "readonly:" + values.Length;

    public string ExpandedParams() => Pack(1, 2, 3);
    public string EmptyParams() => Pack();
    public string ArrayParams() => Pack(new[] { 5, 6 });
    public string CollectionParams() => Pack([7, 8, 9]);

    private string Generic<T>(ReadOnlySpan<T> values) => "readonly:" + typeof(T).Name;
    private string Generic<T>(T[] values) => "array:" + typeof(T).Name;

    public string InferredCollection() => Generic([1L, 2L]);
    public string InferredArray() => Generic(new[] { 1, 2 });
    public string ExplicitGeneric() => Generic<int>([3, 4]);
}
