using System;
using System.Linq.Expressions;

public class TreeFactories
{
    public string ParameterShape()
    {
        var value = Expression.Parameter(typeof(int), "value");
        return value.NodeType.ToString() + "/" + value.Name + "/" + value.Type.Name;
    }

    public bool TypedNull()
    {
        var empty = Expression.Constant(null, typeof(string));
        return empty.Type == typeof(string) && empty.Value == null;
    }

    public bool ParameterIdentity()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var square = Expression.Multiply(x, x);
        var tree = Expression.Lambda<Func<int, int>>(square, x);
        return object.ReferenceEquals(tree.Parameters[0], square.Left)
            && object.ReferenceEquals(square.Right, x)
            && object.ReferenceEquals(tree.Body, square);
    }

    public int NoParameters()
    {
        var tree = Expression.Lambda<Func<int>>(Expression.Constant(42));
        return tree.Compile()();
    }

    public int ScaleAndShift()
    {
        var n = Expression.Parameter(typeof(int), "n");
        var scale = Expression.Multiply(n, Expression.Constant(3));
        var body = Expression.Add(scale, Expression.Constant(2));
        return Expression.Lambda<Func<int, int>>(body, n).Compile(true)(5);
    }

    public int ParameterOrder()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var y = Expression.Parameter(typeof(int), "y");
        var difference = Expression.Subtract(x, y);
        var subtract = Expression.Lambda<Func<int, int, int>>(difference, y, x).Compile();
        return subtract(2, 9);
    }

    public int SameNameDifferentParameters()
    {
        var left = Expression.Parameter(typeof(int), "n");
        var right = Expression.Parameter(typeof(int), "n");
        var body = Expression.Subtract(left, right);
        return Expression.Lambda<Func<int, int, int>>(body, left, right).Compile()(15, 4);
    }

    public int ParameterArray()
    {
        var a = Expression.Parameter(typeof(int), "a");
        var b = Expression.Parameter(typeof(int), "b");
        var arguments = new[] { a, b };
        var tree = Expression.Lambda<Func<int, int, int>>(Expression.Multiply(a, b), arguments);
        return tree.Compile(true)(6, 7);
    }

    public bool Comparison()
    {
        var count = Expression.Parameter(typeof(int), "count");
        var body = Expression.GreaterThan(count, Expression.Constant(5));
        var exceeds = Expression.Lambda<Func<int, bool>>(body, count).Compile();
        return !exceeds(5) && exceeds(6);
    }

    public int ConditionalNegation()
    {
        var n = Expression.Parameter(typeof(int), "n");
        var positive = Expression.GreaterThan(n, Expression.Constant(0));
        var body = Expression.Condition(positive, n, Expression.Negate(n));
        var magnitude = Expression.Lambda<Func<int, int>>(body, n).Compile();
        return magnitude(-4) + magnitude(7);
    }

    public bool ShortCircuit()
    {
        var n = Expression.Parameter(typeof(int), "n");
        var positive = Expression.GreaterThan(n, Expression.Constant(0));
        var quotient = Expression.Divide(Expression.Constant(12), n);
        var small = Expression.Equal(quotient, Expression.Constant(2));
        var body = Expression.AndAlso(positive, small);
        var accept = Expression.Lambda<Func<int, bool>>(body, n).Compile(true);
        return !accept(0) && accept(5) && !accept(3);
    }

    public bool BooleanNot()
    {
        var flag = Expression.Parameter(typeof(bool), "flag");
        var tree = Expression.Lambda<Func<bool, bool>>(Expression.Not(flag), flag);
        var flip = tree.Compile();
        return flip(false) && !flip(true);
    }

    public bool InferredDelegateType()
    {
        var n = Expression.Parameter(typeof(int), "n");
        var test = Expression.Equal(n, Expression.Constant(0));
        var tree = Expression.Lambda(test, n);
        return tree.Type == typeof(Func<int, bool>) && tree.ReturnType == typeof(bool);
    }

    public bool RuntimeDelegateSignature()
    {
        Type[] signature = { typeof(int), typeof(int), typeof(bool) };
        var predicate = Expression.GetDelegateType(signature);
        signature[2] = typeof(void);
        var consumer = Expression.GetDelegateType(signature);
        var x = Expression.Parameter(typeof(int), "x");
        var y = Expression.Parameter(typeof(int), "y");
        var compare = Expression.Lambda(predicate, Expression.LessThan(x, y), x, y);
        var ignore = Expression.Lambda(consumer, Expression.Empty(), x, y);
        return predicate == Expression.GetFuncType(typeof(int), typeof(int), typeof(bool))
            && consumer == Expression.GetActionType(typeof(int), typeof(int))
            && (bool)compare.Compile().DynamicInvoke(3, 5)!
            && ignore.Compile(true).DynamicInvoke(3, 5) == null;
    }

    public bool ParameterlessDelegateTypes()
    {
        var producer = Expression.GetFuncType(typeof(string));
        var action = Expression.GetDelegateType(typeof(void));
        return producer == typeof(Func<string>) && action == typeof(Action)
            && action == Expression.GetActionType()
            && producer == Expression.GetDelegateType(typeof(string));
    }

    public int InvalidDelegateSignatures()
    {
        int rejected = 0;
        try { Expression.GetFuncType(); } catch (ArgumentException) { rejected++; }
        try { Expression.GetActionType(typeof(void)); } catch (ArgumentException) { rejected++; }
        try { Expression.GetDelegateType(typeof(void), typeof(int)); } catch (ArgumentException) { rejected++; }
        try { Expression.GetFuncType(typeof(int), typeof(void)); } catch (ArgumentException) { rejected++; }
        return rejected;
    }

    public string RenderTwoParameters()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var y = Expression.Parameter(typeof(int), "y");
        var body = Expression.Add(Expression.Multiply(x, y), Expression.Constant(1));
        return Expression.Lambda<Func<int, int, int>>(body, x, y).ToString();
    }

    public int NestedInvoke()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var square = Expression.Lambda<Func<int, int>>(Expression.Multiply(x, x), x);
        var y = Expression.Parameter(typeof(int), "y");
        var call = Expression.Invoke(square, Expression.Add(y, Expression.Constant(1)));
        return Expression.Lambda<Func<int, int>>(call, y).Compile()(4);
    }

    public bool InvocationShape()
    {
        var n = Expression.Parameter(typeof(int), "n");
        var identity = Expression.Lambda<Func<int, int>>(n, n);
        var argument = Expression.Constant(8);
        var call = Expression.Invoke(identity, argument);
        return call.NodeType == ExpressionType.Invoke && call.Type == typeof(int)
            && object.ReferenceEquals(call.Expression, identity)
            && call.Arguments.Count == 1 && object.ReferenceEquals(call.Arguments[0], argument);
    }

    public int InvokeCapturedLambda()
    {
        int step = 1;
        Expression<Func<int, int>> increment = n => n + step;
        var call = Expression.Invoke(increment, Expression.Constant(10));
        var run = Expression.Lambda<Func<int>>(call).Compile();
        step = 4;
        return run();
    }

    public int RepeatedCompilation()
    {
        var n = Expression.Parameter(typeof(int), "n");
        var body = Expression.Add(n, n);
        var tree = Expression.Lambda<Func<int, int>>(body, n);
        var first = tree.Compile();
        var second = tree.Compile(true);
        return first(2) * 10 + second(3);
    }

    public bool BoxedConstant()
    {
        var constant = Expression.Constant(1L, typeof(object));
        var value = Expression.Lambda<Func<object>>(constant).Compile()();
        return constant.Value is long && value is long && constant.Type == typeof(object);
    }

    public int DynamicArray()
    {
        var a = Expression.Parameter(typeof(int), "a");
        var b = Expression.Parameter(typeof(int), "b");
        var fn = Expression.Lambda(Expression.Subtract(a, b), a, b).Compile();
        return (int)fn.DynamicInvoke(new object[] { 19, 7 })!;
    }

    public bool DynamicScalar()
    {
        Expression<Func<int, long>> expr = x => x + 1L;
        var result = expr.Compile(true).DynamicInvoke(5);
        return result is long n && n == 6L;
    }

    public int DynamicNoArguments()
    {
        return (int)Expression.Lambda(Expression.Constant(13)).Compile().DynamicInvoke()!;
    }

    public bool DynamicCount()
    {
        Expression<Func<int, int>> expr = x => x;
        try { expr.Compile().DynamicInvoke(2, 3); }
        catch (System.Reflection.TargetParameterCountException) { return true; }
        return false;
    }

    public bool NamedLambda()
    {
        var p = Expression.Parameter(typeof(int), "p");
        var tree = Expression.Lambda<Func<int, int>>(p, "identity", true, new[] { p });
        return tree.Name == "identity" && tree.TailCall && tree.Compile()(3) == 3;
    }
}
