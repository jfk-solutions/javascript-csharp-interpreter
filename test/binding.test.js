import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import {decimal,isDecimal,decimalText} from '../src/decimal.js';
import {extensionTypes,extensionBlockTypes} from '../src/runtime/extension-types.js';

test('member initializers snapshot bindings and apply inherited setters only when invoked',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Base {
      public int Total;
      public int Item { set { Total = Total*10 + value; } }
    }
    class Model : Base {
      public static int Calls;
      public Model() { Calls++; }
    }
    class Sample {
      int Run(bool reduce) {
        Model.Calls = 0;
        var create = Expression.New(typeof(Model));
        var seed = Expression.Bind(typeof(Model).GetField("Total"),Expression.Constant(3));
        var property = Expression.Property(create, "Item").Member;
        var add = Expression.Bind(property,Expression.Constant(2));
        if (add.Update(add.Expression) != add || add.BindingType != MemberBindingType.Assignment) return -1;
        var changed = add.Update(Expression.Constant(7));
        if (changed.Member != property || changed.ToString() != "Item = 7" || !(changed is MemberBinding)) return -2;
        MemberBinding[] bindings = { seed, changed };
        var body = Expression.MemberInit(create,bindings);
        bindings[1] = add;
        if (body.Bindings.Count != 2 || body.Bindings[1] != changed || body.Type != typeof(Model)) return -3;
        var build = Expression.Lambda<Func<Model>>(reduce ? body.Reduce() : body).Compile();
        if (Model.Calls != 0) return -4;
        var result = build();
        return result.Total*10 + Model.Calls;
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run',false),371);
  assert.equal(script.invoke('Run',true),371);
});

test('member bindings reject readonly, static, incompatible and unrelated script members',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Model {
      public readonly int Readonly;
      public static int Shared;
      public long Wide;
      public int Computed => 3;
    }
    class Other { public int Value; }
    class Sample {
      int Run() {
        int count = 0;
        var one = Expression.Constant(1);
        try { Expression.Bind(typeof(Model).GetField("Readonly"),one); }
        catch (ArgumentException) { count++; }
        try { Expression.Bind(typeof(Model).GetField("Shared"),one); }
        catch (ArgumentException) { count++; }
        try { Expression.Bind(typeof(Model).GetField("Wide"),one); }
        catch (ArgumentException) { count++; }
        try { Expression.Bind(typeof(Model).GetProperty("Computed"),one); }
        catch (ArgumentException) { count++; }
        var wrong = Expression.Bind(typeof(Other).GetField("Value"),one);
        try { Expression.MemberInit(Expression.New(typeof(Model)),wrong); }
        catch (ArgumentException) { count++; }
        return count;
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),5);
});

test('block factories preserve variable identity, explicit void and reduction semantics',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      int Run(bool reduce) {
        var x = Expression.Variable(typeof(int), "same");
        var y = Expression.Variable(typeof(int), "same");
        var set = Expression.Assign(x,Expression.Constant(6));
        var shift = Expression.MakeBinary(ExpressionType.LeftShiftAssign,x,Expression.Constant(1));
        var post = Expression.MakeUnary(ExpressionType.PostIncrementAssign,x,typeof(int));
        var before = Expression.PreIncrementAssign(x);
        var scope = Expression.Block(typeof(void),set,reduce ? shift.Reduce() : shift);
        var save = Expression.Assign(y,reduce ? post.Reduce() : post);
        var sum = Expression.Add(y,reduce ? before.Reduce() : before);
        var block = Expression.Block(typeof(int),new[] { x, y },scope,save,sum);
        if (scope.Type != typeof(void) || block.Result != sum || !shift.CanReduce || set.CanReduce) return -1;
        return Expression.Lambda<Func<int>>(block).Compile()();
      }
      bool RejectConstant() {
        try { Expression.Assign(Expression.Constant(0),Expression.Constant(1)); }
        catch (ArgumentException) { return true; }
        return false;
      }
      bool RejectWidening() {
        try { Expression.Assign(Expression.Variable(typeof(long)),Expression.Constant(1)); }
        catch (ArgumentException) { return true; }
        return false;
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run',false),26);
  assert.equal(script.invoke('Run',true),26);
  assert.equal(script.invoke('RejectConstant'),true);
  assert.equal(script.invoke('RejectWidening'),true);
});

