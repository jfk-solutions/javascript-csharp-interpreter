import {convert, simple, typeArguments, typePath} from './types.js';
import {canonical,delegateSignature,lambdaOutput,nullableSyntax,projection,scalarType,widening} from './generics.js';
import {scriptAssignable} from './assignability.js';
import {callerInfo,callerDefault} from './caller-info.js';
import {prioritize} from './overload-priority.js';
import {inferOutType,isReference} from './references.js';
import {Thrown,makeException} from './errors.js';

import {blocked} from './blocked.js';
export {blocked};
export const own = (o,k) => o != null && !blocked.has(k) && Object.hasOwn(o,k);
export const read = value => ({get:()=>value});
// Constructor and init rights belong to one receiver and expire on return,
// even if a delegate retains a nested lexical scope.
export function withInitScope(frame,body) {
  const token = frame.initScope = {receiver:frame.receiver,owner:frame.declaring};
  try { return body(); }
  finally { token.receiver=null; }
}
export function scope(parent,receiver = parent?.receiver) {
  return {parent,receiver,owner:parent?.owner,declaring:parent?.declaring,bindings:new Map(),result:parent?.result,
    referenceResult:parent?.referenceResult,yields:parent?.yields,checked:parent?.checked,initScope:parent?.initScope};
}
const storedValue = Symbol('converted value');
export function replaceCell(ref,value,boxedType) {
  ref.set(value,storedValue);
  ref.boxedType = boxedType;
}
export function cell(value,type,convertValue = convert) {
  const ref = {type,direct:true,get:()=>value,set:(v,sourceType)=>{
    const next = sourceType === storedValue ? v : convertValue(v,ref.type,'implicit',false,sourceType);
    if (value && typeof value === 'object' && convertValue.overwrite?.(value,next,ref.type)) return;
    value = next;
  }};
  return ref;
}

// Each alias captures a location, even when its source is itself a ref
// variable. Redirecting one binding must leave earlier aliases untouched.
const destinations = new WeakMap();
export function aliasCell(type,target,readonly=false,copyValue) {
  const missing = ()=>{ throw new Thrown(makeException('NullReferenceException','Uninitialized reference')); };
  const binding = {type,readonly,get:missing,set:readonly ? undefined : missing};
  let location;
  Object.defineProperty(binding,'boxedType',{
    get:()=>location?.boxedType,
    set:hint=>{ if (!readonly && location) location.boxedType = hint; }
  });
  function pointTo(ref) {
    if (!readonly && !ref.set) throw new Error('Expected writable reference');
    const {get,set} = ref;
    // Capture the current destination, including when another alias rebinds.
    location = destinations.get(ref) ?? ref;
    destinations.set(binding,location);
    binding.get = readonly && copyValue ? ()=>copyValue(get(),type) : get;
    binding.set = readonly ? undefined : set;
  }
  if (target) pointTo(target);
  binding.rebind = ref=>{
    if (ref.type && type && ref.type!=='var' && type!=='var' &&
        bindingType(ref.type)!==bindingType(type))
      throw new TypeError('Incompatible reference type');
    pointTo(ref);
  };
  binding.fork = ()=>aliasCell(type,location,readonly,copyValue);
  return binding;
}
export function declare(locals,name,value,type,constant = false,convertValue) {
  if (locals.bindings.has(name)) throw new Error('Duplicate local ' + name);
  const ref = cell(value,type,convertValue);
  if (constant) {
    ref.constant = true;
    delete ref.set;
  }
  locals.bindings.set(name,ref);
  return ref;
}
export function hostReference(target,key,host,readonly = false) {
  if (!target || typeof target !== 'object' || blocked.has(key)) return;
  const descriptor = Object.getOwnPropertyDescriptor(target,key);
  if (!descriptor) return;
  if (readonly==='entry') readonly = !descriptor.set;
  return host.eventRef(target,descriptor) ?? {
    get() {
      const value = target[key];
      if (isReference(value)) throw new TypeError('References require ref or out parameters');
      return typeof value === 'function' ? host.bind(value,target) : value;
    },
    set(value) {
      if (readonly || (!descriptor.set && (!descriptor.writable || typeof descriptor.value === 'function')))
        throw new Error('Read-only member: ' + key);
      target[key] = value;
    }
  };
}

const hintsTag = Symbol.for('csharp.hints');
const arrayTag = Symbol.for('csharp.arrayType');
function objectSlot(type) {
  const name = builtins.has(type) ? type : simple(type);
  return name === 'object' || name === 'dynamic';
}

