#nullable enable
using System;
using System.Collections.Generic;

namespace Syntax.Types;

file sealed class LocalTag { }

[Flags]
public enum Access : ushort
{
    None,
    Read = 1 << 0,
    Write = 1 << 1,
    [Obsolete("Use explicit flags")] All = Read | Write,
}

public closed record class Outcome;
public sealed record Completed(string Text) : Outcome;
public sealed record Failed(int Code, string? Message = null) : Outcome;

public closed class Phase { }
public sealed class Starting : Phase { }
public sealed class Running(int count) : Phase
{
    public int Count => count;
}

public union Token(string, int, DateTime);
public union Result<T>(T, Failed, (int Code, string Reason)) where T : notnull
{
    public bool Succeeded => Value is T;
}

public record Person
{
    public required string Name { get; init; }
}

public record struct MutablePoint(int X, int Y);
public readonly record struct RangePair<T>(T Start, T End) where T : IComparable<T>;
public readonly struct Offset(int delta)
{
    public int Apply(int value) => value + delta;
}

public delegate TResult ConvertValue<in T, out TResult>(T value);
public delegate ref readonly T ReadAt<T>(T[] data, int index) where T : unmanaged;

public interface ITransform<in T, out TResult>
{
    TResult Transform(T input);
    static int Version => 1;
    static virtual string Label => "transform";
    static abstract int Size { get; }
}

public abstract class Generator<TBase, TNode, TKey, TOptional, TData>
    where TBase : class
    where TNode : TBase, IDisposable, new()
    where TKey : notnull
    where TOptional : class?
    where TData : struct, IComparable<TData>
{
    public abstract T? Resolve<T>(TKey key);
    public void Visit<TItem>(TItem item) where TItem : allows ref struct { }
    public void Clear<TItem>(ref TItem item) where TItem : unmanaged => item = default;
}

public sealed class Node : IDisposable
{
    public void Dispose() { }
}

public sealed class NodeGenerator
    : Generator<object, Node, int, string, long>
{
    public override T? Resolve<T>(int key) where T : default => default;
}
