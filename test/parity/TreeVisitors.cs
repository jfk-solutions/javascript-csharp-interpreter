using System;
using System.Linq.Expressions;

public class TreeVisitors
{
    public string ReuseBoundMethods()
    {
        var index = Expression.Constant(1);
        var abs = Expression.Call(typeof(Math), "Abs", null, index);
        var slice = Expression.Call(Expression.Constant("sample"), "Substring", null, index);
        var offset = Expression.Call(abs.Method, Expression.Constant(-2));
        var body = Expression.Call(Expression.Constant("abcd"), slice.Method, new[] { offset });
        return Expression.Lambda<Func<string>>(body).Compile()();
    }

    public int LiveCaptureAfterRewrite()
    {
        int offset = 2;
        Expression<Func<int, int>> tree = x => x * 3 + offset;
        var changed = (Expression<Func<int, int>>)new IncrementTreeVisitor().Visit(tree);
        var run = changed.Compile();
        offset = 10;
        return run(5) + tree.Compile()(5);
    }

    public bool VisitNull() => new TraceTreeVisitor().Visit((Expression?)null) == null;

    public bool UnchangedLambda()
    {
        Expression<Func<int, int>> tree = x => x * 2 + 1;
        var result = new TraceTreeVisitor().Visit(tree);
        return object.ReferenceEquals(result, tree);
    }

    public string TraversalOrder()
    {
        Expression<Func<int, int>> tree = x => x > 0 ? -x : x + 3;
        var trace = new TraceTreeVisitor();
        trace.Visit(tree);
        return trace.Log;
    }

    public string SharedParameter()
    {
        var x = Expression.Parameter(typeof(int), "n");
        var trace = new TraceTreeVisitor();
        trace.Visit(Expression.Multiply(x, x));
        return trace.Log;
    }

    public int RewriteConstant()
    {
        var node = new IncrementTreeVisitor().Visit(Expression.Constant(5));
        return (int)((ConstantExpression)node).Value!;
    }

    public int RewriteLambda()
    {
        Expression<Func<int, int>> tree = x => x * 2 + 1;
        var changed = (Expression<Func<int, int>>)new IncrementTreeVisitor().Visit(tree);
        return tree.Compile()(4) * 100 + changed.Compile()(4);
    }

    public bool ReuseUnchangedChild()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var original = Expression.Add(x, Expression.Constant(1));
        var result = (BinaryExpression)new IncrementTreeVisitor().Visit(original);
        return !object.ReferenceEquals(original, result)
            && object.ReferenceEquals(original.Left, result.Left)
            && !object.ReferenceEquals(original.Right, result.Right);
    }

    public int ReplaceBinary()
    {
        Expression<Func<int, int>> tree = x => x + 4;
        var changed = (Expression<Func<int, int>>)new SubtractTreeVisitor().Visit(tree);
        return changed.Compile()(10);
    }

    public int RewriteConditional()
    {
        Expression<Func<int, int>> tree = x => x > 2 ? x + 4 : -x;
        var changed = (Expression<Func<int, int>>)new IncrementTreeVisitor().Visit(tree);
        var evaluate = changed.Compile();
        return evaluate(3) * 100 + evaluate(4);
    }

    public int RewriteInvocation()
    {
        var x = Expression.Parameter(typeof(int), "x");
        var inner = Expression.Lambda<Func<int, int>>(Expression.Add(x, Expression.Constant(2)), x);
        var body = Expression.Invoke(inner, Expression.Constant(5));
        var changed = new IncrementTreeVisitor().Visit(body);
        return Expression.Lambda<Func<int>>(changed).Compile()();
    }

    public int RewriteArray()
    {
        var body = Expression.NewArrayInit(typeof(int), Expression.Constant(2), Expression.Constant(6));
        var changed = new IncrementTreeVisitor().Visit(body);
        var result = Expression.Lambda<Func<int[]>>(changed).Compile()();
        return result[0] * 10 + result[1];
    }

    public bool UnchangedUpdate()
    {
        Expression<Func<int, int>> tree = x => x + 2;
        var body = (BinaryExpression)tree.Body;
        return object.ReferenceEquals(body, body.Update(body.Left, body.Conversion, body.Right))
            && object.ReferenceEquals(tree, tree.Update(body, tree.Parameters));
    }

    public int UpdateLambdaBody()
    {
        Expression<Func<int, int>> tree = x => x + 2;
        var body = (BinaryExpression)tree.Body;
        var changed = body.Update(body.Left, null, Expression.Constant(8));
        return tree.Update(changed, tree.Parameters).Compile()(5);
    }

    public int UpdateUnary()
    {
        var node = Expression.Negate(Expression.Constant(1));
        var changed = node.Update(Expression.Constant(11));
        return Expression.Lambda<Func<int>>(changed).Compile()();
    }

    public int UpdateConditional()
    {
        var choice = Expression.Condition(Expression.Constant(true), Expression.Constant(3), Expression.Constant(9));
        var changed = choice.Update(Expression.Constant(false), choice.IfTrue, choice.IfFalse);
        return Expression.Lambda<Func<int>>(changed).Compile()();
    }

    public int UpdateNewArray()
    {
        var array = Expression.NewArrayInit(typeof(int), Expression.Constant(1));
        var changed = array.Update(new Expression[] { Expression.Constant(4), Expression.Constant(7) });
        var values = Expression.Lambda<Func<int[]>>(changed).Compile()();
        return values[0] * 10 + values[1];
    }
}

public class TraceTreeVisitor : ExpressionVisitor
{
    public string Log = "";
    protected override Expression VisitLambda<T>(Expression<T> node)
    {
        Log += "L";
        return base.VisitLambda(node);
    }
    protected override Expression VisitConditional(ConditionalExpression node)
    {
        Log += "?";
        return base.VisitConditional(node);
    }
    protected override Expression VisitBinary(BinaryExpression node)
    {
        Log += "B";
        return base.VisitBinary(node);
    }
    protected override Expression VisitUnary(UnaryExpression node)
    {
        Log += "U";
        return base.VisitUnary(node);
    }
    protected override Expression VisitParameter(ParameterExpression node)
    {
        Log += "P";
        return base.VisitParameter(node);
    }
    protected override Expression VisitConstant(ConstantExpression node)
    {
        Log += "C";
        return base.VisitConstant(node);
    }
}

public class IncrementTreeVisitor : ExpressionVisitor
{
    protected override Expression VisitConstant(ConstantExpression node)
    {
        if (node.Value is int number) return Expression.Constant(number + 1);
        return base.VisitConstant(node);
    }
}

public class SubtractTreeVisitor : ExpressionVisitor
{
    protected override Expression VisitBinary(BinaryExpression node)
    {
        if (node.NodeType == ExpressionType.Add) return Expression.Subtract(node.Left, node.Right);
        return base.VisitBinary(node);
    }
}
