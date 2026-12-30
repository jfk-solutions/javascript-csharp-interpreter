import { binary } from './operators.js';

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
        if (!Array.isArray(value) && typeof value !== 'string') return false;
        const rest = pattern.items.findIndex(n=>n.kind === 'slice');
        const extra = value.length - pattern.items.length;
        if (rest < 0 ? extra !== 0 : extra < -1) return false;
        for (const [i,sub] of pattern.items.entries()) {
          if (sub.kind === 'slice') {
            if (i !== rest) throw new Error('More than one slice pattern');
            if (sub.binding && sub.binding !== '_') {
              const items = [];
              for (let j=i; j<=i+extra; j++) {
                tick();
                items.push(member(value,j,{index:true}).get());
              }
              declare(locals,sub.binding,typeof value === 'string' ? items.join('') : items);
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
        const record = p.scriptType(value);
        const names = record?.kind === 'record' ? record.methods.find(m=>m.primary)?.params : null;
        if (names && names.length !== pattern.items.length) return false;
        for (const [i,sub] of pattern.items.entries()) {
          const field = member(value,names?.[i] ?? 'Item'+(i+1));
          if (!matches(sub,field.get(),locals)) return false;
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
