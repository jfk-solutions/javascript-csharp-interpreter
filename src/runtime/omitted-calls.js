import {conditionalTargets,erasable} from './conditional-targets.js';
import {conditionalAttributes} from './conditional-attributes.js';
import {staticCandidate} from './argument-targets.js';
import {choose} from './bindings.js';
import {extensionTypes} from './extension-types.js';

// Omission is a property of the C# call site. Host invocation and ordinary
// method dispatch still see the original declarations.
export function omittedCalls(p,classes) {
  const targets = conditionalTargets(p);
  const conditions = conditionalAttributes(p);
  const partials = new Set(), attributed = new Set();
  const extensions = new Set();
  for (const cls of classes) for (const method of cls.methods) {
    if (method.partial && erasable(method)) partials.add(method.name);
    if (method.attributes?.length) attributed.add(method.name);
    if (method.parameters[0]?.extension && (method.partial || method.attributes?.length))
      extensions.add(method.name);
  }
  function omitExtension(node,locals,symbols) {
    const {name,target} = node.callee;
    if (!target || !extensions.has(name)) return false;
    const receiver = p.staticHint(target,locals)?.type;
    if (!receiver) return false;
    const candidates = [];
    for (const {method,owner} of p.extensionCandidates(name,receiver,locals.owner) ?? []) {
      p.tick();
      const types = extensionTypes(method,receiver,node.types,p.lookupType,owner);
      if (types===false) continue;
      const first = method.parameters[0].modifier==='ref' ? {...target,modifier:'ref'} : target;
      const match = staticCandidate(p,method,owner,{args:[first,...node.args],types},locals);
      // An erased alias match does not establish a receiver conversion.
      if (match && match.conversions[0].rank!==2) candidates.push({...match,owner});
    }
    if (!candidates.length) return false;
    const selected = p.chooseExtension(candidates,name,locals.owner);
    return omitted(selected.template,selected.owner,symbols);
  }
  function omitted(method,owner,symbols) {
    if (method.partial && erasable(method)) return true;
    if (!symbols) return false;
    const required = conditions(method,owner);
    return !!required && !required.some(symbol=>symbols.has(symbol));
  }
  return function omitCall(node,locals) {
    const symbols = node.conditionalSymbols;
    if (!symbols && !partials.size) return false;
    const name = node.callee.name;
    if (!name) return false;
    if (!partials.has(name) && !attributed.has(name)) {
      if (node.callee.kind!=='name') return false;
      let scope = locals;
      while (scope && !scope.bindings.has(name)) scope = scope.parent;
      if (!scope?.bindings.get(name).localMethod?.attributes?.length) return false;
    }
    const levels = targets(node,locals);
    if (!levels?.length) return omitExtension(node,locals,symbols);
    if (levels.every(({owner,methods})=>methods.every(method=>omitted(method,owner,symbols))))
      return true;
    if (!levels.some(({owner,methods})=>methods.some(method=>omitted(method,owner,symbols))))
      return false;
    for (const {owner,methods} of levels) {
      const candidates = [];
      for (const method of methods) {
        p.tick();
        const match = staticCandidate(p,method,owner,node,locals);
        if (match) candidates.push(match);
      }
      if (!candidates.length) continue;
      const selected = choose(candidates,name);
      return omitted(selected.template,owner,symbols);
    }
    return false;
  };
}
