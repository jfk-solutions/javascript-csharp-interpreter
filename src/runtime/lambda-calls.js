import {candidate,choose} from './bindings.js';

const unknownValue = Symbol('typed expression');
const hints = Symbol.for('csharp.hints');

function declaredResult(methods,owner,values,isType,names,node,isStatic) {
  // Use only type metadata. In particular do not probe any host conversions.
  const {lookupType,tick,resolveMethod} = isType;
  const matches = Object.assign(()=>false,{lookupType,tick});
  const options = [];
  for (const template of methods) {
    tick();
    if (node && (template.name !== node.callee.name || template.explicitInterface ||
        isStatic !== undefined && !!template.static !== isStatic)) continue;
    const method = resolveMethod(template,values,names,node?.types,owner);
    const match = method && candidate(method,values,names,matches);
    // Delegate conversion cannot supply omitted defaults or expand params.
    if (!match || !node && (match.defaults || match.expanded)) continue;
    match.template = template;
    options.push(match);
  }
  if (options.length) return choose(options,options[0].method.name).method.result;
}

export function groupOutput(levels,inputs,isType) {
  const values = inputs.map(()=>unknownValue);
  Object.defineProperty(values,hints,{value:inputs.map(type=>({type}))});
  for (const {owner,methods} of levels) {
    const result = declaredResult(methods,owner,values,isType);
    if (result) return result;
  }
}

// A dotted name may be a static type, including a closed generic type.
// Never evaluate a receiver or inspect an object to find that out.
function typeName(node,tick) {
  const path = [];
  while (node?.kind === 'member' || node?.kind === 'name') {
    tick();
    path.push(node.name + (node.typeArgs?.length ? '<'+node.typeArgs.join(',')+'>' : ''));
    if (node.kind === 'name') return path.reverse().join('.');
    node = node.target;
  }
}

// Return the declared result of a uniquely bound script method. Values are
// placeholders, not actual arguments. Only numeric constants are relevant
// to conversion ranking. No callbacks, constructors or getters are invoked.
export function lambdaCall(node,read,owner,isType) {
  const {lookupType,resolveMethod,tick} = isType;
  const {callee,args} = node;
  if (!owner || !resolveMethod || !['member','name'].includes(callee.kind)) return;
  let receiver = owner, receiverType, isStatic;
  if (callee.kind === 'member') {
    const target = callee.target;
    if (target.receiver) {
      if (target.name === 'base') receiver = lookupType(owner.base,owner);
      isStatic = false;
    } else {
      receiverType = read(target);
      isStatic = !receiverType;
      receiver = lookupType(receiverType ?? typeName(target,tick),owner);
    }
  }
  if (!receiver) return isType.lambdaClr?.(node,read,receiverType);
  const types = [], values = [], names = [];
  for (const arg of args) {
    const type = read(arg), literal = arg.kind === 'literal';
    if (!type && !(literal && arg.value === null)) return;
    if (arg.modifier) return;
    types.push({type,constant:literal});
    values.push(literal && (typeof arg.value === 'number' || arg.value === null) ? arg.value : unknownValue);
    names.push(arg.argName);
  }
  Object.defineProperty(values,hints,{value:types});
  const visited = new Set();
  while (receiver && !visited.has(receiver)) {
    if (visited.size >= 64) throw new RangeError('Lambda inheritance limit');
    visited.add(receiver);
    const result = declaredResult(receiver.methods,receiver,values,isType,names,node,isStatic);
    if (result) return result;
    receiver = lookupType(receiver.base,receiver);
  }
  return isType.lambdaClr?.(node,read,receiverType);
}