test('reducing an indexed postfix update evaluates its index once and returns the original element',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      int Run(bool reduce) {
        var items = Expression.Parameter(typeof(int[]), "items");
        var index = Expression.Variable(typeof(int), "i");
        var slot = Expression.ArrayAccess(items,Expression.PostIncrementAssign(index));
        var update = Expression.PostIncrementAssign(slot);
        var score = Expression.Add(
          Expression.Multiply(reduce ? update.Reduce() : update,Expression.Constant(100)),
          Expression.Add(Expression.Multiply(index,Expression.Constant(10)),
            Expression.ArrayIndex(items,Expression.Constant(0))));
        var block = Expression.Block(new[] { index },score);
        var run = Expression.Lambda<Func<int[],int>>(block,items).Compile();
        return run(new[] {4,9});
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run',false),415);
  assert.equal(script.invoke('Run',true),415);
});

test('operator factories retain child identities and compile checked arithmetic',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      int Run(int n) {
        var x = Expression.Parameter(typeof(int), "x");
        var one = Expression.Constant(1);
        var add = Expression.MakeBinary(ExpressionType.AddChecked, x, one);
        if (add.Left != x || add.Right != one || add.Type != typeof(int) || add.IsLifted) return -1;
        var negative = Expression.MakeUnary(ExpressionType.Negate, x, typeof(int));
        var choose = Expression.Condition(Expression.LessThan(x, Expression.Constant(0)), negative, add);
        var compute = Expression.Lambda<Func<int,int>>(choose, x).Compile();
        try { return compute(n); }
        catch (OverflowException) { return -2; }
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run',-7),7);
  assert.equal(script.invoke('Run',3),4);
  assert.equal(script.invoke('Run',2147483647),-2);
});

test('nullable operators preserve lifting flags and distinct result types',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      bool Run() {
        var p = Expression.Parameter(typeof(int?), "x");
        var zero = Expression.Constant(0);
        var value = Expression.Coalesce(p, zero);
        var equal = Expression.Equal(p, p);
        var lifted = Expression.Equal(p, p, true, null);
        var test = Expression.TypeIs(value, typeof(int));
        return value.Type == typeof(int) && !value.IsLifted &&
          equal.IsLifted && !equal.IsLiftedToNull && equal.Type == typeof(bool) &&
          lifted.IsLifted && lifted.IsLiftedToNull && lifted.Type == typeof(bool?) &&
          test.TypeOperand == typeof(int) && test.Expression == value && test.Type == typeof(bool);
      }
      bool Invalid() {
        try { Expression.Add(Expression.Constant(1),Expression.Constant(2L)); }
        catch (InvalidOperationException) { return true; }
        return false;
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),true);
  assert.equal(script.invoke('Invalid'),true);
});

test('expression node kinds are reflected Int32 enum values with .NET names',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      string Names() {
        ExpressionType code = ExpressionType.GreaterThanOrEqual;
        return code.ToString() + "/" + code.ToString("D") + "/" +
          Enum.GetName(typeof(ExpressionType), ExpressionType.IsFalse);
      }
      bool Metadata() => typeof(ExpressionType).IsEnum &&
        typeof(ExpressionType) == typeof(System.Linq.Expressions.ExpressionType) &&
        typeof(ExpressionType).FullName == "System.Linq.Expressions.ExpressionType" &&
        Enum.GetUnderlyingType(typeof(ExpressionType)) == typeof(int) &&
        Enum.GetNames(typeof(ExpressionType)).Length == 85;
      string Display() => $"{ExpressionType.Add}/{ExpressionType.Lambda:X}/{18}";
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Names'),'GreaterThanOrEqual/16/IsFalse');
  assert.equal(script.invoke('Metadata'),true);
  assert.equal(script.invoke('Display'),'Add/00000012/18');
});

