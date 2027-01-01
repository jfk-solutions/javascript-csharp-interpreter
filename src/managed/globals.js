import {blocked} from '../runtime/bindings.js';

const identifier = /^[_\p{L}\p{Nl}][\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}]*$/u;
function safeName(name) {
  return typeof name === 'string' && name.length<=4096 && identifier.test(name) && !blocked.has(name);
}

function data(object,key) {
  const field = Object.getOwnPropertyDescriptor(object,key);
  if (field && !Object.hasOwn(field,'value')) throw new TypeError('Expected managed binding data');
  return field?.value;
}

// Project explicitly selected static methods onto the ordinary host surface.
// Validate the whole mapping before asking the assembly to resolve a signature.
export function managedGlobals(assembly,bindings) {
  if (!assembly || typeof assembly !== 'object' || typeof assembly.bind !== 'function')
    throw new TypeError('Expected a managed assembly');
  if (!Array.isArray(bindings)) throw new TypeError('Expected managed bindings array');
  if (bindings.length>4096) throw new RangeError('Managed binding limit exceeded');
  const globals = Object.create(null), owners = new Map(), pending = [];
  for (let i=0;i<bindings.length;i++) {
    const binding = data(bindings,i);
    if (!binding || typeof binding !== 'object') throw new TypeError('Expected managed binding');
    const type = data(binding,'type'), name = data(binding,'name'), alias = data(binding,'as');
    const member = alias === undefined ? name : alias;
    const parts = typeof type === 'string' && type.length<=8193 && type.split('.');
    if (!parts || !parts.every(safeName) || !safeName(name) || !safeName(member))
      throw new TypeError('Invalid managed type or member name');
    const parameters = data(binding,'parameters'), signature = [];
    if (!Array.isArray(parameters)) throw new TypeError('Expected managed parameters array');
    if (parameters.length>64) throw new RangeError('Managed parameter limit exceeded');
    for (let j=0;j<parameters.length;j++) {
      const parameter = data(parameters,j);
      if (typeof parameter !== 'string' || parameter.length>64 || !parameter.trim()) throw new TypeError('Invalid managed parameter type');
      signature.push(parameter);
    }
    const key = parts.at(-1);
    if (owners.has(key) && owners.get(key) !== type) throw new TypeError('Conflicting managed type: '+key);
    owners.set(key,type);
    const target = globals[key] ??= Object.create(null);
    if (Object.hasOwn(target,member)) throw new TypeError('Duplicate managed binding: '+key+'.'+member);
    target[member] = null;
    pending.push({target,member,type,name,signature});
  }
  for (const {target,member,type,name,signature} of pending) {
    const method = assembly.bind(type,name,signature);
    if (typeof method !== 'function') throw new TypeError('Expected a bound managed method');
    target[member] = method;
  }
  for (const target of Object.values(globals)) Object.freeze(target);
  return Object.freeze(globals);
}
