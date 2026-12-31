namespace Syntax.Documentation;

/// <summary>Converts a <see cref="string"/> to an <see cref="int"/>.</summary>
/// <example:input xmlns:example="urn:examples">05</example:input>
/// <seealso cref="Extensions.extension(string).CountDigits()"/>
public static class Extensions
{
    extension(string value)
    {
        public int CountDigits() => value.Length;
    }
}