test('typed enum interpolation preserves flags, format and namespace identity',t=>{
  const script = new CSharpInterpreter().create(`
    namespace Start { enum Mode { Begin = 1 } }
    namespace End { enum Mode { Stop = 1 } }
    [Flags] enum Access : byte { Read = 1, Write = 2 }
    class Sample {
      string Run() {
        Start.Mode mode = Start.Mode.Begin;
        Access flags = Access.Read | Access.Write;
        return $"{mode}/{End.Mode.Stop}/{flags}/{flags:D}/{flags:X}/{TypeCode.Int32}/{(int)mode}";
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Begin/Stop/Read, Write/3/03/Int32/1');
});

test('expression nodes retain their CLR shape and share typeof descriptors',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      bool Inspect() {
        Expression<Func<int,int>> tree = x => x + 1;
        Expression body = tree.Body;
        BinaryExpression sum = (BinaryExpression)body;
        return tree is LambdaExpression && tree.NodeType == ExpressionType.Lambda &&
          tree.Type == typeof(Func<int,int>) && body is BinaryExpression &&
          body.NodeType == ExpressionType.Add && body.NodeType.ToString() == "Add" &&
          body.Type == typeof(int) && sum.Left.Type == typeof(System.Int32) &&
          sum.Left is ParameterExpression && sum.Right is ConstantExpression;
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Inspect'),true);
});

test('nullable overloads use declared argument types across both spellings and method results', t=>{
  const script = new CSharpInterpreter().create(`
    class Handler {
      string Pick(int n) => "I";
      string Pick(System.Nullable<System.Int32> n) => "N";
      string Pick(object n) => "O";
      string Widen(long n) => "L";
      string Widen(long? n) => "W";
      string Widen(object n) => "O";
      int? Echo(Nullable<int> n) => n;
      string Run(int? n) {
        Nullable<int> a = n;
        object boxed = null;
        return Pick(1) + Pick(a) + Pick(Echo(n)) + Pick(null) + Pick(boxed) + Widen(a);
      }
    }`);
  t.after(()=>script.dispose());
  for (const value of [null,5]) assert.equal(script.invoke('Run',value),'INNNOW');
});

test('nullable structs, enums and refs stay distinct from their non-nullable forms', t=>{
  const script = new CSharpInterpreter().create(`
    struct Point { public int X; }
    enum Flag { One }
    class Handler {
      string Pick(Point p) => "P";
      string Pick(Point? p) => "N";
      string Pick(object p) => "O";
      string Read(Flag flag) => "F";
      string Read(object flag) => "O";
      string Ref(ref Point p) => "R";
      string Ref(ref Nullable<Point> p) => "N";
      string Run() {
        Point p = new Point();
        Point? some = p;
        System.Nullable<Point> empty = null;
        Flag? flag = Flag.One;
        return Pick(p) + Pick(some) + Pick(empty) + Pick(null) + Read(flag)
          + Ref(ref p) + Ref(ref some);
      }
    }`,'Handler');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'PNNNORN');
});

test('nullable generic bounds, named arguments and expanded null arguments retain their types', t=>{
  const script = new CSharpInterpreter().create(`
    class Handler {
      string Type<T>(Nullable<T> value) where T:struct => typeof(T).Name;
      string Pair<T,U>(T? left,Nullable<U> right) where T:struct where U:struct
        => typeof(T).Name + typeof(U).Name;
      int Count(params int?[] items) => items.Length;
      string Run() {
        int? a = null;
        System.Nullable<long> b = 3;
        return Type(a) + Type(b) + Pair(right:b,left:a) + Count(a);
      }
    }`);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int32Int64Int32Int641');
});

test('generic inference lifts matching value types and normalizes nested Nullable arguments', t=>{
  const script = new CSharpInterpreter().create(`
    struct Point {}
    class Box<T> {}
    class Handler {
      bool Common<T>(T a,T b) => typeof(T) == typeof(Point?);
      string Inner<T>(Box<Nullable<T>> box) where T:struct => typeof(T).Name;
      bool Run() {
        Point? empty = null;
        return Common(empty,new Point()) && Common(new Point(),empty)
          && Inner(new Box<int?>()) == "Int32";
      }
    }`,'Handler');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),true);
});

test('extension receiver matching preserves rank, namespace and repeated type parameters', ()=>{
  const method = {extensionStatic:true,extensionGeneric:['T'],generic:['T','U'],
    extensionType:'Data.Pair<T[,],T[]>'};
  const bind = (type,args)=>extensionTypes(method,type,args);
  const type = 'Data.Pair<System.Int32[,],int[]>';
  assert.deepEqual(bind(type,['string']),['int','string']);
  assert.deepEqual(extensionBlockTypes(method,type),['int']);
  assert.equal(bind(type),undefined);
  assert.equal(bind(type,['string','bool']),false);
  assert.equal(bind('Other.Pair<int[,],int[]>',['bool']),false);
  assert.equal(bind('Data.Pair<int[],int[]>',['bool']),false);
  assert.equal(bind('Data.Pair<int[,],long[]>',['bool']),false);
});

test('generic extension blocks combine receiver arguments with explicit method arguments', t=>{
  const script = new CSharpInterpreter().create(`
    namespace Data { public class Box<T> {} }
    static class Extensions {
      extension<T>(Data.Box<T> box) {
        public string Convert<U>(U value) => typeof(T).Name + typeof(U).Name;
        public static string Describe<U>(U value) => typeof(T).Name + typeof(U).Name;
      }
      extension<T>(T[] items) {
        public string Pair<U>(U value) => typeof(T).Name + typeof(U).Name;
      }
    }
    class Handler {
      string Instance() => new Data.Box<int>().Convert<long>(1);
      string Array() => new int[0].Pair<string>("abc");
      string Static() => Data.Box<string>.Describe<ulong>(1UL);
      string Inferred() => Data.Box<int>.Describe("abc");
    }`,'Handler');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Instance'),'Int32Int64');
  assert.equal(script.invoke('Array'),'Int32String');
  assert.equal(script.invoke('Static'),'StringUInt64');
  assert.equal(script.invoke('Inferred'),'Int32String');
});

test('static extension receivers reject unrelated namespaces without initializing their owners', t=>{
  const script = new CSharpInterpreter({globals:{unexpected:()=>assert.fail('Ran a losing initializer')}}).create(`
    namespace First { public class Box<T> {} }
    namespace Second { public class Box<T> {} }
    static class Rejected {
      static int Field = unexpected();
      extension<T>(Second.Box<T>) { public static string Label() => "wrong"; }
    }
    static class Selected {
      extension<T>(First.Box<T>) { public static string Label() => typeof(T).Name; }
    }
    class Handler {
      string Run() => First.Box<bool>.Label();
    }`,'Handler');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Boolean');
});

test('invalid type arguments fail before a static initializer or constructor runs',()=>{
  const script = new CSharpInterpreter({globals:{Host:{Fail(){assert.fail('unexpected initialization');}}}}).create(`
    class Gate<T> where T : class, new() {
      static Gate() { Host.Fail(); }
      public Gate() { Host.Fail(); }
    }
    class Hidden { private Hidden() {} }
    abstract class Abstract { public Abstract() {} }
    class App {
      object Value() => new Gate<int>();
      object Private() => new Gate<Hidden>();
      object AbstractType() => new Gate<Abstract>();
      object String() => new Gate<string>();
    }`, 'App');
  for (const method of ['Value','Private','AbstractType','String'])
    assert.throws(()=>script.invoke(method),/Generic constraint failed/);
});

test('constrained extension lookup initializes only the selected declaration',()=>{
  const script = new CSharpInterpreter({globals:{Host:{Fail(){assert.fail('wrong overload');}}}}).create(`
    static class ReferenceExtensions {
      static ReferenceExtensions() { Host.Fail(); }
      public static string Describe<T>(this T arg) where T:class => "class";
    }
    static class ValueExtensions {
      public static string Describe<T>(this T arg) where T:struct => typeof(T).Name;
    }
    class App { string Run() => (5U).Describe(); }`, 'App');
  assert.equal(script.invoke('Run'),'UInt32');
});

test('exception constraints use CLR base classes and script ancestry without constructing rejected types',t=>{
  const script = new CSharpInterpreter().create(`
    using System;
    namespace Domain {
      class Problem : System.ArgumentException {}
      class Missing : Problem {}
      class InvalidOperationException {}
    }
    class App {
      bool ExceptionType<T>() where T : Exception => true;
      bool Argument<T>() where T : System.ArgumentException => true;
      bool Build<T>() where T : Exception, new() => new T() is Exception;
      bool Run() => ExceptionType<System.InvalidOperationException>() &&
        ExceptionType<System.IO.FileNotFoundException>() && ExceptionType<Exception>() &&
        Argument<ArgumentNullException>() && Argument<Domain.Missing>() && Build<FormatException>();
      bool Sibling() => Argument<FormatException>();
      bool Wrong() => ExceptionType<int>();
      bool Shadow() => ExceptionType<Domain.InvalidOperationException>();
    }`,'App');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),true);
  for (const name of ['Sibling','Wrong','Shadow']) assert.throws(()=>script.invoke(name),/Unknown method/);
});

test('generic catch filters honor exception constraints across await and finally',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Threading.Tasks;
    class App {
      async Task<string> Probe<T>() where T:Exception {
        try { await Task.Yield(); throw new InvalidOperationException("x"); }
        catch(T error) when (error.Message=="x") { return "G"; }
        catch(Exception) { return "g"; }
        finally { await Task.Yield(); }
      }
      Task<string> Match() => Probe<InvalidOperationException>();
      Task<string> Miss() => Probe<ArgumentException>();
    }`,'App');
  t.after(()=>script.dispose());
  assert.equal(await script.invoke('Match'),'G');
  assert.equal(await script.invoke('Miss'),'g');
});

