using System;
using System.Linq.Expressions;

public class TreeOperators
{
    public int Conditional()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var test = Expression.LessThan(x, Expression.Constant(0));
        var body = Expression.Condition(test, Expression.Negate(x), x);
        var absolute = Expression.Lambda<Func<int, int>>(body, x).Compile();
        return absolute(-7) + absolute(5);
    }

    public bool AndAlso()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var zero = Expression.Constant(0);
        var quotient = Expression.Divide(Expression.Constant(12), x);
        var body = Expression.AndAlso(Expression.NotEqual(x, zero), Expression.GreaterThan(quotient, zero));
        var test = Expression.Lambda<Func<int, bool>>(body, x).Compile();
        return !test(0) && test(3) && !test(-3);
    }

    public bool OrElse()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var zero = Expression.Constant(0);
        var quotient = Expression.Divide(Expression.Constant(12), x);
        var body = Expression.OrElse(Expression.Equal(x, zero), Expression.LessThan(quotient, zero));
        var test = Expression.Lambda<Func<int, bool>>(body, x).Compile();
        return test(0) && test(-4) && !test(4);
    }

    public int Negate()
    {
        var x = Expression.Parameter(typeof(int), "x");
        return Expression.Lambda<Func<int, int>>(Expression.Negate(x), x).Compile()(23);
    }

    public int CheckedNegation()
    {
        var x = Expression.Parameter(typeof(int), "x");
        return Expression.Lambda<Func<int, int>>(Expression.NegateChecked(x), x).Compile()(int.MinValue);
    }

    public bool LogicalNot()
    {
        var x = Expression.Parameter(typeof(bool), "x");
        return Expression.Lambda<Func<bool, bool>>(Expression.Not(x), x).Compile()(false);
    }

    public int IntegralNot()
    {
        var body = Expression.Not(Expression.Constant(12));
        return Expression.Lambda<Func<int>>(body).Compile()();
    }

    public int ConvertNumber()
    {
        var x = Expression.Parameter(typeof(double), "x");
        var body = Expression.Convert(x, typeof(int));
        return Expression.Lambda<Func<double, int>>(body, x).Compile()(-8.75);
    }

    public bool TypeIs()
    {
        var x = Expression.Parameter(typeof(object), "item");
        var body = Expression.TypeIs(x, typeof(string));
        var test = Expression.Lambda<Func<object, bool>>(body, x).Compile();
        return test("yes") && !test(42);
    }

    public int MakeBinary()
    {
        var a = Expression.Parameter(typeof(int), "a");
        var b = Expression.Parameter(typeof(int), "b");
        var body = Expression.MakeBinary(ExpressionType.Add, a, b);
        return Expression.Lambda<Func<int, int, int>>(body, a, b).Compile()(8, 13);
    }

    public int MakeUnary()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var body = Expression.MakeUnary(ExpressionType.Negate, x, typeof(int));
        return Expression.Lambda<Func<int, int>>(body, x).Compile()(-11);
    }

    public int NullableCoalesce()
    {
        var x = Expression.Parameter(typeof(int?), "x");
        var body = Expression.Coalesce(x, Expression.Constant(19));
        var pick = Expression.Lambda<Func<int?, int>>(body, x).Compile();
        return pick(null) + pick(4);
    }

    public bool LiftedEquality()
    {
        var x = Expression.Parameter(typeof(int?), "x");
        var y = Expression.Parameter(typeof(int?), "y");
        var body = Expression.Equal(x, y, true, null);
        var equal = Expression.Lambda<Func<int?, int?, bool?>>(body, x, y).Compile();
        return equal(3, 3) == true && equal(2, 3) == false && equal(null, null) == null;
    }

    public bool LiftedMetadata()
    {
        var x = Expression.Parameter(typeof(int?), "x");
        var body = Expression.Equal(x, x, true, null);
        return body.IsLifted && body.IsLiftedToNull && body.Type == typeof(bool?);
    }

    public int ArrayIndex()
    {
        var values = Expression.Parameter(typeof(int[]), "values");
        var body = Expression.ArrayIndex(values, Expression.Constant(1));
        return Expression.Lambda<Func<int[], int>>(body, values).Compile()(new[] { 5, 9, 3 });
    }

    public int ArrayLength()
    {
        var values = Expression.Parameter(typeof(int[]), "values");
        var body = Expression.ArrayLength(values);
        return Expression.Lambda<Func<int[], int>>(body, values).Compile()(new[] { 2, 4, 6, 8 });
    }

    public int[] NewArrayInit()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var body = Expression.NewArrayInit(typeof(int), Expression.Constant(3), x, Expression.Negate(x));
        return Expression.Lambda<Func<int, int[]>>(body, x).Compile()(5);
    }

    public int[] NewArrayBounds()
    {
        var size = Expression.Parameter(typeof(int), "size");
        var body = Expression.NewArrayBounds(typeof(int), size);
        return Expression.Lambda<Func<int, int[]>>(body, size).Compile()(3);
    }

    public int ReadInitializedArray()
    {
        var array = Expression.NewArrayInit(typeof(int), Expression.Constant(7), Expression.Constant(12));
        var body = Expression.ArrayIndex(array, Expression.Constant(0));
        return Expression.Lambda<Func<int>>(body).Compile()();
    }

    public int ReadAllocatedLength()
    {
        var array = Expression.NewArrayBounds(typeof(int), Expression.Constant(6));
        var body = Expression.ArrayLength(array);
        return Expression.Lambda<Func<int>>(body).Compile()();
    }
}
