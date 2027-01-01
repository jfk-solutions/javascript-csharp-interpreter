import {fit64} from '../integer.js';
import {opcodes,jumps} from '../cil/instructions.js';
import {verify,execute,invalid} from '../cil/program.js';
import {Thrown,makeException} from '../runtime/errors.js';
import {scriptAssignable} from '../runtime/assignability.js';

function fail(name,message) { throw new Thrown(makeException(name,message)); }
const argument = message=>fail('ArgumentException',message);

// Boolean signatures keep their reflection identity. The CLI evaluation
// stack carries int32, and bool storage truncates to an unsigned byte.
const stackType = type=>type==='bool' || type==='uint' ? 'int' : type==='ulong' ? 'long' : type;
const fromStack = (value,type)=>type==='bool' ? (value & 255)!==0 :
  type==='uint' ? value>>>0 : type==='ulong' ? fit64(value,'ulong') : value;
function wide(value,unsigned=false) {
  return typeof value==='bigint'
    ? (unsigned ? BigInt.asUintN(64,value) : BigInt.asIntN(64,value))===value
    : Number.isSafeInteger(value) && (!unsigned || value>=0);
}
const byteStore = {op:'Call',arg:{inputs:['int'],result:'int',invoke:([n])=>n & 255}};

function instructions(records,locals,parameters) {
  const code = [], offsets = [];
  for (const record of records) {
    offsets.push(code.length);
    if (record.op==='Stloc' && locals[record.arg]==='bool' ||
        record.op==='Starg' && parameters[record.arg]==='bool') code.push(byteStore);
    code.push(record);
  }
  // Labels address original instructions, including any store conversion.
  return code.map(({op,arg})=>({op,arg:jumps.has(op) ? offsets[arg.pc] :
    op==='Switch' ? arg.map(target=>offsets[target.pc]) : arg}));
}

