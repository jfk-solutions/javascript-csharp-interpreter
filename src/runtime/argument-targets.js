import {candidate,choose,valueType} from './bindings.js';
import {collectionElementTypes} from './generics.js';
import {simple,typeArguments} from './types.js';
import {referenceArgument} from './references.js';
import {numericArmFits,numericConditional} from './conditional-numeric.js';

const hints = Symbol.for('csharp.hints');
const placeholder = Symbol('argument type');

// Bound library methods consume positional arguments. Reorder only after the
// caller has evaluated every expression in source order, including its type
// metadata. Unregistered host methods have no inferred parameter contract.
export function positionalArguments(levels,args,names) {
  const methods = levels?.length===1 && levels[0].methods;
  if (methods?.length!==1 || methods[0].parameters.length!==args.length) return args;
  const params = methods[0].parameters;
  const values = [], metadata = [];
  for (let i=0;i<args.length;i++) {
    const index = names[i] ? params.findIndex(param=>param.name===names[i]) : i;
    if (index<0 || Object.hasOwn(values,index)) throw new TypeError('Invalid named argument: '+names[i]);
    values[index] = args[i];
    metadata[index] = args[hints]?.[i] ?? {};
  }
  return Object.defineProperty(values,hints,{value:metadata});
}
function unavailable() {
  throw new Error('Cannot read an argument during target type inference');
}

function needsTarget(node,trees = false) {
  switch (node.kind) {
    case 'lambda': return trees;
    case 'new': return !node.name && !node.anonymous;
    case 'default': return !node.name;
    case 'array': return !node.queryRow;
    case 'stackalloc': return true;
    case 'conditional': return needsTarget(node.yes,trees) || needsTarget(node.no,trees);
    case 'switch': return node.arms.some(arm=>needsTarget(arm.expr,trees));
    case 'tuple': return node.items.some(item=>needsTarget(item,trees));
    default: return false;
  }
}

// A later property or method contributes its return type without reading a
// getter or executing its body. A placeholder never leaves the metadata probe.
function sibling(p,node,locals) {
  const hint = {typeOwner:locals.owner,modifier:node.modifier};
  if (node.kind==='array') {
    hint.collection = node.items;
    hint.collectionElementTypes = collectionElementTypes(p,node.items,locals);
  }
  if (node.kind==='lambda') {
    hint.lambda = node;
    hint.lambdaOwner = locals.owner;
  } else if (node.kind==='out') hint.type = node.type;
  else if (!needsTarget(node)) {
    const known = p.staticHint?.(node,locals);
    if (known) {
      hint.type = known.type;
      if (known.constant && Object.hasOwn(known,'value')) {
        hint.constant = true;
        return {hint,value:known.value};
      }
    }
  }
  return {hint,value:placeholder};
}

function targetType(p,param,count,arity,owner) {
  let type = param.type;
  if (param.modifier==='params' && count>arity) {
    type = type.replace(/\?$/,'');
    type = type.endsWith('[]') ? type.slice(0,-2) :
      p.collectionBuilder?.(type,owner)?.element ?? typeArguments(type)[0];
  }
  if (!type) return;
  const cls = p.lookupType(type,owner);
  return cls ? p.isType.fullName(cls)+(type.endsWith('?') ? '?' : '') : type;
}

// A literal can rule out a collection overload without converting anything.
// Unknown expressions and spreads remain deferred to normal evaluation.
function acceptsItems(p,items,type,scope,caller) {
  const cls = p.lookupType(type,scope);
  if (!cls && (valueType(type,p.isType) || ['string','object','dynamic'].includes(simple(type)))) return false;
  const element = type.endsWith('[]') ? type.slice(0,-2) : cls ? p.collectionBuilder?.(type,scope)?.element
    : typeArguments(type)[0];
  if (!element) return true;
  const method = {parameters:[{type:element}]};
  for (const item of items) {
    p.tick();
    if (item.kind!=='literal') continue;
    const known = p.staticHint?.(item,{owner:caller});
    if (!known?.constant || !Object.hasOwn(known,'value')) continue;
    const values = [known.value];
    Object.defineProperty(values,hints,{value:[known]});
    if (!candidate(method,values,undefined,p.isType,p.scriptType,scope)) return false;
  }
  return true;
}

// Fill holes with the corresponding formal type and let the ordinary binder
// compare all known siblings, optional parameters, params and priorities.
function probe(p,method,owner,args,names,index) {
  const values = args.slice(), metadata = args[hints].slice();
  Object.defineProperty(values,hints,{value:metadata});
  const params = method.parameters, last = params.length-1;
  const rest = params[last]?.modifier==='params';
  if (!rest && values.length>params.length) return;
  const scope = method.lexical ?? owner;
  let named, target;
  for (let i=Math.max(0,index);i<values.length;i++) {
    p.tick();
    const name = names[i];
    if (name && !named) named = new Map(params.map(param=>[param.definitionName ?? param.name,param]));
    const param = name ? named.get(name) : params[rest ? Math.min(i,last) : i];
    if (!param) return;
    let hint = metadata[i];
    if (i===index || values[i]===placeholder && (!hint.type || hint.type==='var') && !hint.lambda) {
      const type = targetType(p,param,values.length,params.length,scope);
      if (!type) return;
      if (hint.collection && !acceptsItems(p,hint.collection,type,scope,hint.typeOwner)) return;
      // The lambda is built in the caller's frame, where aliases imported
      // by the declaration's file need not exist.
      if (i===index) target = hint.lambda ? p.expand(type,scope) : type;
      metadata[i] = hint = {...hint,type,typeOwner:scope};
      if (param.modifier==='params' && values.length===params.length) values[i] = null;
    }
    if (['ref','out','in'].includes(hint.modifier)) {
      values[i] = referenceArgument(hint.type,hint.modifier,unavailable,unavailable);
    }
  }
  const match = candidate(method,values,names,p.isType,p.scriptType,owner);
  if (match) return {...match,target};
}

