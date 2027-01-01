import {simple,typePath,typeArguments,canonicalToken} from './types.js';
import {promotion} from './integral.js';
import {isReference} from './references.js';
import {isTuple,tupleField,tupleFields,tupleSlot} from './tuples.js';
import {isDecimal} from '../decimal.js';
import {anonymousType,anonymousField} from './anonymous-types.js';

// Overload conversion and inference must agree on implicit numeric widening.
export const widening = new Map(Object.entries({
  sbyte:'short int long nint float double decimal',
  byte:'short ushort int uint long ulong nint nuint float double decimal',
  short:'int long nint float double decimal',
  ushort:'int uint long ulong nint nuint float double decimal',
  char:'ushort int uint long ulong nint nuint float double decimal',
  int:'long nint float double decimal', uint:'long ulong nuint float double decimal',
  nint:'long float double decimal', nuint:'ulong float double decimal',
  long:'float double decimal', ulong:'float double decimal',
  float:'double', double:'', decimal:''
}).map(([name,targets])=>[name,new Set(targets.split(' ').filter(Boolean))]));

export function canonical(type) {
  if (typeof type !== 'string') throw new TypeError('Expected a type name');
  if (/^[\w.]+$/.test(type)) return canonicalToken(type);
  return type.replace(/[\w.]+/g,canonicalToken);
}

// Keep both spellings equivalent during inference, including when a nullable
// type is nested inside a collection, an array or another constructed type.
// The open definition Nullable<> is not a constructed nullable value.
export function nullableSyntax(type) {
  if (!type?.includes('Nullable<')) return type;
  const stack = [];
  return type.replace(/[\w.]+<?|[<>]/g,(token,index)=>{
    if (token === '>') return stack.pop() ? '?' : token;
    if (!token.endsWith('<')) return token;
    const nullable = (token === 'Nullable<' || token === 'System.Nullable<') &&
      type[index+token.length] !== '>';
    stack.push(nullable);
    return nullable ? '' : token;
  });
}

export function scalarType(value) {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'bigint') {
    if (value < -0x8000000000000000n || value > 0xffffffffffffffffn) return 'object';
    return value > 0x7fffffffffffffffn ? 'ulong' : 'long';
  }
  if (typeof value === 'number') return !Number.isSafeInteger(value) ? 'double'
    : value >= -2147483648 && value <= 2147483647 ? 'int' : 'long';
  if (isDecimal(value)) return 'decimal';
  if (value instanceof Date) return 'DateTime';
}

// Lower-bound inference chooses one of the supplied types. In particular,
// int and uint alone do not infer long, but int, uint and long do.
function bestBound(bounds) {
  if (!bounds?.size) return;
  if (bounds.size === 1) return bounds.values().next().value;
  if (bounds.has('object')) return 'object';
  const choices = [...bounds];
  // T can be lifted to T? for any value type, including a script struct.
  if (choices.length === 2) {
    const lifted = choices.find(type=>type.endsWith('?') && bounds.has(type.slice(0,-1)));
    if (lifted) return lifted;
  }
  if (choices.every(type=>widening.has(type.replace(/\?$/,'')))) {
    const lifted = choices.some(type=>type.endsWith('?'));
    return choices.find(type=>{
      if (lifted && !type.endsWith('?')) return false;
      const target = simple(type);
      return choices.every(other=>simple(other) === target || widening.get(simple(other)).has(target));
    });
  }
}

const dictionaries = new Set(['Dictionary','SortedList','SortedDictionary','ConcurrentDictionary',
  'ImmutableDictionary','IDictionary','IReadOnlyDictionary']);
const sequenceInterfaces = new Map(Object.entries({
  IEnumerable:'List IList IReadOnlyList ICollection IReadOnlyCollection IEnumerable HashSet ISet IReadOnlySet Stack Queue ConcurrentQueue BlockingCollection',
  ICollection:'List IList HashSet ISet',
  IReadOnlyCollection:'List IReadOnlyList HashSet IReadOnlySet Stack Queue ConcurrentQueue BlockingCollection',
  IList:'List', IReadOnlyList:'List', ISet:'HashSet', IReadOnlySet:'HashSet',
}).map(([name,sources])=>[name,new Set(sources.split(' '))]));

