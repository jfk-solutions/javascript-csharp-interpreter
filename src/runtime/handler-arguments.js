import {candidate,choose} from './bindings.js';
import {isHandler} from './interpolation-handlers.js';
import {simple} from './types.js';

const hints = Symbol.for('csharp.hints');
const argumentAttribute = /^(?:global::)?(?:System\.Runtime\.CompilerServices\.)?InterpolatedStringHandlerArgument(?:Attribute)?$/;
const parameterName = param=>param.definitionName ?? param.name;

// Keep source evaluation order even when named arguments reorder parameters.
function parametersFor(nodes,method,tick) {
  const params = method.parameters, last = params.length-1;
  const variadic = params[last]?.modifier === 'params';
  if (!variadic && nodes.length > params.length) return;
  const supplied = new Set(), ordered = [];
  let indices;
  for (let i=0;i<nodes.length;i++) {
    tick();
    const name = nodes[i].argName;
    if (name && !indices) indices = new Map(params.map((param,index)=>[parameterName(param),index]));
    const index = name ? indices.get(name) ?? -1 : variadic ? Math.min(i,last) : i;
    if (index < 0 || supplied.has(index) && (!variadic || index !== last || name)) return;
    supplied.add(index);
    ordered.push(params[index]);
  }
  if (params.some((p,i)=>!supplied.has(i) && !p.init && p.modifier !== 'params')) return;
  return ordered;
}

function constructorArguments(p,receiver,owner,params,index,values) {
  const extra = [], types = [];
  Object.defineProperty(extra,hints,{value:types});
  const attr = params[index].attributes?.find(a=>argumentAttribute.test(a.aliasTarget ?? a.name));
  if (!attr) return extra;
  const args = attr.args.length === 1 && attr.args[0].kind === 'new' ? attr.args[0].init : attr.args;
  for (const arg of args ?? []) {
    p.tick();
    if (arg.kind !== 'literal' || typeof arg.value !== 'string')
      throw new TypeError('Expected an interpolated string handler argument name');
    if (arg.value === '') {
      if (!receiver) throw new TypeError('Interpolated string handler requires an instance receiver');
      extra.push(receiver);
      types.push({type:p.isType.fullName(owner),typeOwner:owner});
    } else {
      const source = params.findIndex(param=>parameterName(param) === arg.value);
      if (source < 0 || source >= index)
        throw new TypeError('Handler argument must precede the interpolated string: '+arg.value);
      extra.push(values[source]);
      types.push({...values[hints]?.[source],type:params[source].type,typeOwner:owner});
    }
  }
  return extra;
}

// Probe the already evaluated arguments and any later literals. Never read a
// receiver again, evaluate a hole or execute a candidate handler to rank it.
function probe(p,nodes,values,index,method,owner,params,locals) {
  const args = [], types = [], parameters = [];
  for (let i=0;i<nodes.length;i++) {
    if (i===index) continue;
    const node = nodes[i];
    if (i<index) {
      args.push(values[i]);
      types.push(values[hints]?.[i]);
    } else if (node.kind==='literal') {
      args.push(node.value);
      types.push({type:node.numericType,constant:true});
    } else if (node.kind==='name' && !node.modifier) {
      let scope = locals;
      while (scope && !scope.bindings.has(node.name)) scope = scope.parent;
      const type = scope?.bindings.get(node.name).type;
      if (!type || type === 'var' || type === 'dynamic') continue;
      args.push(Symbol());
      types.push({type,typeOwner:locals.owner});
    } else continue;
    parameters.push(params[i]);
  }
  Object.defineProperty(args,hints,{value:types});
  const match = candidate({...method,parameters},args,undefined,p.isType,p.scriptType,owner);
  if (match) match.defaults = params.length < method.parameters.length;
  return match;
}

export function handlerArguments(p) {
  return function plan(fn,nodes,locals,types) {
    if (!nodes.some(node=>node.kind==='interpolate' && !node.utf8)) return;
    let levels;
    if (typeof fn === 'string') {
      const owner = p.lookupType(fn,locals.owner);
      if (!owner) return;
      levels = [{owner,methods:owner.methods.filter(m=>!m.static && m.name===owner.name)}];
    } else levels = p.isType.methodGroups.get(fn);
    if (!levels) return;
    return (index,values)=>{
      const node = nodes[index];
      if (node.kind!=='interpolate' || node.utf8) return;
      const constant = node.parts.every(part=>typeof part==='string' ||
        part.expr?.kind==='literal' && typeof part.expr.value==='string' && !part.expr.numericType &&
        !part.alignment && !part.format);
      for (const {owner,methods} of levels) {
        const options = [];
        let ordinary = false;
        for (const template of methods) {
          p.tick();
          const method = template.generic?.length || types?.length
            ? p.resolveMethod(template,values,nodes.map(n=>n.argName),types,owner) : template;
          if (!method) continue;
          const params = parametersFor(nodes,method,p.tick);
          if (!params) continue;
          const type = params[index].type;
          const handler = p.lookupType(type,method.lexical ?? owner);
          const custom = isHandler(handler);
          if (!custom && !['string','object','dynamic'].includes(simple(type))) continue;
          const match = probe(p,nodes,values,index,method,owner,params,locals);
          if (!match) continue;
          if (!custom) {
            if (constant && simple(type)==='string') return;
            ordinary = true;
          } else options.push({...match,template,params,handler});
        }
        if (options.length) {
          const best = choose(options,methods[0].name);
          const extra = constructorArguments(p,levels.receiver,owner,best.params,index,values);
          return {type:p.isType.fullName(best.handler),extra};
        }
        if (ordinary) return;
      }
    };
  };
}
