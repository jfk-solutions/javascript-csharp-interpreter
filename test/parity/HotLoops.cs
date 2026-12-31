using System;

public class HotLoops
{
    public int UncheckedSum()
    {
        int total = int.MaxValue - 1;
        unchecked
        {
            for (int i = 0; i < 128; i++) total += i;
        }
        return total;
    }

    public int UncheckedProduct()
    {
        int value = 123456789;
        for (int i = 1; i < 65; i++) value = unchecked(value * 31 + i);
        return value;
    }

    public uint UnsignedWrap()
    {
        uint value = 1;
        for (uint i = 0; i < 64; i++) value -= i;
        return value;
    }

    public int CheckedSum()
    {
        int total = int.MaxValue - 1000;
        checked
        {
            for (int i = 0; i < 128; i++) total += i;
        }
        return total;
    }

    public int CheckedUpdate()
    {
        int count = 0;
        checked
        {
            for (int i = int.MaxValue - 4; i <= int.MaxValue; i++)
                if (++count == 6) break;
        }
        return count;
    }

    public int[] ExceptionPreservesTarget()
    {
        int total = int.MaxValue - 3, step = 0;
        try
        {
            checked
            {
                while (step < 10) total += ++step;
            }
        }
        catch (OverflowException) { return [total, step]; }
        return [];
    }

    public int NestedBreakContinue()
    {
        int total = 0;
        for (int i = 0; i < 16; i++)
        {
            for (int j = 0; j < 20; j++)
            {
                if (j == i) break;
                if ((j & 1) == 0) continue;
                total += i * j;
            }
        }
        return total;
    }

    public int[] CapturedLocals()
    {
        Func<int>[] read = new Func<int>[4];
        for (int i = 0; i < read.Length; i++)
        {
            int snapshot = i;
            read[i] = () => i * 10 + snapshot;
            snapshot += 2;
        }
        return [read[0](), read[1](), read[2](), read[3]()];
    }

    public int[] CapturedForeach()
    {
        Func<int>[] read = new Func<int>[3];
        int i = 0;
        foreach (int value in new[] { 8, 2, 4 }) read[i++] = () => value;
        return [read[0](), read[1](), read[2]()];
    }

    public int[] IndexSideEffects()
    {
        int[] values = [10, 20, 30, 40];
        int index = 0;
        for (int i = 0; i < values.Length; i++)
            values[index++] += index;
        return values;
    }

    public int[] ConditionAndUpdate()
    {
        int tests = 0, updates = 0, total = 0;
        for (int i = 0; tests++ < 10; i++, updates++)
        {
            if (i == 6) break;
            if (i % 3 == 0) continue;
            total += i;
        }
        return [tests, updates, total];
    }

    public int MutatedBound()
    {
        int end = 20, total = 0;
        for (int i = 0; i < end; i++)
        {
            total += i;
            end--;
        }
        return total;
    }

    public int CapturedAccumulator()
    {
        int sum = 0;
        Action add = () => sum++;
        for (int i = 0; i < 32; i++)
        {
            sum += i;
            add();
        }
        return sum;
    }
}
