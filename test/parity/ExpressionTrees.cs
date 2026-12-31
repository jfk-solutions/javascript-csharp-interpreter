using System;
using System.Linq.Expressions;

public class ExpressionTrees
{
    public int Compile()
    {
        Expression<Func<int, int>> tree = x => x * 3 + 2;
        var transform = tree.Compile();
        return transform(4);
    }

    public int PreferInterpretation()
    {
        Expression<Func<int, int>> tree = (int x) => 20 - x;
        return tree.Compile(true)(6);
    }

    public int LiveClosure()
    {
        int step = 2;
        Expression<Func<int, int>> tree = x => x + step;
        var add = tree.Compile();
        int before = add(1);
        step = 7;
        return before * 10 + add(1);
    }

    public bool ParameterIdentity()
    {
        Expression<Func<int, int>> tree = x => x * x;
        var product = (BinaryExpression)tree.Body;
        return object.ReferenceEquals(product.Left, tree.Parameters[0])
            && object.ReferenceEquals(product.Right, product.Left);
    }

    public string ParameterDetails()
    {
        Expression<Func<int, int, int>> tree = (left, right) => left - right;
        return tree.Parameters.Count + "/" + tree.Parameters[0].Name + "/" + tree.Parameters[1].Name;
    }

    public string BinaryNodeKinds()
    {
        Expression<Func<int, int>> tree = x => x + 3;
        var sum = (BinaryExpression)tree.Body;
        return tree.Body.NodeType.ToString() + "/" + sum.Left.NodeType.ToString()
            + "/" + sum.Right.NodeType.ToString();
    }

    public bool ConstantValue()
    {
        Expression<Func<int, int>> tree = n => n - 42;
        var difference = (BinaryExpression)tree.Body;
        var constant = (ConstantExpression)difference.Right;
        return constant.Type == typeof(int) && (int)constant.Value! == 42;
    }

    public string PredicateTypes()
    {
        Expression<Func<int, bool>> tree = number => number > 0;
        return tree.Parameters[0].Type.Name + "/" + tree.Body.Type.Name + "/" + tree.ReturnType.Name;
    }

    public bool DelegateType()
    {
        Expression<Func<int, int>> tree = n => n;
        return tree.Type == typeof(Func<int, int>) && tree.Body.Type == typeof(int);
    }

    public string ConditionalShape()
    {
        Expression<Func<int, int>> tree = x => x > 0 ? x : 0;
        var choice = (ConditionalExpression)tree.Body;
        return choice.NodeType.ToString() + "/" + choice.Test.NodeType.ToString()
            + "/" + choice.IfTrue.NodeType.ToString() + "/" + choice.IfFalse.NodeType.ToString();
    }

    public int ConditionalInvocation()
    {
        Expression<Func<int, int>> tree = n => n < 3 ? 0 : n * 2;
        var evaluate = tree.Compile();
        return evaluate(2) + evaluate(4);
    }

    public string MemberShape()
    {
        Expression<Func<string, int>> tree = text => text.Length;
        var access = (MemberExpression)tree.Body;
        return access.NodeType.ToString() + "/" + access.Member.Name + "/" + access.Type.Name;
    }

    public int MemberInvocation()
    {
        Expression<Func<string, int>> tree = text => text.Length + 1;
        return tree.Compile()("test");
    }

    public string Render()
    {
        Expression<Func<int, int>> tree = value => value * 2 + 1;
        return tree.ToString();
    }
}
