import {withCallContext} from '../runtime/host.js';
import {canonical,scalarType} from '../runtime/generics.js';
import {isReference} from '../runtime/references.js';
import {format,registerFormatter} from './system/strings.js';
import {read} from './sequence.js';

const pairs = new WeakMap();
export const entryBoxes = new WeakMap();
export const pairTypes = pair=>pairs.get(pair)?.types;

export function keyValuePairs({copyValue = v=>v, defaultValue = ()=>null, tick, tag, scriptType, valueEquals = Object.is}) {
  let depth = 0;
  function display(pair) {
    tick();
    if (depth >= 64) throw new RangeError('Pair nesting limit');
    depth++;
    try { return '['+format(pair.Key)+', '+format(pair.Value)+']'; }
    finally { depth--; }
  }
  function make(types,key,value,hints) {
    if (types.length !== 2) throw new TypeError('Expected key and value types');
    const [k,v] = types.map(canonical);
    // Both construction and reads copy value types. Preserve reference
    // identity for class instances, including boxed values in object slots.
    const storedKey = copyValue(key,k), storedValue = copyValue(value,v);
    const pair = Object.freeze({
      get Key() { return copyValue(storedKey,k); },
      get Value() { return copyValue(storedValue,v); }
    });
    const name = 'KeyValuePair<'+k+','+v+'>';
    pairs.set(pair,{name,types:[k,v]});
    if (hints && (k === 'object' || v === 'object')) entryBoxes.set(pair,{
      Key:k === 'object' ? hints[0]?.boxedType ?? hints[0]?.type : undefined,
      Value:v === 'object' ? hints[1]?.boxedType ?? hints[1]?.type : undefined
    });
    registerFormatter(pair,display);
    tag?.(pair,name,'System.Collections.Generic.'+name,'KeyValuePair');
    return pair;
  }
  function empty(types) {
    return make(types,defaultValue(types[0]),defaultValue(types[1]));
  }
  function constructPair(types,hints,args) {
    if (!args.length) return empty(types);
    if (args.length !== 2) throw new TypeError('Expected a key and a value');
    return make(types,args[0],args[1],hints);
  }
  const construct = withCallContext(
    (types,...args)=>constructPair(types,undefined,args),
    ({types},hints,...args)=>constructPair(types,hints,args));
  function inferred(value,hint) {
    if (hint && hint !== 'var' && hint !== 'dynamic') return hint;
    const cls = scriptType?.(value);
    return cls?.closedName ?? cls?.name ?? pairs.get(value)?.name ?? scalarType(value) ?? 'object';
  }
  function create(hints,args,types) {
    if (args.length !== 2) throw new TypeError('Expected a key and a value');
    types ??= args.map((v,i)=>inferred(v,hints[i]?.type));
    return make(types,args[0],args[1],hints);
  }
  const factory = Object.freeze({Create:withCallContext((...args)=>create([],args),(_,hints,...args)=>create(hints,args))});
  function member(value,key,context) {
    if (value === factory && key === 'Create' && context.types?.length)
      return read(withCallContext((...args)=>create([],args,context.types),
        (_,hints,...args)=>create(hints,args,context.types)));
    const data = pairs.get(value);
    if (!data) return;
    if (key === 'Key' || key === 'Value')
      return {type:data.types[key === 'Key' ? 0 : 1],property:true,get:()=>value[key]};
    if (key === 'Deconstruct') return read((k,v)=>{
      if (![k,v].every(ref=>isReference(ref) && ref.modifier === 'out'))
        throw new TypeError('Expected two out arguments');
      k.set(value.Key);
      v.set(value.Value);
    });
    if (key === 'Equals') return read(other=>pairs.get(other)?.name === data.name &&
      valueEquals(value.Key,other.Key) && valueEquals(value.Value,other.Value));
    if (key === 'ToString') return read(()=>format(value));
  }
  function deconstruct(value) {
    const types = pairTypes(value);
    if (types) return {types,values:[value.Key,value.Value]};
  }
  return {construct,empty,factory,member,deconstruct};
}
