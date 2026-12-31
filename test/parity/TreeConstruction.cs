using System;
using System.Linq.Expressions;

public class TreeConstruction
{
    public int WidenedConstructor()
    {
        Expression<Func<int, WideItem>> tree = x => new(x + 1);
        var changed = (Expression<Func<int, WideItem>>)new ConstructionVisitor().Visit(tree);
        var body = (NewExpression)changed.Body;
        if (body.Arguments[0].Type != typeof(long)) return -1;
        return changed.Compile()(4).Result;
    }

    public int ZeroValue()
    {
        var creation = Expression.New(typeof(int));
        if (creation.Constructor != null || creation.Arguments.Count != 0) return -1;
        return Expression.Lambda<Func<int>>(creation).Compile()();
    }

    public int StructInitializer()
    {
        var creation = Expression.New(typeof(ConstructionPoint));
        var x = typeof(ConstructionPoint).GetField("X")!;
        var body = Expression.MemberInit(creation, Expression.Bind(x, Expression.Constant(9)));
        var run = Expression.Lambda<Func<ConstructionPoint>>(body).Compile();
        var first = run();
        first.X = 8;
        return first.X * 10 + run().X + new global::ConstructionPoint().X;
    }

    private static NewExpression Create(int seed)
    {
        var ctor = typeof(TreeConstructionItem).GetConstructor(new[] { typeof(int) });
        return Expression.New(ctor!, Expression.Constant(seed));
    }

    private static MemberAssignment SetProperty(int value)
    {
        var target = Expression.Parameter(typeof(TreeConstructionItem), "item");
        var member = Expression.Property(target, "Count").Member;
        return Expression.Bind(member, Expression.Constant(value));
    }

    private static MemberAssignment SetField(int value)
    {
        var target = Expression.Parameter(typeof(TreeConstructionItem), "item");
        var member = Expression.Field(target, "Code").Member;
        return Expression.Bind(member, Expression.Constant(value));
    }

    public int NewDefault()
    {
        var body = Expression.New(typeof(TreeConstructionItem));
        return Expression.Lambda<Func<TreeConstructionItem>>(body).Compile()().Seed;
    }

    public int NewWithArgument()
    {
        var body = Create(8);
        return Expression.Lambda<Func<TreeConstructionItem>>(body).Compile()().Seed;
    }

    public bool ConstructorMetadata()
    {
        var body = Create(3);
        return body.NodeType == ExpressionType.New && body.Type == typeof(TreeConstructionItem)
            && body.Constructor != null && body.Arguments.Count == 1
            && (int)((ConstantExpression)body.Arguments[0]).Value! == 3;
    }

    public int BindProperty()
    {
        var body = Expression.MemberInit(Create(2), SetProperty(7));
        var item = Expression.Lambda<Func<TreeConstructionItem>>(body).Compile()();
        return item.Seed * 10 + item.Count;
    }

    public int BindField()
    {
        var body = Expression.MemberInit(Expression.New(typeof(TreeConstructionItem)), SetField(4));
        return Expression.Lambda<Func<TreeConstructionItem>>(body).Compile()().Code;
    }

    public int MixedBindings()
    {
        var body = Expression.MemberInit(Create(5), SetProperty(6), SetField(7));
        var item = Expression.Lambda<Func<TreeConstructionItem>>(body).Compile()();
        return item.Seed * 100 + item.Count * 10 + item.Code;
    }

    public string BindingMetadata()
    {
        var body = Expression.MemberInit(Create(1), SetField(2), SetProperty(3));
        return body.Bindings[0].Member.Name + "/" + body.Bindings[1].Member.Name;
    }

    public bool UnchangedUpdate()
    {
        var creation = Create(1);
        var binding = SetProperty(2);
        var body = Expression.MemberInit(creation, binding);
        return object.ReferenceEquals(creation, creation.Update(creation.Arguments))
            && object.ReferenceEquals(binding, binding.Update(binding.Expression))
            && object.ReferenceEquals(body, body.Update(creation, body.Bindings));
    }

    public int ChangedConstructor()
    {
        var original = Create(1);
        var changed = original.Update(new Expression[] { Expression.Constant(9) });
        return Expression.Lambda<Func<TreeConstructionItem>>(changed).Compile()().Seed;
    }

    public int ChangedBinding()
    {
        var binding = SetProperty(1);
        var original = Expression.MemberInit(Create(3), binding);
        var replacement = binding.Update(Expression.Constant(8));
        var changed = original.Update(original.NewExpression, new MemberBinding[] { replacement });
        var item = Expression.Lambda<Func<TreeConstructionItem>>(changed).Compile()();
        return item.Seed * 10 + item.Count;
    }

    public int RewrittenConstructor()
    {
        Expression<Func<TreeConstructionItem>> tree = () => new TreeConstructionItem(6);
        var changed = (Expression<Func<TreeConstructionItem>>)new ConstructionVisitor().Visit(tree);
        return tree.Compile()().Seed * 10 + changed.Compile()().Seed;
    }

    public int RewrittenInitializer()
    {
        Expression<Func<TreeConstructionItem>> tree = () => new TreeConstructionItem(2) { Count = 3, Code = 4 };
        var changed = (Expression<Func<TreeConstructionItem>>)new ConstructionVisitor().Visit(tree);
        var item = changed.Compile()();
        return item.Seed * 100 + item.Count * 10 + item.Code;
    }

    public int RewrittenParameter()
    {
        Expression<Func<int, TreeConstructionItem>> tree = n => new TreeConstructionItem(n) { Count = n + 2 };
        var changed = (Expression<Func<int, TreeConstructionItem>>)new ConstructionVisitor().Visit(tree);
        var item = changed.Compile()(4);
        return item.Seed * 10 + item.Count;
    }
}

public class WideItem
{
    public int Result;
    public WideItem(long value) { Result = (int)value; }
    public WideItem(double value) { Result = -2; }
    public WideItem(object value) { Result = -3; }
}

public struct ConstructionPoint
{
    public int X;
    public ConstructionPoint(int x) { X = x; }
}

public class TreeConstructionItem
{
    public int Seed;
    public int Code;
    public int Count { get; set; }
    public TreeConstructionItem() { Seed = 11; }
    public TreeConstructionItem(int seed) { Seed = seed; }
}

public class ConstructionVisitor : ExpressionVisitor
{
    protected override Expression VisitConstant(ConstantExpression node)
    {
        if (node.Value is int number) return Expression.Constant(number + 1);
        return base.VisitConstant(node);
    }
}
