import { located } from './locations.js';
import { layouts } from './layout.js';
import { boxedAt, markBox } from './boxing.js';
import { itemType, patterns } from './patterns.js';
import { lambda } from './lambdas.js';
import { scriptReference } from './references.js';
import { composite } from './composites.js';
import {isTuple,makeTuple,tupleFields} from './tuples.js';
import { Thrown, makeException } from './errors.js';
import { scalar, bounded } from './operators.js';
import {checked,narrow,arithmetic,arithmeticResult,promotion} from './integral.js';
import {simple,scalarBoxType,typeArguments} from './types.js';
import {fit64} from '../integer.js';
import {liftedOperators,requireValue} from './lifted.js';
import {managedSpan,spanAccess,stackElement,inlineSpan} from './spans.js';
import {decimal,isDecimal,decimalParts,makeDecimal} from '../decimal.js';
import {conditionalTargets} from './conditional-targets.js';
import {delegateSignature} from './generics.js';

import {fromEnd,range,makeIndex,makeRange,startIndex} from './range.js';
const skipped = Symbol('null chain');
const argumentHints = Symbol.for('csharp.hints');
const dimensions = Symbol.for('csharp.dimensions');
const arrayType = Symbol.for('csharp.arrayType');
const dictionaryTypes = new Set(['Dictionary','SortedList','ConcurrentDictionary']);
const integralType = /^(?:s?byte|u?short|u?int|u?long|n?u?int|(?:System\.)?U?Int(?:16|32|64))$/;
function integerType(value,type,other) {
  if ((!type || type === 'dynamic' || type === 'var') && typeof other === 'bigint' && Number.isSafeInteger(value))
    return value < -2147483648 || value > 2147483647 ? 'long' : 'int';
  if (typeof value !== 'bigint' || integralType.test(type)) return type;
  return value > 9223372036854775807n ? 'ulong' : 'long';
}

const doubleType = /^(?:double|(?:System\.)?Double)$/;
const singleType = /^(?:float|(?:System\.)?Single)$/;
function commonType(left,right,node) {
  if (left === 'int' && right === 'int') return 'int';
  if (integralType.test(left) && integralType.test(right))
    return promotion(node?.op,left,right,node?.left,node?.right);
  // An integral-valued double still binds to double overloads.
  const other = doubleType.test(left) ? right : doubleType.test(right) ? left : undefined;
  if (other && (doubleType.test(other) || singleType.test(other) || integralType.test(other))) return 'double';
}

function write(ref,value,sourceType,boxedType) {
  if (!ref.set) throw new Error('Invalid assignment');
  ref.set(value,sourceType,boxedType);
  return value;
}

function readReference(ref,node,context) {
  if (context.receiverNode === node && ref.set && !ref.property && !ref.constant)
    context.receiverRef = ref;
  const value = ref.get();
  context.type = ref.type;
  if (ref.typeOwner) context.typeOwner = ref.typeOwner;
  context.boxedType = ref.boxedType;
  context.result = ref.result;
  context.constant = !!ref.constant;
  return value;
}

function mayLift(type) {
  return typeof type === 'string' && (type.endsWith('?') || type.endsWith('>'));
}

function offset(key,length,index=false) {
  const pos = key?.[fromEnd] !== undefined ? length - key[fromEnd] : key;
  // Single-element indices are checked by the target's indexer. Range bounds
  // have a distinct exception contract and may point one past the last item.
  if (!index && (!Number.isSafeInteger(pos) || pos < 0 || pos > length))
    throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid range index'));
  return pos;
}

