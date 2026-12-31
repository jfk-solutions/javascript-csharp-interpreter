// Syntax fixture only. The harness parses this file without invoking its methods.
using System;

namespace SyntaxCases.Safety;

public static unsafe class ReferenceExpressions
{
    public static safe int Size() => unsafe(sizeof(int*));

    public static int Read(__arglist)
    {
        var iterator = new ArgIterator(__arglist);
        TypedReference argument = iterator.GetNextArg();
        int source = __refvalue(argument, int);
        TypedReference location = __makeref(source);
        Type type = __reftype(location);
        return type == typeof(int) ? __refvalue(location, int) : -1;
    }
}
