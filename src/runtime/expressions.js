import { patterns } from './patterns.js';
import { Thrown } from './errors.js';
import { scalar, bounded, binary } from './operators.js';

const skipped = Symbol('null chain');
const fromEnd = Symbol('from end');
const range = Symbol('range');
const dimensions = Symbol.for('csharp.dimensions');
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

  function argument(node,locals) {
    if (node.kind !== 'out' && !['ref','out'].includes(node.modifier)) return evaluate(node,locals);
    if (node.name === '_') return {get:()=>null,set:()=>{},[Symbol.for('csharp.ref')]:true};
    if (node.kind === 'out') declare(locals,node.name,null,node.type);
    const ref = reference(node.kind === 'out' ? {kind:'name',name:node.name} : node,locals);
    if (!ref.set) throw new Error('Expected writable argument');
    return {get:()=>ref.get(),set:value=>ref.set(value),[Symbol.for('csharp.ref')]:true};
  }

  function makeArray(node,locals,name) {
    const type = name.replace(/\[,*\]$/,'');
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
        else result.push(items ? evaluate(items[i],locals,type) : defaultValue(type));
      }
      return result;
    }
    const result = build(0,node.init);
    if (rank > 1) Object.defineProperty(result,dimensions,{value:shape});
    return result;
  }

  function initialize(value,items,locals,anonymous = false) {
    for (const item of items ?? []) {
      tick();
      if (anonymous) {
        const key = item.kind === 'assign' ? item.left.name : item.name;
        if (!key || Object.hasOwn(value,key)) throw new Error('Invalid anonymous member');
        value[key] = evaluate(item.kind === 'assign' ? item.right : item,locals);
      } else if (item.kind === 'assign') {
        const ref = item.left.kind === 'index' ? indexReference(item.left,locals,value) : member(value,item.left.name);
        write(ref,evaluate(item.right,locals,ref.type));
      } else {
        const args = item.kind === 'array' ? item.items : [item];
        const add = member(value,'Add',{call:true}).get();
        add(...args.map(arg=>evaluate(arg,locals)));
      }
    }
    return value;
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
          const n = part.alignment;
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
        const target = child(node.target);
        if (target === skipped || node.optional && target == null) return skip();
        if (node.kind === 'index') return read(indexReference(node,locals,target));
        if (typeof target === 'function' && node.name === 'Invoke') return target;
        return read(member(target,node.name,{call:context.call,types:node.typeArgs ?? []}));
      }
      case 'new': {
        const type = node.name || expectedType;
        if (node.anonymous) return initialize(Object.create(null),node.init,locals,true);
        if (!type || type === 'var') throw new TypeError('Missing target type for new');
        if (/\[,*\]$/.test(type)) return makeArray(node,locals,type);
        const value = construct(type,node.args.map(arg=>argument(arg,locals)),locals);
        return initialize(value,node.init,locals);
      }
      case 'with': return initialize(p.clone(run(node.arg)),node.init,locals);
      case 'stackalloc': case 'pointer': throw new Error('Unsafe memory access is unavailable');
      case 'array': {
        if (node.constructorArgs) {
          if (!expectedType || expectedType === 'var') throw new TypeError('Missing collection target type');
          const args = node.constructorArgs.map(arg=>argument(arg,locals));
          const result = construct(expectedType,args,locals);
          const add = member(result,'Add',{call:true}).get();
          for (const value of elements(node.items,locals)) add(value);
          return result;
        }
        const values = Array.from(elements(node.items,locals));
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
        return tuple;
      }
      case 'call': {
        const fn = child(node.callee,{call:true});
        if (fn === skipped) return skip();
        if (typeof fn !== 'function') throw new TypeError('Expected callable');
        return p.call(fn,node.args.map(arg=>argument(arg,locals)),node.args.map(arg=>arg.argName));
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
            if (['ref','out','in'].includes(node.modifiers?.[i]) && value?.[Symbol.for('csharp.ref')])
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
        return node.soft ? (isType(value,node.name) ? value : null) : convert(checked(value,node.name,locals),node.name);
      }
      case 'default': return defaultValue(node.name || expectedType);
      case 'typeof': return {Name:node.name.split('.').at(-1),FullName:node.name};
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
        if (node.op === '=') return write(ref,run(node.right,ref.type));
        const old = ref.get();
        if (node.op === '??=') return old ?? write(ref,run(node.right,ref.type));
        const right = {};
        const rhs = evaluate(node.right,locals,ref.type,right);
        const op = node.op.slice(0,-1);
        const overloaded = p.operator?.(op,old,rhs);
        if (overloaded) return write(ref,overloaded.value);
        const value = binary(op,old,rhs,format,!!commonType(ref.type,right.type));
        return write(ref,checked(value,ref.type,locals));
      }
      case 'unary': {
        if (node.op === '*' || node.op === '&') throw new Error('Unsafe memory access is unavailable');
        if (node.op === 'checked' || node.op === 'unchecked') {
          const inner = scope(locals);
          inner.checked = node.op === 'checked';
          return evaluate(node.arg,inner,expectedType,context);
        }
        if (node.op === '++' || node.op === '--') {
          const ref = reference(node.arg,locals);
          const old = ref.get();
          const overloaded = p.operator?.(node.op,old);
          context.type = ref.type;
          const next = overloaded ? overloaded.value : scalar(old) + (node.op === '++' ? 1 : -1);
          const value = write(ref,checked(next,ref.type,locals));
          return node.postfix ? old : value;
        }
        const value = evaluate(node.arg,locals,expectedType,context);
        if (node.op === 'ref') return value;
        if (node.postfix && node.op === '!') return value;
        const overloaded = p.operator?.(node.op,value);
        if (overloaded) return overloaded.value;
        if (node.op === '!') { context.type = 'bool'; return !value; }
        if (node.op === '-') return checked(-scalar(value),context.type,locals);
        if (node.op === '+') return +scalar(value);
        if (node.op === '~') return ~scalar(value);
        if (node.op === '^') return {[fromEnd]:offset(value,Number.MAX_SAFE_INTEGER)};
        throw new Error('Unsupported unary operator ' + node.op);
      }
      case 'binary': {
        const left = {}, right = {};
        const a = evaluate(node.left,locals,undefined,left);
        if (node.op === '&&') return a && run(node.right);
        if (node.op === '||') return a || run(node.right);
        if (node.op === '??') return a ?? run(node.right,expectedType);
        const b = evaluate(node.right,locals,undefined,right);
        const overloaded = p.operator?.(node.op,a,b);
        if (overloaded) return overloaded.value;
        if (arithmetic.has(node.op)) context.type = commonType(left.type,right.type);
        const result = binary(node.op,a,b,format,!!context.type);
        return checked(result,context.type,locals);
      }
      default: throw new Error('Unsupported expression ' + node.kind);
    }
  }

  return {evaluate,match,indexReference,initialize};
}