export function expressions(p) {
  let managedLayout;
  let nameofTargets;
  function shadowsNameof(call,locals) {
    // A local masks the contextual operator. A member must be invocable.
    // Inspect declarations only: the operator must never evaluate its operand
    // or execute a property getter simply to find out whether it is a delegate.
    nameofTargets ??= conditionalTargets(p,(slot,owner,local)=>{
      if (local) return true;
      const type = p.expand(slot.type,owner);
      return type === 'dynamic' || delegateSignature(type,p.lookupType,owner);
    });
    return nameofTargets(call,locals);
  }
  const evaluate = p.diagnostics ? located(evaluateNode) : evaluateNode;
  const {tick,reference,scope,construct,convert,isType,declare,member,format,defaultValue} = p;
  const rowTypes = new WeakMap();
  // Anonymous projections can carry a declared type and a different boxed
  // type for every property. Keep both out of the visible structural key.
  const projectionTypes = new WeakMap();

  function stored(node,locals,expectedType,hint = {}) {
    const value = evaluate(node,locals,expectedType,hint);
    return storedValue(value,expectedType,hint);
  }

  function storedValue(value,expectedType,hint) {
    const apply = p.userConversion?.(value,expectedType,'implicit',false,hint.type);
    if (!apply) return p.copyValue(value,hint.type);
    const result = apply();
    hint.type = expectedType;
    delete hint.boxedType;
    delete hint.receiverRef;
    delete hint.constant;
    return result;
  }

  // Nullable values cross the host boundary as T or null. Use the declared
  // type, so an ordinary host wrapper's Value remains its own property.
  function nullableType(type) {
    if (!mayLift(type)) return;
    if (!type.endsWith('?')) return /^(?:System\.)?Nullable<(.+)>$/.exec(type)?.[1];
    const name = type.slice(0,-1);
    const declaration = p.lookupType?.(name);
    if (declaration?.kind === 'struct' || declaration?.kind === 'union' || declaration?.kind === 'enum' || declaration?.recordStruct) return name;
    if (defaultValue(name) != null) return name;
  }

  const lifted = liftedOperators(p,nullableType);
  const stringOperand = (value,type)=>(typeof value==='string' || value==null) && simple(type)==='string';
  // An enum's underlying integer is shared with ordinary numeric values.
  // Retain the operand type until string concatenation has formatted it.
  function concatenate(a,b,left,right,locals) {
    const operand = (value,hint)=>p.formatEnum(value,undefined,hint.boxedType ?? hint.type,
      hint.typeOwner ?? locals.owner) ?? value ?? '';
    return arithmeticResult('+',operand(a,left),operand(b,right),format,undefined,locals);
  }
  function nullableMember(value,type,name,context) {
    if (name === 'HasValue') {
      context.type = 'bool';
      return value != null;
    }
    if (name === 'Value') {
      context.type = type;
      return p.copyValue(requireValue(value),type);
    }
    context.result = type;
    return (...args)=>{
      if (args.length > 1) throw new TypeError('Expected at most one default value');
      return value!=null ? p.copyValue(value,type) : args.length ? convert(args[0],type) : defaultValue(type);
    };
  }

  // Capture storage during the ordinary read. Evaluating a receiver again to
  // obtain its reference would repeat calls and index argument side effects.
  function receiver(node,locals) {
    const hint = {chain:true,receiverNode:node};
    const target = evaluate(node,locals,undefined,hint);
    // Namespace-qualified CLR types share a static object across all type
    // arguments. Keep the closed receiver on this access, never on the object.
    if (node.kind==='member' && node.typeArgs?.length && !hint.type && p.clrStaticName(target)===node.name)
      hint.type = node.name+'<'+node.typeArgs.join(',')+'>';
    return {target,type:hint.type,conditional:hint.conditionalAccess,context:{
      receiverType:hint.boxedType ?? hint.type,
      initScope:node.receiver ? locals.initScope : undefined,
      receiverRef:hint.receiverRef,
      owner:locals.owner ?? p.scriptType(locals.receiver)
    }};
  }

  function indexReference(node,locals,target,context = {}) {
    if (arguments.length < 3) ({target,context} = receiver(node.target,locals));
    if (node.callerLocation) context.callerLocation = {...node.callerLocation,receiverText:node.target?.callerText};
    const inline = p.inlineAccess(target);
    const span = inline ?? spanAccess(target,context.receiverType,p.tick);
    if (span) {
      if (node.args.length!==1) throw new TypeError('Expected one span index');
      const key = evaluate(node.args[0],locals);
      if (!key?.[range]) return span.at(key?.[fromEnd]!==undefined ? offset(key,span.length,true) : startIndex(key) ?? key);
      const start = offset(key.left ?? 0,span.length);
      const end = offset(key.right ?? span.length,span.length);
      const view = inline ? spanAccess(inlineSpan(inline,!context.receiverRef)) : span;
      return {type:view.type,get:()=>view.slice(start,end-start)};
    }
    const targets = p.argumentTargets.indexer(target,context,node.args,locals);
    if (node.args.length > 1 && !Array.isArray(target) && typeof target !== 'string') {
      const indices = argumentsList(node.args,locals,node,undefined,undefined,targets);
      return member(target,indices[0],{...context,index:true,indices,indexNames:node.args.map(arg=>arg.argName)});
    }
    const type = Array.isArray(target) ? target[arrayType] : undefined;
    // CLR dictionary and List indexers bypass script overload binding.
    // Use their registered generic type, never infer it from a host property.
    let keyType;
    if (p.userConversion && node.args.length === 1) {
      const owner = isType.hostTypes.get(target)?.[0];
      if (target instanceof Map && dictionaryTypes.has(simple(owner))) keyType = typeArguments(owner)[0];
      if (Array.isArray(target) && simple(owner) === 'List') keyType = 'int';
    }
    let ref;
    for (const arg of node.args) {
      // Preserve the key's declared and boxed types without evaluating it twice.
      // Array and string indices are always offsets.
      const hint = keyType || !Array.isArray(target) && typeof target !== 'string' ? {} : undefined;
      let key = evaluate(arg,locals,keyType ?? targets?.(0,[]),hint);
      if (keyType) key = implicitArgument(keyType,key,hint);
      if (ref) target = ref.get();
      if (hint && arg.callerText !== undefined) hint.callerText = arg.callerText;
      const startBased = typeof key==='object' ? startIndex(key) : undefined;
      const special = key?.[range] || key?.[fromEnd]!==undefined || startBased!==undefined;
      if (special && hint) {
        // Prefer a real indexer, preserving writable storage and overloads.
        // A CLR dictionary or lookup can use the entire Index or Range as a key.
        const indexHint = {...hint,type:key[range] ? 'System.Range' : 'System.Index'};
        const explicit = member(target,key,{...context,index:true,indexOnly:true,indexHint,indexName:arg.argName});
        if (explicit) return explicit;
      }
      if (special && p.scriptType(target)) {
        // Implicit slicing only reads Length (or Count) when an end-relative
        // bound requires it, and both endpoints share that one read.
        let length;
        const position = index=>{
          if (index[fromEnd]===undefined) return index;
          length ??= (member(target,'Length',{...context,optional:true}) ?? member(target,'Count',context)).get();
          return length-index[fromEnd];
        };
        if (!key[range]) return member(target,startBased ?? position(key),{
          ...context,index:true,indexHint:{...hint,type:'int'},indexName:arg.argName
        });
        const start = position(key.left), end = position(key.right);
        const slice = member(target,'Slice',{...context,call:true}).get();
        const result = {};
        const value = p.call(slice,[start,end-start],[],result);
        return {...result,get:()=>value};
      }
      if (key?.[range]) {
        if (typeof target !== 'string' && !Array.isArray(target)) throw new TypeError('Expected array or string');
        const start = offset(key.left ?? 0,target.length);
        const end = offset(key.right ?? target.length,target.length);
        if (end < start) throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid range'));
        ref = {type,get:() => {
          if (typeof target === 'string') return target.slice(start,end);
          const items = [];
          const element = itemType(type);
          for (let i=start; i<end; i++) {
            tick();
            items.push(p.copyValue(member(target,i,{index:true}).get(),element));
            markBox(items,i-start,boxedAt(target,i));
          }
          if (type) Object.defineProperty(items,arrayType,{value:type});
          return items;
        }};
      } else {
        const pos = key?.[fromEnd] !== undefined ? offset(key,member(target,'Length').get(),true) : startBased ?? key;
        ref = member(target,pos,{...context,index:true,indexHint:pos===key ? hint : {type:'int'},
          indexName:arg.argName});
        const row = rowTypes.get(target);
        if (row && Number.isInteger(pos)) ref = {...ref,...row[pos]};
      }
    }
    // Keep the receiver live for a[i].Field and a[i].Mutate(). Only writes
    // to the element itself (including ref writes) copy a struct.
    if (Array.isArray(target) && ref?.set) {
      const declared = itemType(context.receiverType);
      const element = declared?.startsWith('(') ? declared : ref.type ?? itemType(type);
      const set = ref.set;
      ref.type = element;
      ref.set = (v,sourceType)=>set(p.copyValue(v,sourceType),sourceType);
    }
    return ref;
  }

  // Bind only methods registered by CLR collections. A conversion can execute
  // script code, so it must run before evaluating the next argument.
  function collectionArgument(parameters,i,node,value,hint) {
    if (node.modifier) return value;
    const type = (node.argName ? parameters.find(x=>x.name===node.argName) : parameters[i])?.type;
    return implicitArgument(type,value,hint);
  }

  function implicitArgument(type,value,hint) {
    if (!type || type === hint.type) return value;
    const convert = p.userConversion?.(value,type,'implicit',false,hint.type);
    if (!convert) return value;
    hint.type = type;
    delete hint.boxedType;
    delete hint.receiverRef;
    delete hint.constant;
    return convert();
  }

  // The value of an assignment is the converted value, including after an
  // await. Initializers and ??= follow the same conversion as a plain write.
  function assignValue(ref,value,hint,context) {
    const result = implicitArgument(ref.type,value,hint);
    write(ref,result,hint.type,hint.boxedType);
    if (context) context.type = ref.type ?? hint.type;
    if (['object','dynamic'].includes(simple(ref.type))) {
      ref.boxedType = hint.boxedType ?? hint.type;
      if (context) context.boxedType = hint.boxedType ?? hint.type;
    }
    return result;
  }

  function argumentsList(nodes,locals,node,fn,delegateType,indexTargets) {
    const hints = nodes.map(()=>({}));
    const values = [];
    values[argumentHints] = hints;
    const plan = fn && p.handlerArguments?.(fn,nodes,locals,node?.types);
    const targets = indexTargets ?? (fn && p.argumentTargets(fn,nodes,locals,node?.types,delegateType));
    const collection = p.collectionParameters?.get(fn)?.();
    for (let i=0;i<nodes.length;i++) {
      const target = plan?.(i,values);
      if (target) hints[i].handlerExtra = target.extra;
      const value = argument(nodes[i],locals,hints[i],target?.type ?? targets?.(i,values));
      values.push(collection?.length === nodes.length ? collectionArgument(collection,i,nodes[i],value,hints[i]) : value);
    }
    if (node?.callerLocation) Object.defineProperty(values,Symbol.for('csharp.caller'),{
      value:{...node.callerLocation,receiverText:(node.callee ?? node).target?.callerText}
    });
    return values;
  }

  function argument(node,locals,hint,type) {
    hint.modifier = node.modifier;
    if (node.callerText !== undefined) hint.callerText = node.callerText;
    hint.typeOwner = locals.owner ?? p.scriptType(locals.receiver);
    if (node.kind !== 'out' && !['ref','out'].includes(node.modifier)) return evaluate(node,locals,type,hint);
    if (node.name === '_') return scriptReference(p,node.type ?? 'var',node.modifier,()=>null,()=>{});
    if (node.kind === 'out') declare(locals,node.name,null,node.type);
    const ref = reference(node.kind === 'out' ? {kind:'name',name:node.name} : node,locals);
    if (!ref.set) throw new Error('Expected writable argument');
    hint.type = ref.type;
    return scriptReference(p,ref.type ?? 'var',node.modifier,ref.get,ref.set,ref);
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
        else if (type) {
          const hint = {};
          result.push(stored(items[i],locals,type,hint));
          if (['object','dynamic'].includes(simple(type))) markBox(result,i,hint.boxedType ?? hint.type);
        }
        else {
          const hint = {};
          const value = evaluate(items[i],locals,undefined,hint);
          const itemType = hint.type ?? p.scriptType(value)?.name ??
            ({number:'double',string:'string',boolean:'bool'})[typeof value] ?? 'object';
          if (inferred && inferred !== itemType)
            inferred = commonType(inferred,itemType) ?? 'object';
          else inferred = itemType;
          result.push(p.copyValue(value,hint.type));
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
    const fields = anonymous && Object.create(null);
    for (const item of items ?? []) {
      tick();
      if (anonymous) {
        const value = receiver();
        const key = item.kind === 'assign' ? item.left.name : item.name;
        if (!key || Object.hasOwn(value,key)) throw new Error('Invalid anonymous member');
        const hint = {};
        value[key] = stored(item.kind === 'assign' ? item.right : item,locals,undefined,hint);
        fields[key] = {type:hint.type,boxedType:hint.boxedType};
      } else if (item.kind === 'assign') {
        const {left,right} = item;
        if (right.kind === 'array' && right.initializer) {
          if (left.kind === 'index') {
            const args = left.args.map(arg=>{
              const hint = {};
              const value = evaluate(arg,locals,undefined,hint);
              return {kind:'literal',value,numericType:hint.type,boxedType:hint.boxedType,argName:arg.argName};
            });
            const index = {...left,args};
            populate(()=>indexReference(index,locals,receiver()).get(),right.items,locals);
          } else populate(()=>member(receiver(),left.name).get(),right.items,locals);
        } else {
          const value = receiver();
          const ref = left.kind === 'index' ? indexReference(left,locals,value,{initializer:true})
            : member(value,left.name,{initializer:true});
          const hint = {};
          const item = evaluate(right,locals,ref.type,hint);
          assignValue(ref,item,hint);
        }
      } else {
        const args = item.kind === 'array' && item.initializer ? item.items : [item];
        const add = member(receiver(),'Add',{call:true}).get();
        p.call(add,argumentsList(args,locals,undefined,add),args.map(arg=>arg.argName));
      }
    }
    if (anonymous) projectionTypes.set(receiver(),fields);
  }

  const match = patterns(p,evaluate);

  function* elements(items,locals,elementType) {
    for (const item of items) {
      if (item.kind === 'unary' && item.op === '..') {
        const hint = {};
        const src = evaluate(item.arg,locals,undefined,hint);
        // Convert each source element before advancing the iterator. This
        // keeps user conversion side effects in order, even after an await.
        const inline = p.inlineAccess(src);
        if (inline) {
          for (let i=0;i<inline.length;i++) {
            tick();
            const slot = inline.at(i);
            const entry = {type:inline.element,boxedType:slot.boxedType};
            yield [storedValue(slot.get(),elementType,entry),entry];
          }
          continue;
        }
        const type = itemType(hint.type) ?? (Array.isArray(src) ? itemType(src[arrayType]) : undefined);
        const cursor = {};
        for (const value of p.iterable(src,cursor)) {
          tick();
          const entry = {type,boxedType:cursor.boxedType};
          const item = src instanceof Map ? {Key:value[0],Value:value[1]} : value;
          yield [storedValue(item,elementType,entry),entry];
        }
      } else {
        const hint = {};
        yield [stored(item,locals,elementType,hint),hint];
      }
    }
  }

  function formatHole(part,locals,input,info) {
    // Interpolation supplies no preferred operand type. Only an explicit
    // host scalar registration may select a conversion for a wrapper.
    const scalar = p.operand(input,info);
    let value = p.formatEnum(scalar,part.format,info.boxedType ?? info.type,info.typeOwner ?? locals.owner) ??
      format(scalar,part.format,info.type);
    if (part.alignment != null) {
      const n = typeof part.alignment === 'number' ? part.alignment : evaluate(part.alignment,locals);
      if (!Number.isInteger(n) || Math.abs(n) > 1048576) throw new RangeError('Alignment limit');
      value = n < 0 ? value.padEnd(-n) : value.padStart(n);
    }
    return value;
  }

  function interpolate(parts,locals) {
    let text = '';
    for (const part of parts) {
      tick();
      if (typeof part === 'string') text = bounded(text + part);
      else {
        const info = {};
        const value = formatHole(part,locals,evaluate(part.expr,locals,undefined,info),info);
        text = bounded(text + value);
      }
    }
    return text;
  }

  // Propagate null only through the remainder of an unbroken ?. chain.
  function evaluateNode(node,locals,expectedType,context = {}) {
    tick();
    // Keep frequent leaf reads out of the larger evaluator. They need no
    // expression helpers, but still pass through diagnostics and tick().
    switch (node.kind) {
      case 'literal':
        if (node.nameofCall && shadowsNameof(node.nameofCall,locals))
          return evaluateOperation(node.nameofCall,locals,expectedType,context);
        context.constant = node.constant ?? true;
        if (node.lambda) context.lambda = node.lambda;
        context.boxedType = node.boxedType;
        context.type = node.numericType ?? (Number.isInteger(node.value) ? 'int' :
          typeof node.value === 'string' ? 'string' : typeof node.value === 'boolean' ? 'bool' : undefined);
        return node.decimalText !== undefined ? decimal(node.decimalText) : node.value;
      case 'name': return readReference(reference(node,locals),node,context);
      default: return evaluateOperation(node,locals,expectedType,context);
    }
  }

  function evaluateOperation(node,locals,expectedType,context) {
    const run = (n,type) => evaluate(n,locals,type);
    const skip = () => context.chain && !node.parenthesized ? skipped : null;
    const read = ref => readReference(ref,node,context);
    switch (node.kind) {
      case 'member': case 'index': {
        const {target,type,conditional,context:access} = receiver(node.target,locals);
        const inner = node.optional && nullableType(type);
        if (inner) access.receiverType = inner;
        const finish = value=>{
          if (!conditional && !node.optional) return value;
          if (context.invocation)
            context.result ??= lifted.accessType(inner || type,node,access.owner,context.invocation,
              target===skipped || target==null ? locals : undefined);
          else context.type ??= lifted.accessType(inner || type,node,access.owner);
          return lifted.finishAccess(context,node,value);
        };
        if (target === skipped || node.optional && target == null) return finish(skip());
        if (node.kind === 'index') {
          const value = read(indexReference(node,locals,target,access));
          context.type ??= /^(.*)\[,*\]$/.exec(type)?.[1];
          return finish(value);
        }
        if (['HasValue','Value','GetValueOrDefault'].includes(node.name)) {
          const nullable = !node.optional && nullableType(type);
          if (nullable) return finish(nullableMember(target,nullable,node.name,context));
        }
        if (typeof target === 'function' && node.name === 'Invoke') {
          context.type = type;
          return finish(target);
        }
        const spanMember = spanAccess(target,access.receiverType,p.tick)?.member(node.name);
        if (spanMember) return finish(read(spanMember));
        const value = read(member(target,node.name,{...access,call:context.call,types:node.typeArgs ?? []}));
        const field = projectionTypes.get(target)?.[node.name];
        if (field) {
          context.type = field.type;
          context.boxedType = field.boxedType;
        }
        return finish(value);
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
        const value = construct(type,argumentsList(node.args,locals,node,type),locals,node.args.map(arg=>arg.argName));
        return initialize(value,node.init,locals);
      }
      case 'with': return initialize(p.clone(run(node.arg)),node.init,locals);
      case 'stackalloc': {
        const element = stackElement(node,expectedType);
        context.type = expectedType;
        return managedSpan(p,makeArray(node,locals,element+'[]'),element,expectedType,!!node.init);
      }
      case 'pointer': throw new Error('Unsafe memory access is unavailable');
      case 'array': {
        if (node.queryRow) {
          // A transparent query row can contain values with different types
          // even when all of their JavaScript representations are numbers.
          const types = [];
          const row = node.items.map(item=>{
            const hint = {};
            const value = stored(item,locals,undefined,hint);
            types.push({type:hint.type,boxedType:hint.boxedType});
            return value;
          });
          rowTypes.set(row,types);
          return row;
        }
        const collection = p.collectionTarget(expectedType,locals.owner);
        if (expectedType && expectedType!=='var') context.type = expectedType;
        if (collection && !node.items.length && !node.constructorArgs) {
          context.type = collection;
          return construct(collection,simple(collection)==='ImmutableArray' ? [[]] : [],locals);
        }
        if (node.constructorArgs) {
          if (!expectedType || expectedType === 'var') throw new TypeError('Missing collection target type');
          const args = argumentsList(node.constructorArgs,locals,node,expectedType);
          const result = construct(expectedType,args,locals,node.constructorArgs.map(arg=>arg.argName));
          const add = member(result,'Add',{call:true}).get();
          for (const [value,hint] of elements(node.items,locals,itemType(expectedType))) {
            const args = [value];
            Object.defineProperty(args,Symbol.for('csharp.hints'),{value:[hint]});
            p.call(add,args,[],{});
          }
          return result;
        }
        if (!expectedType) context.collectionLiteral = true;
        const builder = !collection && p.collectionBuilder(expectedType,locals.owner);
        const element = builder?.element ?? itemType(collection ?? expectedType), values = [];
        const boxing = ['object','dynamic'].includes(simple(element));
        for (const [value,hint] of elements(node.items,locals,element)) {
          values.push(value);
          if (boxing) markBox(values,values.length-1,hint.boxedType ?? hint.type);
        }
        if (builder) {
          context.type = expectedType;
          return builder.build(values);
        }
        if (expectedType?.endsWith('[]'))
          Object.defineProperty(values,arrayType,{value:expectedType});
        if (collection && ['List','HashSet','SortedSet','ImmutableArray'].includes(simple(collection)))
          return construct(collection,[values],locals);
        return values;
      }
      case 'tuple': {
        const fields = tupleFields(expectedType) ?? [];
        if (fields.length && fields.length !== node.items.length) throw new TypeError('Tuple arity mismatch');
        const tuple = node.items.map((item,i)=>{
          const hint = {};
          const value = stored(item,locals,fields[i]?.type,hint);
          const name = item.argName ?? (['name','member'].includes(item.kind) ? item.name : null);
          fields[i] ??= {type:hint.type,name};
          if (['object','dynamic','ValueType'].includes(simple(fields[i].type)))
            fields[i].boxedType = hint.boxedType ?? hint.type;
          return value;
        });
        return makeTuple(tuple,fields,p.copyValue);
      }
      case 'call': {
        if (p.omitCall?.(node,locals)) return;
        const callee = {chain:true,call:true,invocation:node};
        const fn = evaluate(node.callee,locals,undefined,callee);
        if (fn === skipped) {
          context.type = callee.result ?? lifted.accessType(callee.type,{name:'Invoke'},locals.owner,node);
          return lifted.finishAccess(context,node,skip());
        }
        if (typeof fn !== 'function') throw new TypeError('Expected callable');
        const args = argumentsList(node.args,locals,node,fn,callee.type);
        context.type = typeof callee.result === 'function'
          ? callee.result(args[Symbol.for('csharp.hints')],node.types) : callee.result;
        context.types = node.types;
        if (callee.type) {
          context.delegateType = callee.type;
          context.delegateOwner = callee.typeOwner ?? locals.owner;
        }
        const result = p.call(fn,args,node.args.map(arg=>arg.argName),context);
        return callee.conditionalAccess ? lifted.finishAccess(context,node,result) : result;
      }
      case 'treeBlock': {
        // Expression.Block owns fresh local cells on each entry. Nested
        // delegates retain the cells of the invocation that created them.
        const inner = scope(locals);
        for (const {name,type} of node.variables) {
          tick();
          declare(inner,name,defaultValue(type,inner.owner),type);
        }
        const returns = node.type !== 'void' && node.type !== 'System.Void';
        for (let i=0;i<node.items.length;i++) {
          if (returns && i === node.items.length-1)
            return evaluate(node.items[i],inner,node.type,context);
          evaluate(node.items[i],inner,undefined,{discard:true});
        }
        context.type = 'void';
        return;
      }
      case 'lambda': return lambda(node,locals,expectedType,context,p);
      case 'cast': {
        if (node.name.includes('*')) throw new Error('Unsafe memory access is unavailable');
        const source = {};
        const value = evaluate(node.arg,locals,node.name,source);
        context.type = node.name;
        context.constant = source.constant;
        if (simple(node.name) === 'object') context.boxedType = source.boxedType ?? source.type;
        // "as" tests compatibility without invoking a conversion operator.
        // Explicit operators are selected by the operand's declared type,
        // including small long/ulong values stored as JavaScript numbers.
        if (node.soft) return isType(value,node.name,source.boxedType ?? source.type,locals.owner) ? value : null;
        // An explicit unbox must match the value type. Numeric conversions
        // apply only after unboxing, e.g. (int)(long)boxedLong.
        if (simple(source.type) === 'object') {
          const target = scalarBoxType(node.name);
          if (target && value == null && target !== 'string' && !nullableType(node.name))
            throw new Thrown(makeException('NullReferenceException','Cannot unbox null'));
          if (target && value != null && scalarBoxType(source.boxedType) && !isType(value,node.name,source.boxedType))
            throw new Thrown(makeException('InvalidCastException','Cannot unbox as ' + node.name));
        }
        if (value==null && nullableType(source.type) && !nullableType(node.name) &&
            nullableType(node.name+'?')) requireValue(value);
        return convert(checked(value,node.name,locals),node.name,'explicit',locals.checked,source.type,locals.owner);
      }
      case 'default':
        context.type = node.name || expectedType;
        return defaultValue(context.type);
      case 'typeof': return p.describe(node.name,locals.owner ?? p.scriptType(locals.receiver));
      case 'throw': throw new Thrown(run(node.expr));
      case 'interpolate': {
        const handler = !node.utf8 && p.interpolateHandler(expectedType,node.parts,locals,context,context.handlerExtra);
        if (handler) return handler.value;
        const text = interpolate(node.parts,locals);
        return node.utf8 ? Array.from(new TextEncoder().encode(text),b=>{tick(); return b;}) : text;
      }
      case 'sizeof': {
        managedLayout ??= layouts(p,message=>{ throw new TypeError('sizeof: '+message); },true);
        return managedLayout(node.name,locals.owner ?? p.scriptType(locals.receiver)).size;
      }
      case 'is': {
        const source = {};
        const value = evaluate(node.arg,locals,undefined,source);
        return match(node.pattern,value,locals,source.boxedType ?? source.type,source.type);
      }
      case 'switch': {
        const source = {};
        const value = evaluate(node.arg,locals,undefined,source);
        for (const arm of node.arms) {
          const inner = scope(locals);
          if (match(arm.pattern,value,inner,source.boxedType ?? source.type,source.type) &&
              (!arm.guard || p.condition(evaluate(arm.guard,inner),inner)))
            return evaluate(arm.expr,inner,expectedType,context);
        }
        throw new Thrown({Message:'No matching switch arm',Name:'SwitchExpressionException'});
      }

      case 'range':
        context.type = 'System.Range';
        return makeRange(node.left && run(node.left),node.right && run(node.right));
      case 'conditional': {
        const yes = p.condition(run(node.test),locals);
        const {arm,target,finish} = lifted.conditional(node,yes,locals,expectedType);
        return finish(evaluate(arm,locals,target,context),context);
      }
      case 'assign': {
        if (node.left.kind === 'tuple') {
          const value = run(node.right);
          node.left.items.forEach((item,i)=>{
            if (item.name !== '_') write(reference(item,locals),member(value,'Item'+(i+1)).get());
          });
          return value;
        }
        let ref, conditional;
        function finish(value) {
          return conditional ? lifted.finishAccess(context,node,value) : value;
        }
        if (node.left.kind === 'member' || node.left.kind === 'index') {
          const receiverInfo = receiver(node.left.target,locals);
          const {target,context:access} = receiverInfo;
          conditional = node.left.optional || receiverInfo.conditional;
          if (target === skipped || node.left.optional && target == null) {
            context.type = lifted.accessType(receiverInfo.type,node.left,access.owner);
            return finish(null);
          }
          ref = node.left.kind === 'index' ? indexReference(node.left,locals,target,access)
            : member(target,node.left.name,access);
        } else ref = reference(node.left,locals,false,node.op==='=');
        if (node.op === '=' && node.right.op === 'ref') {
          if (!ref.rebind) throw new TypeError('Expected a reassignable reference');
          ref.rebind(reference(node.right.arg,locals,ref.readonly));
          context.type = ref.type;
          // A chained ref assignment produces the newly selected location.
          // Capturing it must not evaluate the target again or read its value.
          if (context.requestReference) {
            // A later target in this deconstruction may redirect the same alias.
            context.reference = ref.fork();
            return;
          }
          return ref.get();
        }
        if (ref.event && (node.op === '+=' || node.op === '-='))
          return ref.event(node.op,run(node.right));
        if (node.op === '=') {
          const hint = {};
          const value = evaluate(node.right,locals,ref.type,hint);
          return finish(assignValue(ref,value,hint,context));
        }
        const old = ref.get();
        if (node.op === '??=') {
          context.type = ref.type;
          if (old != null) {
            context.boxedType = ref.boxedType;
            return finish(lifted.coalesce(node,locals,ref.type,context,old,true));
          }
          const source = {};
          const value = evaluate(node.right,locals,ref.type,source);
          const assigned = assignValue(ref,value,source,context);
          return finish(lifted.coalesce(node,locals,ref.type,context,assigned,false,source.type));
        }
        const right = {};
        const rhs = evaluate(node.right,locals,ref.type,right);
        const op = node.op.slice(0,-1);
        if (!p.hasExtensionOperators && ref.type==='int' && right.type==='int' &&
            typeof old==='number' && typeof rhs==='number') {
          context.type='int';
          return finish(write(ref,arithmeticResult(op,old,rhs,format,'int',locals)));
        }
        if (mayLift(ref.type) || mayLift(right.type)) {
          const liftedResult = lifted.binary({...node,op},old,rhs,ref.type,right.type,locals);
          if (liftedResult) {
            context.type = ref.type ?? liftedResult.type;
            return finish(write(ref,narrow(liftedResult.value,nullableType(ref.type) ?? ref.type,locals)));
          }
        }
        if (old !== null && typeof old === 'object') {
          const mutation = p.operator?.(node.op,locals.checked,true,old,rhs);
          if (mutation) return mutation.value;
        }
        const overloaded = p.binaryOperator(op,locals.checked,old,rhs,ref.type,right.type,locals.owner ?? p.scriptType(locals.receiver));
        if (overloaded) {
          context.type = ref.type;
          return finish(write(ref,overloaded.value));
        }
        const left = {type:ref.type};
        const a = typeof old === 'object' ? p.paired(old,rhs,left,right) : old;
        const b = typeof rhs === 'object' ? p.paired(rhs,a,right,left) : rhs;
        const type = commonType(integerType(a,left.type,b),integerType(b,right.type,a),node);
        context.type = left.type ?? type;
        const value = op==='+' && (stringOperand(a,left.type) || stringOperand(b,right.type))
          ? concatenate(a,b,left,right,locals) : arithmeticResult(op,a,b,format,type,locals);
        return finish(write(ref,narrow(value,left.type,locals)));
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
          if (old==null && nullableType(ref.type)) {
            context.type = ref.type;
            return write(ref,null);
          }
          if ((!node.postfix || context.discard) && typeof old === 'object' && old !== null) {
            const mutation = p.operator?.(node.op,locals.checked,true,old);
            if (mutation) return mutation.value;
          }
          const overloaded = p.unaryOperator(node.op,locals.checked,old,ref.type,locals.owner ?? p.scriptType(locals.receiver));
          context.type = ref.type;
          const previous = overloaded ? old : p.operand(old,context,'int');
          context.type = integerType(previous,context.type);
          const next = overloaded ? overloaded.value : arithmeticResult(node.op[0],isDecimal(previous) ? previous : scalar(previous),1,
            format,simple(context.type),locals);
          const value = write(ref,narrow(next,context.type,locals));
          return node.postfix ? previous : value;
        }
        let value = evaluate(node.arg,locals,expectedType,context);
        if (node.op === 'ref') return value;
        if (node.postfix && node.op === '!') return value;
        const inner = nullableType(context.type);
        if (inner) {
          context.type = lifted.unaryType(node.op,inner);
          if (value==null) return null;
        }
        const overloaded = p.unaryOperator(node.op,locals.checked,value,context.type,locals.owner ?? p.scriptType(locals.receiver));
        if (overloaded) { context.type = overloaded.type; return overloaded.value; }
        value = node.op === '!' ? p.asBool(value,context) : p.operand(value,context,'int');
        if (isDecimal(value)) {
          if (node.op === '+') return value;
          if (node.op === '-') {
            const {coefficient,scale,negative} = decimalParts(value);
            return makeDecimal(-coefficient,scale,!negative);
          }
          throw new TypeError('Invalid decimal operator '+node.op);
        }
        context.type = integerType(value,context.type);
        if (node.op === '!') {
          if (typeof value !== 'boolean') throw new TypeError('Expected a boolean condition');
          context.type = inner ? 'bool?' : 'bool';
          return !value;
        }
        if (node.op === '-') {
          if (simple(context.type) === 'ulong') throw new TypeError('Unary minus is unavailable for ulong');
          if (simple(context.type) === 'uint') context.type = 'long';
          else if (['byte','sbyte','short','ushort'].includes(context.type)) context.type = 'int';
          return narrow(-scalar(value),context.type,locals);
        }
        if (node.op === '+') return typeof value === 'bigint' ? value : +scalar(value);
        if (node.op === '~') {
          const type = simple(context.type);
          if (type === 'long' || type === 'ulong') return fit64(~BigInt(scalar(value)),type);
          return type === 'uint' ? ~scalar(value) >>> 0 : ~scalar(value);
        }
        if (node.op === '^') {
          context.type = 'System.Index';
          return makeIndex(value,true);
        }
        throw new Error('Unsupported unary operator ' + node.op);
      }
      case 'binary': {
        const left = {}, right = {};
        let a = evaluate(node.left,locals,undefined,left);
        if (node.op === '&&' || node.op === '||') {
          const first = p.logicalStart(node.op,a,left,locals);
          const result = first.done ? first :
            p.logicalEnd(node.op,first,evaluate(node.right,locals,undefined,right),right,locals);
          context.type = result.type;
          return result.value;
        }
        if (node.op === '??') {
          if (a != null) {
            context.type = left.type;
            context.boxedType = left.boxedType;
            return lifted.coalesce(node,locals,left.type,context,a,true);
          }
          const value = evaluate(node.right,locals,expectedType,context);
          return lifted.coalesce(node,locals,left.type,context,value,false,context.type);
        }
        let b = evaluate(node.right,locals,undefined,right);
        // Plain Int32 operands have no script methods. Keep the shared
        // overflow and division rules, skipping candidate arrays and lookup.
        if (!p.hasExtensionOperators && left.type==='int' && right.type==='int' &&
            typeof a==='number' && typeof b==='number') {
          if (arithmetic.has(node.op)) {
            context.type='int';
            context.constant=left.constant && right.constant;
          } else context.type='bool';
          return arithmeticResult(node.op,a,b,format,'int',locals);
        }
        if (mayLift(left.type) || mayLift(right.type)) {
          const liftedResult = lifted.binary(node,a,b,left.type,right.type,locals);
          if (liftedResult) { context.type = liftedResult.type; return liftedResult.value; }
        }
        const overloaded = p.binaryOperator(node.op,locals.checked,a,b,left.type,right.type,locals.owner ?? p.scriptType(locals.receiver));
        if (overloaded) { context.type = overloaded.type; return overloaded.value; }
        if ((node.op==='==' || node.op==='!=') && simple(left.type)!=='object' && simple(right.type)!=='object' &&
            (isTuple(a) && isTuple(b) || p.scriptType(a)?.kind==='record' || p.scriptType(b)?.kind==='record'))
          return p.valueEquals(a,b)===(node.op==='==');
        if (typeof a === 'object') a = p.paired(a,b,left,right);
        if (typeof b === 'object') b = p.paired(b,a,right,left);
        // C# promotes an Int64 operand before comparing it to a double.
        // JS compares BigInt and Number at their original precision.
        if (typeof a==='bigint' && typeof b==='number' && doubleType.test(right.type)) a=Number(a);
        if (typeof b==='bigint' && typeof a==='number' && doubleType.test(left.type)) b=Number(b);
        if (arithmetic.has(node.op)) {
          context.type = commonType(integerType(a,left.type,b),integerType(b,right.type,a),node);
          context.constant = left.constant && right.constant;
        }
        if (node.op==='+' && (stringOperand(a,left.type) || stringOperand(b,right.type))) {
          context.type='string';
          return concatenate(a,b,left,right,locals);
        }
        const result = arithmeticResult(node.op,a,b,format,context.type,locals);
        if (isDecimal(result)) context.type = 'decimal';
        return result;
      }
      default: throw new Error('Unsupported expression ' + node.kind);
    }
  }

  return {evaluate,match,indexReference,initialize,receiver,elements,argumentsList,collectionArgument,assignValue,formatHole,
    skipped,finishAccess:lifted.finishAccess,accessType:lifted.accessType,coalesce:lifted.coalesce,
    conditional:lifted.conditional};
}