// Return the type arguments as seen through the declared interface.
export function projection(target,source) {
  const kind = simple(source);
  if (target === 'IEnumerable' && kind === 'string') return ['char'];
  if (source.endsWith('[]') && ['IEnumerable','IList','IReadOnlyList','ICollection','IReadOnlyCollection'].includes(target))
    return [source.slice(0,-2)];
  const args = typeArguments(source);
  if (dictionaries.has(kind) && args.length === 2) {
    if (target === 'IDictionary' && kind !== 'IReadOnlyDictionary' ||
        target === 'IReadOnlyDictionary' && kind !== 'IDictionary') return args;
    if (target === 'IEnumerable' || target === 'ICollection' && kind !== 'IReadOnlyDictionary' ||
        target === 'IReadOnlyCollection' && kind !== 'IDictionary')
      return ['KeyValuePair<' + args.join(',') + '>'];
  }
  if (args.length === 1 && sequenceInterfaces.get(target)?.has(kind)) return args;
}

const collectionKinds = new Set(['IEnumerable','Span','ReadOnlySpan','ImmutableArray','SortedSet',
  'LinkedList','ConcurrentStack']);

// Span inference applies to a method argument, not to an arbitrary nested
// generic conversion. A string converts to ReadOnlySpan<char> but cannot
// by itself infer T for ReadOnlySpan<T>.
const spanType = /^(?:global::)?(?:System\.)?(ReadOnlySpan|Span)<(.+)>$/;
function spanInput(formal,actual) {
  const target = spanType.exec(formal);
  if (!target || !actual) return;
  const source = actual.replace(/\?$/,'');
  if (source.endsWith('[]')) return source.slice(0,-2);
  if (target[1] === 'ReadOnlySpan') {
    const span = spanType.exec(source);
    if (span?.[1] === 'Span') return span[2];
  }
}

function collectionElement(type) {
  if (!type) return;
  type = type.replace(/\?$/,'');
  if (type.endsWith('[]')) return type.slice(0,-2);
  if (collectionKinds.has(simple(type))) return typeArguments(type)[0];
  return projection('IEnumerable',type)?.[0];
}

// Keep nested literals target-typed. Each spread contributes its declared
// iteration type even when the sequence is empty. Never enumerate it here.
export function collectionElementTypes(p,items,locals) {
  return items.map(item=>{
    p.tick();
    if (item.kind === 'array') return collectionElementTypes(p,item.items,locals);
    const spread = item.kind === 'unary' && item.op === '..';
    const node = spread ? item.arg : item;
    if (node.kind === 'new' && node.name === '[]' && node.init) {
      const inputs = collectionElementTypes(p,node.init,locals).filter(t=>typeof t === 'string');
      const element = bestBound(new Set(inputs));
      return element && (spread ? element : element+'[]');
    }
    const type = p.staticHint(node,locals)?.type;
    return spread ? collectionElement(type) ?? p.collectionBuilder?.(type,locals.owner)?.element : type;
  });
}

// Delegate parameters need not be in the same order as the type arguments.
// Closed script declarations already have a substituted Invoke signature.
export function delegateSignature(type,lookupType,owner) {
  if (!type) return;
  const cls = lookupType?.(type,owner);
  if (cls?.kind === 'delegate') {
    const invoke = cls.methods.find(m=>m.name === 'Invoke');
    return {args:invoke.parameters.map(p=>p.type),result:invoke.result,
      modifiers:invoke.parameters.map(p=>p.modifier)};
  }
  if (cls) return;
  const args = typeArguments(type);
  switch (simple(type)) {
    case 'Func': case 'Converter': if (args.length) return {args,result:args.pop()}; break;
    case 'Action': return {args,result:'void'};
    case 'Predicate': return {args,result:'bool'};
    case 'Comparison': if (args.length === 1) return {args:[args[0],args[0]],result:'int'}; break;
  }
}

function outCall(expr) {
  if (expr?.kind === 'unary' && expr.op === '!') expr = expr.arg;
  if (expr?.kind === 'call' && expr.args.some(arg=>arg.kind === 'out')) return expr;
}

// Infer only from syntax and parameter types. Never execute a lambda, a host
// getter or an arbitrary conversion to decide which overload to invoke.
const captured = Symbol('captured locals');
function capturedSlot(params,name,tick) {
  for (let frame=params.get(captured);frame;frame=frame.parent) {
    tick();
    const slot = frame.bindings.get(name);
    if (slot) return slot;
  }
}