// Nullable<T> boxes its underlying T when it has a value. Keep this identity
// separate from the declared argument type used for static overload selection.
function boxedType(type) {
  if (type && !objectSlot(type) && type !== 'var') return nullableSyntax(type).replace(/\?$/,'');
}
const constantRanges = new Map(Object.entries({
  sbyte:[-128,127],byte:[0,255],short:[-32768,32767],ushort:[0,65535],
  uint:[0,4294967295],ulong:[0,0xffffffffffffffffn],nuint:[0,4294967295]
}));
const signedPreference = new Map([
  ['sbyte',['byte','ushort','uint','ulong']], ['short',['ushort','uint','ulong']],
  ['int',['uint','ulong']], ['long',['ulong']]
]);
function betterNumericTarget(a,b) {
  if (a.nullable && !b.nullable) return false;
  return a.type === b.type ? !a.nullable && b.nullable
    : widening.get(a.type)?.has(b.type) || signedPreference.get(a.type)?.includes(b.type);
}

const spanName = /^(?:System\.)?(ReadOnlySpan|Span)<(.+)>$/;

// Exact input types win before this comparison. With equal conversion costs
// a collection expression prefers either span over an array, and C# 14
// prefers the read-only view over the mutable view of the same elements.
function betterSpanTarget(left,right) {
  const a = spanName.exec(left);
  if (!a) return false;
  if (right.endsWith('[]')) return a[2]===right.slice(0,-2);
  const b = spanName.exec(right);
  return !!b && a[1]==='ReadOnlySpan' && b[1]==='Span' && a[2]===b[2];
}

// If the element types differ, compare the individual conversions first.
// In particular an exact int element beats a constant narrowed to short.
function betterCollectionElements(x,y) {
  const left = x.type.endsWith('[]') ? x.type.slice(0,-2) : spanName.exec(x.type)?.[2];
  const right = y.type.endsWith('[]') ? y.type.slice(0,-2) : spanName.exec(y.type)?.[2];
  if (!left || !right || left===right) return;
  let better = false;
  for (const element of x.elements) {
    if (typeof element!=='string') continue;
    const source = canonical(element);
    if (source===right) return false;
    if (source===left) better = true;
    else if (widening.has(source) && widening.has(left) && widening.has(right)) {
      if (betterNumericTarget({type:right},{type:left})) return false;
      if (betterNumericTarget({type:left},{type:right})) better = true;
    }
  }
  return better;
}

function spanRank(source,target,value,isType) {
  if (target===source) return 0;
  const [,kind,element] = spanName.exec(target);
  const inline = isType.inlineElement?.(value);
  if (inline) return canonical(inline)===element ? 1 : undefined;
  if (!source) return;
  if (source==='string' && target==='ReadOnlySpan<char>') return 1;
  if (source.endsWith('[]'))
    return referenceElement(source.slice(0,-2),element,isType) ? 1 : undefined;
  const span = spanName.exec(source);
  if (span && kind==='ReadOnlySpan' && referenceElement(span[2],element,isType)) return 1;
}

function referenceElement(source,target,isType,depth = 0) {
  if (source === target) return true;
  if (depth >= 64) throw new RangeError('Collection conversion depth limit');
  if (valueType(source,isType) || valueType(target,isType)) return false;
  if (target === 'object') return true;
  if (source.endsWith('[]') && target.endsWith('[]'))
    return referenceElement(source.slice(0,-2),target.slice(0,-2),isType,depth+1);
  const nested = collectionTarget(source,target,isType,depth+1);
  if (nested !== undefined) return nested;
  const lookup = isType.lookupType;
  return !!lookup && scriptAssignable(lookup(source),lookup(target),lookup);
}

// Undefined means no known projection. False means a known interface
// with incompatible arguments, even if the underlying JS array matches.
function collectionTarget(source,target,isType,depth = 0) {
  if (!source || !target.endsWith('>')) return;
  const parts = projection(simple(target),source);
  if (!parts) return;
  const args = typeArguments(target);
  if (parts.length !== args.length) return false;
  if (parts.every((type,i)=>type === args[i])) return true;
  if (parts.length === 1 && (source.endsWith('[]') ||
      ['IEnumerable','IReadOnlyList','IReadOnlyCollection'].includes(simple(target))))
    return referenceElement(parts[0],args[0],isType,depth);
  return false;
}

