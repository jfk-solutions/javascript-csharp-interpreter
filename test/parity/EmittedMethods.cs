using System;
using System.Reflection.Emit;
using System.Linq.Expressions;

public class EmittedMethods
{
    public int Add() {
        var method = new DynamicMethod("add",typeof(int),new[]{typeof(int),typeof(int)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(OpCodes.Add);
        il.Emit(OpCodes.Ret);
        var add = (Func<int,int,int>)method.CreateDelegate(typeof(Func<int,int,int>));
        return add(10,20);
    }

    private static Func<int,int,int> Binary(OpCode op) {
        var method = new DynamicMethod("binary",typeof(int),new[]{typeof(int),typeof(int)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(op);
        il.Emit(OpCodes.Ret);
        return (Func<int,int,int>)method.CreateDelegate(typeof(Func<int,int,int>));
    }
    public int Wrap() => Binary(OpCodes.Add)(int.MaxValue,1);
    public int Product() => Binary(OpCodes.Mul)(int.MaxValue,3);
    public int CheckedAdd() => Binary(OpCodes.Add_Ovf)(int.MaxValue,1);
    public int Divide() => Binary(OpCodes.Div)(-17,3);
    public int DivideZero() => Binary(OpCodes.Div)(1,0);
    public int Compare() => Binary(OpCodes.Clt)(-1,2);
    public string Loop() {
        var method = new DynamicMethod("sum",typeof(int),new[]{typeof(int)});
        var il = method.GetILGenerator();
        var index = il.DeclareLocal(typeof(int));
        var sum = il.DeclareLocal(typeof(int));
        var body = il.DefineLabel();
        var check = il.DefineLabel();
        il.Emit(OpCodes.Br_S,check);
        il.MarkLabel(body);
        il.Emit(OpCodes.Ldloc,index);
        il.Emit(OpCodes.Ldc_I4_1);
        il.Emit(OpCodes.Add);
        il.Emit(OpCodes.Dup);
        il.Emit(OpCodes.Stloc,index);
        il.Emit(OpCodes.Ldloc,sum);
        il.Emit(OpCodes.Add);
        il.Emit(OpCodes.Stloc,sum);
        il.MarkLabel(check);
        il.Emit(OpCodes.Ldloc_0);
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Blt_S,body);
        il.Emit(OpCodes.Ldloc_1);
        il.Emit(OpCodes.Ret);
        var run = (Func<int,int>)method.CreateDelegate(typeof(Func<int,int>));
        return $"{run(10)}/{run(3)}/{run(0)}";
    }
    public double Root() {
        var method = new DynamicMethod("root",typeof(double),new[]{typeof(double)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Call,typeof(Math).GetMethod("Sqrt",new[]{typeof(double)})!);
        il.Emit(OpCodes.Ret);
        return ((Func<double,double>)method.CreateDelegate(typeof(Func<double,double>)))(144);
    }
    public double TreeRoot() {
        var root = typeof(Math).GetMethod("Sqrt",new[]{typeof(double)})!;
        return Expression.Lambda<Func<double>>(Expression.Call(root,Expression.Constant(81.0))).Compile()();
    }
    public int State() {
        EmitTarget.Total = 5;
        var method = new DynamicMethod("increment",typeof(void),Type.EmptyTypes);
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldc_I4,12);
        il.Emit(OpCodes.Call,typeof(EmitTarget).GetMethod("Add",new[]{typeof(int)})!);
        il.Emit(OpCodes.Ret);
        var run = (Action)method.CreateDelegate(typeof(Action));
        run();
        run();
        return EmitTarget.Total;
    }
    private static int Dispatch(OpCode opcode) {
        var method = new DynamicMethod("dispatch",typeof(int),new[]{typeof(EmitTarget)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(opcode,typeof(EmitTarget).GetMethod("Read")!);
        il.Emit(OpCodes.Ret);
        var run = (Func<EmitTarget,int>)method.CreateDelegate(typeof(Func<EmitTarget,int>));
        return run(new EmitOverride());
    }
    public int Direct() => Dispatch(OpCodes.Call);
    public int Virtual() => Dispatch(OpCodes.Callvirt);
}
public class EmitTarget {
    public static int Total;
    public static void Add(int value) => Total += value;
    public static void Add(double value) => Total = -1;
    public virtual int Read() => 1;
}
public class EmitOverride : EmitTarget {
    public override int Read() => 2;
}
