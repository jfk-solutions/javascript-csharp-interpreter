import {simple,convert} from './types.js';
import {scalarType,widening} from './generics.js';
import {candidate} from './bindings.js';

const conversion = m=>m.static && m.body && m.parameters.length===1 &&
  /^(implicit|explicit) operator /.test(m.name);

// Probing conversion availability must never execute a script, including
// static initializers. Only the winning overload invokes the returned thunk.
export function scriptConversions(classes,objects,lookupType,isType,execute,constructUnion) {
  const unions = classes.some(c=>c.kind==='union');
  const operators = classes.some(c=>c.methods.some(conversion));
  if (!operators && !unions) return;
  const probing = new Set();
  const methods = new WeakMap();
  return function resolve(value,target,mode='implicit',checked=false,hint) {
    if (!target || /^(var|dynamic|object|System.Object|void)$/.test(target)) return;
    const source = objects.get(value);
    let destination = unions ? lookupType(target.replace(/\?$/,'')) : undefined;
    if (destination?.kind==='union' && source?.chain[0]!==destination) {
      if (value==null && target.endsWith('?') || probing.has(destination)) return;
      if (probing.size >= 64) throw new RangeError('Union conversion depth limit');
      const args = [value];
      Object.defineProperty(args,Symbol.for('csharp.hints'),{value:[{type:hint}]});
      // The union conversion uses overload resolution on case constructors.
      // Do not run any constructor while considering overload candidates.
      probing.add(destination);
      try {
        for (const method of destination.methods) {
          isType.tick();
          if (method.name===destination.name && !method.static && method.parameters.length===1 &&
              candidate(method,args,undefined,isType,v=>objects.get(v)?.chain[0]))
            return ()=>constructUnion(destination,args);
        }
      } finally { probing.delete(destination); }
    }
    if (!operators || value==null) return;
    const from = source?.chain[0]?.name ?? (hint && hint!=='var' ? simple(hint) : scalarType(value));
    const to = simple(target);
    if (!from || from===to || isType(value,target,hint)) return;
    if (!unions) destination = lookupType(target.replace(/\?$/,''));
    const owners = new Set(source?.chain);
    if (destination) owners.add(destination);
    let best, ambiguous = false;
    for (const owner of owners) {
      if (!methods.has(owner)) methods.set(owner,owner.methods.filter(conversion));
      for (const method of methods.get(owner)) {
        if (method.checked && !checked || mode==='implicit' && method.name.startsWith('explicit')) continue;
        const parameter = method.parameters[0].type;
        const input = simple(parameter), output = simple(method.result);
        if (destination ? lookupType(method.result,owner)!==destination :
          output!==to && !widening.get(output)?.has(to)) continue;
        if (source ? !isType(value,parameter) :
          from!==input && !widening.get(from)?.has(input)) continue;
        const rank = (from===input ? 0 : 4)+(to===output ? 0 : 2)+(checked && !method.checked ? 1 : 0);
        if (!best || rank<best.rank) {
          best = {rank,method,owner,output};
          ambiguous = false;
        } else if (rank===best.rank) ambiguous = true;
      }
    }
    if (best) return ()=>{
      if (ambiguous) throw new TypeError('Ambiguous conversion from '+from+' to '+to);
      const result = execute(best.owner,best.method,value,from);
      return best.output===to ? result : convert(result,target);
    };
  };
}
