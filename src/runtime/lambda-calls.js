import {candidate,choose,valueType} from './bindings.js';
import {nullableSyntax} from './generics.js';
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
    const match = method && candidate(method,values,names,matches,undefined,owner);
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

function nullableValue(type,isType) {
  const name = nullableSyntax(type);
  if (name?.endsWith('?') && valueType(name,isType)) return name.slice(0,-1);
}

// Read the declared type only. No script object, field initializer or getter
// is needed, including for an empty projection over a closed generic type.
export function lambdaMember(node,receiverType,owner,isType) {
  const {lookupType,tick,fullName} = isType;
  const underlying = nullableValue(receiverType,isType);
  if (underlying && node.name === 'HasValue') return 'bool';
  if (underlying && node.name === 'Value') return underlying;
  let receiver = owner, isStatic;
  if (node.target) {
    if (node.target.receiver) {
      if (node.target.name === 'base') receiver = lookupType(owner?.base,owner);
      isStatic = false;
    } else {
      isStatic = !receiverType;
      receiver = lookupType(receiverType ?? typeName(node.target,tick),owner);
    }
  }
  if (!receiver) return;
  const seen = new Set([receiver]);
  for (const cls of seen) {
    tick();
    for (const field of cls.fields) {
      tick();
      if (field.name !== node.name || field.explicitInterface ||
          isStatic !== undefined && !!field.static !== isStatic) continue;
      if (node.modifier && field.property && !field.refReturn) return;
      // Resolve siblings in the declaration's scope before following the
      // next member in the caller's scope (including aliases and nested types).
      const target = lookupType(field.type,field.lexical ?? cls);
      const type = target ? fullName(target) + (field.type.endsWith('?') ? '?' : '') : field.type;
      if (node.optional && !type.endsWith('?') && valueType(type,isType)) return type+'?';
      return type;
    }
    for (const base of cls.bases) {
      tick();
      const parent = lookupType(base,cls);
      if (parent && (cls.kind === 'interface' || parent.kind !== 'interface')) seen.add(parent);
      if (seen.size > 64) throw new RangeError('Lambda inheritance limit');
    }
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
      if (callee.name === 'GetValueOrDefault' && args.length <= 1) {
        const underlying = nullableValue(receiverType,isType);
        if (underlying) return underlying;
      }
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
    if (!type && discard) type = 'var';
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
