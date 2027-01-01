using System;
using System.Runtime.CompilerServices;
using System.Collections.Generic;

public class UnionCases
{
    public string Inserted() {
        var items = new List<Reply>();
        items.Add(4L);
        items.Insert(item:5L,index:0);
        return Classify(items[0])+"/"+items[1].Value!.GetType().Name;
    }
    public string Keyed() {
        var map = new Dictionary<int,Reply>{{1,3L}};
        return Classify(map[1]);
    }
    public string Enqueued() {
        var q = new Queue<Reply>();
        q.Enqueue(3L);
        return Classify(q.Dequeue());
    }
    public bool Reflection() => typeof(Reply).IsSubclassOf(typeof(ValueType))
        && typeof(Reply).IsAssignableTo(typeof(IUnion)) && typeof(IUnion).IsInstanceOfType((Reply)3);
    public bool ArrayRelations() => typeof(object[]).IsAssignableFrom(typeof(string[]))
        && !typeof(object[]).IsAssignableFrom(typeof(int[])) && !typeof(object[,]).IsAssignableFrom(typeof(string[]));
    public bool CollectionRelations() => typeof(IEnumerable<object>).IsAssignableFrom(typeof(List<string>))
        && !typeof(List<object>).IsAssignableFrom(typeof(List<string>));
    public bool Primitives() => typeof(int?).IsAssignableFrom(typeof(int))
        && typeof(long).IsInstanceOfType(1L) && !typeof(int).IsInstanceOfType(1L);
    private static string Classify(Reply value) => value switch {
        int n => $"int:{n}", long n => $"long:{n}", string s => s, null => "empty"
    };
    public string ArrayCases() {
        Reply[] cases = [1, 2L, "ok", default];
        return $"{Classify(cases[0])}/{Classify(cases[1])}/{Classify(cases[2])}/{Classify(cases[3])}";
    }
    public string Empty() {
        Reply r = default;
        return $"{r is null}/{r is {}}/{r.Value is null}/{r is not null}";
    }
    public string ObjectView() {
        Reply r = 2L;
        object o = r;
        IUnion u = r;
        return $"{o is long}/{o is IUnion}/{u.Value}/{u.Value?.GetType().Name}";
    }
    public string CaseType() {
        Reply r = 10L;
        return $"{r.Value!.GetType().Name}/{r.GetType().Name}/{r.ToString()}";
    }
    public bool BoxedEquality() {
        Reply i = 1, l = 1L, j = 1;
        return i.Equals(j) && !i.Equals(l);
    }
    public string NumericConversion() {
        WideReply r = 1;
        return $"{r.Value!.GetType().Name}/{r is long n && n==1}";
    }
    public string Collection() {
        var items = new List<Reply> { 1, 2L, "text" };
        return $"{Classify(items[0])}/{Classify(items[1])}/{Classify(items[2])}";
    }
    public string Generic() {
        Option<int> number = 42;
        Option<long> other = 42L;
        return $"{number.Value!.GetType().Name}/{other.Value!.GetType().Name}/{number is int}";
    }
    public string Positional() {
        Outcome value = new Answer(5);
        return value switch { Answer(var n) => n.ToString(), string s => s, null => "empty" };
    }
    public string BoxedType() {
        Reply r = 1;
        return $"{r is object}/{r is ValueType}";
    }
    public string Property() {
        Reply r = 8;
        return r is { Value: int n } ? "yes"+n : "no";
    }
    public bool Constant() {
        Reply number = 1L;
        return number is 1L && number is not 1;
    }
    public bool Metadata() => typeof(Reply).IsValueType && typeof(IUnion).IsAssignableFrom(typeof(Reply));
    public string TypedNull() {
        Reply a = (string?)null;
        Reply? b = default(Reply);
        return $"{a is null}/{b is null}/{b.HasValue}";
    }
}
public union Reply(int, long, string?);
public union WideReply(long, string);
public union Option<T>(T, string?);
public record Answer(int Number);
public union Outcome(Answer, string);