// For two applicable reference conversions C# prefers the target convertible
// to the other target. A shared subtype alone cannot order two interfaces.
function referenceTarget(x,y,isType) {
  if (x.definition || y.definition)
    return scriptAssignable(x.definition,y.definition,isType.lookupType);
  if (x.elements && y.elements && (spanName.test(x.type) || spanName.test(y.type))) {
    const better = betterCollectionElements(x,y);
    if (better!==undefined) return better;
  }
  if (x.type.endsWith('[]') && y.type.endsWith('[]')) {
    return referenceElement(x.target.slice(0,-2),y.target.slice(0,-2),isType);
  }
  if (x.type.endsWith('[]') && !x.elements && betterSpanTarget(y.type,x.type)) return true;
  if ((!y.type.endsWith('[]') || x.elements) && betterSpanTarget(x.type,y.type)) return true;
  return collectionTarget(x.type,y.type,isType);
}

// simple() deliberately returns the open type name for CLR dispatch. Binding
// also needs the arguments, including those of nested constructed types.
function bindingType(name) {
  if (builtins.has(name)) return name;
  // Tuple labels name fields at the access site, not distinct CLR types.
  if (name.includes('(')) {
    name = name.replace(/ [\p{L}\p{M}\p{N}_]+(?=[,)])/gu,'');
    if (name.startsWith('(')) return canonical(name.replace(/\?$/,''));
  }
  const start = name.indexOf('<');
  if (start < 0) return simple(name);
  return simple(name) + canonical(name.slice(start).replace(/\?$/,''));
}

const valueTypes = new Set([...widening.keys(),'bool','Guid','DateTime','DateTimeOffset','TimeSpan',
  'DateOnly','TimeOnly','ValueTuple','KeyValuePair','Index','Range']);
const builtins = new Set([...valueTypes,'object','dynamic','string']);
const delegateTarget = /^(?:Action|Func|Predicate|Comparison|Converter)(?:<|$)/;
function declaration(name,isType,owner) {
  if (name==='Index' || name==='Range') return isType.lookupType?.(name,owner);
  if (builtins.has(name) || name.endsWith(']') || name.startsWith('(')) return;
  return isType.lookupType?.(name,owner);
}

// Keep CLR keyword aliases, but never erase a script declaration's namespace
// when comparing identity, including arrays and by-reference arguments.
function identity(name,isType,owner,cls) {
  if (builtins.has(name)) return name;
  if (arguments.length < 4) cls = declaration(name,isType,owner);
  if (name.endsWith(']') || name.endsWith(']?')) {
    const raw = name.replace(/\?$/,'');
    const suffix = raw.match(/(?:\[,*\])+$/)?.[0];
    if (suffix) {
      const element = raw.slice(0,-suffix.length);
      return identity(element,isType,owner) + (element.endsWith('?') ? '?' : '') + suffix;
    }
  }
  const type = cls && isType.fullName ? isType.fullName(cls) : bindingType(name);
  if (!type.includes('<') || !isType.fullName) return type;
  // A collection or delegate argument may use a local alias or import even
  // when its outer declaration belongs to the CLR.
  let budget = 1_000_000;
  return type.replace(/([<,])([_\p{L}][\p{L}\p{M}\p{N}_.]*)(?=[>,?[\]])/gu,(_,prefix,arg)=>{
    const nested = declaration(arg,isType,owner);
    if (!nested) return prefix+arg;
    const resolved = isType.fullName(nested);
    if ((budget -= resolved.length) < 0) throw new RangeError('Generic substitution limit');
    return prefix+resolved;
  });
}
export function valueType(name,isType) {
  if (!name || /\]\??$/.test(name)) return false;
  if (valueTypes.has(simple(name)) || name.startsWith('(')) return true;
  const cls = isType.lookupType?.(name);
  return cls?.kind === 'struct' || cls?.kind === 'union' || cls?.kind === 'enum' || !!cls?.recordStruct;
}

function argumentType(value,declared,scriptType,isType,owner) {
  if (declared && declared !== 'var' && declared !== 'dynamic') return identity(declared,isType,owner);
  const scalar = scalarType(value);
  if (scalar) return scalar;
  const type = scriptType?.(value);
  if (type && isType.fullName) return isType.fullName(type);
  if (type?.closedTypes?.length) return bindingType(type.name+'<'+type.closedTypes.join(',')+'>');
  if (type) return type.name;
  const registered = isType.hostTypes?.get(value)?.[0];
  if (registered?.includes('<')) return bindingType(registered);
}

