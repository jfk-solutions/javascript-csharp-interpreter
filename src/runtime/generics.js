import {simple,typePath} from './types.js';

export function canonical(type) {
  return type.replace(/[\w.]+/g,name=>{
    const short = name.replace(/^System\./,'');
    return !short.includes('.') && simple(short) !== short ? simple(short) : name;
  });
}

// Keep specializations local to one script. A generic method or type can
// appear with several argument lists and each closed type owns its statics.
export function generics(tick,declaring) {
  const cache = new WeakMap(), originals = new WeakMap();
  function specialize(template,args = [],enclosing) {
    if (!template || template instanceof Map) return template;
    const params = template.generic ?? [];
    if (args.length !== params.length) throw new Error('Wrong generic argument count');
    const open = !args.length || args.every(value=>!value);
    if (!enclosing && open) return template;
    if (!open && args.some(value=>!value)) throw new Error('Incomplete generic argument list');
    args = args.map(canonical);
    const key = JSON.stringify([enclosing?.closedName,args]);
    let entries = cache.get(template);
    if (!entries) cache.set(template,entries = new Map());
    if (entries.has(key)) return entries.get(key);
    if (entries.size >= 256 || key.length > 4096) throw new RangeError('Generic instantiation limit');
    // Outer parameters are in scope even in a non-generic nested class.
    // The closest declaration wins when a type parameter shadows its parent.
    const mapping = new Map(params.map((name,i)=>[name,args[i] || name]));
    for (let parent=enclosing;parent;parent=parent.enclosing)
      parent.generic?.forEach((name,i)=>{
        if (!mapping.has(name)) mapping.set(name,parent.closedTypes?.[i] ?? name);
      });
    const seen = new WeakMap();
    let remaining = 1_000_000;
    function substitute(value) {
      return value.replace(/[_\p{L}][\p{L}\p{N}\p{M}_]*/gu,(name,start)=>{
        const part = start && value[start-1] === '.' ? name : mapping.get(name) ?? name;
        if ((remaining -= part.length) < 0) throw new RangeError('Generic substitution limit');
        return part;
      });
    }
    function visit(node) {
      if (!node || typeof node !== 'object') return node;
      if (seen.has(node)) return seen.get(node);
      tick();
      const copy = Array.isArray(node) ? [] : {};
      seen.set(node,copy);
      const shadowed = [];
      if (node !== template && Array.isArray(node.generic)) {
        for (const name of node.generic) if (mapping.has(name)) {
          shadowed.push([name,mapping.get(name)]);
          mapping.delete(name);
        }
      }
      for (const [k,v] of Object.entries(node)) {
        if (typeof v === 'string' && (['result','type','base','extensionType'].includes(k)
            || k === 'name' && ['new','cast','type','typeof','default','sizeof','name','property','positional'].includes(node.kind))) {
          copy[k] = substitute(v);
        } else if (['typeArgs','types','bases','caseTypes'].includes(k) && Array.isArray(v)) {
          copy[k] = v.map(t=>typeof t === 'string' ? substitute(t) : t);
        } else if (['usings','attributes','generic','modifiers'].includes(k)) copy[k] = v;
        else copy[k] = visit(v);
      }
      for (const [name,value] of shadowed) mapping.set(name,value);
      return copy;
    }
    const result = visit(template);
    if (!open) result.closedTypes = args;
    if (enclosing) result.enclosing = enclosing;
    if (!template.parameters) {
      const owner = enclosing?.closedName ?? [template.namespace,template.declaringType].filter(Boolean).join('.');
      result.closedName = (owner ? owner + '.' : '') + template.name +
        (args.length ? '<' + args.join(',') + '>' : '');
    }
    originals.set(result,template);
    entries.set(key,result);
    return result;
  }

  function close(cls,name,context) {
    if (!cls) return;
    const parts = typePath(name.replace(/\?$/,''));
    // A reference such as Inner<U> inside Outer<T> reuses the actual
    // enclosing instance of Outer<T>. A qualified reference provides its own.
    function bind(type,index) {
      const part = parts[index];
      if (!part || part.name !== type.name) {
        for (let owner=context;owner;owner=owner.enclosing)
          if ((originals.get(owner) ?? owner) === type) return owner;
      }
      const parent = declaring?.(type);
      const enclosing = parent && bind(parent,index-1);
      const args = part?.name === type.name ? part.args : (type.generic ?? []).map(()=>'');
      return specialize(type,args,enclosing);
    }
    return bind(cls,parts.length-1);
  }

  function method(template,types,values,names,scriptType) {
    if (!template.generic?.length) return template;
    if (types?.length) return specialize(template,types);
    const inferred = new Map();
    const hints = values[Symbol.for('csharp.hints')];
    function infer(formal,actual) {
      while (formal.endsWith(']')) {
        const start = formal.lastIndexOf('[');
        if (start < 0 || !actual.endsWith(formal.slice(start))) return;
        tick();
        actual = actual.slice(0,start-formal.length);
        formal = formal.slice(0,start);
      }
      if (template.generic.includes(formal)) {
        const rank = ['byte','short','int','long','float','double'];
        const previous = inferred.get(formal);
        if (rank.includes(actual) && rank.indexOf(previous) > rank.indexOf(actual)) return;
        inferred.set(formal,actual);
      } else if (formal.includes('<')) {
        const expected = typePath(formal), provided = typePath(actual);
        while (expected.length && provided.length) {
          const param = expected.pop(), arg = provided.pop();
          if (param.name !== arg.name || param.args.length !== arg.args.length) break;
          param.args.forEach((p,i)=>infer(p,arg.args[i]));
        }
      }
    }
    for (let i=0;i<values.length;i++) {
      const arg = values[i];
      const param = names?.[i] ? template.parameters.find(p=>p.name === names[i]) : template.parameters[i];
      if (!param) continue;
      const hint = hints?.[i]?.type;
      const cls = scriptType(arg);
      const scriptName = cls?.closedName ?? cls?.name;
      const actual = (hint && hint !== 'var' ? hint : null) ?? scriptName ?? arg?.[Symbol.for('csharp.arrayType')] ??
        ({string:'string',boolean:'bool',number:Number.isInteger(arg)?'int':'double'})[typeof arg];
      if (actual && param.type) infer(param.type,canonical(actual));
    }
    if (inferred.size !== template.generic.length) return template;
    return specialize(template,template.generic.map(name=>inferred.get(name)));
  }

  return {method,specialize,close};
}
