import { bind, select } from './bindings.js';
import { delegateSignature, lambdaOutput } from './generics.js';
import { isReference } from './references.js';
import { simple } from './types.js';

const signatures = new WeakMap();

export function lambdaLocals(fn) {
  return signatures.get(fn)?.locals;
}

// Only interpreter-created callbacks can supply projection metadata.
export function projectionType(fn,...inputs) {
  const info = signatures.get(fn);
  if (!info) return;
  const {node,locals,p,owner} = info;
  return lambdaOutput(node,inputs,p.tick,owner,p.isType,locals);
}

// Supply types per deferred operation without mutating the lambda.
export function typedLambda(fn,...types) {
  const body = signatures.get(fn)?.body;
  return body ? (...args)=>body(args,types) : fn;
}

function signature(node,target,p,owner) {
  const declared = target && target !== 'var' && target !== 'dynamic' &&
    delegateSignature(target,p.lookupType,owner);
  const contract = declared && p.lookupType(target,owner)?.methods.find(m=>m.name==='Invoke');
  const builtinNames = declared && !contract && ({
    Predicate:['obj'],Converter:['input'],Comparison:['x','y'],
    Action:node.params.length===1 ? ['obj'] : undefined
  })[simple(target)];
  const parameters = node.params.map((_,i)=>({
    name:builtinNames?.[i] ?? (node.params.length===1 ? 'arg' : 'arg'+(i+1)),
    type:declared?.args?.[i] ?? node.types?.[i] ?? 'object',
    modifier:declared ? declared.modifiers?.[i] : node.modifiers?.[i],
    init:declared ? null : node.defaults?.[i],
    readonly:node.readonly?.[i],
    ...contract?.parameters?.[i]
  }));
  const result = declared?.result ?? node.result;
  return {name:'Invoke',parameters,lexical:owner,declared:!!declared,result:result?.replace(/^ref (readonly )?/, ''),
    refReturn:contract?.refReturn || result?.startsWith('ref '),
    readonlyReturn:contract?.readonlyReturn || result?.startsWith('ref readonly ')};
}

export function lambda(node,locals,expectedType,context,p) {
  context.lambda = node;
  context.lambdaOwner = locals.owner ?? p.scriptType(locals.receiver);
  // A file's lexical context carries imports, while the merged declaration
  // holds the fields and methods, including closed generic substitutions.
  if (locals.declaring && context.lambdaOwner && !context.lambdaOwner.fields)
    context.lambdaOwner = {...locals.declaring,usings:context.lambdaOwner.usings,sourcePath:context.lambdaOwner.sourcePath};
  const original = signature(node,expectedType,p,locals.owner);
  let lastType, lastContract;
  const body = p.bindEntry((args,types,names,call) => {
    let contract = original;
    const target = call?.delegateType;
    if (target && target!==expectedType && target!=='var' && target!=='dynamic') {
      if (target!==lastType) {
        lastContract = signature(node,target,p,locals.owner);
        lastType = target;
      }
      if (lastContract.declared) contract = lastContract;
    }
    const inner = p.scope(locals);
    inner.referenceResult = undefined;
    inner.result = contract.result;
    if (call?.requestReference) {
      if (!contract.refReturn && contract.result || contract.readonlyReturn && !call.readonly)
        throw new TypeError('Expected a writable ref return');
      inner.referenceResult = call;
    }
    if (!types && !node.omittedParameters && (names || node.variadic || node.defaults?.some(Boolean))) {
      // The delegate owns names and defaults. The lambda owns the names
      // visible inside its body. Argument expressions already ran in source order.
      const selection = select([contract],args,names,p.isType,p.scriptType);
      selection.method = contract.implementation ??= {...contract,
        parameters:contract.parameters.map((param,i)=>({...param,name:node.params[i]}))};
      bind(inner,selection,p.evaluate,p.declare);
    } else {
      node.params.forEach((name,i)=>{
        const value = args[i], param = contract.parameters[i];
        if (['ref','out','in'].includes(param.modifier) && isReference(value))
          inner.bindings.set(name,value);
        else {
          const hint = types?.[i];
          const type = node.types?.[i] ?? (hint?.box ? hint.declared ?? hint.box.declared : hint) ?? param.type;
          const slot = p.declare(inner,name,value,type);
          if (hint?.box && ['object','dynamic'].includes(simple(type)))
            slot.boxedType = hint.box.type;
        }
      });
    }
    const output = types?.[0]?.output;
    if (call) call.type = contract.result;
    if (!output) return p.invokeBody(node.body,inner,call);
    const hint = {};
    const result = p.invokeBody(node.body,inner,hint);
    output.declared = contract.result ?? hint.type;
    output.type = hint.boxedType ?? output.declared;
    return result;
  });
  const fn = p.callback((args,names,call)=>body(args,undefined,names,call),node.params.length);
  signatures.set(fn,{node,locals,p,body,owner:context.lambdaOwner});
  const expr = node.body.kind === 'return' ? node.body.expr : undefined;
  const result = original.result ?? (expr?.kind === 'cast' ? expr.name :
    expr?.kind === 'name' && expr.name === node.params[0] ? 'identity' : expr?.numericType);
  if (result) {
    context.selector = result;
    Object.defineProperty(fn,Symbol.for('csharp.result'),{value:result});
  }
  return fn;
}
