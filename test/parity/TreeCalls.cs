using System;
using System.Linq.Expressions;

public class TreeCalls
{
    private static int Scale(int value, int factor) => value * factor;
    private static T Echo<T>(T value) => value;
    private static int Prefer<T>(T value) => -1;
    private static int Prefer(int value) => value;

    public int InferredType()
    {
        Expression<Func<int, int>> tree = x => Echo(x + 1);
        var changed = (Expression<Func<int, int>>)new IncrementCallVisitor().Visit(tree);
        var method = ((MethodCallExpression)changed.Body).Method;
        if (!method.IsGenericMethod || method.GetGenericArguments()[0] != typeof(int)) return -1;
        return changed.Compile()(7);
    }

    public int OverloadPreference()
    {
        Expression<Func<int, int>> tree = x => Prefer(x + 5);
        var changed = (Expression<Func<int, int>>)new IncrementCallVisitor().Visit(tree);
        return changed.Compile()(2);
    }

    public int ClampAndSign()
    {
        Expression<Func<int, int>> tree = x => Math.Sign(x - 3) * Math.Clamp(x, 0, 6);
        var changed = (Expression<Func<int, int>>)new IncrementCallVisitor().Visit(tree);
        var run = changed.Compile();
        return run(3) * 10 + run(15);
    }
    private int bias;
    private int Score(string label, int amount) => bias + label.Length + amount;
    private int Score(object label, int amount) => -1;

    public int CapturedInstance()
    {
        bias = 4;
        Expression<Func<string, int>> tree = s => Score(s, 2);
        var changed = (Expression<Func<string, int>>)new IncrementCallVisitor().Visit(tree);
        var run = changed.Compile();
        bias = 10;
        return run("xyz");
    }

    public int CapturedLocal()
    {
        var target = new TreeCallTarget(5);
        Expression<Func<int>> tree = () => target.Add(4);
        var changed = (Expression<Func<int>>)new IncrementCallVisitor().Visit(tree);
        var run = changed.Compile();
        target = new TreeCallTarget(8);
        return run();
    }

    public int Absolute()
    {
        Expression<Func<int, int>> tree = x => Math.Abs(x - 7);
        var changed = (Expression<Func<int, int>>)new IncrementCallVisitor().Visit(tree);
        return changed.Compile()(2);
    }

    public int NestedMath()
    {
        Expression<Func<int, int>> tree = x => Math.Max(Math.Abs(x + 2), 5);
        var changed = (Expression<Func<int, int>>)new IncrementCallVisitor().Visit(tree);
        return changed.Compile()(-12) * 10 + changed.Compile()(0);
    }

    public int StaticMethod()
    {
        Expression<Func<int, int>> tree = x => Scale(x, 3);
        var changed = (Expression<Func<int, int>>)new IncrementCallVisitor().Visit(tree);
        return tree.Compile()(5) * 100 + changed.Compile()(5);
    }

    public int StaticChain()
    {
        Expression<Func<int, int>> tree = x => Math.Abs(Scale(x - 2, 4));
        var changed = (Expression<Func<int, int>>)new IncrementCallVisitor().Visit(tree);
        return changed.Compile()(1);
    }

    public string Substring()
    {
        Expression<Func<string, string>> tree = s => s.Substring(1, 2);
        var changed = (Expression<Func<string, string>>)new IncrementCallVisitor().Visit(tree);
        return changed.Compile()("abcdefgh");
    }

    public string ChainedSubstring()
    {
        Expression<Func<string, string>> tree = s => s.Substring(1).Substring(1, 1);
        var changed = (Expression<Func<string, string>>)new IncrementCallVisitor().Visit(tree);
        return changed.Compile()("abcdefgh");
    }

    public string ChangedReceiver()
    {
        Expression<Func<string, string>> tree = s => s.Substring(1).ToUpper();
        var changed = (Expression<Func<string, string>>)new IncrementCallVisitor().Visit(tree);
        return changed.Compile()("abcdef");
    }

    public int InstanceMethod()
    {
        Expression<Func<TreeCallTarget, int>> tree = item => item.Add(4);
        var changed = (Expression<Func<TreeCallTarget, int>>)new IncrementCallVisitor().Visit(tree);
        return changed.Compile()(new TreeCallTarget(10));
    }

    public int InstanceChain()
    {
        Expression<Func<TreeCallTarget, int>> tree = item => item.Offset(2).Add(6);
        var changed = (Expression<Func<TreeCallTarget, int>>)new IncrementCallVisitor().Visit(tree);
        return changed.Compile()(new TreeCallTarget(1));
    }

    public bool ReusedParameter()
    {
        Expression<Func<string, string>> tree = s => s.Substring(2);
        var before = (MethodCallExpression)tree.Body;
        var after = (MethodCallExpression)new IncrementCallVisitor().Visit(before);
        return !object.ReferenceEquals(before, after)
            && object.ReferenceEquals(before.Object, after.Object)
            && !object.ReferenceEquals(before.Arguments[0], after.Arguments[0]);
    }
}

public class TreeCallTarget
{
    private int basis;
    public TreeCallTarget(int value) => basis = value;
    public int Add(int amount) => basis + amount;
    public TreeCallTarget Offset(int amount) => new TreeCallTarget(basis + amount);
}

public class IncrementCallVisitor : ExpressionVisitor
{
    protected override Expression VisitConstant(ConstantExpression node)
    {
        if (node.Value is int number) return Expression.Constant(number + 1);
        return base.VisitConstant(node);
    }
}
