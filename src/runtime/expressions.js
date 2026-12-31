import { patterns } from './patterns.js';
import { isReference, referenceArgument } from './references.js';
import { composite } from './composites.js';
import { Thrown } from './errors.js';
import { scalar, bounded, binary } from './operators.js';

const skipped = Symbol('null chain');
const fromEnd = Symbol('from end');
const range = Symbol('range');
const dimensions = Symbol.for('csharp.dimensions');
const arrayType = Symbol.for('csharp.arrayType');
const integralType = /^(?:s?byte|u?short|u?int|u?long|n?u?int|(?:System\.)?U?Int(?:16|32|64))$/;
const arithmetic = new Set(['+','-','*','/','%','<<','>>','>>>','^','|','&']);
const integerBounds = new Map([
  ['sbyte',[-128,127]], ['byte',[0,255]], ['short',[-32768,32767]], ['ushort',[0,65535]],
  ['int',[-2147483648,2147483647]], ['uint',[0,4294967295]]
]);

function checked(value,type,locals) {
  const bounds = locals.checked && integerBounds.get(type);
  if (bounds && typeof value === 'number' && !(value >= bounds[0] && value <= bounds[1]))
    throw new Thrown({Name:'OverflowException',Message:'Arithmetic operation resulted in an overflow.'});
  return value;
}

function commonType(left,right) {
  if (!integralType.test(left) || !integralType.test(right)) return;
  for (const wide of ['ulong','long','uint']) if (left === wide || right === wide) return wide;
  return 'int';
}

function write(ref,value) {
  if (!ref.set) throw new Error('Invalid assignment');
  ref.set(value);
  return value;
}

function offset(key,length) {
  const pos = key?.[fromEnd] !== undefined ? length - key[fromEnd] : key;
  if (!Number.isSafeInteger(pos) || pos < 0 || pos > length)
    throw new RangeError('Invalid range index');
  return pos;
}

