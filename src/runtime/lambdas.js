import { bind, select } from './bindings.js';
import { delegateSignature, lambdaOutput } from './generics.js';
import { isReference } from './references.js';
import { simple, typeArguments } from './types.js';
import { inferenceOwner } from './static-hints.js';

const signatures = new WeakMap();
const argumentHints = Symbol.for('csharp.hints');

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

// At an invocation the declared delegate, not its implementation, supplies
// the argument names, defaults and types. This also covers method groups.
export function delegateLevels(type,locals,p,includeBuiltins=true) {
  if (!type || type === 'var' || type === 'dynamic') return;
  const owner = locals.owner ?? p.scriptType(locals.receiver);
  const cls = p.lookupType(type,owner);
  if (cls?.kind === 'delegate') {
    const invoke = cls.methods.find(m=>m.name === 'Invoke');
    return [{owner:cls,methods:[invoke]}];
  }
  if (!includeBuiltins || cls) return;
  const declared = delegateSignature(type,p.lookupType,owner);
  if (!declared) return;
  const invoke = signature({params:declared.args},type,p,owner,declared);
  return [{owner,methods:[invoke]}];
}

// The invocation contract owns names, optional defaults and params packing.
// Materialize these once before dispatch, including for multicast delegates.
// A script lambda binds this contract in its own frame below.
export function delegateArguments(fn,args,names,context,p) {
  if (signatures.has(fn)) return {args,names};
  const named = !!names?.some(Boolean);
  // Built-in Func/Action signatures never add defaults or pack params.
  const level = delegateLevels(context.delegateType,{owner:context.delegateOwner},p,named)?.[0];
  if (!level) return {args,names};
  const {methods,owner} = level;
  const params = methods[0].parameters;
  if (!named && args.length === params.length && params.at(-1)?.modifier !== 'params')
    return {args,names};
  const selection = select(methods,args,names,p.isType,p.scriptType,owner);
  const frame = p.scope(null);
  frame.owner = methods[0].lexical ?? owner;
  bind(frame,selection,p.evaluate,p.declare);
  const hints = [], values = params.map(({name,type,modifier},i)=>{
    const ref = frame.bindings.get(name);
    hints.push({type,modifier,boxedType:ref.boxedType,typeOwner:frame.owner});
    return isReference(selection.values[i]) ? selection.values[i] : ref.get();
  });
  Object.defineProperty(values,Symbol.for('csharp.hints'),{value:hints});
  return {args:values,names:undefined};
}

function signature(node,target,p,owner,declared) {
  declared ??= target && target !== 'var' && target !== 'dynamic' &&
    delegateSignature(target,p.lookupType,owner);
  const cls = declared && p.lookupType(target,owner);
  const contract = cls?.methods?.find(m=>m.name==='Invoke');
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
  return {name:'Invoke',parameters,lexical:contract?.lexical ?? (contract ? cls : owner),
    declared:!!declared,result:result?.replace(/^ref (readonly )?/, ''),
    refReturn:contract?.refReturn || result?.startsWith('ref '),
    readonlyReturn:contract?.readonlyReturn || result?.startsWith('ref readonly ')};
}

function expressionDelegate(type,owner,p) {
  if (!p.expressionTree || !type || type === 'var' || type === 'dynamic') return;
  const expanded = p.expand(type,owner).replace(/\?$/,'');
  if (!/^(?:System\.Linq\.Expressions\.)?Expression<.+>$/.test(expanded) ||
      p.lookupType(type,owner)) return;
  const args = typeArguments(expanded);
  if (args.length === 1) return p.expand(args[0],owner);
}

export function lambda(node,locals,expectedType,context,p) {
  const delegateType = expressionDelegate(expectedType,locals.owner,p);
  if (!delegateType) return buildDelegate(node,locals,expectedType,context,p);

  // Compile() reuses the ordinary script delegate and its captured cells.
  // Keep the delegate's lambda metadata off the expression tree itself.
  const metadata = {};
  const delegate = buildDelegate(node,locals,delegateType,metadata,p);
  context.type = expectedType;
  return p.expressionTree({node,locals,delegateType,delegate,p,owner:metadata.lambdaOwner,type:expectedType});
}

