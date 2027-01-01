import {withCallContext} from '../runtime/host.js';
import {canonical,delegateSignature} from '../runtime/generics.js';
import {scriptAssignable} from '../runtime/assignability.js';
import {simple,typeArguments} from '../runtime/types.js';
import {Thrown,makeException} from '../runtime/errors.js';
import {isSequence,iterate} from './sequence.js';

export function expressionLambdas({make,info,typeName,runtime,list,error,compile}) {
  function required(node,name) {
    if (node == null) throw new Thrown(makeException('ArgumentNullException','Missing '+name,null,name));
    return info(node);
  }

  // Snapshot both params and IEnumerable overloads without freezing a
  // caller's own array or consuming an unregistered host iterator.
  function nodes(args) {
    if (args.length === 1 && args[0] == null) return list([]);
    if (args.length === 1 && isSequence(args[0]) && typeof args[0] !== 'string')
      return list(Array.from(iterate(args[0],runtime.tick)));
    return list(args);
  }

  // Reference variance is valid. Numeric conversions and boxing require
  // an explicit Convert expression.
  function assignable(source,target) {
    if (source === target || canonical(source) === canonical(target)) return true;
    const from = runtime.describe(source), to = runtime.describe(target);
    if (from === to) return true;
    if (from.IsValueType || to.IsValueType) return false;
    if (simple(target) === 'object') return true;
    const actual = runtime.lookupType(source), formal = runtime.lookupType(target);
    return actual && formal && scriptAssignable(actual,formal,runtime.lookupType);
  }

  // Resolve the built-in delegate families from Type[] without generating
  // code or ever consulting a host object's public Type properties.
  function delegateDescriptor(family,args) {
    const types = args.length===1 && Array.isArray(args[0]) ? args[0] : args;
    if (types.length > (family==='Action' ? 16 : 17) || !types.length && family!=='Action')
      throw error('Invalid delegate arity');
    let length = 0;
    const names = [];
    for (let i=0;i<types.length;i++) {
      runtime.tick();
      const slot = Object.getOwnPropertyDescriptor(types,i);
      if (!slot || !Object.hasOwn(slot,'value')) throw error('Expected an array of types');
      if (slot.value == null)
        throw new Thrown(makeException('ArgumentNullException','Missing delegate type',null,'typeArgs'));
      const name = typeName(slot.value);
      if (slot.value.FullName==='System.Void') {
        if (family || i!==types.length-1) throw error('Void is only valid as a delegate return type');
        family = 'Action';
        break;
      }
      if (slot.value.ContainsGenericParameters) throw error('Expected a closed delegate argument type');
      if ((length += name.length) > 65536) throw new RangeError('Metadata name limit');
      names.push(name);
    }
    return runtime.describe('System.'+(family ?? 'Func')+(names.length ? '<'+names.join(',')+'>' : ''));
  }

  function lambda(context,...args) {
    if (context.types?.length > 1) throw error('Expected one delegate type');
    let delegateType = context.types?.[0];
    if (!delegateType && runtime.descriptorType(args[0]) !== undefined)
      delegateType = typeName(args.shift());
    const Body = args.shift();
    const result = required(Body,'body').type;
    const Name = typeof args[0] === 'string' || (args[0] === null && args.length > 1)
      ? args.shift() : null;
    const TailCall = typeof args[0] === 'boolean' ? args.shift() : false;
    const Parameters = nodes(args);
    const seen = new Set();
    const inputs = Parameters.map(parameter=>{
      runtime.tick();
      const meta = required(parameter,'parameters');
      if (meta.kind !== 'Parameter') throw error('Expected a parameter expression');
      if (seen.has(parameter)) throw error('Duplicate parameter expression');
      seen.add(parameter);
      return meta.type;
    });
    if (!delegateType) {
      if (inputs.length > 16) throw error('Too many parameters for an inferred Func or Action');
      delegateType = result === 'void'
        ? inputs.length ? 'Action<'+inputs.join(',')+'>' : 'Action'
        : 'Func<'+[...inputs,result].join(',')+'>';
    }
    const signature = delegateSignature(delegateType,runtime.lookupType);
    if (!signature || signature.args.length !== inputs.length ||
        inputs.some((type,i)=>!assignable(signature.args[i],type)))
      throw error('Delegate parameters do not match the lambda');
    if (signature.result !== 'void' && !assignable(result,signature.result))
      throw error('Expression result does not match the delegate return type');
    const type = 'Expression<'+delegateType+'>';
    context.type = context.types?.length ? type : 'LambdaExpression';
    return make('Lambda',delegateType,{Body,Parameters,Name,TailCall,
      ReturnType:runtime.describe(signature.result),
      Compile(...options) {
        if (options.length > 1 || options.length && typeof options[0] !== 'boolean')
          throw error('Expected an optional Boolean argument to Compile');
        return compile(Body,Parameters,delegateType);
      }},type);
  }

  function invoke(context,Expression,...args) {
    const type = required(Expression,'expression').type;
    const delegateType = simple(type) === 'Expression' ? typeArguments(type)[0] : type;
    const signature = delegateSignature(delegateType,runtime.lookupType);
    if (!signature) throw error('Expression is not invocable');
    const Arguments = nodes(args);
    if (Arguments.length !== signature.args.length)
      throw new Thrown(makeException('InvalidOperationException','Incorrect number of lambda arguments'));
    Arguments.forEach((arg,i)=>{
      runtime.tick();
      if (!assignable(required(arg,'arguments').type,signature.args[i]))
        throw error('Expression type does not match the delegate parameter');
    });
    context.type = 'InvocationExpression';
    return make('Invoke',signature.result,{Expression,Arguments},context.type);
  }

  return {
    GetDelegateType:(...args)=>delegateDescriptor(null,args),
    GetActionType:(...args)=>delegateDescriptor('Action',args),
    GetFuncType:(...args)=>delegateDescriptor('Func',args),
    Lambda:withCallContext((...args)=>lambda({},...args),(context,_,...args)=>lambda(context,...args)),
    Invoke:withCallContext((...args)=>invoke({},...args),(context,_,...args)=>invoke(context,...args))
  };
}
