import {scriptAssignable} from './assignability.js';
import {canonical,projection} from './generics.js';
import {managedSpan} from './spans.js';
import {typeArguments} from './types.js';

const builderName = /^(?:System\.Runtime\.CompilerServices\.)?CollectionBuilder(?:Attribute)?$/;
const enumerable = /^(?:System\.Collections\.Generic\.)?IEnumerable</;

function iterationType(cls,p) {
  // A collection may inherit its iteration pattern from a closed generic
  // base. Resolve that pattern before considering IEnumerable<T> interfaces.
  const seen = new Set([cls]), queue = [{type:cls,depth:0}];
  let fallback;
  for (const {type,depth} of queue) {
    p.tick();
    const enumerator = type.methods.find(m=>m.name==='GetEnumerator' && !m.static && !m.parameters.length &&
      (type.kind==='interface' || m.modifiers.includes('public')));
    if (enumerator) {
      const owner = enumerator.lexical ?? type;
      const name = p.expand(enumerator.result,owner);
      const iterator = p.lookupType(name,owner);
      const current = iterator?.fields.find(f=>f.name==='Current' && !f.static);
      if (current) return p.expand(current.type,current.lexical ?? iterator);
      if (!iterator && /^(?:System\.Collections\.Generic\.)?IEnumerator</.test(name))
        return typeArguments(name)[0];
    }
    for (const base of type.bases ?? []) {
      const owner = type.baseLexical ?? type;
      const name = p.expand(base,owner);
      const parent = p.lookupType(name,owner);
      if (!parent) {
        fallback ??= enumerable.test(name) ? typeArguments(name)[0] : projection('IEnumerable',name)?.[0];
      } else if (!seen.has(parent)) {
        if (depth >= 63) throw new RangeError('Collection inheritance depth limit exceeded');
        seen.add(parent);
        queue.push({type:parent,depth:depth+1});
      }
    }
  }
  return fallback;
}

// Inspect syntax and closed declarations only. Probing a params overload
// must not run a static initializer, evaluate an attribute or call a factory.
export function collectionBuilders(p) {
  // Closed declarations are interned per interpreter. Cache the immutable
  // plan only, never the values or the script's static receiver.
  const plans = new WeakMap();
  return function builder(type,owner) {
    if (!type || type==='var' || type.endsWith(']')) return;
    const cls = p.lookupType(type.replace(/\?$/,''),owner);
    if (plans.has(cls)) return plans.get(cls);
    const attr = cls?.attributes?.find(a=>builderName.test((a.aliasTarget ?? a.name).replace(/^global::/,'')));
    if (!attr) return;
    const [factory,name] = attr.args[0]?.argName==='methodName' ? [attr.args[1],attr.args[0]] : attr.args;
    const provider = factory?.kind==='typeof' && p.lookupType(factory.name,cls);
    const element = iterationType(cls,p);
    const types = [];
    for (let current=cls; current; current=current.enclosing) types.unshift(...(current.closedTypes ?? []));
    const matches = [];
    if (provider && !provider.generic?.length && attr.args.length===2 &&
        name?.kind==='literal' && typeof name.value==='string') {
      for (const template of provider.methods) {
        p.tick();
        if (template.name!==name.value || !template.static || !template.body ||
            template.parameters.length!==1 || template.parameters[0].modifier ||
            (template.generic?.length ?? 0)!==types.length ||
            !template.modifiers.some(m=>m==='public' || m==='internal')) continue;
        const method = p.resolveMethod(template,[],[],types,provider);
        if (!method) continue;
        const lexical = method.lexical ?? provider;
        const input = method.parameters[0].type;
        const span = p.expand(input,lexical);
        if (!/^(?:System\.)?ReadOnlySpan</.test(span) || p.lookupType(span,lexical)) continue;
        const args = typeArguments(span);
        if (args.length!==1 || element && canonical(args[0])!==canonical(element)) continue;
        const result = p.lookupType(method.result,lexical);
        if (!scriptAssignable(result,cls,p.lookupType)) continue;
        matches.push({template,input,element:args[0]});
      }
    }
    const plan = {
      element:element ?? matches[0]?.element ?? 'object',
      build(values) {
        if (matches.length!==1) throw new TypeError('Expected one accessible collection builder for '+p.isType.fullName(cls));
        const selected = matches[0];
        // Elements were converted once by the expression or params binder.
        // Use the managed read-only view, never expose the backing JS array.
        const span = managedSpan(p,values,selected.element,'ReadOnlySpan<'+selected.element+'>',false);
        const args = [span];
        Object.defineProperty(args,Symbol.for('csharp.hints'),{value:[{type:selected.input,typeOwner:provider}]});
        return p.invoke(p.staticObject(provider),[selected.template],args,[],{types},provider);
      }
    };
    plans.set(cls,plan);
    return plan;
  };
}
