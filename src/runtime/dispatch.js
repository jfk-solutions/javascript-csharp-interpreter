import {bind,candidate,cell,choose} from './bindings.js';
import {canonical,scalarType} from './generics.js';
import {scriptAssignable} from './assignability.js';

const hintsTag = Symbol.for('csharp.hints');
const scalarKinds = new Map([
  ['string','string'],['char','string'],['bool','boolean'],
  ...['int','uint','long','ulong','short','ushort','sbyte','byte','float','double'].map(t=>[t,'number'])
]);

// A sole applicable signature needs no ranking or argument permutation.
// Recheck every argument on every call, including calls through delegates.
function positionalScalars(method,args,names) {
  if (method.parameters.length!==args.length || method.generic?.length) return;
  const hints = args[hintsTag], sourceTypes = [];
  for (let i=0;i<args.length;i++) {
    const param = method.parameters[i], hint = hints?.[i];
    if (names?.[i] || param.modifier || param.readonly || hint?.modifier) return;
    if (!hints) {
      // Public invoke has no C# type hints. Accept only the same exact Int32
      // identity as candidate(), with no coercion of host values.
      if (param.type!=='int' || typeof args[i]!=='number' || scalarType(args[i])!=='int') return;
    } else if (hint?.type!==param.type || scalarKinds.get(param.type)!==typeof args[i]) return;
    sourceTypes.push(param.type);
  }
  return {method,values:args,sourceTypes,defaults:false};
}

// A unique exact Int32 signature outranks ordinary scalar conversions.
// Cache the signature only, never the arguments, receiver or a bound frame.
function intSignature(levels) {
  if (levels.length!==1 || levels[0].owner.kind==='interface') return null;
  const {methods,owner} = levels[0];
  let exact;
  for (const method of methods) {
    if (!method.body || method.generic?.length || method.constraints?.length || method.attributes?.length ||
        method.modifiers?.some(m=>m==='virtual' || m==='override' || m==='abstract')) return null;
    let ints = method.parameters.length>0;
    for (const param of method.parameters) {
      if (param.modifier || param.readonly || !scalarKinds.has(param.type)) return null;
      if (param.type!=='int') ints = false;
    }
    if (ints) {
      if (exact) return null;
      exact = method;
    }
  }
  return exact ? {method:exact,owner,sourceTypes:exact.parameters.map(p=>p.type)} : null;
}

function exactInts(plan,args,names) {
  if (args.length!==plan.sourceTypes.length) return false;
  const hints = args[hintsTag];
  for (let i=0;i<args.length;i++) {
    const hint = hints?.[i];
    if (names?.[i] || hints && (hint?.type!=='int' || hint.modifier) ||
        typeof args[i]!=='number' || scalarType(args[i])!=='int') return false;
  }
  return true;
}

function signature(member) {
  const type = name=>canonical(name).replace(/[\p{L}_][\p{L}\p{N}_]*/gu,part=>{
    const index = member.generic?.indexOf(part) ?? -1;
    return index<0 ? part : '!'+index;
  });
  return JSON.stringify([member.generic?.length ?? 0,
    member.parameters?.map(p=>[p.modifier ?? '',type(p.type)])]);
}

