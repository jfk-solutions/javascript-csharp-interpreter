#define EXAMPLE
#define LEGACY
#undef LEGACY
#if LEGACY
#error The legacy branch must stay disabled.
#elif (EXAMPLE == true && !LEGACY) || false
#define ACTIVE
#else
#warning No implementation selected.
#endif

#if false
// File-based app directives are inactive in an ordinary .cs compilation unit.
#:sdk Microsoft.NET.Sdk
#:property LangVersion=15
    Disabled text need not be valid C#.
#endif

#nullable enable
#nullable disable warnings
#nullable restore warnings
#nullable enable annotations
#pragma warning disable CS1591, CS1573
#pragma checksum "mapped.cs" "{8829d00f-11b8-4213-878b-770e8597ac16}" "AABBCCDD"

using System;

namespace Syntax.Trivia;

#region Documentation
/**
 * <summary>A <typeparamref name="T"/> paired with a label.</summary>
 * <typeparam name="T">The type of the stored value.</typeparam>
 * <remarks>
 *   <para>Use <see cref="Sample{T}.Sample(T)"/> to construct a sample.</para>
 *   <list type="bullet">
 *     <item><description><see cref="this[int]"/> reads a character.</description></item>
 *     <item><description><see cref="operator +(Sample{T}, string)"/> appends text.</description></item>
 *     <item><description><see cref="explicit operator string(Sample{T})"/> returns the label.</description></item>
 *   </list>
 * </remarks>
 * <seealso cref="global::System.Collections.Generic.IEnumerable{T}"/>
 */
public sealed class Sample<T>
{
    public Sample(T value) => Value = value;
    public T Value { get; }

    /// <value>Text displayed by the indexer, initially <see cref="string.Empty"/>.</value>
    public string Label { get; private set; } = "";
    public char this[int index] => Label[index];
    public static Sample<T> operator +(Sample<T> sample, string text)
    {
        sample.Label += text;
        return sample;
    }
    public static explicit operator string(Sample<T> sample) => sample.Label;

    /// <summary>Copy <paramref name="item"/> to <paramref name="result"/>.</summary>
    /// <typeparam name="U">Value type or reference type.</typeparam>
    /// <param name="item">An input passed by reference.</param>
    /// <param name="result">The copied value.</param>
    /// <returns><see langword="true"/> if the value is not <see langword="null"/>.</returns>
    /// <remarks>
    /// <!-- A documentation comment can contain XML comments. -->
    /// <?example mode="short"?>
    /// <c>&lt;item&gt; &amp; &#x3A9;</c>
    /// <see cref="Copy{U}(ref U, out U)"/>
    /// <see cref="Array.Sort{T}(T[])"/>
    /// <see cref="string.Substring(int, int)"/>
    /// </remarks>
    /// <example><code><![CDATA[
    /// int n = 3;
    /// if (Copy<int>(ref n, out var copy) && copy < 5) { }
    /// ]]></code></example>
    public static bool Copy<U>(ref U item, out U result)
    {
        result = item;
        return result is not null;
    }
}
#endregion

#region Literals
#line 200 "mapped.cs"
public static class Literals
{
#line hidden
    private const char Quote = '\'';
    private const string Escapes = "\0\a\b\e\f\n\r\t\v\\\"\'\x21\u03A9\U0001F680";
    private const string Verbatim = @"first ""quoted"" line
#if THIS_IS_STRING_CONTENT
second line";
    private const string Raw = """"A literal """ delimiter and \n stay intact."""";
#line default

    /// <summary>Formats the label with a decimal number.</summary>
    /// <exception cref="ArgumentOutOfRangeException">The number was negative.</exception>
    public static string Describe(int @class)
    {
#if ACTIVE != false
        #if !LEGACY
        if (@class < 0) throw new ArgumentOutOfRangeException(nameof(@class));
        #endif
        int \u0069f = 0b_1010_0101;
        long π = 0x_FF_FFL;
        decimal amount = 1_234.50e-2m;
        var plain = "Grüße"u8;
        var bytes = """hello"""U8;
        var path = $@"root\{@class}\{π:X4}";
        var quoted = @$"label ""{path}""";
        var nested = $"{{{string.Concat("id", $"{@class:D2}")}}}";
        var block = $$"""
            {
              "value": {{amount,8:F2}},
              "count": {{plain.Length + /* } */ bytes.Length}},
              "label": "{{nested}}"
            }
            """;
        return $$$"""{{prefix}} {{{quoted}}} {{{block}}} {{{@if}}}""";
#else
        return "";
#endif
    }

#line (12, 3) - (12, 54) 4 "mapped.cs"
    public static string? Missing() => null;
#line default
}
#endregion
#pragma warning restore CS1591, CS1573
#nullable restore annotations
#nullable restore
