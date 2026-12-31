import {withCallContext} from '../runtime/host.js';
import {Thrown,makeException} from '../runtime/errors.js';
import {simple} from '../runtime/types.js';
import {isDecimal} from '../decimal.js';
import {expressionLambdas} from './expression-lambda.js';
import {expressionArrays} from './expression-arrays.js';
import {expressionMembers} from './expression-members.js';
import {expressionCalls} from './expression-calls.js';
import {expressionNew} from './expression-new.js';
import {expressionInit} from './expression-init.js';
import {expressionOperators} from './expression-operators.js';
import {expressionBlocks} from './expression-blocks.js';
import {compileExpression} from '../runtime/tree-compiler.js';

export function expressionFactories(runtime,metadata,make,list,immutable) {
  const error = message=>new Thrown(makeException('ArgumentException',message));
  function info(node) {
    const data = metadata.get(node);
    if (!data) throw error('Expected an expression from this session');
    return data;
  }
  function typeName(descriptor) {
    const source = runtime.descriptorType(descriptor);
    if (!source) throw error('Expected a type from this session');
    return typeof source === 'string' ? source : runtime.isType.fullName(source);
  }
  function parameter(descriptor,name = null) {
    const type = typeName(descriptor);
    if (simple(type)==='void' || descriptor.ContainsGenericParameters)
      throw error('Invalid parameter type');
    if (name !== null && typeof name !== 'string') throw error('Expected a parameter name');
    return make('Parameter',type,{Name:name,IsByRef:false});
  }
  function constant(hint,value,descriptor) {
    let actual = hint?.boxedType ?? hint?.type;
    if (value == null) actual = 'object';
    else if (!actual || ['object','dynamic','var'].includes(simple(actual))) {
      const cls = runtime.scriptType(value);
      actual = cls ? runtime.isType.fullName(cls) :
        isDecimal(value) ? 'decimal' : typeof value==='string' ? 'string' :
        typeof value==='boolean' ? 'bool' : typeof value==='bigint' ? 'long' :
        typeof value==='number' ? Number.isInteger(value) ? 'int' : 'double' : 'object';
    }
    const type = descriptor === undefined ? actual : typeName(descriptor);
    if (descriptor !== undefined && (simple(type)==='void' || descriptor.ContainsGenericParameters ||
        (value == null ? descriptor.IsValueType && !type.endsWith('?') && !type.includes('Nullable<') :
          descriptor !== runtime.describe(actual) && !runtime.isType(value,type,actual))))
      throw error('Argument types do not match');
    const node = make('Constant',type,{Value:runtime.copyValue(value,actual)});
    info(node).boxedType = actual;
    return node;
  }
  const compile = (body,args,type)=>compileExpression(runtime.expressionContext(),body,args,type,metadata);
  const api = {runtime,metadata,info,make,list,immutable,compile,typeName,error,
    members:new WeakSet(),bindings:new WeakSet()};
  const Expression = immutable({
    Parameter:parameter,Variable:parameter,
    Constant:withCallContext((...args)=>constant(null,...args),(_,[hint],...args)=>constant(hint,...args)),
    Default:descriptor=>make('Default',typeName(descriptor),{}),
    Empty:()=>make('Default','void',{}),
    ...expressionOperators(api),...expressionBlocks(api),...expressionArrays(api),
    ...expressionMembers(api),...expressionCalls(api),...expressionNew(api),...expressionInit(api),
    ...expressionLambdas(api)
  });
  return {api,Expression};
}
