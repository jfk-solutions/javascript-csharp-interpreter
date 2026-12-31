extern alias Previous;
global using System;
global using static System.Math;
global using IndexPair = (int Row, int Column);
using PreviousKey = Previous::Keys.Key;
using TextById = global::System.Collections.Generic.Dictionary<int, string>;
using SampleMatrix = double[,];

[assembly: System.Reflection.AssemblyMetadata("Mode", "Syntax")]
[module: System.CLSCompliant(false)]

namespace Syntax.Storage
{
    using Id = System.Int64;
    using static global::System.String;

    [AttributeUsage(AttributeTargets.All, AllowMultiple = true)]
    public sealed class NoteAttribute<T>(string text) : Attribute
    {
        public string Text { get; } = text;
        public Type? Source { get; init; }
    }

    [type: Note<int>("lookup", Source = typeof(System.Collections.Generic.Dictionary<,>)), Obsolete,]
    internal partial class Catalog<[Note<int>("key")] T> where T : notnull
    {
        private readonly TextById names = new();
        public Id Generation { get; private set; }
        public class Page<U>
        {
            public readonly record struct Entry<V>(T Key, U Value, V Tag);
        }
    }

    namespace Nested
    {
        public readonly record struct Cell(IndexPair Position, double Value);
        internal delegate void Migrate(PreviousKey legacy, SampleMatrix target);
    }
}

namespace Syntax.Storage
{
    using Id = System.String;

    internal partial class Catalog<T> where T : notnull
    {
        public Id Label { get; set; } = "";
    }
}
