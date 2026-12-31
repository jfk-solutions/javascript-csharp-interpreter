import { binary } from './operators.js';
import { referenceArgument } from './references.js';

export function patterns(p,evaluate) {
  const {tick,scope,declare,isType,member,format} = p;
  // Keep bindings provisional until the whole pattern succeeds. A failed
  // alternative must leave no names behind for the following alternative.
  const patternCells = new WeakSet();
  function match(pattern,value,locals) {
    const staged = scope(locals);
    if (!matches(pattern,value,staged)) return false;
    for (const [name,cell] of staged.bindings) {
      if (locals.bindings.has(name) && !patternCells.has(locals.bindings.get(name)))
        throw new Error('Duplicate local ' + name);
      patternCells.add(cell);
      locals.bindings.set(name,cell);
    }
    return true;
  }

  function deconstruct(value,items) {
    const type = p.scriptType(value);
    const method = type?.methods.find(m=>m.name === 'Deconstruct' && !m.static &&
      m.parameters.length === items.length && m.parameters.every(arg=>arg.modifier === 'out'));
    const names = method?.params ?? (type?.kind === 'record' ? type.methods.find(m=>m.primary)?.params : null);
    if (names && names.length !== items.length) return;
    for (const [i,sub] of items.entries()) {
      if (sub.label && names && sub.label !== names[i]) throw new Error('Invalid positional label ' + sub.label);
    }
    if (method) {
      const slots = method.parameters.map(({type,modifier})=> {
        let current;
        return referenceArgument(type,modifier,()=>current,v=>{current=v;},p.signal);
      });
      p.call(member(value,'Deconstruct',{call:true}).get(),slots,[]);
      return slots;
    }
    if (Array.isArray(value) && value.length !== items.length) return;
    return items.map((sub,i)=>member(value,names?.[i] ?? sub.label ?? 'Item'+(i+1),{optional:true}));
  }

  function sliceOf(value,index,count) {
    if (typeof value === 'string') return value.slice(index,index+count);
    if (!Array.isArray(value)) {
      const slice = member(value,'Slice',{call:true,optional:true});
      if (slice) return slice.get()(index,count);
    }
    const items = [];
    for (let j=0; j<count; j++) {
      tick();
      items.push(member(value,index+j,{index:true}).get());
    }
    return items;
  }
  function matches(pattern,value,locals) {
    tick();
    // Test a union's payload for case patterns, retaining the wrapper when
    // the pattern explicitly requests the union itself or its Value property.
    const type = p.scriptType(value);
    if (type?.kind === 'union' &&
        (['constant','relational','list'].includes(pattern.kind) ||
        (pattern.name && !isType(value,pattern.name))))
      value = member(value,'Value').get();
    const test = node=>matches(node,value,locals);
    switch (pattern.kind) {
      case 'discard': return true;
      case 'constant': return value === evaluate(pattern.expr,locals);
      case 'relational': return value != null && binary(pattern.op,value,evaluate(pattern.expr,locals),format);
      case 'and': return test(pattern.left) && test(pattern.right);
      case 'or': return match(pattern.left,value,locals) || test(pattern.right);
      case 'not': return !matches(pattern.pattern,value,scope(locals));
      case 'list': {
        if (value == null) return false;
        const length = (member(value,'Length',{optional:true}) ?? member(value,'Count',{optional:true}))?.get();
        if (!Number.isSafeInteger(length) || length < 0) return false;
        const rest = pattern.items.findIndex(n=>n.kind === 'slice');
        const extra = length - pattern.items.length;
        if (rest < 0 ? extra !== 0 : extra < -1) return false;
        for (const [i,sub] of pattern.items.entries()) {
          if (sub.kind === 'slice') {
            if (i !== rest) throw new Error('More than one slice pattern');
            if (sub.pattern || sub.binding && sub.binding !== '_') {
              const slice = sliceOf(value,i,extra+1);
              if (sub.pattern && !matches(sub.pattern,slice,locals)) return false;
              if (sub.binding && sub.binding !== '_') declare(locals,sub.binding,slice);
            }
          } else {
            const pos = rest >= 0 && i > rest ? i+extra : i;
            if (!matches(sub,member(value,pos,{index:true}).get(),locals)) return false;
          }
        }
        break;
      }
      case 'positional': {
        if (value == null || pattern.name && !isType(value,pattern.name)) return false;
        const fields = deconstruct(value,pattern.items);
        if (!fields) return false;
        for (const [i,sub] of pattern.items.entries()) {
          if (!fields[i] || !matches(sub,fields[i].get(),locals)) return false;
        }
        break;
      }
      case 'property': case 'type':
        if (value == null || pattern.name && !isType(value,pattern.name)) return false;
        for (const {key,pattern:sub} of pattern.properties ?? []) {
          let current = value;
          for (const part of key.split('.')) {
            if (current == null) return false;
            current = member(current,part).get();
          }
          if (!matches(sub,current,locals)) return false;
        }
        break;
      case 'var': break;
      default: throw new Error('Unsupported pattern ' + pattern.kind);
    }
    if (pattern.binding && pattern.binding !== '_') declare(locals,pattern.binding,value,pattern.name);
    return true;
  }

  return match;
}