// Bind names and defaults against the static signature before dispatching.
export function dispatchTable(p,lookupType) {
  const interfaces = new WeakMap();
  const intSignatures = new WeakMap();
  const slots = new WeakMap(), signatures = new WeakMap(), fields = new WeakMap();
  function signatureOf(member) {
    let key = signatures.get(member);
    if (key === undefined) signatures.set(member,key = signature(member));
    return key;
  }
  function interfaceChain(first) {
    if (interfaces.has(first)) return interfaces.get(first);
    const seen = new Set([first]);
    for (const owner of seen) {
      for (const name of owner.bases) {
        const type = lookupType(name,owner);
        if (type?.kind==='interface') seen.add(type);
        if (seen.size>256) throw new RangeError('Interface traversal limit');
      }
    }
    const result = [...seen];
    interfaces.set(first,result);
    return result;
  }
  function visible(info,context) {
    if (info.static || info.nonVirtual || !context) return info.chain;
    const type = context.declaring ?? (context.receiverType && lookupType(context.receiverType,context.owner));
    if (!type || type===info.chain[0]) return info.chain;
    if (type.kind==='interface' && scriptAssignable(info.chain[0],type,lookupType))
      return interfaceChain(type);
    const index = info.chain.indexOf(type);
    return index<1 ? info.chain : info.chain.slice(index);
  }
  function implementation(info,owner,member,kind) {
    if (info.static || info.nonVirtual) return {owner,member};
    if (owner.kind!=='interface' && !member.modifiers?.some(m=>m==='virtual' || m==='override' || m==='abstract'))
      return {owner,member};
    // Only the declaration slot is invariant. Overloads, default arguments
    // and generic inference still depend on the individual call.
    const type = info.chain[0];
    let table = slots.get(type);
    if (!table) slots.set(type,table = new WeakMap());
    const cached = table.get(member);
    if (cached?.owner === owner) return cached.target;
    const target = resolveSlot(info,owner,member,kind);
    table.set(member,{owner,target});
    return target;
  }
  function resolveSlot(info,owner,member,kind) {
    const key = signatureOf(member);
    const matches = m=>m.name===member.name && !m.static && signatureOf(m)===key;
    const chain = info.chain;
    if (owner.kind==='interface') {
      // Start mapping at the class that actually lists this interface.
      // Merely hiding a base implementation does not reimplement a contract.
      const start = chain.findIndex(cls=>cls.bases.some(name=>{
        const base = lookupType(name,cls);
        return base?.kind==='interface' && scriptAssignable(base,owner,lookupType);
      }));
      for (const cls of chain.slice(Math.max(start,0))) {
        if (cls.kind==='interface') continue;
        const explicit = cls[kind].find(m=>matches(m) && m.explicitInterface &&
          lookupType(m.explicitInterface,cls)===owner);
        if (explicit) return {owner:cls,member:explicit};
        const implicit = cls[kind].find(m=>matches(m) && !m.explicitInterface && m.modifiers?.includes('public'));
        if (implicit) return implementation(info,cls,implicit,kind);
      }
      return {owner,member};
    }
    // A new virtual declaration starts a separate slot.
    for (let i=chain.indexOf(owner)-1;i>=0;i--) {
      const next = chain[i][kind].find(m=>matches(m) && !m.explicitInterface);
      if (!next) continue;
      if (!next.modifiers.includes('override')) break;
      // Explicit interface implementations are resolved separately above.
      // A class override cannot narrow a public slot to a nonpublic method.
      if (member.modifiers.includes('public') && !next.modifiers.includes('public'))
        throw new TypeError('CS0507: Cannot change access modifiers when overriding '+member.name);
      owner = chain[i];
      member = next;
    }
    return {owner,member};
  }
  function selectMethod(info,levels,args,names,types,boundVirtual) {
    // Pre-bound CIL and expression calls supply a dispatch mode and a
    // one-off levels array. Only persistent method groups benefit here.
    const virtual = boundVirtual ?? true;
    if (boundVirtual===undefined && args.length && !types?.length) {
      let plan = intSignatures.get(levels);
      if (plan===undefined) intSignatures.set(levels,plan = intSignature(levels));
      if (plan && exactInts(plan,args,names)) {
        const {method,owner,sourceTypes} = plan;
        return {method,template:method,owner,values:args,sourceTypes,defaults:false};
      }
    }
    for (const {owner,methods} of levels) {
      let selected;
      const options = methods.length>1 ? [] : undefined;
      for (const template of methods) {
        const method = p.resolveMethod(template,args,names,types,owner);
        if (!method) continue;
        const match = (!options ? positionalScalars(method,args,names) : undefined)
          ?? candidate(method,args,names,p.isType,p.scriptType,owner);
        if (match) {
          match.template = template;
          if (options) options.push(match);
          else selected = match;
        }
      }
      if (options?.length) selected = choose(options,methods[0].name);
      if (!selected) continue;
      const target = virtual ? implementation(info,owner,selected.template,'methods') : {owner,member:selected.template};
      if (target.member.modifiers?.includes('abstract') || !target.member.body &&
          (target.owner.kind==='interface' || owner.kind==='interface' || selected.template.modifiers?.includes('abstract')))
        throw new TypeError('No concrete implementation for '+selected.template.name);
      selected.owner = target.owner;
      if (target.member!==selected.template) {
        const contract = selected.method;
        const actual = p.resolveMethod(target.member,args,undefined,contract.closedTypes ?? types,target.owner);
        if (!actual) throw new TypeError('Invalid override '+contract.name);
        selected.method = !selected.defaults ? actual : {...actual,parameters:actual.parameters.map((param,i)=>
          ({...param,init:contract.parameters[i].init}))};
        selected.returnType = contract.result;
      }
      return selected;
    }
    throw new Error('Unknown method or wrong argument count: '+levels[0].methods[0].name);
  }
  function field(type,key,isStatic) {
    if (!type.fields.length) return;
    let index = fields.get(type);
    if (!index) {
      index = {static:new Map(),instance:new Map()};
      for (const f of type.fields) {
        if (f.explicitInterface) continue;
        const map = f.static ? index.static : index.instance;
        if (!map.has(f.name)) map.set(f.name,f);
      }
      fields.set(type,index);
    }
    return (isStatic ? index.static : index.instance).get(key);
  }
  function indexer(type,key,isStatic,indices,names) {
    const options = [];
    for (const f of type.fields) {
      if (f.explicitInterface || f.name !== key || !!f.static !== isStatic) continue;
      const match = candidate(f,indices,names,p.isType,p.scriptType,type);
      if (match) options.push(match);
    }
    return options.length ? choose(options,key) : undefined;
  }
  function bindIndexer(selection,member,owner,receiver) {
    // The visible signature owns names and defaults. The selected virtual
    // implementation can use different parameter names in its accessor.
    const contract = selection.method;
    if (member !== contract) {
      selection.method = {...member,parameters:member.parameters.map((param,i)=>
        ({...param,init:contract.parameters[i].init}))};
    }
    const args = p.scope(null,receiver);
    args.declaring = owner;
    args.owner = member.lexical ?? owner;
    bind(args,selection,p.evaluate,p.declare);
    // Compound assignment evaluates and converts each key once. Each
    // accessor still has its own local parameter slots.
    return frame=>{
      for (const [name,ref] of args.bindings) {
        const param = ref.set ? cell(p.copyValue(ref.get(),ref.type),ref.type,p.convert) : ref;
        if (param !== ref) param.boxedType = ref.boxedType;
        frame.bindings.set(name,param);
      }
    };
  }
  return {visible,implementation,selectMethod,field,indexer,bindIndexer};
}
