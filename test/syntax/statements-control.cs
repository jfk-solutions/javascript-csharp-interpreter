using System;

namespace SyntaxCases;

public static class StatementFlow
{
    public static int SumWindow(int[] readings)
    {
        const int low = 0, high = 100;
        int total = 0, skip = 0;
        ;
        for (int i = 0, j = readings.Length - 1; i < j; i++, --j)
        {
            if (readings[i] < low)
                continue;
            else if (readings[j] > high)
                break;
            else
                total += readings[i] + readings[j];
        }

        int start, end;
        for (start = 0, end = readings.Length; start < end; start++)
            if (readings[start] == 0) skip++;

        while (skip > 0) --skip;
        do { total++; } while (total < 0);
        for (;;)
        {
            if (total > 0) return total;
            total++;
        }
    }

    public static int Classify(int input)
    {
        int score = 0;
    retry:
        switch (input)
        {
            case -1:
                input = 1;
                goto retry;
            case 0:
            case 1:
                score++;
                goto case 2;
            case 2:
                score += 2;
                goto default;
            case int n when n > 10:
                score += n;
                break;
            default:
                goto done;
        }
    done:
        return score;
    }

    // C# 15 permits a loop label after break and continue.
    public static int ReadRows(int[][] rows)
    {
        int score = 0;
    outer:
        foreach (var row in rows)
        {
            for (int column = 0; column < row.Length; column++)
            {
                switch (row[column])
                {
                    case -1: break outer;
                    case 0: continue outer;
                    default: score += row[column]; break;
                }
            }
        }
        return score;
    }

    public static int Transform(Span<int> values)
    {
        if (values.Length == 0) return 0;
        foreach (ref int item in values) item += 1;
        ref var first = ref values[0];
        scoped ref readonly int saved = ref first;
        int sum = saved;
        foreach (ref readonly var item in values)
            checked { sum += item; }
        unchecked { first *= 2; }
        return sum;
    }

    public static int Coordinates()
    {
        int[,] matrix = { { 1, 2 }, { 3, 4 } };
        (int row, int column) = (0, 1);
        var (left, _) = (matrix[row, column], matrix[column, row]);
        (row, column) = (column, row);
        (int x, int y)[] points = { (row, column), (2, 3) };
        foreach (var (x, y) in points) left += x + y;
        foreach ((int x, int y) in points) left += x * y;
        return left;
    }
}
