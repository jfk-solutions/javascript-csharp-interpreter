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

    private static Func<long,long,long> WideBinary(OpCode op) {
        var method = new DynamicMethod("wide",typeof(long),new[]{typeof(long),typeof(long)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(op);
        il.Emit(OpCodes.Ret);
        return (Func<long,long,long>)method.CreateDelegate(typeof(Func<long,long,long>));
    }
    // Keep the full Int64 result when the parity snapshot is read as JSON.
    public string WideAdd() => WideBinary(OpCodes.Add)(9007199254740992L,1L).ToString();
    public string WideWrap() => WideBinary(OpCodes.Add)(long.MaxValue,1L).ToString();
    public string WideCheckedAdd() => WideBinary(OpCodes.Add_Ovf)(long.MaxValue,1L).ToString();
    public string WideProduct() => WideBinary(OpCodes.Mul)(4294967297L,4294967297L).ToString();
    public string WideDivide() => WideBinary(OpCodes.Div)(-9223372036854775807L,3L).ToString();
    public string WideRemainder() => WideBinary(OpCodes.Rem)(-9223372036854775807L,3L).ToString();
    public string WideNegate() {
        var method = new DynamicMethod("negate",typeof(long),new[]{typeof(long)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Neg);
        il.Emit(OpCodes.Ret);
        var negate = (Func<long,long>)method.CreateDelegate(typeof(Func<long,long>));
        return $"{negate(9007199254740993L)}/{negate(long.MinValue)}";
    }
    public bool WideCompare() {
        var method = new DynamicMethod("less",typeof(bool),new[]{typeof(long),typeof(long)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(OpCodes.Clt);
        il.Emit(OpCodes.Ret);
        var less = (Func<long,long,bool>)method.CreateDelegate(typeof(Func<long,long,bool>));
        return less(9007199254740992L,9007199254740993L) && !less(0L,long.MinValue);
    }
    private static Func<long,int,long> WideShift(OpCode op) {
        var method = new DynamicMethod("shift",typeof(long),new[]{typeof(long),typeof(int)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(op);
        il.Emit(OpCodes.Ret);
        return (Func<long,int,long>)method.CreateDelegate(typeof(Func<long,int,long>));
    }
    public string WideLeftShift() {
        var shift = WideShift(OpCodes.Shl);
        return $"{shift(1L,63)}/{shift(3L,65)}";
    }
    public string WideUnsignedRightShift() {
        var shift = WideShift(OpCodes.Shr_Un);
        return $"{shift(-1L,1)}/{shift(long.MinValue,63)}";
    }
    public string WideConstant() {
        var method = new DynamicMethod("constant",typeof(long),Type.EmptyTypes);
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldc_I8,9007199254740993L);
        il.Emit(OpCodes.Ret);
        var read = (Func<long>)method.CreateDelegate(typeof(Func<long>));
        return read().ToString();
    }

    private static Func<T,U,R> Pair<T,U,R>(OpCode op) {
        var method = new DynamicMethod("pair",typeof(R),new[]{typeof(T),typeof(U)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(op);
        il.Emit(OpCodes.Ret);
        return (Func<T,U,R>)method.CreateDelegate(typeof(Func<T,U,R>));
    }
    public string CheckedUnsignedAdd() {
        var add = Pair<uint,uint,uint>(OpCodes.Add_Ovf_Un);
        var wide = Pair<ulong,ulong,ulong>(OpCodes.Add_Ovf_Un);
        return $"{add(2147483647U,1U)}/{wide(9223372036854775807UL,1UL)}";
    }
    public string UnsignedOverflow() =>
        Pair<uint,uint,uint>(OpCodes.Add_Ovf_Un)(uint.MaxValue,1U).ToString();
    public string WideUnsignedOverflow() =>
        Pair<ulong,ulong,ulong>(OpCodes.Add_Ovf_Un)(ulong.MaxValue,1UL).ToString();
    public string UnsignedDivision() {
        var divide = Pair<uint,uint,uint>(OpCodes.Div_Un);
        var rem = Pair<uint,uint,uint>(OpCodes.Rem_Un);
        return $"{divide(uint.MaxValue,10U)}/{rem(uint.MaxValue,10U)}";
    }
    public string WideUnsignedDivision() {
        var divide = Pair<ulong,ulong,ulong>(OpCodes.Div_Un);
        var rem = Pair<ulong,ulong,ulong>(OpCodes.Rem_Un);
        return $"{divide(ulong.MaxValue,10UL)}/{rem(ulong.MaxValue,10UL)}";
    }
    public bool UnsignedCompare() {
        var less = Pair<uint,uint,bool>(OpCodes.Clt_Un);
        var greater = Pair<ulong,ulong,bool>(OpCodes.Cgt_Un);
        return less(1U,uint.MaxValue) && !less(uint.MaxValue,0U)
            && greater(ulong.MaxValue,1UL) && !greater(0UL,ulong.MaxValue);
    }
    public bool SignedBitsComparedAsUnsigned() {
        var less = Pair<long,long,bool>(OpCodes.Clt_Un);
        var greater = Pair<int,int,bool>(OpCodes.Cgt_Un);
        return less(0L,-1L) && !less(-1L,0L) && greater(-1,0) && !greater(0,-1);
    }
    public string UnsignedShifts() {
        var shift = Pair<uint,int,uint>(OpCodes.Shr_Un);
        var wide = Pair<ulong,int,ulong>(OpCodes.Shr_Un);
        return $"{shift(uint.MaxValue,33)}/{wide(ulong.MaxValue,65)}";
    }

    private static Func<T,R> Conversion<T,R>(OpCode op) {
        var method = new DynamicMethod("convert",typeof(R),new[]{typeof(T)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(op);
        il.Emit(OpCodes.Ret);
        return (Func<T,R>)method.CreateDelegate(typeof(Func<T,R>));
    }
    public string NarrowSigned() {
        var signed = Conversion<long,int>(OpCodes.Conv_I4);
        var unsigned = Conversion<ulong,int>(OpCodes.Conv_I4);
        return $"{signed(4294967297L)}/{unsigned(ulong.MaxValue)}";
    }
    public string NarrowUnsigned() {
        var signed = Conversion<long,uint>(OpCodes.Conv_U4);
        var unsigned = Conversion<ulong,uint>(OpCodes.Conv_U4);
        return $"{signed(-2L)}/{unsigned(ulong.MaxValue)}";
    }
    public string SignExtend() {
        var signed = Conversion<int,long>(OpCodes.Conv_I8);
        var unsigned = Conversion<uint,long>(OpCodes.Conv_I8);
        return $"{signed(int.MinValue)}/{unsigned(uint.MaxValue)}";
    }
    public string ZeroExtend() {
        var signed = Conversion<int,ulong>(OpCodes.Conv_U8);
        var unsigned = Conversion<uint,ulong>(OpCodes.Conv_U8);
        return $"{signed(-1)}/{unsigned(2147483648U)}";
    }

    public string SwitchStrings() {
        var method = new DynamicMethod("choose",typeof(string),new[]{typeof(int)});
        var il = method.GetILGenerator();
        var first = il.DefineLabel();
        var second = il.DefineLabel();
        var done = il.DefineLabel();
        Label[] targets = { first, second, first };
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Switch,targets);
        il.Emit(OpCodes.Ldstr,"other");
        il.Emit(OpCodes.Br_S,done);
        il.MarkLabel(second);
        il.Emit(OpCodes.Ldstr,"one");
        il.Emit(OpCodes.Br_S,done);
        il.MarkLabel(first);
        il.Emit(OpCodes.Ldstr,"zero or two");
        il.MarkLabel(done);
        il.Emit(OpCodes.Ret);
        var choose = (Func<int,string>)method.CreateDelegate(typeof(Func<int,string>));
        return $"{choose(-1)}/{choose(0)}/{choose(1)}/{choose(2)}/{choose(3)}";
    }

    public string StoreArgument() {
        var method = new DynamicMethod("replace",typeof(int),new[]{typeof(int),typeof(int)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(OpCodes.Sub);
        il.Emit(OpCodes.Starg_S,(byte)1);
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Mul);
        il.Emit(OpCodes.Ret);
        var replace = (Func<int,int,int>)method.CreateDelegate(typeof(Func<int,int,int>));
        return $"{replace(7,3)}/{replace(2,5)}";
    }

    public string StoreBooleanArgument() {
        var method = new DynamicMethod("flag",typeof(bool),new[]{typeof(bool),typeof(int)});
        var il = method.GetILGenerator();
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(OpCodes.Ldc_I4_0);
        il.Emit(OpCodes.Cgt);
        il.Emit(OpCodes.Starg_S,(byte)0);
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Ret);
        var flag = (Func<bool,int,bool>)method.CreateDelegate(typeof(Func<bool,int,bool>));
        return $"{flag(true,-1)}/{flag(true,0)}/{flag(false,1)}";
    }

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