test('constraints recognize common CLR interfaces, delegates, enums and nullable values',()=>{
  const script = new CSharpInterpreter().create(`
    enum Color { Green }
    delegate void Notify();
    class App {
      bool IsEnum<T>() where T:struct, System.Enum => true;
      bool Callback<T>() where T:System.Delegate => true;
      bool Ordered<T>() where T:System.IComparable<T> => true;
      bool Sequence<T>() where T:System.Collections.Generic.IEnumerable<int> => true;
      bool Run() => IsEnum<Color>() && Callback<Notify>() && Ordered<int>() && Sequence<int[]>();
      bool Wrong() => IsEnum<int?>();
      bool WrongKind() => Sequence<string[]>();
    }`, 'App');
  assert.equal(script.invoke('Run'),true);
  assert.throws(()=>script.invoke('Wrong'),/Unknown method/);
  assert.throws(()=>script.invoke('WrongKind'),/Unknown method/);
});

test('inference follows closed generic ancestors and inherited interface diamonds', t=>{
  const script = new CSharpInterpreter().create(`
    interface IResult<T> {}
    interface ILeft<T> : IResult<T[,]> {}
    interface IRight<T> : IResult<T[,]> {}
    interface IJoined<T> : ILeft<T>, IRight<T> {}
    class Root<TKey,TValue> : IJoined<TValue> {}
    class Branch<T> : Root<T[],System.UInt64> {}
    class Leaf : Branch<string> {}
    class Handler {
      string Base<K,V>(Root<K[],V> value) => typeof(K).Name + typeof(V).Name;
      string Element<T>(IResult<T[,]> value) => typeof(T).Name;
      string Run() {
        var leaf = new Leaf();
        Branch<string> branch = leaf;
        return Base(leaf) + Element(branch) + Element(new Leaf());
      }
    }`,'Handler');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'StringUInt64UInt64UInt64');
});

