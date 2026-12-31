using System;
using System.Collections.Generic;

public class LambdaInference
{
    // Infer from the lambda signature and body without ever invoking it.
    private string Infer<T, R>(T input, Func<T, R> project) => typeof(R).Name;
    private string Element<T, R>(T input, Func<T, List<R>> project) => typeof(R).Name;
    private string Chain<T, U, R>(Func<U, R> finish, Func<T, U> start, T input) =>
        typeof(U).Name + "/" + typeof(R).Name;

    private int calls;
    private long Widen(int value) { calls++; return value; }
    private string Label(int value) => "int";
    private bool Label(long value) => true;
    private T Identity<T>(T value) => value;
    private List<T> Wrap<T>(T value) => new List<T> { value };

    public string ScriptMethod() => Infer(2, n => Widen(n)) + "/" + calls;
    public string ScriptOverloads() => Infer(2, n => Label(n)) + "/" + Infer(2L, n => Label(n));
    public string ScriptGeneric() => Infer(2L, n => Identity(n));

    public string StringTransform() => Infer(" x ", s => s.Trim().ToUpperInvariant());
    public string StringPredicate() => Infer("abc", s => s.Contains("b"));
    public string StringOffset() => Infer("abc", s => s.IndexOf('b'));

    public string MathIntegral() => Infer(-1L, n => Math.Abs(n));
    public string MathFloating() => Infer(4, n => Math.Sqrt(n));
    public string MathWidening() => Infer(4, n => Math.Max(n, 5L));

    public string NestedCollection() => Element("abc", s => new List<int> { s.Length });
    public string NestedGenericCall() => Element(2L, n => Wrap(Identity(n)));
    public string NestedGenericInput() =>
        Infer(new List<List<uint>> { new List<uint> { 2U } }, rows => rows[0][0]);

    public string DependentArguments() => Chain(s => s.Length, n => n.ToString(), 3);
    public string DependentMethod() => Chain(n => Math.Abs(n), i => Widen(i), 3);
    public string MethodGroup() => Infer(3, Widen) + "/" + calls;
    public string OverloadedGroup() => Infer(3, Label) + "/" + Infer(3L, Label);
    public string GenericGroup() => Infer(3L, Identity);
    public string NestedGroup() => Element("hello", Wrap);
    public string DependentGroup() => Chain(s => s.Length, Label, 3);
    public string QualifiedGroup() => Infer(3, this.Label);
    public string QualifiedMath() => Infer(4, i => System.Math.Sqrt(i));
    public string StringArray() => Infer("one,two", s => s.Split(','));
    public string SinglePrecision() => Infer(4, i => MathF.Sqrt(i));
}
