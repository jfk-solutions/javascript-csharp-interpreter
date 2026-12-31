using System;
using System.Linq.Expressions;

public class TreeBlocks
{
    public bool BlockShape()
    {
        var x = Expression.Variable(typeof(int), "x");
        var set = Expression.Assign(x, Expression.Constant(5));
        var body = Expression.Block(new[] { x }, set, x);
        return body.NodeType == ExpressionType.Block && body.Type == typeof(int)
            && body.Variables.Count == 1 && object.ReferenceEquals(body.Variables[0], x)
            && body.Expressions.Count == 2 && object.ReferenceEquals(body.Expressions[0], set)
            && object.ReferenceEquals(body.Result, x);
    }

    public int LastExpression()
    {
        var body = Expression.Block(Expression.Constant(1), Expression.Constant(9));
        return Expression.Lambda<Func<int>>(body).Compile()();
    }

    public int DefaultLocal()
    {
        var n = Expression.Variable(typeof(int), "n");
        var body = Expression.Block(new[] { n }, n);
        return Expression.Lambda<Func<int>>(body).Compile(true)();
    }

    public int ExpressionArray()
    {
        var x = Expression.Variable(typeof(int), "x");
        Expression[] steps = {
            Expression.Assign(x, Expression.Constant(6)),
            Expression.Multiply(x, x)
        };
        var body = Expression.Block(new[] { x }, steps);
        return Expression.Lambda<Func<int>>(body).Compile()();
    }

    public int AssignParameter()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var update = Expression.Assign(x, Expression.Add(x, Expression.Constant(4)));
        var body = Expression.Block(update, Expression.Multiply(x, x));
        return Expression.Lambda<Func<int, int>>(body, x).Compile()(2);
    }

    public int ChainedAssignment()
    {
        var x = Expression.Variable(typeof(int), "x");
        var y = Expression.Variable(typeof(int), "y");
        var set = Expression.Assign(x, Expression.Assign(y, Expression.Constant(7)));
        var body = Expression.Block(new[] { x, y }, set, Expression.Add(x, y));
        return Expression.Lambda<Func<int>>(body).Compile()();
    }

    public int CompoundArithmetic()
    {
        var x = Expression.Variable(typeof(int), "x");
        var body = Expression.Block(new[] { x },
            Expression.Assign(x, Expression.Constant(3)),
            Expression.AddAssign(x, Expression.Constant(4)),
            Expression.MultiplyAssign(x, Expression.Constant(5)),
            Expression.SubtractAssign(x, Expression.Constant(2)));
        return Expression.Lambda<Func<int>>(body).Compile(true)();
    }

    public int PostIncrement()
    {
        var x = Expression.Variable(typeof(int), "x");
        var body = Expression.Block(new[] { x },
            Expression.Assign(x, Expression.Constant(4)),
            Expression.Add(Expression.PostIncrementAssign(x), x));
        return Expression.Lambda<Func<int>>(body).Compile()();
    }

    public int PreDecrement()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var sum = Expression.Add(Expression.PreDecrementAssign(x), x);
        return Expression.Lambda<Func<int, int>>(sum, x).Compile()(5);
    }

    public int IncrementAndDecrement()
    {
        var x = Expression.Variable(typeof(int), "x");
        var body = Expression.Block(new[] { x },
            Expression.Add(Expression.PreIncrementAssign(x), Expression.PostDecrementAssign(x)));
        return Expression.Lambda<Func<int>>(body).Compile()();
    }

    public int ConditionalAssignment()
    {
        var flag = Expression.Parameter(typeof(bool), "flag");
        var x = Expression.Variable(typeof(int), "x");
        var choice = Expression.Condition(flag,
            Expression.Assign(x, Expression.Constant(1)),
            Expression.Assign(x, Expression.Constant(2)));
        var body = Expression.Block(new[] { x }, choice, x);
        var run = Expression.Lambda<Func<bool, int>>(body, flag).Compile();
        return run(true) * 10 + run(false);
    }

    public int IfThen()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var negative = Expression.LessThan(x, Expression.Constant(0));
        var update = Expression.IfThen(negative, Expression.Assign(x, Expression.Negate(x)));
        var body = Expression.Block(update, x);
        var magnitude = Expression.Lambda<Func<int, int>>(body, x).Compile();
        return magnitude(-5) + magnitude(3);
    }

    public int IfThenElse()
    {
        var flag = Expression.Parameter(typeof(bool), "flag");
        var x = Expression.Variable(typeof(int), "x");
        var choice = Expression.IfThenElse(flag,
            Expression.AddAssign(x, Expression.Constant(7)),
            Expression.SubtractAssign(x, Expression.Constant(3)));
        var body = Expression.Block(new[] { x }, choice, x);
        var run = Expression.Lambda<Func<bool, int>>(body, flag).Compile(true);
        return run(true) + run(false);
    }

    public int ShadowedName()
    {
        var outer = Expression.Variable(typeof(int), "n");
        var inner = Expression.Variable(typeof(int), "n");
        var nested = Expression.Block(new[] { inner },
            Expression.Assign(inner, Expression.Constant(8)), inner);
        var body = Expression.Block(new[] { outer },
            Expression.Assign(outer, Expression.Constant(3)),
            Expression.Add(nested, outer));
        return Expression.Lambda<Func<int>>(body).Compile()();
    }

    public int NestedWrite()
    {
        var total = Expression.Variable(typeof(int), "total");
        var step = Expression.Variable(typeof(int), "step");
        var nested = Expression.Block(new[] { step },
            Expression.Assign(step, Expression.Constant(4)),
            Expression.AddAssign(total, step));
        var body = Expression.Block(new[] { total }, nested, nested, total);
        return Expression.Lambda<Func<int>>(body).Compile()();
    }

    public int FreshLocals()
    {
        var x = Expression.Variable(typeof(int), "x");
        var body = Expression.Block(new[] { x }, Expression.PreIncrementAssign(x));
        var next = Expression.Lambda<Func<int>>(body).Compile();
        return next() * 10 + next();
    }

    public int CapturedWrite()
    {
        var n = Expression.Variable(typeof(int), "n");
        var advance = Expression.Lambda<Func<int>>(Expression.PreIncrementAssign(n));
        var body = Expression.Block(new[] { n },
            Expression.Assign(n, Expression.Constant(5)),
            Expression.Invoke(advance), Expression.Invoke(advance), n);
        return Expression.Lambda<Func<int>>(body).Compile()();
    }

    public int IndependentClosures()
    {
        var n = Expression.Variable(typeof(int), "n");
        var advance = Expression.Lambda<Func<int>>(Expression.PreIncrementAssign(n));
        var body = Expression.Block(new[] { n }, advance);
        var create = Expression.Lambda<Func<Func<int>>>(body).Compile();
        var first = create();
        var second = create();
        return first() * 100 + first() * 10 + second();
    }
}
