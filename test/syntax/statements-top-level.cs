using System;
using System.Collections.Generic;
using System.Threading.Tasks;

await using var session = new Session();
var result = 0;
await foreach (var value in ValuesAsync(args.Length))
{
    result += value;
}
Console.WriteLine(result);
return result;

static async IAsyncEnumerable<int> ValuesAsync(int count)
{
    await Task.Yield();
    for (int i = 0; i < count; i++) yield return i;
}

sealed class Session : IAsyncDisposable
{
    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}
