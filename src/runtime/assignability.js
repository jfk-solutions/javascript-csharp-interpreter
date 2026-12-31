import { canonical, nullableSyntax, projection } from './generics.js';
import { typeArguments } from './types.js';

const covariant = new Set(['IEnumerable','IReadOnlyList','IReadOnlyCollection']);
function collectionName(type) {
  return nullableSyntax(canonical(type))
    .replace(/(^|[<,(])(?:global::)?System\.Collections\.(?:Generic|Concurrent|Immutable)\./g,'$1')
    .replace(/(^|[<,(])(string|object)\?/g,'$1$2')
    .replace(/\]\?/g,']');
}

// Only interpreter-owned runtime tags describe a CLR collection. Two lists
// have the same JS storage even when their closed element types are unrelated.
// Keep qualified script names intact, including inside nested type arguments.
export function collectionAssignable(types,target,lookupType) {
  const desired = collectionName(target.replace(/\?$/,''));
  const kind = desired.slice(0,desired.indexOf('<'));
  const expected = typeArguments(desired);
  let closed = false;
  for (const type of types) {
    if (!type.endsWith('>') && !type.endsWith('>?')) continue;
    closed = true;
    const source = collectionName(type.replace(/\?$/,''));
    if (source === desired) return true;
    const args = source.startsWith(kind+'<') ? typeArguments(source) : projection(kind,source);
    if (!args || args.length !== expected.length) continue;
    if (args.every((value,i)=>{
      if (value === expected[i]) return true;
      const actual = lookupType(value), wanted = lookupType(expected[i]);
      const reference = actual ? !actual.recordStruct && ['class','record','interface'].includes(actual.kind)
        : value === 'string' || value.endsWith(']') || /^(List|Dictionary|HashSet)</.test(value);
      if (actual && actual === wanted) return reference || value.endsWith('?') === expected[i].endsWith('?');
      return reference && covariant.has(kind) &&
        (expected[i] === 'object' || scriptAssignable(actual,wanted,lookupType));
    })) return true;
  }
  if (closed) return false;
}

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