test('array element inference uses declared metadata without touching initializers', t=>{
  const script = new CSharpInterpreter({globals:{unexpected:()=>assert.fail('Ran a static initializer')}}).create(`
    interface IValue<T> {}
    interface IItems<T> : IValue<T[]> {}
    class Base<T> : IItems<T> {}
    class Leaf : Base<int> { static int Field = unexpected(); }
    class Handler {
      string Sequence<T>(IEnumerable<IValue<T[]>> items) => typeof(T).Name;
      string Array<T>(IValue<T[]>[] items) => typeof(T).Name;
      string Run() => Sequence(new Leaf[0]) + Array(new Leaf[0]);
    }`,'Handler');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int32Int32');
});

test('conflicting interface instantiations need an independent inference bound', t=>{
  const script = new CSharpInterpreter().create(`
    interface IEntry<T> {}
    class Mixed : IEntry<int>, IEntry<long> {}
    class Handler {
      string Pick<T>(IEntry<T> value) => typeof(T).Name;
      string Pick(object value) => "fallback";
      string Choose<T>(IEntry<T> value,T key) => typeof(T).Name;
      string Run() => Pick(new Mixed()) + Choose(new Mixed(),1L);
    }`,'Handler');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'fallbackInt64');
});

test('malformed inheritance that keeps growing its type argument is bounded', t=>{
  const script = new CSharpInterpreter().create(`
    interface IResult<T> {}
    interface ILoop<T> : ILoop<T[]> {}
    class Handler {
      string Tag<T>(IEnumerable<IResult<T>> xs) => typeof(T).Name;
      string Run() => Tag(new ILoop<int>[0]);
    }`,'Handler');
  t.after(()=>script.dispose());
  assert.throws(()=>script.invoke('Run'),/Generic (instantiation|inheritance) limit/);
});

