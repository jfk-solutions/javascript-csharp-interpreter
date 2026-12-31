#nullable enable
using System;
using System.Threading.Tasks;

namespace Syntax.Members;

public interface ISlot<T>
{
    T this[int index] { get; set; }
    T Current { get; }
    event Action<T> Updated;
    U Map<U>(Func<T, U> select);
}

public abstract class Root
{
    protected Root(int capacity) => Capacity = capacity;
    protected internal int Capacity { get; }
    private protected virtual void Reset() { }
    public abstract int Count { get; }
    public virtual string Title => "root";
}

public partial class Buffer : Root, ISlot<int>
{
    public const int Minimum = 1, DefaultSize = 8;
    private static readonly string Prefix;
    private volatile bool pending;
    private readonly int[] values;
    private int start, end;

    static Buffer() => Prefix = nameof(Buffer);
    public Buffer() : this(DefaultSize) { }
    public partial Buffer(int capacity);
    ~Buffer() { pending = false; }

    public sealed override int Count => end - start;
    public override string Title { get; } = Prefix;
    public required string Label { get; init; }
    public int Generation { get; private set; } = 1;
    public int Limit { get; set => field = Math.Max(value, Minimum); }
    public partial int Position { get; set; }
    public partial int this[int index] { get; set; }
    public ref int First => ref values[start];
    public ref readonly int At(int index) => ref values[index];
    public (int Start, int End) Bounds() => (start, end);

    public event Action<int>? Changed;
    public partial event Action<int> Published;
    int ISlot<int>.Current => values[start];
    int ISlot<int>.this[int index] { get => values[index]; set => values[index] = value; }
    event Action<int> ISlot<int>.Updated
    {
        add => Changed += value;
        remove => Changed -= value;
    }
    U ISlot<int>.Map<U>(Func<int, U> select) => select(values[start]);

    private protected override void Reset() => start = end = 0;
    partial void OnAdvance(int index);
    public async Task<int> ReadAsync(int index = 0)
    {
        await Task.Yield();
        return values[index];
    }
}

public partial class Buffer
{
    public partial Buffer(int capacity) : base(capacity) => values = new int[capacity];
    public partial int Position { get => start; set => start = value; }
    public partial int this[int index] { get => values[index]; set => values[index] = value; }
    public partial event Action<int> Published
    {
        add { Changed += value; }
        remove { Changed -= value; }
    }
    partial void OnAdvance(int index) => Changed?.Invoke(index);
}
