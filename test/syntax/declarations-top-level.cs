using System;

var point = new Pair(2, 5);
Console.WriteLine(Format(point));

static string Format<T>(T value) where T : notnull => value.ToString() ?? "";

[method: Obsolete("Use named coordinates")]
internal readonly record struct Pair(
    [property: Obsolete] int X,
    [field: NonSerialized] int Y);