test('expanded decimal arguments and inferred parameters use exact decimal values', t => {
  const script = new CSharpInterpreter().create(`
    class Handler {
      object First<T>(T a,T b) => a;
      object Lift(decimal? amount) => First(5,amount);
      object Last(params System.Decimal[] amounts) => amounts[amounts.Length - 1];
      string Name<T>(T value) => typeof(T).Name;
      object Code() => Last('A');
      object Literal<T>(T value) => 1.2300m;
    }`);
  t.after(()=>script.dispose());
  const amount = decimal('12345678901234567890.123400');
  assert.equal(script.invoke('Name',amount),'Decimal');
  assert.equal(decimalText(script.invoke('First',amount,1)),'12345678901234567890.123400');
  assert.equal(decimalText(script.invoke('First',18446744073709551615n,amount)),'18446744073709551615');
  assert.equal(decimalText(script.invoke('Lift',null)),'5');
  assert.equal(decimalText(script.invoke('Last',amount,9007199254740993n)),'9007199254740993');
  assert.ok(isDecimal(script.invoke('Last',amount,42)));
  assert.equal(decimalText(script.invoke('Code')),'65');
  assert.equal(decimalText(script.invoke('Literal',amount)),'1.2300');
});

test('host bigint arguments retain integer precision and use compact values when safe', () => {
  const instance = new CSharpInterpreter().create(`
    class Handler {
      long Echo(long value) => value;
      ulong Unsigned(System.UInt64 value) => value;
      double Widen(double value) => value;
      long Last(params long[] items) => items[items.Length - 1];
    }`);
  assert.equal(instance.invoke('Echo',42n),42);
  assert.equal(instance.invoke('Echo',9007199254740991n),Number.MAX_SAFE_INTEGER);
  assert.equal(instance.invoke('Echo',9007199254740992n),9007199254740992n);
  assert.equal(instance.invoke('Echo',-9223372036854775808n),-9223372036854775808n);
  assert.equal(instance.invoke('Unsigned',42n),42);
  assert.equal(instance.invoke('Unsigned',18446744073709551615n),18446744073709551615n);
  assert.equal(instance.invoke('Widen',9007199254740993n),9007199254740992);
  assert.equal(instance.invoke('Last',42n,9007199254740993n),9007199254740993n);
  assert.throws(()=>instance.invoke('Echo',9223372036854775808n),/wrong argument/);
  assert.throws(()=>instance.invoke('Unsigned',-1n),/wrong argument/);
  assert.throws(()=>instance.invoke('Unsigned',18446744073709551616n),/wrong argument/);
});

