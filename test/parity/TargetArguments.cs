using System.Collections.Generic;

public class TargetArguments
{
    private int Read(ParityTargetValue item) => item.Value;
    private int Pair(ParityTargetValue left, ParityTargetValue right) => left.Value * 10 + right.Value;
    private int Defaults(int number, bool flag, ParityTargetValue? item) =>
        number + (flag ? 10 : 20) + (item == null ? 3 : 4);
    private int ListCode(List<int> values) => values.Count * 10 + values[0];
    private int Unique(HashSet<int> values) => values.Count;
    private int Select(ParityTargetValue item, int key) => item.Value + key;
    private int Select(ParityTargetOffset item, string key) => item.Value + key.Length;
    private T Identity<T>(T value) => value;
    private T Second<T>(T first, T second) => second;
    private int CountItems<T>(T sample, List<T> values) => values.Count;
    private int Total(params ParityTargetValue[] values)
    {
        int total = 0;
        foreach (var item in values) total += item.Value;
        return total;
    }

    public int EmptyNew() => Read(new());
    public int TypedListAdd()
    {
        var values = new List<ParityTargetValue> { new(2) };
        values.Add(new() { Value = 4 });
        values.Insert(1, new(3));
        return values[0].Value * 100 + values[1].Value * 10 + values[2].Value;
    }
    public int TypedDictionaryAdd()
    {
        Dictionary<string,ParityTargetValue> values = new();
        values.Add("a", new(4));
        values.TryAdd("b", new(5));
        return values["a"].Value * 10 + values["b"].Value;
    }
    public int NestedListAdd()
    {
        var rows = new List<HashSet<int>>();
        rows.Add([1, 1, 2]);
        return rows[0].Count;
    }
    public int ReorderedCollectionCall()
    {
        int i = 0;
        var entries = new Dictionary<int,ParityTargetValue>();
        entries.Add(value: new(++i), key: ++i);
        var items = new List<ParityTargetValue>();
        items.Insert(item: new(++i), index: default);
        return entries[2].Value * 10 + items[0].Value;
    }
    public int QueueDefault()
    {
        Queue<int> queue = new();
        queue.Enqueue(default);
        queue.Enqueue(3);
        return queue.Dequeue() + queue.Dequeue();
    }
    public int SetViewBeforeAndAfterCount()
    {
        SortedSet<int> values = [1, 2, 3, 4, 5];
        var view = values.GetViewBetween(1, 4);
        view.ExceptWith([2]);
        int size = view.Count;
        view.ExceptWith([2]);
        return size * 10 + view.Count;
    }
    public int ConstructorArgument() => Read(new(13));
    public int ObjectInitializer() => Read(new() { Value = 9 });
    public int DefaultArguments() => Defaults(default, default, default);
    public int GenericDefault() => Second(42, default);
    public int NamedReordered() => Pair(right: new(4), left: new(7));
    public int ListInitializer() => ListCode(new() { 8, 3 });
    public int SetInitializer() => Unique(new() { 2, 2, 5 });
    public int ListLiteral() => ListCode([5, 6, 8]);
    public int SetLiteral() => Unique([2, 3, 5, 3, 2]);
    public int IntegerOverload() => Select(new(3), 8);
    public int StringOverload() => Select(new(3), "ab");
    public int ExplicitGeneric() => Identity<ParityTargetValue>(new(11)).Value;
    public int InferredGeneric() => Second(new ParityTargetValue(1), new(5)).Value;
    public int GenericCollection() => CountItems(3, [1, 2, 3]);
    public int ExpandedParams() => Total(new(), new(3), new() { Value = 5 });
    public int NestedConstructor() => new ParityTargetGroup(new(8), [2, 9]).Score;
    public int NamedConstructor() => new ParityTargetGroup(values: new() { 5 }, item: new(4)).Score;

    public int Declarations()
    {
        ParityTargetValue item = new(6);
        List<ParityTargetValue> values = [item, new(3)];
        return Pair(values[0], values[1]);
    }

    public int NestedCalls() => Read(Identity<ParityTargetValue>(new(14)));

    public int Conditional()
    {
        bool first = false;
        return Read(first ? new(2) : new(5));
    }

    public int Switch()
    {
        int key = 2;
        return Read(key switch { 1 => new(4), 2 => new(7), _ => new() });
    }

    public int EvaluationOrder()
    {
        int i = 1;
        int result = Pair(right: new(i++), left: new(i++));
        return result * 10 + i;
    }

    public int OverloadSideEffect()
    {
        int calls = 0;
        int result = Select(new(++calls), "a");
        return result * 10 + calls;
    }

    public int ConditionalSideEffect()
    {
        int i = 1;
        int result = Read(i == 1 ? new(i++) : new(++i));
        return result * 10 + i;
    }
}

public sealed class ParityTargetValue
{
    public int Value { get; set; }
    public ParityTargetValue() { Value = 7; }
    public ParityTargetValue(int value) { Value = value; }
}

public sealed class ParityTargetOffset
{
    public int Value { get; }
    public ParityTargetOffset(int value) { Value = 100 + value; }
}

public sealed class ParityTargetGroup
{
    public int Score { get; }
    public ParityTargetGroup(ParityTargetValue item, List<int> values)
    {
        Score = item.Value * 10 + values[0];
    }
}
