using System;
using System.Collections.Generic;

public class OverloadSelection
{
    private string Width(int value) => "int";
    private string Width(long value) => "long";
    private string Width(object value) => "object";
    public string CompactWidths() => Width(1) + "/" + Width(1L) + "/" + Width((object)1L);

    private string Signed(short value) => "short";
    private string Signed(ushort value) => "ushort";
    public string SignedConstant() => Signed(1);
    public string ExplicitUnsigned() => Signed((ushort)1);

    private string Lift(int? value) => "int?";
    private string Lift(long? value) => "long?";
    public string LiftedNull() => Lift(null);
    public string LiftedValue() => Lift(3);
    public string LiftedVariable()
    {
        long? value = null;
        return Lift(value);
    }

    private string Specific(object value) => "object";
    private string Specific(string? value) => "string";
    public string NullLiteral() => Specific(null);
    public string StaticType()
    {
        object item = "hello";
        return Specific(item);
    }

    private string Optional(int first, long second = 2) => "long";
    private string Optional(long second, int first, int third = 3) => "third";
    public string NamedOptional() => Optional(first: 1);
    public string NamedReordered() => Optional(first: 1, second: 2L, third: 3);

    private string Pack(int value) => "fixed";
    private string Pack(params int[] values) => "params" + values.Length;
    public string Expanded() => Pack() + "/" + Pack(1) + "/" + Pack(1,2);
    public string NormalArray() => Pack(new int[] { 1, 2, 3 });
    private int Count(params object[] values) => values.Length;
    public int CovariantArray() => Count(new string[] { "a", "b" });
    public int ValueArray() => Count(new int[] { 1, 2 });
    private int Total(params List<int> values) => values.Count;
    public int CollectionParams() => Total(1, 2, 3);
    private int Rows(params int[][] values) => values.Length;
    private int GenericRows<T>(params T[] values) => values.Length;
    private string RowType<T>(params T[] values) => typeof(T).Name;
    public int ExpandedRow() => Rows(new int[] { 1, 2 });
    public int NullRow() => Rows((int[])null!);
    public int ExplicitRow() => GenericRows<int[]>(new int[] { 1, 2 });
    public string NullParamsInference() => RowType((int[])null!);

    private string Generic<T>(T value) => "generic";
    private string Generic(int value) => "int";
    public string GenericTie() => Generic(1) + "/" + Generic(1L);
    private string Shape<T>(T value) => "scalar";
    private string Shape<T>(T[] value) => "array";
    public string GenericSpecificity() => Shape(new int[] { 42 });

    private string Missing<T>(T value) => "generic";
    private string Missing(object? value) => "object";
    private string MissingArray<T>(T[] value) => "generic";
    private string MissingArray(object? value) => "object";
    private string Unbound<T>(int value) => "generic";
    private string Unbound(long value) => "long";
    public string NullInference() => Missing(null);
    public string NullArrayInference() => MissingArray(null);
    public string UnusedTypeParameter() => Unbound(1);

    private string Common<T>(T left, T right) => typeof(T).Name;
    public string Widening() => Common(2L, 3) + "/" + Common(3, 2L);
    public string InferredNullable()
    {
        int? n = 1;
        return Common(n, 2);
    }
    private string Projection<T>(IEnumerable<T> values) => typeof(T).Name;
    public string ArrayProjection() => Projection(new uint[] { 1, 2 });
    public string ListProjection() => Projection(new List<long> { 1L, 2L });

    private string Transform<T, U>(Func<T, U> convert, T item) =>
        typeof(T).Name + "/" + typeof(U).Name;
    public string DeferredLambda() => Transform(value => value.Length, "sample");
    public string ExplicitLambda() => Transform((int value) => value + 1L, 2);
}
