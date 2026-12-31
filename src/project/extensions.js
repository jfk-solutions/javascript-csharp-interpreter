import { extensionBlockTypes } from '../runtime/extension-types.js';
import { typePath } from '../runtime/types.js';

function accepts(method,arity,skip = 0) {
  if (arity == null) return true;
  const params = method.parameters;
  if (arity > params.length - skip && params.at(-1)?.modifier !== 'params') return false;
  let required = 0;
  for (let i=skip;i<params.length;i++)
    if (!params[i].init && params[i].modifier !== 'params') required++;
  return required <= arity;
}

// Classic extension methods can have generic parameters which appear only
// in the other arguments. Receiver applicability must not infer those here.
function receiverPattern(method,names,owner) {
  const type = method.extensionType ?? method.parameters[0].type;
  const words = new Set(type.match(/[_\p{L}][\p{L}\p{M}\p{N}_]*/gu));
  const parameters = (method.extensionGeneric ?? method.generic ?? []).filter(p=>words.has(p));
  const raw = names.expand(type,owner);
  return {
    extensionType:parameters.includes(type) ? type : qualify(raw,names.lookupType(raw,owner),names),
    extensionStatic:!!method.extensionStatic,
    extensionGeneric:parameters
  };
}

function qualify(raw,type,names) {
  if (!type) return raw;
  const parts = typePath(raw), path = typePath(names.fullName(type));
  for (let i=parts.length-1,j=path.length-1;i>=0 && j>=0;i--,j--) {
    if (path[j].name !== parts[i].name) break;
    path[j] = parts[i];
  }
  return path.map(p=>p.name + (p.args.length ? '<'+p.args.join(',')+'>' : '')).join('.');
}

// Walk only declarations, never instantiate a script type. Substitute the
// actual arguments on each inheritance edge, e.g. C<int> : ISource<int[]>.
function receivers(input,scope,names,isStatic) {
  const queue = [{name:input,scope}], seen = new Set(), result = [];
  let budget = 1_000_000;
  for (const entry of queue) {
    const raw = names.expand(entry.name,entry.scope).replace(/^global::/,'');
    const type = names.lookupType(raw,entry.scope);
    const name = qualify(raw,type,names);
    if (seen.has(name)) continue;
    if (seen.size >= 256 || name.length > 4096) throw new RangeError('Extension inheritance limit');
    seen.add(name);
    result.push({name,type});
    if (isStatic || !type) continue;
    const args = typePath(raw).at(-1).args;
    for (const base of type.bases) {
      const closed = base.replace(/[_\p{L}][\p{L}\p{M}\p{N}_]*/gu,(part,pos)=>{
        const replacement = base[pos-1] === '.' ? part : args[type.generic.indexOf(part)] || part;
        if ((budget -= replacement.length) < 0) throw new RangeError('Extension substitution limit');
        return replacement;
      });
      queue.push({name:closed,scope:type});
    }
  }
  return result;
}

// Dependency analysis needs all plausible owners, not a single overload.
// Unknown receivers keep visible candidates. Real script members shadow them.
export function extensionIndex(unit,names) {
  const members = new Map();
  function add(name,entry) {
    if (!members.has(name)) members.set(name,[]);
    members.get(name).push(entry);
  }
  for (const owner of unit.classes) for (const method of owner.methods) {
    if (!method.extensionStatic && !method.parameters[0]?.extension) continue;
    const entry = {owner,method};
    add(method.name,entry);
    if (/^(get|set)_/.test(method.name)) add(method.name.slice(4),entry);
  }
  function visible(owner,scope) {
    if (owner.fileLocal && owner.sourcePath !== scope?.sourcePath) return false;
    if (!scope || !owner.namespace || scope.namespace === owner.namespace ||
        scope.namespace?.startsWith(owner.namespace+'.')) return true;
    return names.imports(scope).some(u=>!u.alias &&
      u.name === (u.static ? names.fullName(owner) : owner.namespace));
  }
  return (memberName,receiverType,owner,arity,isStatic=false)=>{
    const group = members.get(memberName);
    if (!group) return [];
    const candidates = group.filter(({owner:decl,method})=>{
      if (!!method.extensionStatic !== isStatic || !visible(decl,owner)) return false;
      const setter = memberName !== method.name && method.name.startsWith('set_');
      return accepts(method,arity,(isStatic ? 0 : 1) + (setter ? 1 : 0));
    });
    if (!candidates.length) return [];
    const input = typeof receiverType === 'string' ? receiverType : receiverType && names.fullName(receiverType);
    const targets = input && input !== 'var' && input !== 'dynamic' ? receivers(input,owner,names,isStatic) : [];
    for (const {type} of targets) {
      if (type?.methods.some(m=>m.name === memberName && !!m.static === isStatic && accepts(m,arity))) return [];
      if (arity == null && type?.fields.some(f=>f.name === memberName && !!f.static === isStatic)) return [];
    }
    const matches = new Set();
    for (const entry of candidates) {
      const decl = entry.owner;
      const pattern = entry.pattern ??= receiverPattern(entry.method,names,decl);
      if (!targets.length || targets.some(({name})=>extensionBlockTypes(pattern,name,undefined,decl)!==false))
        matches.add(decl);
    }
    return [...matches];
  };
}
