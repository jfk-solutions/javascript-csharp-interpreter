import {candidate,choose} from './bindings.js';
import {canonical} from './generics.js';
import {scriptAssignable} from './assignability.js';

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
    const key = signature(member);
    const matches = m=>m.name===member.name && !m.static && signature(m)===key;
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
    if (!member.modifiers?.some(m=>['virtual','override','abstract'].includes(m))) return {owner,member};
    // A new virtual declaration starts a separate slot.
    for (let i=chain.indexOf(owner)-1;i>=0;i--) {
      const next = chain[i][kind].find(m=>matches(m) && !m.explicitInterface);
      if (!next) continue;
      if (!next.modifiers.includes('override')) break;
      owner = chain[i];
      member = next;
    }
    return {owner,member};
  }
  function selectMethod(info,levels,args,names,types) {
    for (const {owner,methods} of levels) {
      const options = [];
      for (const template of methods) {
        const method = p.resolveMethod(template,args,names,types,owner);
        const match = method && candidate(method,args,names,p.isType,p.scriptType);
        if (match) options.push({...match,template});
      }
      if (!options.length) continue;
      const selected = choose(options,methods[0].name);
      const target = implementation(info,owner,selected.template,'methods');
      selected.owner = target.owner;
      if (target.member!==selected.template) {
        const contract = selected.method;
        const actual = p.resolveMethod(target.member,args,undefined,contract.closedTypes ?? types,target.owner);
        if (!actual) throw new TypeError('Invalid override '+contract.name);
        selected.method = {...actual,parameters:actual.parameters.map((param,i)=>
          ({...param,init:contract.parameters[i].init}))};
        selected.returnType = contract.result;
      }
      return selected;
    }
    throw new Error('Unknown method or wrong argument count: '+levels[0].methods[0].name);
  }
  function field(type,key,isStatic,indices) {
    const matches = f=>!f.explicitInterface && f.name===key && !!f.static===isStatic;
    if (!indices) return type.fields.find(matches);
    const options = type.fields.filter(matches).map(f=>
      candidate(f,indices,undefined,p.isType,p.scriptType)).filter(Boolean);
    return options.length ? choose(options,key).method : undefined;
  }
  return {visible,implementation,selectMethod,field};
}
