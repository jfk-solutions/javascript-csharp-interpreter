import {read,candidate,choose} from './bindings.js';
import {referenceArgument} from './references.js';
import {scalarType} from './generics.js';
import {extensionTypes,extensionBlockTypes} from './extension-types.js';

const hints = Symbol.for('csharp.hints');
const caller = Symbol.for('csharp.caller');
function argumentsWithHints(values,types,site) {
  Object.defineProperty(values,hints,{value:types});
  if (site) Object.defineProperty(values,caller,{value:site});
  return values;
}

// Index once per compilation unit. All probing is metadata-only. Static
// initialization is deferred until the winning candidate is invoked.
export function extensions(classes,p,callback,execute,fullName,imports) {
  const index = new Map();
  for (const owner of classes) for (const method of owner.methods) {
    if (!method.extensionStatic && !method.parameters[0]?.extension) continue;
    if (!index.has(method.name)) index.set(method.name,[]);
    index.get(method.name).push({method,owner});
  }

  // Visible namespaces form a chain. At each level, declarations precede
  // imports. Rank the *using site's* namespace, not the imported path.
  const scopes = new WeakMap();
  function rank(owner,scope) {
    if (owner.fileLocal && owner.sourcePath !== scope?.sourcePath) return -1;
    if (!scope) return 0;
    let ranks = scopes.get(scope);
    if (!ranks) scopes.set(scope,ranks = new WeakMap());
    if (ranks.has(owner)) return ranks.get(owner);
    const ns = owner.namespace ?? '';
    let result = !ns || scope.namespace===ns || scope.namespace?.startsWith(ns+'.')
      ? ns.length*2+1 : -1;
    for (const directive of imports(scope)) {
      if (directive.alias) continue;
      const level = (directive.namespace ?? '').length*2;
      if (level>result && p.importPath(directive)===(directive.static ? fullName(owner) : ns))
        result = level;
    }
    ranks.set(owner,result);
    return result;
  }
  const visible = (owner,scope)=>rank(owner,scope)>=0;

  // A nearer declaration with the wrong receiver, arity or argument types
  // cannot hide an applicable outer method. Filter only after probing.
  function nearest(candidates,scope) {
    if (candidates.length<2) return candidates;
    let best = -1;
    for (const {owner} of candidates) best = Math.max(best,rank(owner,scope));
    return candidates.filter(({owner})=>rank(owner,scope)===best);
  }
  p.chooseExtension = (candidates,name,scope)=>choose(nearest(candidates,scope),name);
  function actual(value,hint) {
    if (hint && hint!=='var' && hint!=='dynamic') return hint;
    const cls = p.scriptType(value);
    return cls ? fullName(cls) : (Array.isArray(value) ? value[Symbol.for('csharp.arrayType')] : scalarType(value));
  }
  // Conditional extension calls must be resolved without obtaining a
  // receiver. Reuse the normal file, namespace and extension-block filters.
  p.extensionCandidates = (name,type,scope)=>index.get(name)?.filter(({owner,method})=>
    !method.extensionStatic && visible(owner,scope) &&
    extensionBlockTypes(method,type,p.lookupType,owner)!==false);

  function resolve(entry,type,args,names,explicit) {
    const {method,owner} = entry;
    const types = extensionTypes(method,type,explicit,p.lookupType,owner);
    if (types===false) return;
    const seed = !types && method.extensionGeneric?.length
      ? extensionBlockTypes(method,type,p.lookupType,owner) : undefined;
    if (seed===false) return;
    return p.resolveMethod(method,args,names,types,owner,seed);
  }

  function selectCandidate(entry,type,args,names,explicit) {
    const {method,owner} = entry;
    const closed = resolve(entry,type,args,names,explicit);
    if (!closed || closed.generic?.length && !closed.closedTypes) return;
    const match = candidate(closed,args,names,p.isType,p.scriptType,owner);
    if (match) {
      match.owner = owner;
      match.template = method;
    }
    return match;
  }

  // Deconstruction supplies implicitly typed out arguments. Probe against
  // the same extension index as a reduced call, without running a user
  // method until its output labels have been checked.
  const deconstructors = index.get('Deconstruct');
  if (deconstructors) p.extensionDeconstruct = (value,sourceType,scope,outputs)=>{
    const type = actual(value,sourceType);
    const args = argumentsWithHints([value,...outputs],[{type}]);
    const candidates = [];
    for (const entry of deconstructors) {
      const {method,owner} = entry;
      if (method.extensionStatic || method.result !== 'void' ||
          method.parameters.length !== args.length || !visible(owner,scope) ||
          method.parameters.some((param,i)=>i && param.modifier !== 'out')) continue;
      const match = selectCandidate(entry,type,args);
      if (match && (value == null || p.isType(value,match.method.parameters[0].type,type)))
        candidates.push(match);
    }
    if (!candidates.length) return;
    const selection = p.chooseExtension(candidates,'Deconstruct',scope);
    return {names:selection.method.params.slice(1),invoke:()=>execute(selection,{})};
  };

  function member(target,key,context,staticType) {
    const name = context.index ? 'this' : key;
    const methods = index.get(name), getters = index.get('get_'+name), setters = index.get('set_'+name);
    if (!methods && !getters && !setters) return;
    const type = staticType ?? actual(target,context.receiverType);
    function applicable(group) {
      return group?.filter(({owner,method})=>!!method.extensionStatic===!!staticType &&
        visible(owner,context.owner) && extensionBlockTypes(method,type,p.lookupType,owner)!==false);
    }
    function dispatch(group,args,names,result={}) {
      const candidates = [];
      let missingRef = false;
      for (const entry of group) {
        const param = entry.method.parameters[0];
        let values = args;
        if (!staticType) {
          let receiver = target;
          const hint = {type};
          if (param.modifier==='ref' && !param.readonly) {
            const ref = context.receiverRef;
            if (!ref?.set) { missingRef = true; continue; }
            receiver = referenceArgument(type,'ref',ref.get,ref.set,p.signal);
            hint.modifier = 'ref';
          }
          // A reduced extension call supplies its receiver as argument zero.
          // Keep the original syntax even for a ref receiver or a named call.
          const site = args[caller];
          if (site) hint.callerText = site.receiverText;
          values = argumentsWithHints([receiver,...args],[hint,...(args[hints] ?? [])],site);
        }
        const match = selectCandidate(entry,type,values,!staticType && names ? [undefined,...names] : names,result.types);
        if (!match) continue;
        if (!staticType && target!=null && !p.isType(target,match.method.parameters[0].type,type)) continue;
        candidates.push(match);
      }
      if (!candidates.length && missingRef) throw new TypeError('Expected writable receiver for ref extension '+name);
      return execute(p.chooseExtension(candidates,name,context.owner),result);
    }
    const calls = applicable(methods);
    if (calls?.length) {
      const fn = callback((args,names,result)=>dispatch(calls,args,names,result));
      // Only target-typed calls need reduced signatures. Reuse the captured
      // receiver and infer from its declared type without invoking the method.
      p.extraLevels.set(fn,()=>{
        function reduced(entry,args,names) {
          if (!staticType) {
            args = argumentsWithHints([target,...args],[{type},...(args[hints] ?? [])]);
            if (names) names = [undefined,...names];
          }
          const method = resolve(entry,type,args,names,context.types);
          if (!method) return;
          const open = method.generic?.length && !method.closedTypes;
          if (!staticType) {
            const param = method.parameters[0];
            if (param.modifier === 'ref' && !param.readonly && !context.receiverRef?.set) return;
            if (!open && target != null && !p.isType(target,param.type,type)) return;
          }
          const signature = staticType ? {...method} : {...method,
            parameters:method.parameters.slice(1),params:method.params.slice(1)};
          // A sibling may supply the last missing generic argument. Resolve
          // against the complete original signature, including the receiver.
          if (open) signature.resolveReduced = (values,labels)=>{
            const closed = reduced(entry,values,labels);
            return closed?.closedTypes ? closed : undefined;
          };
          return signature;
        }
        const groups = new Map();
        for (const entry of calls) {
          p.tick();
          const method = reduced(entry,[]);
          if (!method) continue;
          if (!groups.has(entry.owner)) groups.set(entry.owner,[]);
          groups.get(entry.owner).push(method);
        }
        return Array.from(groups,([owner,methods])=>({owner,methods}))
          .sort((a,b)=>rank(b.owner,context.owner)-rank(a.owner,context.owner));
      });
      return read(fn);
    }
    const get = applicable(getters), set = applicable(setters);
    if (!get?.length && !set?.length) return;
    const args = context.indices ?? (context.index
      ? argumentsWithHints([key],[context.indexHint ?? {}],context.callerLocation) : []);
    const names = context.indexNames ?? (context.indexName ? [context.indexName] : undefined);
    const ref = {
      property:true,
      get:()=>dispatch(get ?? [],args,names,ref),
      set:set?.length ? (value,type,boxedType)=>dispatch(set,
        argumentsWithHints([...args,value],[...(args[hints] ?? []),{type,boxedType}],args[caller]),
        names?.some(Boolean) ? [...names,'value'] : undefined) : undefined
    };
    return ref;
  }

  function operator(op,checked,args,types,scope) {
    const name = 'operator '+op;
    const entries = index.get(name);
    if (!entries) return;
    const operands = args.map((value,i)=>actual(value,types?.[i]));
    const values = argumentsWithHints([...args],operands.map(type=>({type})));
    const candidates = [];
    for (const entry of entries) {
      const {method,owner} = entry;
      if (!method.extensionStatic || method.parameters.length!==args.length ||
          method.checked && !checked || !visible(owner,scope)) continue;
      for (const type of new Set(operands)) {
        const match = selectCandidate(entry,type,values);
        if (!match) continue;
        if (!match.method.parameters.every((param,i)=>!p.lookupType(param.type,owner) ||
            p.isType(args[i],param.type,operands[i]))) continue;
        candidates.push(match);
        break;
      }
    }
    if (!candidates.length) return;
    const local = nearest(candidates,scope);
    const preferred = local.filter(c=>c.method.checked);
    const selection = choose(preferred.length ? preferred : local,name);
    return {value:execute(selection,{}),type:selection.method.result};
  }

  const hasStatic = classes.some(cls=>cls.methods.some(m=>m.extensionStatic));
  function hasOperator(value,op,hint,scope) {
    return index.get('operator '+op)?.some(({owner,method})=>method.extensionStatic &&
      visible(owner,scope) && extensionBlockTypes(method,actual(value,hint),p.lookupType,owner)!==false);
  }
  const hasOperators = hasStatic && [...index.keys()].some(name=>name.startsWith('operator '));
  return {member,operator,hasStatic,hasOperator,hasOperators};
}