export function expressions(p) {
  const {tick,reference,scope,invokeBody,construct,convert,isType,declare,member,format,defaultValue} = p;

  // Nullable values cross the host boundary as T or null. Use the declared
  // type, so an ordinary host wrapper's Value remains its own property.
  function nullableType(type) {
    if (typeof type !== 'string') return;
    if (!type.endsWith('?')) return /^(?:System\.)?Nullable<(.+)>$/.exec(type)?.[1];
    const name = type.slice(0,-1);
    if (defaultValue(name) != null || /^(?:System\.)?(?:DateTime|TimeSpan|Guid)$/.test(name)) return name;
    const declaration = p.lookupType?.(name);
    if (declaration?.kind === 'struct' || declaration?.kind === 'enum' || declaration?.recordStruct) return name;
  }

  function nullableMember(value,type,name,context) {
    if (name === 'HasValue') {
      context.type = 'bool';
      return value != null;
    }
    if (name === 'Value') {
      if (value == null)
        throw new Thrown({Name:'InvalidOperationException',Message:'Nullable object must have a value.'});
      context.type = type;
      return value;
    }
    context.result = type;
    return (...args)=>{
      if (args.length > 1) throw new TypeError('Expected at most one default value');
      return value ?? (args.length ? convert(args[0],type) : defaultValue(type));
    };
  }

  function indexReference(node,locals,target) {
    if (arguments.length < 3) target = evaluate(node.target,locals);
    let ref;
    for (const arg of node.args) {
      const key = evaluate(arg,locals);
      if (ref) target = ref.get();
      if (key?.[range]) {
        if (typeof target !== 'string' && !Array.isArray(target)) throw new TypeError('Expected array or string');
        const start = offset(key.left ?? 0,target.length);
        const end = offset(key.right ?? target.length,target.length);
        if (end < start) throw new RangeError('Invalid range');
        ref = {get:() => {
          if (typeof target === 'string') return target.slice(start,end);
          const items = [];
          for (let i=start; i<end; i++) {
            tick();
            items.push(member(target,i,{index:true}).get());
          }
          return items;
        }};
      } else {
        const pos = key?.[fromEnd] !== undefined ? offset(key,member(target,'Length').get()) : key;
        ref = member(target,pos,{index:true});
      }
    }
    return ref;
  }

  function argumentsList(nodes,locals) {
    const hints = nodes.map(()=>({}));
    const values = nodes.map((arg,i)=>argument(arg,locals,hints[i]));
    Object.defineProperty(values,Symbol.for('csharp.hints'),{value:hints});
    return values;
  }

  function argument(node,locals,hint) {
    hint.modifier = node.modifier;
    if (node.kind !== 'out' && !['ref','out'].includes(node.modifier)) return evaluate(node,locals,undefined,hint);
    if (node.name === '_') return referenceArgument(node.type ?? 'var',node.modifier,()=>null,()=>{},p.signal);
    if (node.kind === 'out') declare(locals,node.name,null,node.type);
    const ref = reference(node.kind === 'out' ? {kind:'name',name:node.name} : node,locals);
    if (!ref.set) throw new Error('Expected writable argument');
    hint.type = ref.type;
    return referenceArgument(ref.type ?? 'var',node.modifier,()=>ref.get(),value=>ref.set(value),p.signal);
  }

  function makeArray(node,locals,name) {
    const type = name.replace(/\[,*\]$/,'');
    let inferred;
    const shape = (node.sizes ?? []).map(n=>evaluate(n,locals));
    const rank = /\[(,*)\]$/.exec(name)[1].length + 1;
    if (shape.some(n=>!Number.isSafeInteger(n) || n < 0 || n > 100000) || rank > 32)
      throw new RangeError('Invalid array size');
    function build(level,items) {
      const length = shape[level] ??= items?.length ?? 0;
      if (items && items.length !== length) throw new RangeError('Inconsistent array size');
      const result = [];
      for (let i=0; i<length; i++) {
        tick();
        if (level+1 < rank) result.push(build(level+1,items?.[i].items));
        else if (!items) result.push(defaultValue(type));
        else if (type) result.push(evaluate(items[i],locals,type));
        else {
          const hint = {};
          const value = evaluate(items[i],locals,undefined,hint);
          const itemType = hint.type ?? p.scriptType(value)?.name ??
            ({number:'double',string:'string',boolean:'bool'})[typeof value] ?? 'object';
          if (inferred && inferred !== itemType)
            inferred = commonType(inferred,itemType) ??
              ([inferred,itemType].every(t=>integralType.test(t) || t === 'double') ? 'double' : 'object');
          else inferred = itemType;
          result.push(value);
        }
      }
      return result;
    }
    const result = build(0,node.init);
    Object.defineProperty(result,arrayType,{value:type ? name : (inferred ?? 'object') + name});
    if (rank > 1) Object.defineProperty(result,dimensions,{value:shape});
    return result;
  }

  function initialize(value,items,locals,anonymous = false) {
    populate(()=>value,items,locals,anonymous);
    return value;
  }

  // Braced member initializers mutate the existing object. Keep the receiver
  // lazy so a getter is evaluated for each assignment or Add, and not at all
  // for an empty initializer. Index arguments are evaluated once.
  function populate(receiver,items,locals,anonymous = false) {
    for (const item of items ?? []) {
      tick();
      if (anonymous) {
        const value = receiver();
        const key = item.kind === 'assign' ? item.left.name : item.name;
        if (!key || Object.hasOwn(value,key)) throw new Error('Invalid anonymous member');
        value[key] = evaluate(item.kind === 'assign' ? item.right : item,locals);
      } else if (item.kind === 'assign') {
        const {left,right} = item;
        if (right.kind === 'array' && right.initializer) {
          if (left.kind === 'index') {
            const args = left.args.map(arg=>({kind:'literal',value:evaluate(arg,locals)}));
            const index = {...left,args};
            populate(()=>indexReference(index,locals,receiver()).get(),right.items,locals);
          } else populate(()=>member(receiver(),left.name).get(),right.items,locals);
        } else {
          const value = receiver();
          const ref = left.kind === 'index' ? indexReference(left,locals,value) : member(value,left.name);
          write(ref,evaluate(right,locals,ref.type));
        }
      } else {
        const args = item.kind === 'array' && item.initializer ? item.items : [item];
        const add = member(receiver(),'Add',{call:true}).get();
        p.call(add,argumentsList(args,locals),args.map(arg=>arg.argName));
      }
    }
  }

  const match = patterns(p,evaluate);

  function* elements(items,locals) {
    for (const item of items) {
      if (item.kind === 'unary' && item.op === '..') {
        const src = evaluate(item.arg,locals);
        for (const value of p.iterable(src)) {
          tick();
          yield src instanceof Map ? {Key:value[0],Value:value[1]} : value;
        }
      } else yield evaluate(item,locals);
    }
  }

  function interpolate(parts,locals) {
    let text = '';
    for (const part of parts) {
      tick();
      if (typeof part === 'string') text = bounded(text + part);
      else {
        let value = format(evaluate(part.expr,locals),part.format);
        if (part.alignment != null) {
          const n = typeof part.alignment === 'number' ? part.alignment : evaluate(part.alignment,locals);
          if (!Number.isInteger(n) || Math.abs(n) > 1048576) throw new RangeError('Alignment limit');
          value = n < 0 ? value.padEnd(-n) : value.padStart(n);
        }
        text = bounded(text + value);
      }
    }
    return text;
  }

  // Propagate null only through the remainder of an unbroken ?. chain.
  function evaluate(node,locals,expectedType,context = {}) {
    tick();
    const run = (n,type) => evaluate(n,locals,type);
    const child = (n,extra) => evaluate(n,locals,undefined,{chain:true,...extra});
    const skip = () => context.chain ? skipped : null;
    const read = ref => {
      context.type = ref.type;
      return ref.get();
    };
    switch (node.kind) {
      case 'literal':
        context.type = node.numericType ?? (Number.isInteger(node.value) ? 'int' : undefined);
        return node.value;
      case 'name': return read(reference(node,locals));
      case 'member': case 'index': {
        const receiver = {chain:true};
        const target = evaluate(node.target,locals,undefined,receiver);
        if (target === skipped || node.optional && target == null) return skip();
        if (node.kind === 'index') {
          const value = read(indexReference(node,locals,target));
          context.type ??= /^(.*)\[,*\]$/.exec(receiver.type)?.[1];
          return value;
        }
        if (['HasValue','Value','GetValueOrDefault'].includes(node.name)) {
          const type = nullableType(receiver.type);
          if (type) return nullableMember(target,type,node.name,context);
        }
        if (typeof target === 'function' && node.name === 'Invoke') return target;
        return read(member(target,node.name,{call:context.call,types:node.typeArgs ?? [],receiverType:receiver.type}));
      }
      case 'new': {
        const type = node.name || expectedType;
        if (node.anonymous) return composite(initialize(Object.create(null),node.init,locals,true),'anonymous');
        if (!type || type === 'var') throw new TypeError('Missing target type for new');
        context.type = type;
        const inner = nullableType(type);
        if (inner) {
          if (node.args.length > 1 || node.init?.length) throw new TypeError('Invalid nullable construction');
          return node.args.length ? convert(run(node.args[0],inner),inner) : null;
        }
        if (/\[,*\]$/.test(type)) {
          const value = makeArray(node,locals,type);
          context.type = value[arrayType];
          return value;
        }
        const value = construct(type,argumentsList(node.args,locals),locals,node.args.map(arg=>arg.argName));
        return initialize(value,node.init,locals);
      }
      case 'with': return initialize(p.clone(run(node.arg)),node.init,locals);
      case 'stackalloc': case 'pointer': throw new Error('Unsafe memory access is unavailable');
      case 'array': {
        if (node.constructorArgs) {
          if (!expectedType || expectedType === 'var') throw new TypeError('Missing collection target type');
          const args = argumentsList(node.constructorArgs,locals);
          const result = construct(expectedType,args,locals,node.constructorArgs.map(arg=>arg.argName));
          const add = member(result,'Add',{call:true}).get();
          for (const value of elements(node.items,locals)) add(value);
          return result;
        }
        const values = Array.from(elements(node.items,locals));
        if (expectedType?.endsWith('[]'))
          Object.defineProperty(values,arrayType,{value:expectedType});
        if (/^(?:System\.Collections\.Generic\.)?(?:List|HashSet)</.test(expectedType))
          return construct(expectedType,[values],locals);
        return values;
      }
      case 'tuple': {
        const tuple = [];
        node.items.forEach((item,i)=>{
          const key = 'Item'+(i+1);
          tuple[i] = run(item);
          const access = {get:()=>tuple[i],set:v=>{tuple[i]=v;}};
          Object.defineProperty(tuple,key,access);
          const label = item.argName ?? (['name','member'].includes(item.kind) ? item.name : null);
          if (label && !/^Item\d+$/.test(label) && !(label in tuple))
            Object.defineProperty(tuple,label,access);
        });
        return composite(tuple,'tuple');
      }
      case 'call': {
        const callee = {chain:true,call:true};
        const fn = evaluate(node.callee,locals,undefined,callee);
        if (fn === skipped) return skip();
        if (typeof fn !== 'function') throw new TypeError('Expected callable');
        context.type = callee.result;
        context.types = node.types;
        return p.call(fn,argumentsList(node.args,locals),node.args.map(arg=>arg.argName),context);
      }
      case 'lambda': {
        const fn = (...args) => {
          const inner = scope(locals);
          inner.result = node.result;
          node.params.forEach((name,i)=>{
            let value = args[i];
            if (node.variadic && i === node.params.length-1)
              value = args.length === node.params.length && Array.isArray(value) ? value : args.slice(i);
            else if (i >= args.length && node.defaults?.[i]) value = evaluate(node.defaults[i],inner);
            if (['ref','out','in'].includes(node.modifiers?.[i]) && isReference(value))
              inner.bindings.set(name,value);
            else declare(inner,name,value,node.types?.[i]);
          });
          return invokeBody(node.body,inner);
        };
        return Object.defineProperty(fn,'length',{value:node.params.length});
      }
      case 'cast': {
        if (node.name.includes('*')) throw new Error('Unsafe memory access is unavailable');
        const value = run(node.arg,node.name);
        context.type = node.name;
        return node.soft ? (isType(value,node.name) ? value : null) : convert(checked(value,node.name,locals),node.name,'explicit');
      }
      case 'default':
        context.type = node.name || expectedType;
        return defaultValue(context.type);
      case 'typeof': return p.describe(node.name,p.scriptType(locals.receiver));
      case 'throw': throw new Thrown(run(node.expr));
      case 'interpolate': {
        const text = interpolate(node.parts,locals);
        return node.utf8 ? Array.from(new TextEncoder().encode(text),b=>{tick(); return b;}) : text;
      }
      case 'sizeof': {
        const sizes = {bool:1,sbyte:1,byte:1,char:2,short:2,ushort:2,int:4,uint:4,float:4,long:8,ulong:8,double:8,decimal:16};
        if (!Object.hasOwn(sizes,node.name)) throw new Error('Unsupported sizeof type');
        return sizes[node.name];
      }
      case 'is': return match(node.pattern,run(node.arg),locals);
      case 'switch': {
        const value = run(node.arg);
        for (const arm of node.arms) {
          const inner = scope(locals);
          if (match(arm.pattern,value,inner) && (!arm.guard || evaluate(arm.guard,inner)))
            return evaluate(arm.expr,inner,expectedType);
        }
        throw new Thrown({Message:'No matching switch arm',Name:'SwitchExpressionException'});
      }

      case 'range': return {[range]:true,left:node.left && run(node.left),right:node.right && run(node.right)};
      case 'conditional': return run(node.test) ? run(node.yes,expectedType) : run(node.no,expectedType);
      case 'assign': {
        if (node.left.kind === 'tuple') {
          const value = run(node.right);
          node.left.items.forEach((item,i)=>{
            if (item.name !== '_') write(reference(item,locals),member(value,'Item'+(i+1)).get());
          });
          return value;
        }
        let ref;
        if (node.left.kind === 'member' || node.left.kind === 'index') {
          const target = child(node.left.target);
          if (target === skipped || node.left.optional && target == null) return null;
          ref = node.left.kind === 'index' ? indexReference(node.left,locals,target) : member(target,node.left.name);
        } else ref = reference(node.left,locals);
        if (ref.event && (node.op === '+=' || node.op === '-='))
          return ref.event(node.op,run(node.right));
        if (node.op === '=') return write(ref,run(node.right,ref.type));
        const old = ref.get();
        if (node.op === '??=') return old ?? write(ref,run(node.right,ref.type));
        const right = {};
        const rhs = evaluate(node.right,locals,ref.type,right);
        const op = node.op.slice(0,-1);
        const mutation = p.operator?.(node.op,locals.checked,true,old,rhs);
        if (mutation) return mutation.value;
        const overloaded = p.operator?.(op,locals.checked,false,old,rhs);
        if (overloaded) return write(ref,overloaded.value);
        const left = {type:ref.type};
        const a = p.paired(old,rhs,left,right);
        const b = p.paired(rhs,a,right,left);
        const value = binary(op,a,b,format,!!commonType(left.type,right.type));
        return write(ref,checked(value,left.type,locals));
      }
      case 'unary': {
        if (node.op === '*' || node.op === '&' || node.op === 'unsafe') throw new Error('Unsafe memory access is unavailable');
        if (node.op === 'checked' || node.op === 'unchecked') {
          const inner = scope(locals);
          inner.checked = node.op === 'checked';
          return evaluate(node.arg,inner,expectedType,context);
        }
        if (node.op === '++' || node.op === '--') {
          const ref = reference(node.arg,locals);
          const old = ref.get();
          if (!node.postfix || context.discard) {
            const mutation = p.operator?.(node.op,locals.checked,true,old);
            if (mutation) return mutation.value;
          }
          const overloaded = p.operator?.(node.op,locals.checked,false,old);
          context.type = ref.type;
          const previous = overloaded ? old : p.operand(old,context,'int');
          const next = overloaded ? overloaded.value : scalar(previous) + (node.op === '++' ? 1 : -1);
          const value = write(ref,checked(next,context.type,locals));
          return node.postfix ? previous : value;
        }
        let value = evaluate(node.arg,locals,expectedType,context);
        if (node.op === 'ref') return value;
        if (node.postfix && node.op === '!') return value;
        const overloaded = p.operator?.(node.op,locals.checked,false,value);
        if (overloaded) return overloaded.value;
        value = p.operand(value,context,node.op === '!' ? 'bool' : 'int');
        if (node.op === '!') { context.type = 'bool'; return !value; }
        if (node.op === '-') return checked(-scalar(value),context.type,locals);
        if (node.op === '+') return +scalar(value);
        if (node.op === '~') return ~scalar(value);
        if (node.op === '^') return {[fromEnd]:offset(value,Number.MAX_SAFE_INTEGER)};
        throw new Error('Unsupported unary operator ' + node.op);
      }
      case 'binary': {
        const left = {}, right = {};
        let a = evaluate(node.left,locals,undefined,left);
        if (node.op === '&&' || node.op === '||') {
          a = p.operand(a,left,'bool');
          if (node.op === '&&' ? !a : a) return a;
          return p.operand(run(node.right),right,'bool');
        }
        if (node.op === '??') return a ?? run(node.right,expectedType);
        let b = evaluate(node.right,locals,undefined,right);
        const overloaded = p.operator?.(node.op,locals.checked,false,a,b);
        if (overloaded) return overloaded.value;
        a = p.paired(a,b,left,right);
        b = p.paired(b,a,right,left);
        if (arithmetic.has(node.op)) context.type = commonType(left.type,right.type);
        const result = binary(node.op,a,b,format,!!context.type);
        return checked(result,context.type,locals);
      }
      default: throw new Error('Unsupported expression ' + node.kind);
    }
  }

  return {evaluate,match,indexReference,initialize};
}
