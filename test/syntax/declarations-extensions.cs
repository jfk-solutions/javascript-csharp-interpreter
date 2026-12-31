using System;
using System.Collections.Generic;

namespace Syntax.Extensions;

public readonly record struct Distance(int Units);

public static class Helpers
{
    public static bool IsPositive(this int value) => value > 0;
    public static void Increment(ref this int value) => value++;
    public static int UnitsOf(this in Distance distance) => distance.Units;
    public static T Pick<T>(this T[] values, int index = 0) => values[index];

    extension<T>(IList<T> items) where T : notnull
    {
        public bool IsEmpty => items.Count == 0;
        public T First { get => items[0]; set => items[0] = value; }
        public T this[Index position]
        {
            get => items[position.GetOffset(items.Count)];
            set => items[position.GetOffset(items.Count)] = value;
        }
        public TResult FirstAs<TResult>(Func<T, TResult> convert) => convert(items[0]);
    }

    extension(ref int counter)
    {
        public void Add(int step) => counter += step;
    }

    extension(Distance)
    {
        public static Distance Zero => new(0);
        public static Distance FromUnits(int count) => new(count);
        public static Distance operator +(Distance left, Distance right) => new(left.Units + right.Units);
    }

    extension(scoped ReadOnlySpan<byte> bytes)
    {
        public byte this[int row, int column] => bytes[row * 8 + column];
    }
}
