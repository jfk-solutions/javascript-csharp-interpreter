using System;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace SyntaxCases;

public sealed class ResourceFlow
{
    private readonly object gate = new();
    private int count;

    private sealed class Lease : IDisposable, IAsyncDisposable
    {
        public void Dispose() { }
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    public void Guard(bool reject)
    {
        using var outer = new Lease();
        using (Lease first = new(), second = new())
        using (new Lease())
        {
            try
            {
                lock (gate)
                {
                    if (reject) throw new InvalidOperationException("closed");
                    count++;
                }
            }
            catch (InvalidOperationException error) when (error.Message.Length > 0)
            {
                throw;
            }
            catch (ArgumentException) { return; }
            catch when (reject) { return; }
            catch { throw; }
            finally { count++; }
        }
    }

    public IEnumerable<int> RunningTotals(int limit)
    {
        int total = 0;
        int Add(int n) { total += n; return total; }

        [System.Diagnostics.DebuggerStepThrough]
        static T Copy<T>(T value) where T : struct => value;

        static IEnumerable<int> Indexes(int length)
        {
            for (int i = 0; i < length; ++i) yield return i;
        }

        using var resource = new Lease();
        try
        {
            foreach (var n in Indexes(limit))
            {
                if (n > 8) yield break;
                yield return Copy(Add(n));
            }
        }
        finally { count++; }
    }

    public async IAsyncEnumerable<int> ReadAsync(int length)
    {
        await using var lease = new Lease();
        foreach (var value in RunningTotals(length))
        {
            await Task.Yield();
            if (value > 16) yield break;
            yield return value;
        }
    }

    public async Task<int> CollectAsync()
    {
        static async Task<int> TwiceAsync(int value)
        {
            await Task.Delay(1);
            return 2 * value;
        }

        int total = 0;
        await using (var lease = new Lease())
        {
            try
            {
                await foreach (int value in ReadAsync(10))
                    total += await TwiceAsync(value);
            }
            catch (Exception ex) when (ex.Message.Length > 0)
            {
                await Task.Yield();
                throw;
            }
            finally { await Task.Yield(); }
        }
        return total;
    }
}