test('constructed types participate in overload selection for temporaries and locals', () => {
  const instance = new CSharpInterpreter().create(`
    class Box<T> {}
    class Handler {
      int Read(Box<int> box) => 1;
      int Read(Box<string> box) => 2;
      int Read(object box) => 3;
      int Run() {
        Box<string> text = new();
        return Read(new Box<int>()) * 100 + Read(text) * 10 + Read(new Box<bool>());
      }
      int Missing() => Read(null);
    }`, 'Handler');
  assert.equal(instance.invoke('Run'),123);
  assert.throws(()=>instance.invoke('Missing'),/Ambiguous/);
});

test('generic inference follows positional tuple fields inside arrays, collections and lambda results',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Handler {
      string Pair<K,V>((K Key,V Value) p) => typeof(K).Name + "/" + typeof(V).Name;
      string Rows<K,V>((K Key,V Value)[] rows) => typeof(K).Name + "/" + typeof(V).Name;
      string Map<K,V>(Dictionary<string,(K Key,V[] Values)> map) => typeof(K).Name + "/" + typeof(V).Name;
      string Nested<K,V>((K Id,(string Name,V Score) Data) p) => typeof(K).Name + "/" + typeof(V).Name;
      string Label<T>((T Key,string? Caption) pair) => typeof(T).Name;
      string Project<T,K,V>(T item,Func<T,(K Key,V Value)> selector) => typeof(K).Name + "/" + typeof(V).Name;
      string Literal() => Pair((1L,"a"));
      string MissingCaption() => Label((12,null));
      string Local() { (int Id,string Text) row = (1,"a"); return Pair(row); }
      string Empty() { (long Id,bool Active)[] rows = []; return Rows(rows); }
      string Collection() => Map(new Dictionary<string,(int Id,bool[] Active)>());
      string Deep() => Nested((1L,("a",false)));
      string Lambda() => Project(2L,x => (x,"a"));
    }`,'Handler');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Literal'),'Int64/String');
  assert.equal(instance.invoke('MissingCaption'),'Int32');
  assert.equal(instance.invoke('Local'),'Int32/String');
  assert.equal(instance.invoke('Empty'),'Int64/Boolean');
  assert.equal(instance.invoke('Collection'),'Int32/Boolean');
  assert.equal(instance.invoke('Deep'),'Int64/Boolean');
  assert.equal(instance.invoke('Lambda'),'Int64/String');
});

test('nested generic argument aliases and ref types retain their shape', () => {
  const instance = new CSharpInterpreter().create(`
    class Pair<T,U> {}
    class Box<T> {}
    class Handler {
      int Read(ref Pair<Box<System.Int32>, string> pair) => 1;
      int Read(ref Pair<Box<string>, string> pair) => 2;
      int Run() {
        Pair<Box<int>, string> first = new();
        Pair<Box<string>, string> second = new();
        return Read(ref first) * 10 + Read(ref second);
      }
    }`, 'Handler');
  assert.equal(instance.invoke('Run'),12);
});

test('two List overloads distinguish element types despite shared representation', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Handler {
      int Read(List<string> items) => 1;
      int Read(List<int> items) => 2;
      int Run() {
        var numbers = new List<int>();
        return Read(numbers) * 10 + Read(new List<string>());
      }
    }`);
  assert.equal(instance.invoke('Run'),21);
});