// Keep inferred out declarations private to this probe. The caller's
// bindings supply declared types only and are never read as values.
export function inferExpressionType(node,locals,tick,scope,isType) {
  return expressionType(node,new Map([[captured,locals]]),tick,scope,isType);
}

function tupleType(fields) {
  if (!fields.every(Boolean)) return;
  if (fields.reduce((length,type)=>length+type.length+1,1)>1_000_000)
    throw new RangeError('Tuple type limit');
  return '('+fields.join(',')+')';
}

// A tuple literal has no declared outer type. Its interpreter-owned slots
// retain narrower and wider scalar types even when JS represents both by
// numbers. Only inspect a nested tuple when the outer slot has no type.
function literalTuple(value,tick,formal,infer,depth=0) {
  if (!isTuple(value)) return;
  if (depth>=64) throw new RangeError('Tuple inference depth limit');
  const params = tupleFields(formal);
  if (params && params.length!==value.length) return;
  const fields = [];
  for (let i=0;i<value.length;i++) {
    tick();
    const target = params?.[i].type;
    const type = tupleSlot(value,'Item'+(i+1))?.type ??
      literalTuple(Object.getOwnPropertyDescriptor(value,i)?.value,tick,target,infer,depth+1);
    // Even when a null literal prevents a natural tuple type, the other
    // positions can still contribute bounds to a tuple-shaped parameter.
    if (!target) fields.push(type);
    else if (type) infer(target,canonical(type));
  }
  if (!params) return tupleType(fields);
}

function expressionType(node,params,tick,scope,isType) {
  if (!node) return;
  tick();
  const read = child=>expressionType(child,params,tick,scope,isType);
  switch (node.kind) {
    case 'literal': return node.numericType ?? scalarType(node.value);
    case 'tuple': return tupleType(node.items.map(read));
    case 'interpolate': return node.utf8 ? 'ReadOnlySpan<byte>' : 'string';
    case 'name': {
      if (node.global || node.aliasRoot) return;
      if (node.receiver) {
        const owner = params.get(captured)?.declaring ?? scope;
        if (owner) return node.name === 'base' ? owner.base : isType?.fullName?.(owner);
        return;
      }
      if (params.has(node.name)) return params.get(node.name);
      const slot = capturedSlot(params,node.name,tick);
      if (slot) return slot.type === 'var' ? undefined : slot.type;
      return isType?.lambdaMember?.(node,undefined,scope,isType);
    }
    // Keep heterogeneous range variables distinct across transparent rows.
    case 'array': {
      if (!node.queryRow) break;
      const fields = node.items.map(read);
      if (fields.reduce((n,t)=>n+(t?.length ?? 0),0)>1000000)
        throw new RangeError('Query row type limit');
      return '#row<'+fields.join(',')+'>';
    }
    case 'new': return node.anonymous ? anonymousType(node,read) : node.name;
    case 'cast': case 'default': return node.name;
    case 'is': return 'bool';
    case 'typeof': return 'Type';
    case 'assign': return read(node.left);
    case 'unary': {
      if (node.op === '^') return 'Index';
      const type = read(node.arg);
      const suffix = type?.endsWith('?') ? '?' : '';
      if (node.op === '!') return 'bool' + suffix;
      if (node.op === 'await' && type && ['Task','ValueTask'].includes(simple(type)))
        return typeArguments(type)[0] ?? 'void';
      if (type && ['+','-','~'].includes(node.op)) {
        const name = simple(type);
        if (['sbyte','byte','short','ushort','char'].includes(name)) return 'int'+suffix;
        if (name === 'uint' && node.op === '-') return 'long'+suffix;
      }
      return type;
    }
    case 'conditional': {
      const call = outCall(node.test);
      if (call) read(call);
      const yes = read(node.yes), no = read(node.no);
      if (yes && no) return bestBound(new Set([yes,no]));
      break;
    }
    case 'switch': {
      const arms = node.arms.map(arm=>read(arm.expr));
      if (arms.every(Boolean)) return bestBound(new Set(arms));
      break;
    }
    case 'index': {
      const owner = read(node.target);
      if (owner?.startsWith('#row<')) return typeArguments(owner)[node.args[0].value] || undefined;
      if (owner === 'string') return 'char';
      if (owner?.endsWith(']')) return owner.replace(/\[,*\]$/,'');
      if (owner && ['List','IList','IReadOnlyList'].includes(simple(owner))) return typeArguments(owner)[0];
      if (owner && dictionaries.has(simple(owner))) return typeArguments(owner)[1];
      break;
    }
    case 'member': {
      const owner = read(node.target);
      if (owner?.startsWith('#anon<')) return anonymousField(owner,node.name);
      if (owner?.startsWith('(')) return tupleField(owner,node.name)?.type;
      const field = isType?.lambdaMember?.(node,owner,scope,isType);
      if (field) return field;
      if (owner && node.name === 'Key' && simple(owner) === 'IGrouping') return typeArguments(owner)[0];
      if (owner && node.name === 'Length' && (owner === 'string' || owner.endsWith(']'))) return 'int';
      if (owner && node.name === 'Count' && (sequenceInterfaces.get('IEnumerable').has(simple(owner)) ||
          dictionaries.has(simple(owner)))) return 'int';
      break;
    }
    case 'call': {
      if (node.callee?.kind === 'name' && !node.callee.global && !node.callee.aliasRoot) {
        const name = node.callee.name;
        const slot = params.has(name) ? undefined : capturedSlot(params,name,tick);
        if (slot?.localMethod) return slot.localMethod.result;
        if (slot || params.has(name))
          return delegateSignature(slot?.type ?? params.get(name),isType?.lookupType,scope)?.result;
      }
      const result = isType?.lambdaCall?.(node,read,scope,isType,params);
      if (result) return result;
      if (node.callee?.kind === 'member' && node.callee.name === 'ToString') return 'string';
      break;
    }
    case 'binary': {
      if (['==','!=','<','>','<=','>=','&&','||'].includes(node.op)) return 'bool';
      const left = read(node.left), right = read(node.right);
      if (node.op === '??') {
        if (!left?.endsWith('?')) return left;
        if (right) return bestBound(new Set([left.slice(0,-1),right]));
        return;
      }
      const a = canonicalToken(left?.replace(/\?$/,'')), b = canonicalToken(right?.replace(/\?$/,''));
      const lifted = left?.endsWith('?') || right?.endsWith('?');
      if (node.op === '+' && (a === 'string' || b === 'string')) return 'string';
      if (a === 'bool' && b === 'bool' && ['&','|','^'].includes(node.op))
        return lifted ? 'bool?' : 'bool';
      if (!widening.has(a) || !widening.has(b)) return;
      const result = ['double','float','decimal'].some(t=>t === a || t === b)
        ? bestBound(new Set([a,b])) : promotion(node.op,a,b,node.left,node.right);
      return result && lifted ? result+'?' : result;
    }
  }
}

