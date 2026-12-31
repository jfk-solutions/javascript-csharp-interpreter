using System;
using System.Collections.Generic;
using System.Linq;

public class IndexersAndKeys
{
    public string IndexWidths()
    {
        var index = new ParityTypedIndexer();
        return index[1] + "/" + index[1L] + "/" + index[(object)1L];
    }

    public string IndexCharacters()
    {
        var index = new ParityTypedIndexer();
        return index['a'] + "/" + index["a"];
    }

    public string IndexWrite()
    {
        var index = new ParityTypedIndexer();
        long key = 1;
        index[key++] += "!";
        return index.Log + "/" + key;
    }

    public string IndexPair()
    {
        var index = new ParityTypedIndexer();
        return index[1, 2L] + "/" + index[1L, 2];
    }

    public string IndexDefault()
    {
        var child = new ParityChildIndex();
        ParityBaseIndex parent = child;
        return parent[1] + "/" + child[1];
    }

    public int IndexNamed()
    {
        ParityBaseIndex parent = new ParityChildIndex();
        return parent[column: 2, row: 1];
    }

    public int IndexParams() => new ParityVariableIndex()[1, "b", 3L];

    public string DictionaryIndexes()
    {
        var keys = new Dictionary<object,string>();
        keys[1] = "int";
        keys[1L] = "long";
        return keys.Count + "/" + keys[1] + "/" + keys[1L];
    }

    public string DictionaryCalls()
    {
        var keys = new Dictionary<object,string>();
        keys.Add(1, "int");
        keys.Add(1L, "long");
        keys.Remove(1);
        return keys.ContainsKey(1) + "/" + keys.ContainsKey(1L) + "/" + keys[1L];
    }

    public string DictionaryBoxes()
    {
        object small = 1;
        object wide = 1L;
        var keys = new Dictionary<object,string> { [small] = "i", [wide] = "l" };
        keys.TryGetValue(wide, out var item);
        return keys[small] + "/" + item;
    }

    public string LookupComparer()
    {
        string[] data = ["a", "B", "A"];
        var lookup = data.ToLookup(s => s, StringComparer.OrdinalIgnoreCase);
        return lookup.Count + "/" + lookup.First().Key + "/" + string.Join("", lookup["A"]);
    }

    public int[] LookupMissing()
    {
        var lookup = new[] { 1, 3, 5 }.ToLookup(i => i % 2, i => i * 2);
        return [lookup.Count, lookup[0].Count(), lookup[1].Sum()];
    }

    public string LookupNull()
    {
        string?[] data = [null, "a", null];
        var lookup = data.ToLookup(s => s);
        return lookup.Contains(null) + "/" + lookup[null].Count();
    }

    public int LookupStructural()
    {
        var lookup = new[] { 1, 2, 3 }.ToLookup(i => (i % 2, "tag"));
        return lookup[(1, "tag")].Sum();
    }

    public int[] LookupBoxes()
    {
        object[] data = [1, 1L, 1L];
        var lookup = data.ToLookup(v => v);
        return [lookup.Count, lookup[1].Count(), lookup[1L].Count()];
    }
}

public class ParityTypedIndexer
{
    public string Log = "";
    public string this[int i] => "int";
    public string this[long i] { get => "long"; set => Log = i + ":" + value; }
    public string this[object o] => "object";
    public string this[char c] => "char";
    public string this[string s] => "string";
    public string this[int i, long j] => "int-long";
    public string this[long i, int j] => "long-int";
}

public class ParityBaseIndex
{
    public virtual int this[int row, int column = 3] => -1;
}

public class ParityChildIndex : ParityBaseIndex
{
    public override int this[int x, int y = 6] => x * 10 + y;
}

public class ParityVariableIndex
{
    public int this[params object[] keys] => keys.Length;
}