// A ref or out argument names the storage type. Dynamic storage is object,
// never a wildcard. Keep var reserved for script-side out inference.
function referenceName(name,isType,owner) {
  const expanded = isType.expand?.(name,owner) ?? name.replace(/^global::/,'');
  return nullableSyntax(expanded).replace(/(^|[<,(])dynamic(?=$|[>,?[\]])/g,'$1object');
}

const clrRefNames = new Map([
  ['System',new Set([...valueTypes,'Action','Func','Predicate','Comparison','Converter','EventHandler',
    'Exception','Type','Array','Delegate','Tuple','IComparable','IEquatable','Span','ReadOnlySpan'])],
  ['System.Collections.Generic',new Set(['List','IList','ICollection','IEnumerable','IEnumerator',
    'IReadOnlyList','IReadOnlyCollection','Dictionary','IDictionary','IReadOnlyDictionary','HashSet',
    'ISet','IReadOnlySet','KeyValuePair','Queue','Stack','Comparer','EqualityComparer','IComparer','IEqualityComparer'])],
  ['System.Threading.Tasks',new Set(['Task','ValueTask'])]
]);

// Value dispatch can use simple CLR names as a fallback. With references
// that would allow e.g. Vendor.Int32 to bind to writable System.Int32 storage.
// Preserve unknown qualifiers even for array and constructed types.
function referenceIdentity(name,isType,owner,cls = declaration(name,isType,owner)) {
  const type = identity(name,isType,owner,cls);
  if (cls || !name.includes('.') || name.startsWith('(')) return type;
  const raw = name.replace(/(?:\[,*\])+\??$/,'');
  const outer = raw.split('<',1)[0];
  const key = outer.replace(/\?$/,'');
  const dot = key.lastIndexOf('.');
  if (dot<0 || canonical(key)!==key || raw!==name && declaration(raw,isType,owner) ||
      clrRefNames.get(key.slice(0,dot))?.has(key.slice(dot+1)))
    return type;
  return key + type.slice(simple(key).length);
}

// Explicit lambda parameters and explicit return types require identity,
// unlike the implicit conversions permitted for values returned by the body.
function lambdaRank(lambda,signature,isType,owner,locals,targetOwner) {
  const {args,result,modifiers} = signature;
  if (lambda.omittedParameters) {
    if (modifiers?.includes('out')) return;
  } else if (lambda.params.length !== args.length) return;
  for (let i=0;i<args.length;i++) {
    const type = lambda.types?.[i];
    if (type && identity(type,isType,owner) !== identity(args[i],isType,targetOwner)) return;
    const mode = lambda.modifiers?.[i] ?? null;
    const expected = modifiers?.[i] ?? null;
    if (!lambda.omittedParameters &&
        (mode==='params' ? null : mode) !== (expected==='params' ? null : expected)) return;
  }
  const output = lambdaOutput(lambda,args,isType.tick,owner,isType,locals);
  if (!output) return 1;
  const source = identity(output,isType,owner), target = identity(result,isType,targetOwner);
  if (source === target) return 0;
  if (lambda.result || source === 'void') return;
  if (target === 'void') {
    // An expression invocation, assignment or construction may discard its result.
    if (lambda.body.kind === 'return' && ['call','new','assign','postfix','unary'].includes(lambda.body.expr?.kind))
      return 1;
    return;
  }
  if (widening.has(source) && widening.has(target))
    return widening.get(source).has(target) ? 1 : undefined;
  if (builtins.has(source) && builtins.has(target) && !objectSlot(target)) return;
  return 1;
}

// Lower ranks are better. Unknown wrapper types are opaque, so a host can
// keep passing untyped objects to methods declared against its interfaces.
function conversion(value,source,target,type,isType,hint,nullableSource,nullableTarget,definition) {
  const declared = hint?.type;
  const allowed = isType.hostTypes?.get(value);
  if (allowed?.includes(target.replace(/\?$/,'')))
    return allowed[0] === target.replace(/\?$/,'') ? 0 : 1;
  if (!definition && spanName.test(target)) return spanRank(source,type,value,isType);
  if (definition && source && (!nullableSource || nullableTarget)) {
    // A variable declared as Base is not implicitly convertible to Derived,
    // even if its current value happens to be an instance of Derived.
    const from = isType.lookupType(declared && !['dynamic','var'].includes(declared) ? declared : source,hint?.typeOwner);
    if (from) {
      if (from === definition) return nullableTarget ? 1 : 0;
      if (scriptAssignable(from,definition,isType.lookupType)) return 1;
      return;
    }
    if (source === 'string' || valueTypes.has(source)) return;
  }
  // Distinct closed instantiations of the same generic type are not
  // interchangeable. In particular, both may be backed by JS arrays.
  const projected = !definition ? collectionTarget(source,type,isType) : undefined;
  if (projected === false) return;
  if (!projected && source?.includes('<') && type.includes('<') && simple(source) === simple(type) &&
      source !== type) return;
  if (!source && value != null && typeof value === 'object' && type !== 'object' && type !== 'dynamic' &&
      !isType(value,target)) {
    if (isType.hostConversions?.get(value)) return 2;
    if (allowed || !/^(?:Action|Func|Task|ValueTask)$/.test(simple(target))) return;
  }
  if (nullableSource && !nullableTarget && valueType(target,isType)) return;
  if (source && source === type) return nullableTarget && !nullableSource ? 1 : 0;
  // Priority only orders applicable signatures. A JS array can back both
  // List<T> and T[], but neither converts implicitly to the other. A
  // collection expression, in contrast, is target typed by the call.
  if (!definition && !projected && !hint?.collectionLiteral) {
    if (source?.endsWith('[]') && type.startsWith('List<') && type.endsWith('>') ||
        type.endsWith('[]') && source?.startsWith('List<') && source.endsWith('>')) return;
    const scalar = valueTypes.has(source) || source === 'string';
    if (scalar && delegateTarget.test(type)) return;
    if ((scalar || hint?.lambda) && (type === 'Guid' || type.endsWith('>') && projection('IEnumerable',type))) return;
  }
  if (!definition && value != null && (type==='Range' || type==='Index'))
    return type==='Index' && source==='int' ? 1 : undefined;
  if (type.endsWith('[]') && source?.endsWith('[]'))
    return referenceElement(source.slice(0,-2),type.slice(0,-2),isType) ? 1 : undefined;
  if (type === 'object' || type === 'dynamic') return 3;
  if (value == null) {
    if (!nullableTarget && valueType(target,isType)) return;
    if (source && !nullableSource && nullableTarget) return;
    if (nullableSource && !(nullableTarget && widening.get(source)?.has(type))) return;
    if (type === 'string' && source && isType.lookupType?.(declared ?? source)) return;
    return 1;
  }
  if (widening.has(type)) {
    if (widening.get(source)?.has(type)) return 1;
    // Host values and discriminated union payloads can arrive boxed.
    // A declared object overload still wins over this runtime fallback.
    if (source === 'object' && isType(value,target)) {
      if (typeof value === 'bigint' && scalarType(value) === 'object') return;
      return 2;
    }
    const range = constantRanges.get(type);
    if (range && (!hint || hint.constant) && (source === 'int' || source === 'long' && type === 'ulong')
        && value >= range[0] && value <= range[1]) return 1;
    return;
  }
  if (type === 'string' && source === 'char') return;
  if (projected) return 1;
  if (isType(value,target)) return 1;
  if (type === 'string' || type === 'bool' || type === 'DateTime' || type.endsWith('[]')) return;
  // A concrete script conversion target must not fall through as an erased
  // alias. An explicit-only operator is inapplicable at an ordinary call.
  const destination = isType.userConversion && isType.lookupType?.(target);
  if (destination?.kind === 'union') return;
  if (destination?.methods) {
    const convertsToTarget = m=>/^(?:implicit|explicit) operator /.test(m.name) && bindingType(m.result) === type;
    if (destination.methods.some(convertsToTarget) ||
        isType.lookupType(declared ?? source)?.methods?.some(convertsToTarget)) return;
  }
  // Erased type parameters, delegates, enum constants and host-defined aliases.
  return 2;
}

function elementType(type,isType,owner) {
  type = type.replace(/\?$/,'');
  if (type.endsWith('[]')) return type.slice(0,-2);
  // The iteration type can differ from a custom collection's own generic
  // arguments, or be supplied by a non-generic class implementing IEnumerable<T>.
  const cls = isType?.lookupType?.(type,owner);
  if (cls?.attributes?.length) {
    const builder = isType.collectionBuilder?.(type,owner);
    if (builder) return builder.element;
  }
  const sequence = cls?.bases?.find(base=>simple(base)==='IEnumerable' && base.includes('<'));
  return typeArguments(sequence ?? type)[0] ?? 'object';
}

// A single collection may itself be one expanded element. Resolve the
// normal form first, including array covariance and typed nulls.
function singleParamsElement(target,declared,value,isType) {
  const array = target.replace(/\?$/,'');
  if (array.endsWith('>')) {
    const kind = simple(array);
    if (spanName.test(array) && declared && spanRank(bindingType(declared),bindingType(array),value,isType)!=null)
      return false;
    if (kind === 'List' || kind === 'HashSet') {
      if (declared && declared !== 'var' && declared !== 'dynamic') {
        const type = declared.replace(/\?$/,'');
        if (type.endsWith(']') || simple(type) !== kind) return true;
        if (!type.includes('<') || bindingType(type) === bindingType(array)) return false;
        return value == null || !isType(value,array,declared);
      }
      if (value == null) return false;
      if (kind === 'List' && Array.isArray(value) && value[arrayTag]) return true;
      return !isType(value,array,declared);
    }
  }
  if (!array.endsWith('[]') && value != null && isType(value,array,declared)) return false;
  if (value !== null && !Array.isArray(value)) return true;
  if (!array.endsWith('[]')) return false;
  const element = elementType(array);
  if (declared && declared !== 'var' && declared !== 'dynamic') {
    const type = declared.replace(/\?$/,'');
    if (!type.endsWith('[]')) return true;
    if (type === array) return false;
    return !referenceElement(bindingType(type.slice(0,-2)),bindingType(element),isType);
  }
  return Array.isArray(value) && !isType(value,array,declared);
}

export function candidate(method,args,names,isType,scriptType,owner) {
  const declaringType = owner;
  owner = method.lexical ?? owner;
  // An unclosed template did not acquire all its type arguments. It cannot
  // compete with a real overload using an erased T as a catch-all.
  if (method.generic?.length && !method.closedTypes) return;
  const params = method.parameters;
  const last = params.length - 1;
  const rest = params[last]?.modifier === 'params';
  if (!rest && args.length > params.length) return;
  const values = [], supplied = new Set(), conversions = [];
  const hints = args[hintsTag];
  let displaced = false, expanded = false, sourceTypes, boxes, collectionElements, runtimeFallback = false;
  for (let i=0;i<args.length;i++) {
    const value = args[i], name = names?.[i], hint = hints?.[i];
    if (displaced && !name) return;
    // Callers see the defining partial declaration. bind() still declares
    // the implementation's own parameter names inside the method body.
    const index = name ? params.findIndex(p=>(p.definitionName ?? p.name) === name) : rest ? Math.min(i,last) : i;
    if (index < 0 || (supplied.has(index) && (!expanded || name))) return;
    if (name && i !== index) displaced = true;
    const param = params[index];
    let target = nullableSyntax(param.type);
    const byRef = isReference(value);
    const dynamicType = !byRef && hint?.type === 'dynamic' && !scriptType?.(value) && boxedType(hint.boxedType);
    const raw = hint?.type ?? (byRef ? value.type : undefined);
    const declared = byRef && raw ? referenceName(raw,isType,hint?.typeOwner) : dynamicType || nullableSyntax(raw);
    if (byRef) target = referenceName(param.type,isType,owner);
    const nullableSource = !!declared?.endsWith('?') && valueType(declared,isType);
    const mode = hint?.modifier ?? (byRef ? value.modifier : undefined);
    const readOnly = param.modifier === 'in' || param.readonly;
    if (mode === 'in' && !readOnly || mode === 'out' && param.modifier !== 'out' ||
        mode === 'ref' && !readOnly && param.modifier !== 'ref') return;
    if (byRef && !['ref','out','in'].includes(param.modifier)) return;
    if (!byRef && !readOnly && ['ref','out'].includes(param.modifier)) return;
    if (rest && index === last) {
      if (args.length > params.length || value === null && nullableSource ||
          singleParamsElement(target,declared,value,isType)) {
        // A named params argument may be one expanded element. It cannot
        // name a pack followed by more positional elements.
        if (name && args.length>params.length) return;
        if (!expanded) values[last] = [];
        expanded = true;
        target = elementType(target,isType,owner);
      }
    }
    const source = byRef && declared && declared!=='var'
      ? referenceIdentity(declared,isType,hint?.typeOwner)
      : argumentType(value,declared,scriptType,isType,hint?.typeOwner);
    const definition = declaration(target,isType,owner);
    const type = byRef ? referenceIdentity(target,isType,owner,definition) : identity(target,isType,owner,definition);
    const nullableTarget = target.endsWith('?') && valueType(target,isType);
    if (byRef && source && (source !== type || nullableSource !== nullableTarget)) return;
    const signature = !byRef && hint?.lambda && delegateSignature(target,isType.lookupType,owner);
    // A literal has no independent collection type. Keep its evaluated
    // elements until the winning method's parameter is materialized.
    const builder = !expanded && !byRef && hint?.collectionLiteral && Array.isArray(value) &&
      definition && isType.collectionBuilder?.(target,owner);
    if (builder) (collectionElements ??= [])[index] = builder.element;
    let rank = byRef ? 0 : builder ? 1 : signature ? lambdaRank(hint.lambda,signature,isType,hint.lambdaOwner,isType.lambdaLocals?.(value),owner)
      : conversion(value,source,target,type,isType,hint,nullableSource,nullableTarget,definition);
    if (rank == null) {
      if (signature) return;
      // Probe applicability only. The selected method's local bindings run
      // conversions, so rejected or ambiguous calls cannot trigger user code.
      const sourceType = declared ?? source;
      if (!isType.userConversion?.(value,target,'implicit',false,sourceType)) return;
      rank = 2;
    } else if (source === 'object' && !objectSlot(type) && !byRef) {
      // Allow legacy boxed payloads if no statically applicable overload
      // exists. OverloadResolutionPriority must never force an unboxing.
      runtimeFallback = true;
    }
    if (declared || source) {
      const sourceType = declared ?? source;
      // Preserve source types across argument reordering and params packing.
      // A JS number alone cannot distinguish e.g. 1U from 1.
      sourceTypes ??= [];
      if (expanded) (sourceTypes[last] ??= [])[values[last].length] = sourceType;
      else sourceTypes[index] = sourceType;
    }
    if (hint?.boxedType && objectSlot(target)) {
      boxes ??= [];
      if (expanded) (boxes[last] ??= [])[values[last].length] = hint.boxedType;
      else boxes[index] = hint.boxedType;
    }
    conversions.push({rank,type,target,definition,index,nullable:nullableTarget,implicitIn:readOnly && !mode,
      elements:hint?.collectionElementTypes});
    let bound = value;
    if (readOnly && !mode && source === type && nullableSource === nullableTarget && isReference(hint?.location))
      bound = hint.location;
    if (source === 'char' && typeof value === 'string' && widening.get('char').has(type)) {
      bound = value.charCodeAt(0);
    }
    // Expanded params elements never pass through a typed local. Apply the
    // same numeric conversion here without invoking host object conversions.
    if (typeof bound === 'bigint' && widening.has(type) || typeof bound === 'number' && type === 'decimal')
      bound = convert(bound,type);
    if (expanded) values[last].push(bound);
    else values[index] = bound;
    supplied.add(index);
  }
  if (rest && !supplied.has(last)) {
    expanded = true;
    values[last] = [];
    supplied.add(last);
  }
  const defaults = supplied.size < params.length;
  if (defaults && params.some((p,i)=>!supplied.has(i) && !p.init)) return;
  const caller = defaults ? callerInfo(args,params) : undefined;
  return {method,values,supplied,conversions,expanded,sourceTypes,boxes,isType,defaults,caller,declaringType,collectionElements,runtimeFallback};
}

// When inference produced equivalent parameter lists, compare their original
// declarations. Box<T[]> is more specific than Box<U> even when U = int[].
// Match by argument position so named calls and expanded params work too.
function moreSpecific(a,b) {
  const left = a.template, right = b.template;
  if (!left || !right) return false;
  function formal(method,selection,index) {
    const p = method.parameters[selection.conversions[index].index];
    return nullableSyntax(selection.expanded && p.modifier === 'params' ? elementType(p.type) : p.type);
  }
  const pending = a.conversions.map((_,i)=>[formal(left,a,i),formal(right,b,i)]);
  let wins = false;
  while (pending.length) {
    const [x,y] = pending.pop();
    const xParam = left.generic.includes(x), yParam = right.generic.includes(y);
    if (xParam && !yParam) return false;
    if (yParam && !xParam) wins = true;
    if (xParam || yParam) continue;
    const suffix = x.match(/(?:\[,*\]|\?)$/)?.[0];
    if (suffix && y.endsWith(suffix)) {
      pending.push([x.slice(0,-suffix.length),y.slice(0,-suffix.length)]);
    } else if (x.includes('<') && y.includes('<')) {
      const xs = typePath(x).flatMap(p=>p.args), ys = typePath(y).flatMap(p=>p.args);
      if (xs.length === ys.length) xs.forEach((part,i)=>pending.push([part,ys[i]]));
    }
  }
  return wins;
}

// Compare each argument independently. A better conversion on one argument
// cannot compensate for a worse conversion on a different argument.
function better(a,b) {
  let wins = false, equivalent = true, betterMode = false, worseMode = false;
  for (let i=0;i<a.conversions.length;i++) {
    const x = a.conversions[i], y = b.conversions[i];
    const distinct = x.type !== y.type || x.nullable !== y.nullable || x.definition !== y.definition;
    if (distinct) equivalent = false;
    if (x.rank > y.rank) return false;
    if (x.rank < y.rank) wins = true;
    else if (distinct) {
      const xy = betterNumericTarget(x,y) || referenceTarget(x,y,a.isType);
      const yx = betterNumericTarget(y,x) || referenceTarget(y,x,a.isType);
      if (yx && !xy) return false;
      if (xy && !yx) wins = true;
    }
    if (x.implicitIn && !y.implicitIn) worseMode = true;
    if (y.implicitIn && !x.implicitIn) betterMode = true;
  }
  if (wins || !equivalent) return wins;
  const genericA = !!a.method.generic?.length, genericB = !!b.method.generic?.length;
  if (genericA !== genericB) return !genericA;
  if (a.expanded !== b.expanded) return !a.expanded;
  if (a.expanded && a.method.parameters.length !== b.method.parameters.length)
    return a.method.parameters.length > b.method.parameters.length;
  if (a.expanded) {
    const left = canonical(a.method.parameters.at(-1).type);
    const right = canonical(b.method.parameters.at(-1).type);
    if (betterSpanTarget(left,right)) return true;
    if (betterSpanTarget(right,left)) return false;
  }
  if (a.defaults !== b.defaults) return !a.defaults;
  if (genericA && moreSpecific(a,b)) return true;
  return betterMode && !worseMode;
}

export function select(methods,args,names,isType,scriptType,owner) {
  const name = methods[0]?.name ?? 'constructor';
  if (methods.length === 1) {
    const match = candidate(methods[0],args,names,isType,scriptType,owner);
    if (match) return match;
    throw new Error('Unknown method or wrong argument count: ' + name);
  }
  const candidates = [];
  for (const method of methods) {
    const match = candidate(method,args,names,isType,scriptType,owner);
    if (match) candidates.push(match);
  }
  return choose(candidates,name);
}
export function choose(candidates,name) {
  if (candidates.length > 1 && candidates.some(c=>c.runtimeFallback) && candidates.some(c=>!c.runtimeFallback))
    candidates = candidates.filter(c=>!c.runtimeFallback);
  if (candidates.length > 1) candidates = prioritize(candidates);
  if (candidates.length === 1) return candidates[0];
  if (!candidates.length) throw new Error('Unknown method or wrong argument count: ' + name);
  const best = candidates.reduce((x,y)=>better(y,x) ? y : x);
  if (candidates.some(other=>other !== best && !better(best,other)))
    throw new Error('Ambiguous method invocation: ' + name);
  return best;
}

export function bind(locals,selection,evaluate,define = declare) {
  const {method,values,supplied} = selection;
  for (let i=0;i<method.parameters.length;i++) {
    const {name,type,init,modifier,readonly} = method.parameters[i];
    const provided = selection.defaults === false || supplied.has(i);
    const info = !provided && selection.caller ? callerDefault(selection,i) : undefined;
    const value = provided ? values[i] : info ?? evaluate(init,locals,type);
    if (isReference(value)) {
      if (modifier === 'out') inferOutType(value,type);
      locals.bindings.set(name,aliasCell(type,value,readonly || modifier === 'in',define.copyValue));
    } else {
      const element = selection.expanded && modifier === 'params' && define !== declare
        ? elementType(type,selection.isType,locals.owner) : selection.collectionElements?.[i];
      const source = info == null ? selection.sourceTypes?.[i] : typeof info === 'number' ? 'int' : 'string';
      const boxes = selection.boxes?.[i];
      // HashSet<object> needs boxed identities before inserting an element:
      // boxed Int32(1) and UInt32(1) must not collapse to the same key.
      const elementBoxes = element && objectSlot(element)
        ? value.map((_,j)=>boxedType(boxes?.[j] ?? source?.[j])) : undefined;
      const ref = define(locals,name,value,type,false,element,source,elementBoxes);
      if (element && /\[\]\??$/.test(type)) {
        Object.defineProperty(ref.get(),arrayTag,{value:type.replace(/\?$/,'')});
      } else if (value != null && objectSlot(type)) {
        ref.boxedType = boxedType(boxes ?? source);
      }
      if (readonly || modifier === 'in') {
        delete ref.set;
        if (define.copyValue) {
          const get = ref.get;
          ref.get = ()=>define.copyValue(get(),type);
        }
      }
    }
  }
}