export function lambdaOutput(lambda,args,tick,owner,isType,locals) {
  if (lambda.result) return canonical(lambda.result);
  const inputs = new Map(lambda.params.map((name,i)=>[name,lambda.types?.[i] ?? args[i]]));
  if (locals) inputs.set(captured,locals);
  const results = new Set();
  function outDeclarations(expr,scope) {
    const call = outCall(expr);
    if (call) expressionType(call,scope,tick,owner,isType);
  }
  function visit(node,scope) {
    if (!node) return;
    tick();
    switch (node.kind) {
      case 'block': {
        const inner = new Map(scope);
        for (const item of node.items) visit(item,inner);
        break;
      }
      case 'if':
        outDeclarations(node.test,scope);
        visit(node.yes,scope);
        visit(node.no,scope);
        break;
      case 'expr': outDeclarations(node.expr,scope); break;
      case 'var':
        if (node.type !== 'var') outDeclarations(node.init,scope);
        scope.set(node.name,node.type === 'var' ? expressionType(node.init,scope,tick,owner,isType) : node.type);
        break;
      case 'return': {
        const result = node.expr ? expressionType(node.expr,scope,tick,owner,isType) : 'void';
        if (result) results.add(canonical(result));
        break;
      }
    }
  }
  visit(lambda.body,inputs);
  const output = bestBound(results);
  if (!output || !lambda.async) return output;
  return output === 'void' ? 'Task' : 'Task<'+output+'>';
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
        } else if (['usings','attributes','generic','modifiers','conditionalSymbols'].includes(k)) copy[k] = v;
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
    const parts = typePath(name.endsWith('?') ? name.slice(0,-1) : name);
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

  function method(template,types,values,names,scriptType,lookupType,receiverArgs,owner,isType) {
    if (!template.generic?.length) return template;
    if (types?.length) return specialize(template,types);
    const bounds = new Map(), lambdas = [];
    receiverArgs?.forEach((arg,i)=>bounds.set(template.generic[i],new Set([canonical(arg)])));
    const hints = values[Symbol.for('csharp.hints')];
    let conflictingInterfaces = false;
    // Match a constructed parameter against metadata only. Looking up each
    // closed base in its owner's context substitutes type parameters without
    // creating an instance or running any static initializers.
    function match(formal,actual,cls) {
      const expected = typePath(formal);
      function direct(name) {
        const projected = projection(simple(formal),name);
        if (projected) return typeArguments(formal).map((p,i)=>[p,projected[i]]);
        const provided = typePath(name), pairs = [];
        for (let i=expected.length-1;i>=0 && provided.length;i--) {
          const param = expected[i], arg = provided.pop();
          if (param.name !== arg.name || param.args.length !== arg.args.length) break;
          param.args.forEach((p,j)=>pairs.push([p,arg.args[j]]));
        }
        if (pairs.length) return pairs;
      }
      const exact = direct(actual);
      if (exact) return exact;
      const root = cls ?? lookupType?.(actual);
      if (!root) return;
      const pending = [root], visited = new Set(pending);
      let result;
      for (let i=0;i<pending.length;i++) {
        const owner = pending[i];
        for (const base of owner.bases) {
          tick();
          const parent = lookupType?.(base,owner);
          const pairs = direct(canonical(parent?.closedName ?? base));
          if (pairs) {
            // Diamond inheritance may expose the same closed interface twice.
            // Different instantiations provide no unique inference bound.
            if (result && JSON.stringify(result) !== JSON.stringify(pairs)) {
              conflictingInterfaces = true;
              return;
            }
            result = pairs;
          } else if (parent && !visited.has(parent)) {
            if (visited.size >= 256) throw new RangeError('Generic inheritance limit');
            visited.add(parent);
            pending.push(parent);
          }
        }
      }
      return result;
    }
    function infer(formal,actual,cls) {
      if (!formal || !actual) return;
      // Nullable array annotations do not change the rank or element type.
      // Preserve nullable elements (e.g. int?[]) while stripping only []?.
      formal = nullableSyntax(formal).replace(/\]\?/g,']');
      actual = nullableSyntax(actual).replace(/\]\?/g,']');
      while (formal.endsWith(']')) {
        const start = formal.lastIndexOf('[');
        if (start < 0 || !actual.endsWith(formal.slice(start))) return;
        tick();
        cls = undefined;
        actual = actual.slice(0,start-formal.length);
        formal = formal.slice(0,start);
      }
      if (formal.endsWith('?')) {
        formal = formal.slice(0,-1);
        actual = actual.replace(/\?$/,'');
      }
      if (template.generic.includes(formal)) {
        if (receiverArgs && template.generic.indexOf(formal)<receiverArgs.length) return;
        if (!bounds.has(formal)) bounds.set(formal,new Set());
        bounds.get(formal).add(actual);
      } else if (formal.startsWith('(')) {
        // Tuple labels belong to the declaration, not the type identity.
        // Infer each field separately, including nested array and tuple ranks.
        const fields = tupleFields(formal), values = tupleFields(actual);
        if (fields && fields.length===values?.length) {
          for (let i=0;i<fields.length;i++) {
            tick();
            infer(fields[i].type,values[i].type);
          }
        }
      } else if (formal.includes('<')) {
        for (const [param,arg] of match(formal,actual,cls) ?? []) infer(param,arg);
      }
    }
    function inferCollection(formal,items) {
      if (template.generic.includes(formal)) return;
      const element = collectionElement(formal) ??
        isType?.collectionBuilder?.(formal,template.lexical ?? owner)?.element;
      if (!element) return;
      for (const item of items) {
        tick();
        if (Array.isArray(item)) inferCollection(element,item);
        else if (item) infer(element,canonical(item));
      }
    }
    const last = template.parameters.length - 1;
    const rest = template.parameters[last]?.modifier === 'params';
    for (let i=0;i<values.length;i++) {
      const arg = values[i];
      const param = names?.[i] ? template.parameters.find(p=>(p.definitionName ?? p.name) === names[i])
        : template.parameters[rest ? Math.min(i,last) : i];
      if (!param) continue;
      let formal = param.type;
      const collection = hints?.[i]?.collectionElementTypes;
      const hint = hints?.[i]?.type ?? (isReference(arg) ? arg.type : undefined);
      if (!collection && !isReference(arg) && formal.includes('Span<') &&
          (param.modifier !== 'params' || values.length <= template.parameters.length)) {
        const element = spanInput(formal,hint ?? (Array.isArray(arg) ? arg[Symbol.for('csharp.arrayType')] : undefined));
        if (element && !lookupType?.(formal,template.lexical ?? owner)) {
          infer(typeArguments(formal)[0],canonical(element));
          continue;
        }
      }
      if (param.modifier === 'params') {
        formal = formal.replace(/\?$/,'');
        // A typed null array still contributes its declared element type.
        // Conversely a cast to object hides an underlying JavaScript array.
        const normal = hint && hint !== 'var' && hint !== 'dynamic'
          ? formal.endsWith('[]') ? /\[\]\??$/.test(hint) : simple(hint) === simple(formal)
          : Array.isArray(arg);
        if (values.length > template.parameters.length || !normal && !collection)
          formal = formal.endsWith('[]') ? formal.slice(0,-2) : typeArguments(formal)[0];
      }
      if (!formal) continue;
      if (collection) {
        inferCollection(formal,collection);
        continue;
      }
      const group = typeof arg === 'function' && !hint && isType?.methodGroups?.get(arg);
      if (group) {
        const signature = delegateSignature(formal,lookupType,template.lexical ?? owner);
        if (signature && signature.result !== 'void') lambdas.push({...signature,group});
        continue;
      }
      const lambda = hints?.[i]?.lambda;
      if (lambda) {
        const scope = hints[i].lambdaOwner ?? owner;
        const locals = isType?.lambdaLocals?.(arg);
        const signature = delegateSignature(formal,lookupType,template.lexical ?? owner);
        if (!signature) {
          // A fully typed lambda can itself be the bound for a bare T.
          if (!lambda.omittedParameters && template.generic.includes(formal) && lambda.params.every((_,j)=>lambda.types?.[j]) &&
              !lambda.modifiers?.some(Boolean)) {
            const inputs = lambda.types ?? [];
            const output = lambdaOutput(lambda,inputs,tick,scope,isType,locals);
            if (output && output !== 'void') infer(formal,'Func<'+[...inputs,output].join(',')+'>');
          }
          continue;
        }
        const {args,result} = signature;
        lambda.types?.forEach((type,index)=>{ if (type) infer(args[index],canonical(type)); });
        if (lambda.result) infer(result,canonical(lambda.result));
        else if (result !== 'void') lambdas.push({lambda,args,result,scope,locals});
        continue;
      }
      const cls = scriptType(arg);
      const scriptName = cls?.closedName ?? cls?.name;
      const actual = (hint && hint !== 'var' ? hint : null) ?? scriptName ??
        (Array.isArray(arg) ? arg[Symbol.for('csharp.arrayType')] ?? literalTuple(arg,tick,formal,infer) : undefined) ?? scalarType(arg);
      if (actual) infer(formal,canonical(actual),actual === scriptName ? cls : undefined);
    }
    // Infer inputs from the whole argument list before considering outputs.
    // A later argument's output can supply an earlier lambda's input.
    // Each successful pass removes at least one pending lambda.
    let remaining = 1_000_000;
    for (let pending=lambdas;pending.length;) {
      const deferred = [];
      for (const item of pending) {
        const {lambda,args,result} = item;
        tick();
        let unresolved = false;
        const inputs = args.map(type=>type.replace(/[_\p{L}][\p{L}\p{M}\p{N}_]*/gu,(name,start)=>{
          if (type[start-1] === '.' || !template.generic.includes(name)) return name;
          const fixed = bestBound(bounds.get(name));
          if (!fixed) unresolved = true;
          else if ((remaining -= fixed.length) < 0) throw new RangeError('Generic substitution limit');
          return fixed ?? name;
        }));
        if (unresolved) { deferred.push(item); continue; }
        const output = item.group ? isType.groupOutput(item.group,inputs,isType)
          : lambdaOutput(lambda,inputs,tick,item.scope,isType,item.locals);
        if (output) infer(result,output);
      }
      if (deferred.length === pending.length) break;
      pending = deferred;
    }
    if (bounds.size !== template.generic.length) return conflictingInterfaces ? undefined : template;
    const args = template.generic.map(name=>bestBound(bounds.get(name)));
    if (args.every(Boolean)) return specialize(template,args);
  }

  return {method,specialize,close};
}