function exactNumber(value,type) {
  return typeof value==='number' && (type==='double' || type==='int' && Object.is(value,value|0));
}

function directNumbers(args,names,call,expectedType,parameters) {
  if (!call || call.requestReference || call.delegateType!==expectedType ||
      names?.some(Boolean)) return false;
  const hints = args[argumentHints];
  if (!hints) return false;
  for (let i=0;i<args.length;i++)
    if (hints[i]?.type!==parameters[i].type || hints[i].modifier) return false;
  return true;
}

// Re-resolve the nearest binding on each call. A different enumeration can
// close over the same syntax with different cells, types or shadowing.
function bindCaptures(fields,locals,cells) {
  for (let i=0;i<fields.length;i++) {
    const {name,depth,type} = fields[i];
    let frame=locals;
    for (let j=1;j<depth;j++) {
      if (!frame || frame.bindings.has(name)) return false;
      frame=frame.parent;
    }
    const cell=frame?.bindings.get(name);
    if (!cell?.direct || cell.type!==type || (!cell.set && !cell.constant) || !exactNumber(cell.get(),type)) return false;
    cells[i]=cell;
  }
  return true;
}

function buildDelegate(node,locals,expectedType,context,p) {
  context.lambda = node;
  context.lambdaOwner = inferenceOwner(locals,p);
  const original = signature(node,expectedType,p,locals.owner);
  // A declared delegate can use the same numeric plan as an inferred
  // projection only when neither its parameter nor its return needs conversion.
  const arity = node.params.length;
  const exactDelegate = original.declared && original.parameters.length===arity &&
    original.parameters.every(param=>(param.type==='int' || param.type==='double') && !param.modifier && !param.init) &&
    !original.refReturn && (original.result==='int' || original.result==='double' || original.result==='bool');
  const planFor = (exactDelegate || !original.declared && !original.result) && !locals.checked && !node.async &&
    (arity===1 || arity===2) && !node.modifiers?.some(Boolean) && !node.defaults?.some(Boolean) &&
    !node.types?.some((type,i)=>type && (type!=='int' && type!=='double' ||
      exactDelegate && type!==original.parameters[i].type)) && node.body.kind==='return' &&
    node.body.expr && !node.body.async && !node.body.cooperative && !node.body.iterator && p.lambdaPlan;
  const first = exactDelegate ? original.parameters[0]?.type : node.types?.[0];
  const second = exactDelegate ? original.parameters[1]?.type : node.types?.[1];
  let lastType, lastOwner, lastContract, plan, planFirst, planSecond, cells;
  const body = p.bindEntry((args,types,names,call) => {
    if (planFor && args.length===arity &&
        (types || exactDelegate && directNumbers(args,names,call,expectedType,original.parameters))) {
      const a = types ? types[0]?.declared ?? types[0] : first;
      const b = arity===1 ? 'int' : types ? types[1]?.declared ?? types[1] : second;
      if ((!first || first===a) && exactNumber(args[0],a) &&
          (arity===1 || (!second || second===b) && exactNumber(args[1],b))) {
        // The same closure can be rebound by different deferred operators.
        // Integral-valued doubles still require floating-point arithmetic.
        if (!plan || planFirst!==a || planSecond!==b) {
          plan = planFor(node,locals,a,b);
          planFirst = a;
          planSecond = b;
        }
        if (plan && (!exactDelegate || original.result===plan.result) &&
            (!plan.run.fields || bindCaptures(plan.run.fields,locals,cells ??= []))) {
          const value = p.run(()=>plan.run(args,cells));
          if (call) call.type = plan.result;
          const output = types?.[0]?.output;
          if (output) output.declared = output.type = plan.result;
          return value;
        }
      }
    }
    let contract = original;
    const target = call?.delegateType;
    if (target && target!==expectedType && target!=='var' && target!=='dynamic') {
      const owner = call.delegateOwner ?? locals.owner;
      if (target!==lastType || owner!==lastOwner) {
        lastContract = signature(node,target,p,owner);
        lastType = target;
        lastOwner = owner;
      }
      if (lastContract.declared) contract = lastContract;
    }
    const inner = p.scope(locals);
    inner.initScope = undefined;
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
  p.extraLevels.set(fn,[{owner:context.lambdaOwner,methods:[original]}]);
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