function resolve(p,template,owner,args,names,types,index) {
  p.tick();
  const method = template.resolveReduced ? template.resolveReduced(args,names)
    : !template.closedTypes && (template.generic?.length || types?.length)
    ? p.resolveMethod(template,args,names,types,owner) : template;
  if (!method) return;
  const match = probe(p,method,owner,args,names,index);
  if (match) match.template = template;
  return match;
}

// Conditional calls may disappear entirely, including the receiver. Probe
// the whole argument list from declarations before evaluating anything.
export function staticCandidate(p,template,owner,node,locals) {
  const args = [], metadata = [], names = [];
  Object.defineProperty(args,hints,{value:metadata});
  for (const arg of node.args) {
    p.tick();
    const info = sibling(p,arg,locals);
    args.push(info.value);
    metadata.push(info.hint);
    names.push(arg.argName);
  }
  return resolve(p,template,owner,args,names,node.types,-1);
}

export function argumentTargets(p) {
  function plan(fn,nodes,locals,types,delegateType,levels) {
    const trees = !!p.expressionTree;
    if (!nodes.some(node=>node.kind==='conditional' || needsTarget(node,trees))) return;
    if (typeof fn==='string') {
      const owner = p.lookupType(fn,locals.owner);
      if (!owner) return;
      levels = [{owner,methods:owner.methods.filter(m=>!m.static && m.name===owner.name)}];
    } else levels ??= p.argumentLevels?.(fn,delegateType,locals) ?? p.isType.methodGroups.get(fn);
    if (!levels) return;
    const names = nodes.map(node=>node.argName);
    const later = [];
    return (index,values)=>{
      const node = nodes[index];
      let arms;
      if (node.kind==='conditional') {
        const left = p.staticHint(node.yes,locals), right = p.staticHint(node.no,locals);
        // A default literal or implicit new() can be typed before choosing
        // the method. Otherwise each overload would supply its own exact fit.
        const implicit = n=>!n.name && (n.kind==='default' || n.kind==='new' && !n.anonymous);
        if (implicit(node.yes) && right?.type) return right.type;
        if (implicit(node.no) && left?.type) return left.type;
        if (numericConditional(left,right)===null) arms = [left,right];
      }
      if (!arms && !needsTarget(node,trees)) return;
      const args = values.slice(0,index), metadata = index ? values[hints].slice(0,index) : [];
      Object.defineProperty(args,hints,{value:metadata});
      // The async evaluator holds reference locations separately until the
      // last await. Keep their passing mode without obtaining a real cell.
      for (let i=0;i<index;i++) {
        p.tick();
        const hint = metadata[i];
        if (args[i]===undefined && ['ref','out','in'].includes(hint?.modifier))
          args[i] = referenceArgument(hint.type,hint.modifier,unavailable,unavailable);
      }
      for (let i=index;i<nodes.length;i++) {
        p.tick();
        const info = later[i] ??= sibling(p,nodes[i],locals);
        args.push(info.value);
        metadata.push(info.hint);
      }
      for (const {owner,methods} of levels) {
        const options = [];
        for (const template of methods) {
          const match = resolve(p,template,owner,args,names,types,index);
          if (!match) continue;
          if (arms) {
            if (!arms.every(arm=>numericArmFits(arm,match.target))) continue;
            // The planner fills holes with the formal type. Boxing is less
            // specific than a shared nullable numeric conversion.
            if (['object','dynamic'].includes(simple(match.target))) match.conversions[index].rank = 3;
          }
          options.push(match);
        }
        if (!options.length) continue;
        const first = options[0];
        if (options.every(o=>o.target===first.target)) return first.target;
        return choose(options,first.method.name).target;
      }
    };
  }
  // An indexer has no callable method group before the key is evaluated.
  // Consult its declared contract for parameter names and target types;
  // dispatch still selects the concrete accessor after evaluating the keys.
  plan.indexer = (target,context,nodes,locals)=>{
    const actual = p.scriptType(target);
    if (!actual || !nodes.some(node=>needsTarget(node,!!p.expressionTree))) return;
    const declared = context.receiverType && p.lookupType(context.receiverType,context.owner);
    const owners = new Set([declared || actual]), levels = [];
    for (const owner of owners) {
      p.tick();
      const methods = owner.fields.filter(field=>field.name==='this' && field.parameters &&
        !field.static && !field.explicitInterface);
      if (methods.length) levels.push({owner,methods});
      const bases = owner.kind==='interface' ? owner.bases : owner.base ? [owner.base] : [];
      for (const name of bases) {
        const base = p.lookupType(name,owner.baseLexical ?? owner);
        if (base && (owner.kind==='interface' || base.kind!=='interface')) owners.add(base);
        if (owners.size>256) throw new RangeError('Indexer inheritance limit');
      }
    }
    if (levels.length) return plan(undefined,nodes,locals,undefined,undefined,levels);
  };
  return plan;
}
