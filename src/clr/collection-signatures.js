import {simple,typeArguments} from '../runtime/types.js';

// Only bound CLR methods receive this metadata. A host method named Add
// must never cause a script constructor to be inferred from its receiver.
const shapes = new Map([
  ['Add',['item']], ['Contains',['item']], ['Remove',['item']],
  ['IndexOf',['item']], ['LastIndexOf',['item']], ['Insert',['index','item']],
  ['Enqueue',['item']], ['Push',['item']], ['AddFirst',['value']], ['AddLast',['value']],
  ['TryAdd',['key','value']], ['ContainsKey',['key']], ['ContainsValue',['value']],
  ['AddRange',['collection']], ['InsertRange',['index','collection']],
  ['UnionWith',['other']], ['IntersectWith',['other']], ['ExceptWith',['other']],
  ['SymmetricExceptWith',['other']], ['GetViewBetween',['lowerValue','upperValue']]
]);
const dictionaries = new Set(['Dictionary','SortedList','IDictionary']);

function levels(type,key) {
  const [first,second] = typeArguments(type);
  if (!first) return;
  const name = simple(type);
  let names = shapes.get(key);
  if (dictionaries.has(name)) {
    if (key==='Add') names = ['key','value'];
    if (key==='Remove') names = ['key'];
  }
  if (key==='Enqueue' && name==='PriorityQueue') names = ['element','priority'];
  const parameters = names.map(name=>{
    let type = first;
    if (name==='index') type = 'int';
    if (name==='priority' || name==='value' && second) type = second;
    if (name==='other' || name==='collection') type = first+'[]';
    return {name,type};
  });
  return [{methods:[{name:key,parameters}]}];
}

export function withCollectionSignatures(member,runtime) {
  const cache = runtime.extraLevels;
  if (!cache) return member;
  return (value,key,context)=>{
    const ref = member(value,key,context);
    if (!ref || !context?.call || !shapes.has(key)) return ref;
    const type = runtime.isType.hostTypes.get(value)?.[0] ?? context.receiverType;
    if (!type?.includes('<')) return ref;
    const get = ref.get;
    return {...ref,get(){
      const fn = get();
      if (typeof fn==='function' && !cache.has(fn)) {
        let signature;
        const resolve = ()=>signature ??= levels(type,key);
        cache.set(fn,resolve);
        runtime.collectionParameters?.set(fn,()=>resolve()?.[0].methods[0].parameters);
      }
      return fn;
    }};
  };
}
