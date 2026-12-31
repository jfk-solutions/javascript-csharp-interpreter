import { canonical } from './generics.js';

function argumentName(name,owner) {
  const key = name.split(/[.<?\[]/,1)[0];
  const alias = owner.usings?.findLast(u=>u.alias === key);
  return alias ? canonical(alias.name + name.slice(key.length)) : name;
}

// The resolver interns declarations and their closed specializations within
// one script. A generic argument may also spell the same script type through
// an alias or a qualified name, so compare those arguments in their scopes.
function sameType(actual,desired,lookupType,owner,depth = 0) {
  if (!actual || !desired) return false;
  if (actual === desired) return true;
  if (actual.name !== desired.name || actual.namespace !== desired.namespace ||
      actual.declaringType !== desired.declaringType ||
      actual.generic?.length !== desired.generic?.length || depth >= 64) return false;
  if (actual.enclosing !== desired.enclosing &&
      !sameType(actual.enclosing,desired.enclosing,lookupType,owner,depth+1)) return false;
  const left = actual.closedTypes, right = desired.closedTypes;
  if (!left || !right) return !left && !right && !!actual.enclosing && !!desired.enclosing;
  if (left.length !== right.length) return false;
  return left.every((name,i)=>{
    if (name === right[i]) return true;
    const source = argumentName(name,owner ?? actual);
    const target = argumentName(right[i],desired);
    if (source === target) return true;
    const arraySuffix = /(?:\[,*\])+$/;
    const suffix = arraySuffix.exec(source)?.[0] ?? '';
    if (suffix !== (arraySuffix.exec(target)?.[0] ?? '')) return false;
    const a = lookupType(source.slice(0,source.length-suffix.length),owner ?? actual);
    const b = lookupType(target.slice(0,target.length-suffix.length),desired);
    return sameType(a,b,lookupType,owner,depth+1);
  });
}

// Walk every declared edge, including interfaces on ancestors and the
// secondary branches of an interface diamond. Resolve each edge relative to
// its declaring type, never by comparing unqualified names.
export function scriptAssignable(actualClass,desiredClass,lookupType) {
  if (!actualClass || !desiredClass) return false;
  if (sameType(actualClass,desiredClass,lookupType)) return true;
  const seen = new Set([actualClass]);
  const queue = [{type:actualClass,depth:0}];
  for (const {type,depth} of queue) {
    for (const name of type.bases ?? (type.base ? [type.base] : [])) {
      const parent = lookupType(name,type);
      if (!parent || seen.has(parent)) continue;
      if (sameType(parent,desiredClass,lookupType,type)) return true;
      // Repeatedly expanding generic cycles can produce a fresh closed type
      // at every edge. Apply the same depth limit as runtime inheritance.
      if (depth >= 63) throw new RangeError('Inheritance depth limit exceeded');
      seen.add(parent);
      queue.push({type:parent,depth:depth+1});
    }
  }
  return false;
}
