import {expressionName} from './expression-types.js';
import {expressionOperators} from './expression-operators.js';
import {isSequence,iterate} from './sequence.js';
import {scriptAssignable} from '../runtime/assignability.js';

const compound = new Map([
  'Add','Subtract','Multiply','Divide','Modulo','Power','And','Or','ExclusiveOr','LeftShift','RightShift',
  'AddChecked','SubtractChecked','MultiplyChecked'
].map(name=>[name.replace(/(Checked)?$/,'Assign$1'),name]));
const updates = new Map([
  ['PreIncrementAssign','Increment'],['PostIncrementAssign','Increment'],
  ['PreDecrementAssign','Decrement'],['PostDecrementAssign','Decrement']
]);
const sequence = value=>typeof value!=='string' && isSequence(value);

export function expressionBlocks(api) {
  const {runtime,make,info,list,typeName,error} = api;
  const operators = expressionOperators(api);

  // The factory accepts IEnumerable and params overloads. Take a private
  // snapshot without freezing caller storage or invoking array accessors.
  function snapshot(source) {
    if (!Array.isArray(source)) return Array.from(iterate(source,runtime.tick));
    const nodes = [];
    for (let i=0;i<source.length;i++) {
      runtime.tick();
      const slot = Object.getOwnPropertyDescriptor(source,i);
      if (!slot || !Object.hasOwn(slot,'value')) throw error('Expected an array of expressions');
      nodes.push(slot.value);
    }
    return nodes;
  }

  function compatible(from,to) {
    if (from===to) return true;
    if (from.IsValueType || to.IsValueType) return false;
    if (to.FullName==='System.Object') return true;
    return scriptAssignable(runtime.lookupType(typeName(from)),runtime.lookupType(typeName(to)),runtime.lookupType);
  }

  function Block(...args) {
    const descriptor = runtime.descriptorType(args[0])!==undefined ? args.shift() : undefined;
    const variables = args.length>1 && (sequence(args[0]) || args[0]===null)
      ? snapshot(args.shift() ?? []) : [];
    const seen = new Set();
    for (const variable of variables) {
      runtime.tick();
      if (info(variable).kind!=='Parameter' || variable.IsByRef || seen.has(variable))
        throw error('Expected distinct local variables');
      seen.add(variable);
    }
    const items = args.length===1 && sequence(args[0]) ? snapshot(args[0]) : args;
    let type = 'void';
    for (const node of items) {
      runtime.tick();
      type = info(node).type;
    }
    const Result = items.at(-1);
    if (descriptor) {
      type = descriptor.FullName==='System.Void' ? 'void' : typeName(descriptor);
      if (descriptor.ContainsGenericParameters || type!=='void' && (!Result || !compatible(Result.Type,descriptor)))
        throw error('Block result and declared type do not match');
    }
    return make('Block',type,{Variables:list(variables),Expressions:list(items),Result});
  }

  function writable(node) {
    const {kind,type} = info(node);
    if (kind==='Parameter' || kind==='Index' && node.Indexer?.CanWrite!==false ||
        kind==='MemberAccess' && node.Member.CanWrite!==false && !node.Member.IsInitOnly && !node.Member.IsLiteral)
      return type;
    throw error('Expected a writable expression');
  }
  function Assign(left,right) {
    const type = writable(left);
    info(right);
    if (!compatible(right.Type,left.Type)) throw error('Assignment types do not match');
    const result = make('Assign',type,{Left:left,Right:right,Method:null,Conversion:null,
      IsLifted:false,IsLiftedToNull:false,Reduce:()=>result});
    return result;
  }

  // Reduce a compound update without repeating the receiver, indices or
  // property getter. Locals are identified by their nodes, never by name.
  function reduce(left,operation,postfix) {
    const {kind,type} = info(left);
    const variables = [], expressions = [];
    function capture(node) {
      const temp = make('Parameter',info(node).type,{Name:null,IsByRef:false});
      variables.push(temp);
      expressions.push(Assign(temp,node));
      return temp;
    }
    let target = left;
    if (kind==='MemberAccess' && left.Expression)
      target = make(kind,type,{Expression:capture(left.Expression),Member:left.Member});
    if (kind==='Index') target = make(kind,type,{Object:capture(left.Object),
      Arguments:list(left.Arguments.map(capture)),Indexer:left.Indexer});
    const old = postfix ? capture(target) : target;
    const write = Assign(target,operation(old));
    if (!variables.length) return write;
    expressions.push(write);
    if (postfix) expressions.push(old);
    return Block(variables,expressions);
  }
  function update(kind,left,operation,right) {
    const type = writable(left);
    const value = operation(left);
    if (!compatible(value.Type,left.Type)) throw error('Update result does not match target type');
    const fields = updates.has(kind) ? {Operand:left} : {Left:left,Right:right,Conversion:null};
    return make(kind,type,{...fields,Method:value.Method,IsLifted:value.IsLifted,
      IsLiftedToNull:value.IsLiftedToNull,CanReduce:true,
      Reduce:()=>reduce(left,operation,kind.startsWith('Post'))});
  }

  const factories = {
    Assign,Block,
    MakeBinary(code,left,right,lift,method,conversion) {
      const kind = expressionName(code);
      if (kind==='Assign') return Assign(left,right);
      if (compound.has(kind)) return factories[kind](left,right,method,conversion);
      return operators.MakeBinary(code,left,right,lift,method,conversion);
    },
    MakeUnary(code,operand,type,method) {
      const kind = expressionName(code);
      if (updates.has(kind)) return factories[kind](operand,method);
      return operators.MakeUnary(code,operand,type,method);
    }
  };
  for (const [kind,op] of compound) {
    factories[kind] = (left,right,method,conversion)=>{
      if (conversion!=null) throw error('Custom assignment conversions are not supported');
      return update(kind,left,value=>operators[op](value,right,method),right);
    };
  }
  for (const [kind,op] of updates)
    factories[kind] = (operand,method)=>update(kind,operand,value=>operators[op](value,method));
  return factories;
}