export function emit(runtime) {
  const {tick,descriptorType,describe} = runtime;
  const tokens = new WeakMap();
  function handle(data,type) {
    const value = Object.freeze(data);
    runtime.tag(value,type,'System.Reflection.Emit.'+type);
    return value;
  }
  const OpCodes = Object.freeze(Object.fromEntries(opcodes.map(op=>{
    const token = handle({Name:op.toLowerCase().replaceAll('_','.')},'OpCode');
    tokens.set(token,op);
    return [op,token];
  })));
  function kind(type,allowVoid=false) {
    const target = descriptorType(type);
    if (!target || type.ContainsGenericParameters) argument('Expected a local closed type');
    if (type===describe('int')) return 'int';
    if (type===describe('uint')) return 'uint';
    if (type===describe('long')) return 'long';
    if (type===describe('ulong')) return 'ulong';
    if (type===describe('bool')) return 'bool';
    if (type===describe('double')) return 'double';
    if (type===describe('string')) return type;
    if (allowVoid && type===describe('void')) return 'void';
    if (!type.IsValueType && typeof target==='object' && !type.IsArray && ['class','record','interface'].includes(target.kind)) return type;
    argument('Unsupported CIL signature type');
  }
  function check(value,type) {
    const valid = type==='int' ? Number.isInteger(value) && (value|0)===value
      : type==='uint' ? Number.isInteger(value) && (value>>>0)===value
      : type==='long' || type==='ulong' ? wide(value,type==='ulong')
      : type==='bool' ? typeof value==='boolean'
      : type==='double' ? typeof value==='number'
      : type===describe('string') ? value===null || typeof value==='string'
      : value===null || scriptAssignable(runtime.scriptType(value),descriptorType(type),runtime.lookupType);
    if (!valid) argument('Invalid dynamic method argument or result');
    if (type==='uint') return value|0;
    if (type==='long' || type==='ulong') return fit64(value,'long');
    return type==='bool' ? Number(value) : value;
  }
  function callBinding(info,virtual) {
    const binding = runtime.methodBinding(info,virtual);
    if (!binding || virtual && info.IsStatic) invalid('Invalid method operand');
    const {parameters,owner,method,native} = binding;
    const types = parameters.map(t=>kind(t));
    const inputs = types.map(stackType);
    if (!info.IsStatic) inputs.unshift(kind(info.DeclaringType));
    const result = kind(info.ReturnType,true);
    const hints = native ? types : method.parameters.map(p=>p.type);
    return {inputs,result:stackType(result),invoke(args) {
      const receiver = info.IsStatic ? null : args.shift();
      if (!info.IsStatic && receiver==null) fail('NullReferenceException','Null method receiver');
      for (let i=0;i<args.length;i++) args[i] = fromStack(args[i],types[i]);
      Object.defineProperty(args,Symbol.for('csharp.hints'),{value:hints.map(type=>({type}))});
      const value = native ? runtime.call(native(),args,[],{types:[]})
        : runtime.invokeBound(info.IsStatic ? runtime.staticObject(owner) : receiver,owner,method,args,[],virtual);
      if (result!=='void') return check(value,result);
    }};
  }
  function DynamicMethod(name,returnType,parameterTypes) {
    if (arguments.length!==3 || typeof name!=='string' || !Array.isArray(parameterTypes) || parameterTypes.length>64)
      argument('Expected a dynamic method name, return type and parameter types');
    const parameters = Array.from({length:parameterTypes.length},(_,i)=>{
      tick();
      return Object.getOwnPropertyDescriptor(parameterTypes,i)?.value;
    });
    const types = parameters.map(t=>kind(t)), result = kind(returnType,true);
    const labels = new WeakMap(), slots = new WeakMap(), locals = [], records = [];
    let program, localTypes, labelCount = 0, branchSlots = 0;
    function writable() {
      tick();
      if (program) fail('InvalidOperationException','Dynamic method is sealed');
    }
    function label(value) {
      const target = labels.get(value);
      if (!target) argument('Invalid label owner');
      return target;
    }
    const generator = handle({
      DefineLabel() {
        writable();
        if (++labelCount>4096) invalid('Label limit');
        const key = handle({},'Label');
        labels.set(key,{pc:null});
        return key;
      },
      MarkLabel(value) {
        writable();
        const target = label(value);
        if (target.pc!==null) argument('Label already marked');
        target.pc = records.length;
      },
      DeclareLocal(type) {
        writable();
        if (arguments.length!==1 || locals.length>=256) invalid('Invalid local declaration');
        const index = locals.push(kind(type))-1;
        const key = handle({LocalIndex:index,LocalType:type,IsPinned:false},'LocalBuilder');
        slots.set(key,index);
        return key;
      },
      Emit(token,operand) {
        writable();
        if (records.length>=8192) invalid('Instruction limit');
        let op = tokens.get(token), arg = operand;
        if (!op) invalid('Unknown opcode');
        const short = op.endsWith('_S');
        if (short) op = op.slice(0,-2);
        const fixed = /^(Ldarg|Ldloc|Stloc|Ldc_I4)_(M1|[0-8])$/.exec(op);
        if (fixed) {
          if (arguments.length!==1) invalid('Unexpected operand');
          op = fixed[1];
          arg = fixed[2]==='M1' ? -1 : Number(fixed[2]);
        } else if (['Ldarg','Starg','Ldloc','Stloc','Ldc_I4','Ldc_I8','Ldc_R8','Ldstr','Switch','Call','Callvirt'].includes(op) || jumps.has(op)) {
          if (arguments.length!==2) invalid('Expected an operand');
        } else if (arguments.length!==1) invalid('Unexpected operand');
        if (jumps.has(op)) arg = label(operand);
        else if (op==='Switch') {
          if (!Array.isArray(operand) || operand.length>8192-branchSlots) invalid('Invalid switch table or size');
          arg = Array.from({length:operand.length},(_,i)=>{
            tick();
            return label(Object.getOwnPropertyDescriptor(operand,i)?.value);
          });
          branchSlots += arg.length;
        } else if (op==='Ldstr') {
          if (typeof operand!=='string') invalid('Expected a string constant');
          arg = {value:operand,type:describe('string')};
        }
        else if (op==='Call' || op==='Callvirt') arg = callBinding(operand,op==='Callvirt');
        else if (op==='Ldarg' || op==='Starg' || op==='Ldloc' || op==='Stloc') {
          if ((op==='Ldloc' || op==='Stloc') && slots.has(arg)) arg = slots.get(arg);
          if (!Number.isInteger(arg) || arg<0 || arg>(short ? 255 : 65535)) invalid('Invalid index or local owner');
        } else if (op==='Ldc_I4') {
          if (!Number.isInteger(arg) || (arg|0)!==arg || short && (arg< -128 || arg>127)) invalid('Expected int32 constant');
        } else if (op==='Ldc_I8') {
          if (!wide(arg)) invalid('Expected int64 constant');
          arg = fit64(arg,'long');
        } else if (op==='Ldc_R8' && typeof arg!=='number') invalid('Expected double constant');
        records.push({op,arg});
      }
    },'ILGenerator');
    return handle({Name:name,ReturnType:returnType,GetILGenerator:()=>generator,
      CreateDelegate(type) {
        tick();
        if (arguments.length!==1 || typeof descriptorType(type)!=='string') argument('Expected a delegate type');
        const func = type.Namespace==='System' && type.Name.startsWith('Func`');
        const action = type.Namespace==='System' && (type.Name==='Action' || type.Name.startsWith('Action`'));
        const args = type.GenericTypeArguments;
        if (!(func || action) || type.ContainsGenericParameters || (func ? args.pop() : describe('void'))!==returnType ||
            args.length!==parameters.length || args.some((t,i)=>t!==parameters[i])) argument('Delegate signature mismatch');
        if (!program) {
          localTypes = locals.map(stackType);
          program = verify(instructions(records,locals,types),types.map(stackType),localTypes,
            stackType(result),tick,runtime.assignable);
        }
        const delegate = runtime.expressionContext().callback((values,names,hint)=>runtime.run(()=>{
          if (values.length!==types.length) argument('Delegate arity mismatch');
          const inputs = types.map((type,i)=>check(values[i],type));
          if (hint) hint.type = result==='void' ? 'void' : typeof result==='string' ? result : result.FullName;
          return fromStack(execute(program,inputs,localTypes,tick),result);
        }),types.length);
        return delegate;
      }
    },'DynamicMethod');
  }
  return {globals:{OpCodes},classes:{DynamicMethod}};
}
