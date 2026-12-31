import { canonicalToken, simple, typeArguments, typePath } from '../runtime/types.js';

const primitives = new Set(['bool','char','string','object','byte','sbyte','short','ushort',
  'int','uint','long','ulong','nint','nuint','float','double','decimal']);

function segment(name,args) {
  return args?.length ? name+'<'+args.join(',')+'>' : name;
}

// Keep the namespace and declaring types selected by the lexical lookup,
// but replace their open arity markers with the supplied type arguments.
function qualified(definition,name,names) {
  const full = names.fullName(definition);
  if (!name.includes('<')) return full;
  const path = typePath(name);
  const parts = typePath(full);
  return parts.map((part,i)=>{
    const supplied = path[path.length-parts.length+i];
    return segment(part.name,supplied?.name===part.name ? supplied.args : part.args);
  }).join('.');
}

function substitute(type,parameters,args) {
  if (!type || !parameters?.length || !args?.length) return type;
  let length = type.length;
  return type.replace(/[\p{L}_][\p{L}\p{M}\p{N}_]*/gu,(key,pos)=>{
    if (type[pos-1]==='.') return key;
    const replacement = args[parameters.indexOf(key)] || key;
    length += replacement.length-key.length;
    if (length>4096) throw new RangeError('Receiver type expansion limit');
    return replacement;
  });
}

// Syntax-only inference for the project index. Never evaluate a receiver or
// run a property getter. A shadowing local of unknown type stays unknown.
export function receiverInfo(node,scope,owner,names) {
  const ownerName = owner?.name && names.fullName(owner);
  function lookup(name,context) {
    try { return names.lookupType(name,context); }
    catch (error) {
      if (!error.message.startsWith('Ambiguous type:')) throw error;
    }
  }
  function instance(name,context=owner) {
    if (!name || name==='var' || name==='void') return {};
    const expanded = names.expand(name,context);
    const suffix = /(?:\?|\[,*\])+$/.exec(expanded)?.[0] ?? '';
    const bare = expanded.slice(0,expanded.length-suffix.length);
    const definition = lookup(name.replace(/(?:\?|\[,*\])+$/,''),context);
    const type = definition ? qualified(definition,bare,names) : canonicalToken(bare);
    return {type:type+suffix};
  }
  function symbol(path) {
    const name = names.expand(path,owner);
    const definition = lookup(path,owner);
    if (definition) return {type:qualified(definition,name,names),static:true,path};
    const token = canonicalToken(name);
    if (primitives.has(token)) return {type:token,static:true,path};
    return {path};
  }
  function member(type,key,isStatic,call) {
    let definition = lookup(type,owner);
    const seen = new Set();
    while (definition && !seen.has(definition) && seen.size<64) {
      seen.add(definition);
      const args = typePath(type).at(-1).args;
      const specialize = name=>substitute(name,definition.generic,args);
      const visible = m=>m.name===key && (isStatic==null || !!m.static===isStatic);
      if (call) {
        const group = definition.methods.filter(visible);
        const exact = group.filter(m=>m.params.length===call.args.length);
        const candidates = exact.length ? exact : group;
        if (candidates.length) {
          const returns = candidates.map(m=>specialize(substitute(m.result,m.generic,call.types)));
          return returns.every(r=>r===returns[0]) ? instance(returns[0],definition) : {};
        }
      } else {
        const field = definition.fields.find(visible);
        if (field) return instance(specialize(field.type),definition);
      }
      type = specialize(definition.base);
      definition = lookup(type,definition);
    }
  }
  function infer(expr,depth=0) {
    if (!expr || depth>96) return {};
    const child = next=>infer(next,depth+1);
    switch (expr.kind) {
      case 'name': {
        if (expr.global) return symbol('global::'+segment(expr.name,expr.typeArgs));
        if (expr.aliasRoot) return symbol(expr.name);
        if (expr.receiver) return instance(expr.name==='base' ? owner?.base : ownerName);
        if (scope.has(expr.name)) return instance(scope.get(expr.name));
        return member(ownerName,expr.name) ?? symbol(segment(expr.name,expr.typeArgs));
      }
      case 'member': {
        const target = child(expr.target);
        if (target.type) {
          const field = member(target.type,expr.name,!!target.static);
          if (field) return field;
          if (expr.name==='Length' && (simple(target.type)==='string' || /\]\??$/.test(target.type)))
            return {type:'int'};
        }
        return target.path ? symbol(target.path+'.'+segment(expr.name,expr.typeArgs)) : {};
      }
      case 'call': {
        const callee = expr.callee;
        if (callee.kind==='name' && !scope.has(callee.name))
          return member(ownerName,callee.name,undefined,expr) ?? {};
        if (callee.kind!=='member') return {};
        const target = child(callee.target);
        if (!target.type) return {};
        return member(target.type,callee.name,!!target.static,expr) ??
          (callee.name==='ToString' ? {type:'string'} : {});
      }
      case 'index': {
        const {type} = child(expr.target);
        if (!type) return {};
        if (expr.args[0]?.kind==='range') return {type};
        const element = /^(.*)\[,*\]\??$/.exec(type)?.[1];
        if (element) return {type:element};
        if (simple(type)==='string') return {type:'char'};
        const indexer = member(type,'this',false);
        if (indexer) return indexer;
        if (['List','IList','IReadOnlyList','Dictionary','IDictionary','ReadOnlySpan','Span'].includes(simple(type)))
          return instance(typeArguments(type).at(-1));
        return {};
      }
      case 'new':
        if (expr.name && !expr.name.startsWith('[')) return instance(expr.name);
        if (expr.name!=='[]') return {};
        // Implicit array creation has the same element inference as a list.
      case 'array': {
        const items = expr.init ?? expr.items;
        if (!items?.length) return {};
        const type = child(items[0]).type;
        if (!type) return {};
        for (let i=1;i<items.length;i++) if (child(items[i]).type!==type) return {};
        return {type:type+'[]'};
      }
      case 'default': case 'cast': return instance(expr.name);
      case 'literal':
        if (expr.numericType) return {type:expr.numericType};
        if (typeof expr.value==='string') return {type:'string'};
        if (typeof expr.value==='number') return {type:Number.isInteger(expr.value) ? 'int' : 'double'};
        if (typeof expr.value==='boolean') return {type:'bool'};
        return {};
      case 'interpolate': return {type:expr.utf8 ? 'ReadOnlySpan<byte>' : 'string'};
      case 'is': return {type:'bool'};
      case 'typeof': return {type:'System.Type'};
      case 'with': case 'unary': return child(expr.arg);
      case 'conditional': {
        const yes = child(expr.yes), no = child(expr.no);
        return yes.type===no.type ? yes : {};
      }
      default: return {};
    }
  }
  const result = infer(node);
  if (!result.type) return {};
  return result.static ? {type:result.type,static:true,path:result.path} : {type:result.type};
}
