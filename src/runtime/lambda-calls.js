import {candidate,choose} from './bindings.js';
import {referenceArgument} from './references.js';

const unknownValue = Symbol('typed expression');
const hints = Symbol.for('csharp.hints');

// Only the type and passing mode participate in overload selection. These
// references are never connected to the captured variable or a host object.
function inaccessible() {
  throw new Error('Cannot access a reference during type inference');
}

function selectDeclaration(methods,owner,values,isType,names,node,isStatic) {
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
  if (options.length) return choose(options,options[0].method.name);
}

export function groupOutput(levels,inputs,isType) {
  const values = inputs.map(()=>unknownValue);
  Object.defineProperty(values,hints,{value:inputs.map(type=>({type}))});
  for (const {owner,methods} of levels) {
    const selected = selectDeclaration(methods,owner,values,isType);
    if (selected) return selected.method.result;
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

// A ref argument can name a field of the enclosing class or of a typed
// lambda parameter. Resolve its declaration without obtaining the location.
function referenceType(arg,read,owner,{lookupType,tick}) {
  if (arg.kind !== 'name' && arg.kind !== 'member') return;
  let receiver = owner;
  if (arg.target) {
    if (arg.target.receiver) {
      if (arg.target.name === 'base') receiver = lookupType(owner.base,owner);
    } else {
      receiver = lookupType(read(arg.target) ?? typeName(arg.target,tick),owner);
    }
  }
  for (let depth=0;receiver;depth++) {
    if (depth >= 64) throw new RangeError('Lambda inheritance limit');
    for (const field of receiver.fields) {
      tick();
      if (field.name === arg.name && (!field.property || field.refReturn)) return field.type;
    }
    receiver = lookupType(receiver.base,receiver);
  }
}

// Return the declared result of a uniquely bound script method. Values are
// placeholders, not actual arguments. Only numeric constants are relevant
// to conversion ranking. No callbacks, constructors or getters are invoked.
export function lambdaCall(node,read,owner,isType,scope) {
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
    const literal = arg.kind === 'literal';
    const discard = arg.modifier === 'out' && arg.name === '_';
    let type = arg.kind === 'out' ? arg.type : read(arg);
    if (!type && arg.modifier) type = discard ? 'var' : referenceType(arg,read,owner,isType);
    if (!type && !(literal && arg.value === null)) return;
    types.push({type,constant:literal,modifier:arg.modifier});
    if (arg.modifier) {
      if (!['ref','out','in'].includes(arg.modifier) || !type) return;
      values.push(referenceArgument(type,arg.modifier,inaccessible,inaccessible));
    } else {
      values.push(literal && (typeof arg.value === 'number' || arg.value === null) ? arg.value : unknownValue);
    }
    names.push(arg.argName);
  }
  Object.defineProperty(values,hints,{value:types});
  const visited = new Set();
  while (receiver && !visited.has(receiver)) {
    if (visited.size >= 64) throw new RangeError('Lambda inheritance limit');
    visited.add(receiver);
    const selected = selectDeclaration(receiver.methods,receiver,values,isType,names,node,isStatic);
    if (selected) {
      // Only a winning signature may contribute the type of an out variable.
      // The argument order may differ from the parameter order in named calls.
      for (let i=0;i<args.length;i++) {
        const arg = args[i];
        if (arg.kind === 'out' && arg.name !== '_') {
          const parameter = selected.method.parameters[selected.conversions[i].index];
          scope?.set(arg.name,parameter.type);
        }
      }
      return selected.method.result;
    }
    receiver = lookupType(receiver.base,receiver);
  }
  return isType.lambdaClr?.(node,read,receiverType);
}
