import { names } from './names.js';
import {checkedHostArguments} from './references.js';
import {hostOperands} from './host-operands.js';
import {withExceptionFrame,captureExceptionFrames,matchesException} from './errors.js';
import { canonical,generics,nullableSyntax } from './generics.js';
import { hostBindings,hostCall } from './host.js';
import { entryLifetime,cleanup } from './entry-lifetime.js';
import { fieldEvents } from './field-events.js';
import { cooperativeCalls } from './cooperative.js';
import { boxedAt, markBox } from './boxing.js';
import { itemType } from './patterns.js';
import { getInvocationList } from './operators.js';
import { library } from '../clr/index.js';
import { listStates } from '../clr/sequence.js';
import { asyncBody } from './async.js';
import { iteratorBody } from './iterator.js';
import { expressions } from './expressions.js';
import { typedLambda,lambdaLocals } from './lambdas.js';
import { lambdaCall,lambdaMember,groupOutput } from './lambda-calls.js';
import { lambdaClr } from '../clr/lambda-clr.js';
import { statements } from './statements.js';
import { simple, defaultValue as primitiveDefault, convert, primitiveMatch, typeArguments } from './types.js';
import { blocked, own, read, scope, withInitScope, cell, aliasCell, declare, hostReference, select, bind } from './bindings.js';

import {Thrown,makeException} from './errors.js';
import {constantInteger} from '../language/constant-integer.js';
import { delegateMethod } from './delegates.js';
import {scriptConversions} from './conversions.js';
import {collectionAssignable,scriptAssignable} from './assignability.js';
import {satisfiesConstraints} from './constraints.js';
import {extensions} from './extensions.js';
import {scriptValues} from './values.js';
import {recordCloner} from './record-copy.js';
import {recordFormatting} from './record-format.js';
import {inlineArrays} from './inline-arrays.js';
import {inlineSpan,managedSpan} from './spans.js';
import {collectionBuilders} from './collection-builder.js';
import {interpolationHandlers,isHandler} from './interpolation-handlers.js';
import {handlerArguments} from './handler-arguments.js';
import {argumentTargets,positionalArguments} from './argument-targets.js';
import {delegateLevels,delegateArguments} from './lambdas.js';
import {staticHints} from './static-hints.js';
import {omittedCalls} from './omitted-calls.js';
import {isTuple,makeTuple,tupleReference,tupleFields} from './tuples.js';
import {conditions} from './conditions.js';
import {dispatchTable} from './dispatch.js';
import {moduleInitializers,validateInitializers} from '../language/module-initializers.js';
import {validateSemantics} from '../semantics/validate.js';
import {sourceBytecode} from './source-bytecode.js';

// Share the accessors across reads, but resolve the box on every access so
// aliases see changes made by other references or by the host.
class BoxedArrayCell {
  #target;
  #key;
  constructor(target,key,ref,type) {
    Object.assign(this,ref);
    this.#target = target;
    this.#key = key;
    this.type = type;
    this.set = ref.set && ((value,sourceType)=>{
      ref.set(value,sourceType);
      markBox(target,key,sourceType);
    });
  }
  get boxedType() { return boxedAt(this.#target,this.#key); }
  set boxedType(type) {
    // Ignore any copied metadata until this reference has been bound.
    if (this.#target) markBox(this.#target,this.#key,type);
  }
}

export function createSession(unit,options,extra,perEntry=true) {
  const {globals,classes:factories,maxSteps,maxDepth,write} = options;
  let currentEntry;
  const liveEntries = new Set();
  const entrySignal = ()=>currentEntry?.signal ?? lifetime.signal;
  const fieldEvent = perEntry && unit.classes.some(c=>c.fields?.some(f=>f.event && !f.property))
    ? fieldEvents(entrySignal) : undefined;
  const entryError = ()=>currentEntry?.onError ?? options.onError;
  const entryMethods = new WeakMap();
  function withEntry(entry,fn) {
    if (disposed || entry?.disposed) throw new Error('Instance disposed');
    if (entry === currentEntry) return fn();
    const saved = currentEntry;
    currentEntry = entry;
    try { return fn(); }
    finally { currentEntry = saved; }
  }
  function bindEntry(fn) {
    // Standalone scripts can never switch globals during a callback.
    if (!perEntry) return fn;
    const entry = currentEntry;
    return (...args)=>withEntry(entry,()=>fn(...args));
  }
  // The linker replaces member lists on session-local declarations only.
  // Open generic types can otherwise point directly into the parsed unit.
  if (unit.classes.some(c=>c.kind==='record' && c.base))
    unit = {...unit,classes:unit.classes.map(c=>c.kind==='record' && c.base ? {...c} : c)};
  const {root,binding,staticImports,namespaceMember,namespacePath,nested,declaring,expand,imports,importPath,fullName} = names(unit);
  validateSemantics(unit,(name,owner)=>binding(name,owner)?.type);
  const generic = generics(tick,declaring);
  const linkedRecords = new WeakSet();
  function resolveType(name,owner) {
    const match = binding(name,owner);
    if (match?.type) return generic.close(match.type,match.expanded ?? name,owner);
  }
  function lookupType(name,owner) {
    const type = resolveType(name,owner);
    // Reflection can inspect a record before its first allocation.
    if (type?.kind === 'record' && type.base && !linkedRecords.has(type)) hierarchy(type);
    return type;
  }
  function bindHost(fn) {
    const entry = currentEntry;
    const bound = (...args)=>{
      if (disposed || entry?.disposed) throw new Error('Instance disposed');
      return entry === currentEntry ? fn(...args) : withEntry(entry,()=>fn(...args));
    };
    fieldEvent?.bind(bound);
    return bound;
  }
  const host = hostBindings({tick,resume,entrySignal,bindHost});
  const cooperative = cooperativeCalls(host);

  const objects = new WeakMap(), statics = new Map(), callbacks = new WeakMap();
  const namespaceObjects = new WeakMap();
  function namespaceRef(node) {
    if (!(node instanceof Map)) return read(staticObject(node));
    const target = Object.create(null);
    namespaceObjects.set(target,node);
    return read(target);
  }
  let disposed = false, budget = {steps:0}, depth = 0, currentMethod;
  function tick() {
    if (disposed || currentEntry?.disposed) throw new Error('Instance disposed');
    if (++budget.steps > maxSteps) throw new RangeError('Step limit exceeded');
  }
  function resume(fn) {
    if (depth >= maxDepth) throw new RangeError('Call depth limit exceeded');
    depth++;
    try { tick(); return fn(); }
    finally { depth--; }
  }
  function run(fn) {
    if (!depth) budget = {steps:0};
    return resume(fn);
  }
  // The host can start another invocation while this one waits. Retain the
  // original budget by reference, including work scheduled by nested calls.
  function capture() {
    const saved = budget, entry = currentEntry;
    const restore = captureExceptionFrames();
    return fn => {
      const previous = budget;
      budget = saved;
      try { return withEntry(entry,()=>restore(()=>resume(fn))); }
      finally { budget = previous; }
    };
  }
  function hierarchy(type) {
    const chain = [];
    while (type) {
      if (chain.includes(type) || chain.length >= 64) throw new Error('Invalid inheritance chain');
      chain.push(type);
      type = resolveType(type.base,type.baseLexical ?? type);
    }
    if (chain[0]?.kind === 'record' && !linkedRecords.has(chain[0])) linkRecordMembers(chain);
    return chain;
  }

  // A positional parameter reuses an accessible concrete member inherited
  // from a base record. Keep the parameter for base(...) and deconstruction,
  // but leave the inherited storage entirely under the base constructor.
  function linkRecordMembers(chain) {
    const inherited = new Map();
    for (let i=chain.length-1;i>=0;i--) {
      const owner = chain[i];
      if (owner.kind !== 'record') continue;
      if (inherited.size && !linkedRecords.has(owner)) {
        const reused = new Set();
        owner.fields = owner.fields.flatMap(field=>{
          const base = field.primary && inherited.get(field.name);
          if (!base) return field;
          if (base.modifiers?.includes('abstract')) return {...field,modifiers:['public','override']};
          reused.add(field.name);
          return [];
        });
        if (reused.size) owner.methods = owner.methods.map(ctor=>{
          if (!ctor.primary || ctor.body?.kind !== 'block') return ctor;
          const items = ctor.body.items.filter(({expr})=>
            !(expr?.kind === 'assign' && expr.left?.target?.receiver && reused.has(expr.left.name)));
          return {...ctor,body:{...ctor.body,items}};
        });
      }
      linkedRecords.add(owner);
      if (i) for (const field of owner.fields) {
        if (field.static || field.event || field.explicitInterface || field.parameters) continue;
        if (field.public || field.modifiers?.some(m=>m==='internal' || m==='protected'))
          inherited.set(field.name,field);
      }
    }
  }
  const enumNames = new Set(unit.classes.filter(c=>c.kind==='enum').map(c=>c.name));
  function isType(value,name,sourceType,owner) {
    const info = objects.get(value);
    if (info?.chain[0].kind === 'union' &&
        ['IUnion','System.Runtime.CompilerServices.IUnion','ValueType','System.ValueType'].includes(name))
      return true;
    if (info && simple(name) !== 'object') {
      const desired = lookupType(name,owner);
      if (desired) return scriptAssignable(info.chain[0],desired,lookupType);
    }
    if (info) return simple(name) === 'object' || info.chain.some(c =>
      (c.name === simple(name) && (!c.closedTypes || !name.includes('<') ||
        c.closedTypes.join(',') === typeArguments(name).map(canonical).join(','))) ||
      c.bases.some(b=>b === name || !name.includes('<') && simple(b) === simple(name)));
    if (value == null) return false;
    if (sourceType && enumNames.has(simple(sourceType)) &&
        (typeof value === 'number' || typeof value === 'bigint')) {
      const source = lookupType(sourceType);
      if (source?.kind === 'enum')
        return ['object','dynamic','System.Object','System.Enum','Enum','ValueType','System.ValueType'].includes(name)
          || source === lookupType(name);
    }
    if (isTuple(value) && name.startsWith('(') && name.endsWith(')'))
      return tupleFields(name).length === value.length;
    if (Array.isArray(value) && name.endsWith('[]')) {
      const actual = value[Symbol.for('csharp.arrayType')] ?? sourceType;
      if (actual?.endsWith('[]')) {
        const element = lookupType(actual.slice(0,-2));
        if (element) {
          const target = lookupType(name.slice(0,-2));
          if (element.kind==='struct' || element.kind==='union' || element.recordStruct || element.kind==='enum') return element===target;
          if (target) return scriptAssignable(element,target,lookupType);
        }
      }
    }
    if (matchesException(value,simple(name))) return true;
    const allowed = hostTypes.get(value);
    if (allowed?.includes(name.replace(/\?$/,''))) return true;
    if (allowed && (name.endsWith('>') || name.endsWith('>?'))) {
      // Host allowlists only grant the exact names registered by the host.
      // Projection onto generic interfaces is reserved for CLR-created values.
      if (!runtimeTypes.has(value)) return false;
      const match = collectionAssignable(allowed,name,lookupType);
      if (match !== undefined) return match;
    }
    return primitiveMatch(value,name,sourceType) ?? false;
  }
  const lifetime = new AbortController();
  const runtimeTypes = new WeakMap();
  const hostTypes = {get:value=>runtimeTypes.get(value) ?? options.hostTypes.get(value)};
  isType.hostTypes = hostTypes;
  isType.hostConversions = options.hostConversions;
  isType.lookupType = lookupType;
  isType.expand = expand;
  isType.tick = tick;
  const userConversion = isType.userConversion = scriptConversions(unit.classes,objects,lookupType,isType,
    (owner,method,value,sourceType)=>{
      const args = [value];
      Object.defineProperty(args,Symbol.for('csharp.hints'),{value:[{type:sourceType}]});
      return invoke(staticObject(owner),[method],args);
    },(owner,args)=>construct(fullName(owner),args,null,undefined,owner));
  const {copyValue,structKey,clone:cloneStorage,valueEquals} = scriptValues(objects,lookupType,coerce,tick,()=>inline);
  const inline = inlineArrays({objects,lookupType,tick,coerce,copyValue,defaultValue});
  const execution = {tick,run,resume,capture,bindEntry,entrySignal,entryError,copyValue,structKey,valueEquals,extraLevels:new WeakMap(),running:()=>depth>0,signal:lifetime.signal};
  if (userConversion) execution.collectionParameters = new WeakMap();
  const clr = library({...execution,typedLambda,write,writeError:options.writeError,consoleProvider:options.consoleProvider,
    environment:options.environment,onError:options.onError,getInvocationList,isType,lookupType,construct,member,
    call,formatValue:value=>p.format(value),constructScript:cls=>construct(fullName(cls),[],null,undefined,cls),
    scriptAssembly:options.scriptAssembly,
    assemblyAttributes:unit.assemblyAttributes,sleep:options.sleep,httpTransport:options.httpTransport,
    virtualPing:options.virtualPing,virtualTcpListeners:options.virtualTcpListeners,
    networkInterfaces:options.networkInterfaces,virtualFiles:options.virtualFiles,virtualProcesses:options.virtualProcesses,
    virtualDrives:options.virtualDrives,virtualTcp:options.virtualTcp,
    tcpProvider:options.tcpProvider,webSocketProvider:options.webSocketProvider,
    fileMount:options.fileMount,
    virtualHttpListener:options.virtualHttpListener,
    virtualCertificate:options.virtualCertificate,
    onMeasurement:options.onMeasurement,
    virtualWorkingDirectory:options.virtualWorkingDirectory,
    virtualPathAliases:options.virtualPathAliases,
    virtualWritable:options.virtualWritable,
    registerEnumeratorCancellation:link=>{ execution.linkEnumeratorTokens = link; },
    registerCooperative:cooperative.register,
    registerSleep:options.cooperativeSleep ? (thread,delay)=>cooperative.register(thread,'Sleep',delay) : undefined,
    tag:(value,...types)=>runtimeTypes.set(value,types),
    expressionContext:()=>p,
    invokeBound(receiver,owner,method,args,types,virtual=true) {
      const info = objects.get(receiver);
      if (!info || !!info.static !== !!method.static) throw new TypeError('Invalid bound method receiver');
      // Expression trees and CIL select the overload ahead of time. A CIL
      // call can explicitly target the base implementation of a virtual slot.
      return withEntry(info.static ? currentEntry : info.entry,()=>run(()=>{
        const selected = dispatch.selectMethod(info,[{owner,methods:[method]}],args,[],types,virtual);
        return execute(receiver,selected,{});
      }));
    },
    libraryBase(target) {
      const info = objects.get(target);
      if (!info || info.static) return;
      const last = info.chain.at(-1);
      return last.base && expand(last.base,last.baseLexical ?? last);
    },
    invokeOverride(receiver,name,arg,types) {
      const info = objects.get(receiver);
      if (!info || info.static) return;
      for (const owner of info.chain) {
        const overrides = methodsFor(owner,name,false)?.filter(m=>m.modifiers?.includes('override') &&
          m.parameters.length===1 && (m.generic?.length ?? 0)===(types?.length ?? 0));
        if (overrides?.length) return withEntry(info.entry,()=>({
          value:invoke(receiver,overrides,[arg],[],{types},owner)
        }));
      }
    },
    structStorage:value=>objects.get(value)?.fields,
    inlineStorage:value=>inline.access(value),
    emptyStruct:cls=>{
      const info = resume(()=>allocate(cls,false));
      info.initializing = false;
      return info.receiver;
    },
    defaultValue,staticObject,currentMethod:()=>currentMethod,
    scriptType:value=>objects.get(value)?.chain[0]},extra);
  function asSpan(value,type) {
    if (!type?.includes('Span<') || !objects.has(value)) return;
    const access = inline.access(value);
    if (!access || !/^(?:System\.)?(?:ReadOnly)?Span</.test(type)) return;
    if (canonical(typeArguments(type)[0]) !== canonical(access.element)) throw new TypeError('Incompatible inline array element type');
    return inlineSpan(access,simple(type)==='ReadOnlySpan');
  }
  function coerce(value,type,mode = 'implicit',checked=false,sourceType,owner) {
    // Arithmetic already narrowed this value. An exact Int32 needs neither
    // conversion dispatch nor a defensive struct copy.
    if (type==='int' && (sourceType===undefined || sourceType==='int') &&
        typeof value==='number' && value===(value|0)) return value|0;
    const view = asSpan(value,type);
    if (view) return view;
    if (type && !['var','object','dynamic','System.Object'].includes(type)) {
      const converter = options.hostConversions.get(value);
      if (converter) {
        const result = converter(type,mode);
        if (result !== undefined) return convert(result,type);
      }
    }
    const apply = userConversion?.(value,type,mode,checked,sourceType);
    if (apply) return apply();
    // For reference casts, a type annotation alone cannot turn a base object
    // into a derived instance. Check script identity or an explicit host grant
    // only after registered conversions have had a chance to produce a value.
    if (mode==='explicit' && value!=null && type && !/\]\??$/.test(type)) {
      const desired = lookupType(type,owner);
      if (desired && !desired.recordStruct && ['class','record','interface'].includes(desired.kind)) {
        const actual = objects.get(value)?.chain[0];
        const grants = actual ? undefined : hostTypes.get(value);
        const compatible = actual ? scriptAssignable(actual,desired,lookupType)
          : grants?.includes(type.replace(/\?$/,'')) || grants?.includes(fullName(desired));
        if (!compatible) throw new Thrown(makeException('InvalidCastException','Cannot cast to '+type));
      }
    }
    const result = clr.convert(value,type) ?? convert(value,type);
    return copyValue(result,mode==='explicit' && !['object','dynamic'].includes(simple(type)) ? type : sourceType);
  }
  function packParams(frame,type,values,elementType,sourceTypes,boxes) {
    const builder = p.collectionBuilder(type,frame.owner);
    if (builder) return builder.build(values.map((v,i)=>implicit(v,elementType,sourceTypes?.[i])));
    const cls = type.endsWith(']') ? undefined : lookupType(type,frame.owner);
    if (cls && !cls.static && ['class','struct','record'].includes(cls.kind)) {
      // Only run constructors and Add after overload selection. Use the script
      // declaration directly, never a similarly named host factory.
      const result = construct(type,[],frame,undefined,cls);
      if (!values.length) return result;
      const add = scriptMember(objects.get(result),'Add')?.get();
      if (!isType.methodGroups.has(add)) throw new TypeError('Expected a collection Add method');
      for (let i=0;i<values.length;i++) {
        const args = [implicit(values[i],elementType,sourceTypes?.[i])];
        Object.defineProperty(args,Symbol.for('csharp.hints'),{value:[{type:elementType,boxedType:boxes?.[i]}]});
        call(add,args,[],{});
      }
      return result;
    }
    const items = values.map((v,i)=>implicit(v,elementType,sourceTypes?.[i]));
    if (boxes) boxes.forEach((box,i)=>markBox(items,i,box));
    const kind = /^(?:System\.Collections\.Generic\.)?(List|HashSet|IList|ICollection)<.*>\??$/.exec(type)?.[1];
    const factory = kind === 'HashSet' ? 'HashSet' : 'List';
    if (!kind || cls || !own(clr.classes,factory)) return items;
    const result = hostCall(clr.classes[factory],[items],[elementType]);
    runtimeTypes.set(result,[factory+'<'+elementType+'>',factory]);
    return result;
  }
  function local(frame,key,value,type,constant,elementType,sourceType,elementBoxes) {
    if (elementType) {
      value = packParams(frame,type,value,elementType,sourceType,elementBoxes);
    }
    return declare(frame,key,implicit(value,type,elementType ? undefined : sourceType),type,constant,coerce);
  }
  local.copyValue = copyValue;
  function implicit(value,type,sourceType,local=true) {
    if (type==='int' && sourceType==='int' && typeof value==='number' && value===(value|0)) return value;
    const view = asSpan(value,type);
    if (view) return view;
    if (options.hostConversions.get(value) || simple(type) === 'decimal') return coerce(value,type,'implicit',false,sourceType);
    const apply = userConversion?.(value,type,'implicit',false,sourceType);
    return apply ? apply() : copyValue(local ? clr.convert(value,type) ?? value : value,sourceType);
  }
  const p = {...execution,diagnostics:options.diagnostics,scope,invokeBody,declare:local,reference,member,construct,convert:coerce,isType,lookupType,userConversion,callback,
    defaultValue,implicit,format:recordFormatting(objects,scriptMember,tick,resume,clr),
    deconstruct:clr.deconstruct,call,operator,statement:(...args)=>statement(...args)};
  p.clone = recordCloner(p,{objects,cloneStorage,withEntry,allocate,bodyValue,lifetime});
  p.scriptType = value=>objects.get(value)?.chain[0];
  p.clrStaticName = clr.staticName;
  Object.assign(p,{imports,importPath,staticImports,methodsFor,expand,expressionTree:clr.expressionTree});
  p.argumentLevels = (fn,type,locals)=>{
    const declared = type && delegateLevels(type,locals,p);
    if (declared) return declared;
    const levels = p.extraLevels.get(fn);
    return typeof levels==='function' ? levels(type,locals) : levels;
  };
  p.inlineAccess = inline.access;
  isType.inlineElement = value=>inline.access(value)?.element;
  p.collectionTarget = (name,owner)=>{
    if (!name || name==='var' || name.endsWith(']')) return;
    const expanded = expand(name,owner).replace(/\?$/,'');
    const key = expanded.split('<',1)[0];
    if (clr.collectionTargets.has(key) && !lookupType(name,owner)) return expanded;
  };
  // CLR disposal contracts have no script interface declaration to route
  // through virtual dispatch. Keep explicit implementations off the public
  // method table and resolve them only for the matching using statement.
  p.explicitDisposer = (value,async=false)=>{
    const info = objects.get(value);
    if (!info || info.static) return;
    const name = async ? 'DisposeAsync' : 'Dispose';
    const contract = async ? 'IAsyncDisposable' : 'IDisposable';
    for (const owner of info.chain) {
      for (const method of owner.methods) {
        if (method.name!==name || method.static || !method.explicitInterface || method.params.length) continue;
        const type = expand(method.explicitInterface,method.lexical ?? owner).replace(/^global::/,'');
        if (type===contract || type==='System.'+contract)
          return ()=>withEntry(info.entry,()=>invoke(value,[method],[],undefined,{},owner));
      }
      if (owner.bases.some(base=>[contract,'System.'+contract].includes(expand(base,owner))) &&
          owner.methods.some(m=>m.name===name && !m.static && !m.explicitInterface &&
            !m.params.length && m.modifiers.includes('public'))) return;
    }
  };
  p.disposeExplicit = value=>{
    const fn = p.explicitDisposer(value);
    if (!fn) return false;
    fn();
    return true;
  };
  p.suspended = cooperative.suspended;
  p.suspend = cooperative.suspend;
  p.describe = (type,owner)=>clr.describe(type,owner);
  p.descriptorType = clr.descriptorType;
  p.formatEnum = clr.formatEnum;
  Object.assign(p,hostOperands(options.hostConversions,options.hostScalarTypes),expressions(p));
  p.collectionBuilder = isType.collectionBuilder = collectionBuilders({...p,resolveMethod,invoke,staticObject,expand});
  p.interpolateHandler = interpolationHandlers(p);
  if (unit.classes.some(isHandler)) p.handlerArguments = handlerArguments(p);
  const {evaluate,indexReference} = p;
  Object.assign(p,statements(p));
  const {statement} = p;

  function bodyValue(body,locals,context) {
    if (!body) throw new Error('Missing method implementation');
    if (body.async) return asyncBody(p,body,locals,{context});
    if (body.cooperative) return asyncBody(p,body,locals,{context});
    if (body.iterator) return iteratorBody(p,body,locals);
    const result = statement(body,locals);
    if (locals.referenceResult) {
      if (!result?.reference) throw new TypeError('Expected a reference return');
      if (locals.referenceResult.receiverNode && !locals.referenceResult.requestReference) {
        locals.referenceResult.receiverRef = result.reference;
        return result.reference.get();
      }
      locals.referenceResult.reference = result.reference;
      return;
    }
    if (context && (!locals.result || ['object','dynamic'].includes(simple(locals.result)))) {
      context.boxedType = result?.boxedType ?? result?.type;
      context.type ??= locals.result ?? result?.type;
    }
    return implicit(result?.value,locals.result,result?.type,false);
  }
  function invokeBody(body,locals,context) {
    return run(()=>bodyValue(body,locals,context));
  }
  function resolveMethod(method,args,names,types,owner,receiverArgs) {
    if (types?.length && method.generic?.length!==types.length) return;
    const closed = generic.method(method,types,args,names,p.scriptType,lookupType,receiverArgs,owner,isType);
    if (closed && satisfiesConstraints(closed,owner,lookupType,tick)) return closed;
  }
  p.resolveMethod = resolveMethod;
  p.staticHint = staticHints(p);
  p.argumentTargets = argumentTargets(p);
  if (unit.hasConditionalCalls || unit.classes.some(c=>c.partial && c.methods.some(m=>m.partial && !m.body)))
    p.omitCall = omittedCalls(p,unit.classes);
  isType.resolveMethod = resolveMethod;
  isType.lambdaCall = lambdaCall;
  isType.lambdaMember = lambdaMember;
  isType.lambdaLocals = lambdaLocals;
  isType.fullName = fullName;
  isType.groupOutput = groupOutput;
  isType.methodGroups = new WeakMap();
  isType.lambdaClr = lambdaClr;
  const dispatch = dispatchTable(p,lookupType);
  const extension = extensions(unit.classes,p,callback,(selection,result)=>
    run(()=>execute(staticObject(selection.owner),selection,result)),fullName,imports);
  p.hasLogicalOperator = (value,op,hint,owner)=>
    p.scriptType(value)?.methods.some(m=>m.name==='operator '+op && m.static) ||
    extension.hasOperator(value,op,hint,owner);
  Object.assign(p,conditions(p));
  p.hasExtensionOperators = extension.hasOperators;
  const compiledBody = options.diagnostics || p.hasExtensionOperators ? null : sourceBytecode(count=>{
    if ((budget.steps+=count)>maxSteps) throw new RangeError('Step limit exceeded');
  },dispatch.field,bindHelper);
  p.lambdaPlan = compiledBody?.lambda;
  function bindHelper(owner,caller,key,compile) {
    // Restrict early binding to a single nonvirtual declaration in the same
    // class. All other calls go through ordinary lookup and overload ranking.
    if (owner.kind!=='class' || owner.bases?.length || owner.generic?.length ||
        p.omitCall || blocked.has(key) || dispatch.field(owner,key,caller.static)) return;
    const group = methodsFor(owner,key,caller.static);
    if (group?.length!==1) return;
    const leaf = group[0];
    if (leaf===caller || leaf.attributes?.length || leaf.constraints?.length ||
        leaf.modifiers?.some(m=>m==='virtual' || m==='abstract' || m==='override')) return;
    const compiled = compile(leaf);
    if (!compiled) return;
    return {inputs:leaf.parameters.map(p=>p.type),result:leaf.result,
      invoke:values=>resume(()=>withExceptionFrame(lifetime,leaf.name,()=>compiled(values)))};
  }
  p.binaryOperator = (op,checked,a,b,left,right,scope)=>
    declaredOperator(op,checked,false,[a,b],[left,right]) ?? extension.operator(op,checked,[a,b],[left,right],scope);
  p.unaryOperator = (op,checked,value,type,scope)=>
    declaredOperator(op,checked,false,[value],[type]) ?? extension.operator(op,checked,[value],[type],scope);
  function invoke(receiver,methods,args,names,context = {},declaring) {
    return run(()=>{
      const owner = declaring ?? p.scriptType(receiver);
      methods = methods.map(m=>resolveMethod(m,args,names,context.types,owner)).filter(Boolean);
      const selection = select(methods,args,names,isType,p.scriptType,owner);
      selection.owner = owner;
      return execute(receiver,selection,context);
    });
  }
  function execute(receiver,selection,context) {
    const {method} = selection;
    context.type = selection.returnType ?? method.result;
    context.typeOwner = method.lexical ?? selection.owner;
    // Selection has already checked overloads and the receiver. Bypass local
    // cells only for direct numeric inputs, never defaults, converters
    // or references. The bytecode frame copies its inputs on every invocation.
    const compiled = compiledBody?.(method,selection.owner);
    if (compiled && !context.requestReference && selection.defaults===false &&
        selection.values.length===method.parameters.length &&
        numericInputs(selection.values,selection.sourceTypes,method.parameters)) {
      if (!compiled.fields) return withExceptionFrame(lifetime,method.name,()=>compiled(selection.values));
      const cells = directFields(compiled.fields,receiver,selection.owner);
      if (cells) return withExceptionFrame(lifetime,method.name,()=>compiled(selection.values,cells));
    }
    const frame = scope(null,receiver);
    if (context.requestReference || method.refReturn && !method.readonlyReturn && context.receiverNode) {
      if (!method.refReturn || method.readonlyReturn && !context.readonly)
        throw new TypeError('Expected a writable ref return');
      frame.referenceResult = context;
    }
    frame.declaring = selection.owner ?? p.scriptType(receiver);
    frame.owner = method.lexical ?? frame.declaring;
    frame.result = method.result;
    if (method.body?.async && method.body.iterator) frame.iteratorParameters = method.parameters;
    bind(frame,selection,evaluate,local);
    const previous = currentMethod;
    currentMethod = method.name;
    try { return withExceptionFrame(lifetime,method.name,()=>bodyValue(method.body,frame,context)); }
    finally { currentMethod = previous; }
  }
  function directFields(fields,receiver,owner) {
    const info = objects.get(receiver);
    if (!info || info.static || info.initializing || info.nonVirtual || info.chain[0]!==owner) return;
    const cells = [];
    for (const field of fields) {
      const cell = info.fields.get(field);
      if (!cell?.direct || !cell.set) return;
      const n = cell.get();
      if (cell.type!==field.type || typeof n!=='number' || field.type==='int' && !Object.is(n,n|0)) return;
      cells.push(cell);
    }
    return cells;
  }
  function numericInputs(values,types,parameters) {
    for (let i=0;i<values.length;i++) {
      const n = values[i];
      if (typeof n!=='number') return false;
      if (types?.[i]==='double' && parameters[i].type==='double') continue;
      if (types?.[i]!=='int' || !Object.is(n,n|0)) return false;
    }
    return true;
  }
  function call(fn,args,names,context) {
    if (context?.delegateType)
      ({args,names}=delegateArguments(fn,args,names,context,p));
    const dispatch = callbacks.get(fn);
    if (!dispatch && context?.requestReference) throw new TypeError('Expected a script ref return');
    if (dispatch) return dispatch(args,names,context);
    if (args.length>1 && names?.some(Boolean) && p.extraLevels.has(fn))
      args = positionalArguments(p.argumentLevels(fn),args,names);
    const result = context?.cooperative ? cooperative.call(fn,args,context) : hostCall(fn,args,context?.types,context);
    // Closed CLR factories can infer type arguments from the supplied values.
    if (context && !context.type) {
      const type = runtimeTypes.get(result)?.[0];
      if (type?.includes('<')) context.type = type;
    }
    return result;
  }
  function operator(op,checked,instance,...args) {
    return declaredOperator(op,checked,instance,args) ?? (!instance ? extension.operator(op,checked,args) : undefined);
  }
  function declaredOperator(op,checked,instance,args,types) {
    for (const arg of instance ? [args[0]] : args) {
      const type = objects.get(arg)?.chain[0];
      if (!type) continue;
      const candidates = type.methods.filter(m=>m.name === 'operator ' + op &&
        m.static !== instance && m.params.length === args.length - Number(instance));
      const useChecked = !!checked && candidates.some(c=>c.checked);
      const methods = candidates.filter(m=>!!m.checked === useChecked);
      if (methods.length) {
        if (!instance) {
          if (types) Object.defineProperty(args,Symbol.for('csharp.hints'),{value:types.map(type=>({type}))});
          const result = {};
          return {value:invoke(staticObject(type),methods,args,undefined,result),type:result.type};
        }
        invoke(arg,methods,args.slice(1));
        return {value:arg};
      }
    }
  }
  function callback(dispatch,arity) {
    dispatch = bindEntry(dispatch);
    const fn = (...args)=>dispatch(args);
    if (arity!=null) Object.defineProperty(fn,'length',{value:arity});
    callbacks.set(fn,dispatch);
    fieldEvent?.bind(fn);
    return fn;
  }
  // Static delegates must restore the globals of the entry that obtained them.
  function methodCache(info) {
    if (!info.static || !currentEntry) return info.methods;
    let methods = entryMethods.get(currentEntry);
    if (!methods) entryMethods.set(currentEntry,methods = new Map());
    return methods;
  }
  function methodGroup(info,levels) {
    const methods = levels[0].methods;
    const key = methods[0];
    const cache = methodCache(info);
    if (!cache.has(key)) {
      const callGroup = (args,names,context={})=>run(()=>{
        const selected = dispatch.selectMethod(info,levels,args,names,context.types);
        const receiver = info.static ? staticObject(selected.owner) : info.receiver;
        return execute(receiver,selected,context);
      });
      const arity = methods[0].params.length;
      cache.set(key,callback(callGroup,methods.every(m=>m.params.length === arity) ? arity : undefined));
      if (!info.static) levels.receiver = info.receiver;
      isType.methodGroups.set(cache.get(key),levels);
    }
    return read(cache.get(key));
  }
  // Only declarations are cached. Receiver, overload and argument conversions
  // depend on each call, and external entry policies run independently.
  const methodTables = new WeakMap();
  function methodsFor(type,key,isStatic) {
    let tables = methodTables.get(type);
    if (!tables) {
      tables = [new Map(),new Map()];
      for (const m of type.methods) {
        if (m.explicitInterface || !(m.body || type.kind==='interface' || m.modifiers?.includes('abstract'))) continue;
        const table = tables[m.static ? 1 : 0];
        const group = table.get(m.name);
        if (group) group.push(m);
        else table.set(m.name,[m]);
      }
      methodTables.set(type,tables);
    }
    return tables[isStatic ? 1 : 0].get(key);
  }
  function scriptMember(info,key,indices,context) {
    if (!info.static && currentEntry !== info.entry)
      return withEntry(info.entry,()=>scriptMember(info,key,indices,context));
    let levels;
    const visible = dispatch.visible(info,context);
    for (const type of visible) {
      const selection = indices && dispatch.indexer(type,key,info.static,indices,context?.indexNames);
      const declared = indices ? selection?.method : dispatch.field(type,key,info.static);
      if (declared) {
        if (levels) break;
        if (info.static && type!==info.chain[0])
          return scriptMember(objects.get(staticObject(type)),key,indices);
        const {member:field,owner} = dispatch.implementation(info,type,declared,'fields');
        const storage = info.fields.get(field);
        if (field.bufferSize) return {type:field.type+'[]',get:storage.get};
        const typeOwner = field.lexical ?? owner;
        if (owner.kind === 'enum' && field.static)
          return {get:storage.get,type:fullName(owner),constant:true};
        if (storage && !field.refReturn) storage.typeOwner = typeOwner;
        if (field.refReturn && !field.property) {
          if (field.readonly && !info.initializing)
            return {get:storage.get,set:storage.set,type:field.type};
          return storage;
        }
        const inInit = context?.initScope?.receiver===info.receiver;
        if (!field.property) return field.readonly && !info.initializing && !(inInit && context.initScope.owner===owner)
          ? {get:()=>copyValue(storage.get(),field.type),type:field.type,typeOwner,boxedType:storage.boxedType} : storage;
        const resultHint = {};
        const accessorEntry = currentEntry;
        const bindKeys = selection && dispatch.bindIndexer(selection,field,owner,info.receiver);
        function accessor(body,value,referenceResult,sourceType) {
          if (currentEntry !== accessorEntry)
            return withEntry(accessorEntry,()=>accessor(body,value,referenceResult,sourceType));
          const frame = scope(null,info.receiver);
          frame.referenceResult = referenceResult;
          frame.declaring = owner;
          frame.owner = field.lexical ?? owner;
          bindKeys?.(frame);
          if (body === field.set || body === field.add || body === field.remove) {
            const input = local(frame,'value',value,field.type);
            if (['object','dynamic'].includes(simple(field.type))) input.boxedType = sourceType;
          }
          frame.result = field.type;
          frame.bindings.set('field',storage);
          if (field.initOnly && body===field.set)
            return withInitScope(frame,()=>invokeBody(body,frame,resultHint));
          return invokeBody(body,frame,resultHint);
        }
        if (field.refReturn && field.get) {
          const result = {readonly:field.readonlyReturn};
          accessor(field.get,undefined,result);
          const ref = result.reference;
          return field.readonlyReturn ? {get:ref.get,type:field.type} : ref;
        }
        if (field.event && field.add && field.remove) return {
          get() { throw new Error('Events only support += and -='); },
          event:(op,fn)=>accessor(op === '+=' ? field.add : field.remove,fn)
        };
        return {type:field.type,typeOwner,property:!field.refReturn,
          get boxedType() { return field.get ? resultHint.boxedType : storage.boxedType; },
          set boxedType(type) { if (!field.set) storage.boxedType = type; },
          get:field.get ? ()=>accessor(field.get) : ()=>copyValue(storage.get(),field.type),
          set:field.initOnly && !context?.initializer && !inInit ? undefined :
            field.set ? (v,type,boxed)=>accessor(field.set,v,undefined,boxed ?? type) : field.readonly && !info.initializing ? undefined : storage.set};
      }
      const methods = methodsFor(type,key,info.static);
      if (methods) {
        if (!levels) {
          const cached = methodCache(info).get(methods[0]);
          if (cached) return read(cached);
          levels = [];
        }
        levels.push({owner:type,methods});
      }
    }
    if (levels) return methodGroup(info,levels);
    if (!info.static) return scriptMember(objects.get(staticObject(visible[0])),key,indices);
  }

  function member(target,key,context = {}) {
    // Registered CLR indexers receive data keys, never JS property names.
    if (context.index && !context.indices) {
      const ref = clr.index(target,key,context.indexHint);
      if (ref) return ref;
    }
    if (context.index && target instanceof Map)
      return {get:()=>target.get(key),set:v=>target.set(key,v)};
    const info = objects.get(target);
    if (context.index && info) {
      // Only the literal accessor name is looked up. Its arguments are data.
      const indices = context.indices ?? [key];
      if (!context.indices && context.callerLocation)
        Object.defineProperty(indices,Symbol.for('csharp.caller'),{value:context.callerLocation});
      if (!context.indices && context.indexHint)
        Object.defineProperty(indices,Symbol.for('csharp.hints'),{value:[context.indexHint]});
      if (context.indexName) context.indexNames = [context.indexName];
      const ref = scriptMember(info,'this',indices,context);
      if (ref) return ref;
    }
    if (context.indexOnly) return;
    if (!['string','number'].includes(typeof key) || blocked.has(key))
      throw new Error('Unavailable member');
    if (isTuple(target) && typeof key === 'string') {
      const field = tupleReference(target,context.receiverType,key);
      if (field) return field;
    }
    const namespace = namespaceObjects.get(target);
    if (namespace) {
      const child = namespaceMember(namespace,key,context.types,context.owner);
      if (child) return namespaceRef(generic.specialize(child,context.types));
      const libraryNamespace = clr.namespace(namespacePath(namespace));
      if (libraryNamespace && own(libraryNamespace,key)) return read(libraryNamespace[key]);
    }
    if (context.index && (Array.isArray(target) || typeof target === 'string')) {
      if (!Number.isInteger(key) || key < 0 || key >= target.length) {
        if (listStates.has(target))
          throw new Thrown(makeException('ArgumentOutOfRangeException','Index out of range',null,'index'));
        throw new Thrown(makeException('IndexOutOfRangeException','Index out of range'));
      }
      if (typeof target === 'string') return {...read(target[key]),type:'char'};
    }
    if (info) {
      const ref = !context.index && scriptMember(info,key,undefined,context);
      if (ref) return ref;
      if (!context.index && !info.static && clr.inherited) {
        const receiver = info.nonVirtual ? clr.baseView?.(info.receiver) ?? info.receiver : info.receiver;
        const inherited = clr.inherited(receiver,key,context);
        if (inherited) return inherited;
      }
      if (info.static) {
        const child = nested(info.chain[0],key,context.types);
        if (child) return read(staticObject(generic.specialize(child,context.types,info.chain[0])));
      }
      if (key === 'GetType') return read(()=>clr.describe(info.chain[0]));
      if (key === 'ToString' && !info.static && info.chain[0].kind==='record')
        return {result:'string',get:()=>()=>p.format(target)};
      if (key === 'ToString' && !info.static && info.chain[0].kind==='union')
        return read(()=>fullName(info.chain[0]));
      if (key === 'Equals' && !info.static) return read(other=>valueEquals(target,other));
      if (key === 'GetHashCode' && !info.static && inline.describe(info.chain[0])) return read(()=>structKey(target));
    } else {
      if (key === 'GetType' && target != null && own(target,key)) return hostReference(target,key,host);
      if (key === 'Count' && !context.call && Array.isArray(target) && !own(target,key) &&
          /^(?:System\.Collections\.Generic\.)?I(?:ReadOnly)?(?:List|Collection)</.test(context.receiverType))
        return {...read(target.length),type:'int'};
      const ref = clr.member(target,key,context) ?? hostReference(target,key,host);
      if (ref && context.index && Array.isArray(target)) {
        const type = ref.type ?? itemType(target[Symbol.for('csharp.arrayType')] ?? context.receiverType);
        if (['object','dynamic'].includes(simple(type)) || boxedAt(target,key)) {
          return new BoxedArrayCell(target,key,ref,type);
        }
      }
      if (ref) return ref;
      if (extension.hasStatic) {
        const symbol = clr.classSymbol(target,key,context.types);
        if (symbol) return read(symbol);
      }
    }
    if (typeof target === 'function' && key === 'Method') {
      const ref = delegateMethod(target,isType.methodGroups);
      if (ref) return ref;
    }
    if (typeof target === 'function' && key === 'Invoke') return read(target);
    const extraMember = extension.member(target,key,context,info?.static ? fullName(info.chain[0]) : clr.staticName(target));
    if (extraMember) return extraMember;
    if (context.optional) return;
    if (target == null)
      throw new Thrown(makeException('NullReferenceException','Object reference not set to an instance of an object.'));
    throw new Error('Unavailable member: ' + key);
  }
  // Only remember resolution inside the script type. Locals, entry bindings,
  // host descriptors and the storage of a particular instance stay dynamic.
  const resolvedNames = new WeakMap();
  function instanceName(node,locals,info) {
    const type = info.chain[0];
    if (info.static || info.nonVirtual || info.initializing || currentEntry!==info.entry ||
        locals.declaring!==type) return scriptMember(info,node.name,undefined,locals);
    const hit = resolvedNames.get(node);
    if (hit?.type===type) {
      if (hit.method) {
        const fn = info.methods.get(hit.method);
        if (fn) return read(fn);
      } else if (hit.field) {
        const cell = info.fields.get(hit.field);
        cell.typeOwner = hit.field.lexical ?? type;
        return cell;
      } else return;
    }
    const ref = scriptMember(info,node.name,undefined,locals);
    if (!ref) {
      // Reentrant initializers can still fail, so never memoize their misses.
      const owner = objects.get(statics.get(type));
      if (owner && !owner.initializing) resolvedNames.set(node,{type});
    } else if (ref.direct) {
      const field = dispatch.field(type,node.name,false);
      if (field && !field.property && !field.refReturn && !field.readonly &&
          !field.event && !field.bufferSize && info.fields.get(field)===ref)
        resolvedNames.set(node,{type,field});
    } else {
      const method = methodsFor(type,node.name,false)?.[0];
      if (method && info.methods.has(method)) resolvedNames.set(node,{type,method});
    }
    return ref;
  }
  function reference(node,locals,readonly = false,discard = false) {
    if (node.kind === 'unary' && (node.op === 'checked' || node.op === 'unchecked')) {
      const inner = scope(locals);
      inner.checked = node.op === 'checked';
      return reference(node.arg,inner,readonly);
    }
    if (node.kind === 'conditional' && node.yes.op === 'ref' && node.no.op === 'ref') {
      const selected = p.condition(evaluate(node.test,locals),locals) ? node.yes : node.no;
      return reference(selected.arg,locals,readonly);
    }
    if (node.kind === 'call' || node.kind === 'assign' && node.op === '=' && node.right.op === 'ref') {
      const context = {requestReference:true,readonly};
      evaluate(node,locals,undefined,context);
      if (!context.reference) throw new TypeError('Expected a writable ref return');
      return context.reference;
    }
    if (node.kind === 'index') return indexReference(node,locals);
    const key = node.name;
    if (node.kind === 'member') {
      const {target,context} = p.receiver(node.target,locals);
      return member(target,key,{...context,types:node.typeArgs});
    }
    if (node.kind !== 'name') throw new Error('Unavailable member: ' + key);
    for (let frame=locals;!node.receiver && !node.global && !node.aliasRoot && frame;frame=frame.parent) {
      const local = frame.bindings.get(key);
      if (local) return local;
    }
    if (blocked.has(key)) throw new Error('Unavailable member: ' + key);
    if (node.global || node.aliasRoot) return typeReference(node,locals.owner ?? p.scriptType(locals.receiver));
    if (node.receiver && key === 'this') return {get:()=>locals.receiver,type:locals.declaring && fullName(locals.declaring)};
    const info = objects.get(locals.receiver);
    if (info && node.receiver && key === 'base') {
      const base = Object.create(null);
      const start = Math.max(0,info.chain.indexOf(locals.declaring))+1;
      if (start<info.chain.length) {
        objects.set(base,{...info,chain:info.chain.slice(start),methods:new Map(),nonVirtual:true});
        return read(base);
      }
      const libraryView = clr.baseView?.(info.receiver);
      if (libraryView) return read(libraryView);
      if (info.chain.length>1) throw new Error('Missing base type');
    }
    const ref = info && instanceName(node,locals,info);
    if (ref) return ref;
    if (info && !info.static && clr.inherited) {
      const inherited = clr.inherited(info.receiver,key,locals);
      if (inherited) return inherited;
    }
    for (let outer=info?.chain[0].enclosing; outer; outer=outer.enclosing) {
      const parentRef = scriptMember(objects.get(staticObject(outer)),key);
      if (parentRef) return parentRef;
    }
    const global = (currentEntry?.globals && hostReference(currentEntry.globals,key,host,'entry')) ??
      hostReference(globals,key,host,true);
    if (global) return global;
    if (discard && key === '_') return {set() {}};
    return typeReference(node,locals.owner ?? info?.chain[0]);
  }
  function typeReference(node,context) {
    const key = node.name;
    const name = (node.global ? 'global::' : '')+key+(node.typeArgs?.length ? '<'+node.typeArgs.join(',')+'>' : '');
    const match = binding(name,context);
    if (match?.space) return namespaceRef(match.space);
    const path = match?.expanded ?? key;
    const type = match?.type && lookupType(name,context);
    if (type) return read(staticObject(type));
    if (match?.expanded) {
      // An alias can name either a CLR namespace or a closed generic type.
      // Dots in the argument list do not qualify the outer type.
      const space = clr.namespace(path+'.');
      if (space) return read(space);
      const base = path.split('<',1)[0];
      const dot = base.lastIndexOf('.');
      if (dot>=0) {
        const parent = clr.namespace(base.slice(0,dot+1));
        const member = base.slice(dot+1);
        if (parent && own(parent,member)) {
          const ref = read(parent[member]);
          if (path.length>base.length) ref.type = path;
          return ref;
        }
      }
    }
    const alias = path.split('.').pop();
    if (own(clr.globals,alias)) {
      const ref = read(clr.globals[alias]);
      if (node.typeArgs?.length) ref.type = name;
      return ref;
    }
    if (extension.hasStatic) {
      const symbol = clr.classSymbol(clr.globals,alias,node.typeArgs);
      if (symbol) return read(symbol);
    }
    if (!node.global) for (const u of staticImports(context)) {
      const script = lookupType('global::'+u.path,context);
      if (script) {
        if (!script.fields.some(f=>f.static && f.name===key) && !methodsFor(script,key,true)) continue;
        const ref = scriptMember(objects.get(staticObject(script)),key);
        if (ref) return ref;
      }
      const target = clr.globals[u.path.split('.').pop()];
      if (own(target,key)) return hostReference(target,key,host,true);
    }
    throw new Error('Unavailable member: ' + key);
  }

  const valueDeclarations = new Set(unit.classes.filter(c=>c.kind==='enum' || c.kind==='struct' || c.kind==='union' || c.recordStruct).map(c=>c.name));
  function defaultValue(name,owner) {
    const fields = tupleFields(name);
    if (fields) return makeTuple(fields.map(field=>{
      tick();
      return defaultValue(field.type,owner);
    }),fields,copyValue);
    // Keep global qualification for lookup, but classify the underlying
    // type name before the primitive and value-type fast paths.
    const raw = name?.startsWith('global::') ? name.slice(8) : name;
    const primitive = primitiveDefault(raw);
    if (primitive!=null || !name || name.endsWith('?') || name.endsWith(']')) return primitive;
    if (/^(?:System\.)?(?:ReadOnly)?Span</.test(name) && !lookupType(name,owner))
      return managedSpan(p,[],typeArguments(name)[0],name,false);
    if (!valueDeclarations.has(simple(raw)))
      return clr.defaults[simple(raw)]?.(typeArguments(raw)) ?? primitive;
    const cls = lookupType(name,owner);
    if (cls?.kind==='enum') return 0;
    if (cls?.kind!=='struct' && cls?.kind!=='union' && !cls?.recordStruct) return null;
    if (!satisfiesConstraints(cls,cls,lookupType,tick))
      throw new TypeError('Generic constraint failed for '+fullName(cls));
    // default(T) must zero the storage even when T declares a constructor.
    const info = resume(()=>allocate(cls,false));
    info.initializing = false;
    return info.receiver;
  }
  function allocate(type,isStatic) {
    const receiver = Object.create(null);
    const info = {receiver,chain:hierarchy(type),static:isStatic,fields:new Map(),methods:new Map(),initializing:true,
      entry:isStatic ? undefined : currentEntry};
    objects.set(receiver,info);
    for (const cls of isStatic ? [type] : info.chain) for (const f of cls.fields) if (!!f.static === isStatic) {
      if (blocked.has(f.name)) throw new Error('Invalid field ' + f.name);
      if (f.refReturn && !f.property) {
        info.fields.set(f,aliasCell(f.type,undefined,f.readonlyReturn,copyValue));
        continue;
      }
      if (f.bufferSize) {
        const n = constantInteger(f.bufferSize,cls,{nodes:128,lookupType});
        if (!Number.isSafeInteger(n) || n<=0 || n>1048576 ||
            !/^(?:byte|sbyte|short|ushort|int|uint|long|ulong|float|double|bool|char)$/.test(simple(f.type)))
          throw new RangeError('Invalid fixed buffer');
        const data = Array.from({length:n},()=>{tick();return primitiveDefault(f.type);});
        Object.defineProperty(data,Symbol.for('csharp.arrayType'),{value:f.type+'[]'});
        info.fields.set(f,cell(data,f.type+'[]',coerce));
        continue;
      }
      const initial = f.get && !f.set ? primitiveDefault(f.type) : defaultValue(f.type,cls);
      const slot = cell(initial,f.type,coerce);
      if (fieldEvent && f.event && !f.property) fieldEvent(slot,info.entry?.signal);
      info.fields.set(f,slot);
    }
    return info;
  }
  function initialize(info,level,args,fields = true,names) {
    const cls = info.chain[level];
    if (!cls) return;
    const frame = scope(null,info.receiver);
    frame.declaring = cls;
    frame.owner = cls;
    const ctors = cls.methods.filter(m=>m.name === cls.name && !!m.static === info.static);
    let ctor;
    if (ctors.length) {
      const selection = select(ctors,args,names,isType,p.scriptType,cls);
      frame.owner = selection.method.lexical ?? cls;
      bind(frame,selection,evaluate,local);
      ctor = selection.method;
    } else if (args.length) throw new Error('Wrong constructor argument count');
    if (fields) for (const f of cls.fields) {
      if (!!f.static === info.static && f.init && (!f.get || f.hasInitializer)) {
        const hint = {};
        const owner = f.initializerLexical ?? f.lexical;
        const value = evaluate(f.init,owner ? {...frame,owner} : frame,f.type,hint);
        const apply = userConversion?.(value,f.type,'implicit',false,hint.type);
        const storage = info.fields.get(f);
        storage.set(apply ? apply() : value,apply ? f.type : hint.type);
        if (['object','dynamic'].includes(simple(f.type))) storage.boxedType = hint.boxedType ?? hint.type;
      }
    }
    const init = ctor?.initializer;
    const baseArgs = init ? p.argumentsList(init.args,frame,init,init.target==='this' ? fullName(cls) : cls.base) : [];
    const baseNames = init?.args.map(n=>n.argName);
    if (init?.target === 'this') resume(()=>initialize(info,level,baseArgs,false,baseNames));
    else if (!info.static) initialize(info,level+1,baseArgs,true,baseNames);
    if (ctor) withInitScope(frame,()=>bodyValue(ctor.body,frame));
  }
  const failedInitializers = new WeakMap();
  function staticObject(type) {
    if (failedInitializers.has(type)) throw failedInitializers.get(type);
    if (!statics.has(type)) {
      if (!satisfiesConstraints(type,type,lookupType,tick))
        throw new TypeError('Generic constraint failed for '+fullName(type));
      const info = allocate(type,true);
      statics.set(type,info.receiver);
      try { resume(()=>initialize(info,0,[])); }
      catch (error) {
        failedInitializers.set(type,error);
        throw error;
      }
      info.initializing = false;
    }
    return statics.get(type);
  }

  function construct(name,args,locals,names,scriptDeclaration) {
    const owner = locals?.owner ?? objects.get(locals?.receiver)?.chain[0];
    const cls = scriptDeclaration ?? lookupType(name,owner);
    if (cls) {
      const obj = staticObject(cls);
      if (cls.static) return obj;
      if (!args.length && (cls.kind==='struct' || cls.kind==='union' || cls.recordStruct || cls.kind==='enum') &&
          !cls.methods.some(m=>!m.static && m.name===cls.name && !m.parameters.length))
        return defaultValue(name,owner);
      const info = allocate(cls,false);
      resume(()=>initialize(info,0,args,true,names));
      info.initializing = false;
      return info.receiver;
    }
    const key = simple(expand(name,owner));
    const source = currentEntry?.classes && own(currentEntry.classes,key) ? currentEntry.classes : factories;
    if (own(source,key)) return hostCall(host.bind(source[key],source),args,typeArguments(name));
    if (own(clr.classes,key)) {
      const types = typeArguments(name);
      const value = hostCall(clr.classes[key],args,types,{types});
      if (value && typeof value === 'object' && !runtimeTypes.has(value))
        runtimeTypes.set(value,[name,key]);
      return value;
    }
    if (!args.length) {
      if (/^(?:System\.)?(?:ReadOnly)?Span</.test(name)) return defaultValue(name,owner);
      const initial = primitiveDefault(name);
      if (initial!=null) return initial;
      if (key==='object') return Object.create(null);
    }
    throw new Error('Unavailable class: ' + name);
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    lifetime.abort();
    cleanup([...Array.from(liveEntries,entry=>entry.dispose),()=>clr.dispose(),()=>host.dispose()]);
  }
  function referenceMatches(value,type) {
    const declared = nullableSyntax(type);
    return isType(value,declared,declared);
  }
  // Never reuse a cached unfiltered method group or evaluate a property
  // getter while selecting candidates for an external callback.
  function approvedCall(receiver,name,allow,args,publicInstanceOnly,caller=currentEntry) {
    if (disposed) throw new Error('Instance disposed');
    if (typeof allow !== 'function') throw new TypeError('Expected method predicate');
    const info = objects.get(receiver);
    if (!info || publicInstanceOnly && (info.static || info.receiver !== receiver || info.initializing))
      throw new TypeError('Expected a constructed script instance from this interpreter');
    for (const isStatic of publicInstanceOnly ? [false] : info.static ? [true] : [false,true]) {
      for (const type of info.chain) {
        const group = type.methods.filter(m=>m.name===name && m.name!==type.name &&
          !!m.static===isStatic && m.body);
        if (!group.length) continue;
        const owner = fullName(type);
        const allowed = group.filter(method=>{
          if (publicInstanceOnly && (!method.modifiers?.includes('public') || method.explicitInterface)) return false;
          const approved = allow(method,owner)===true;
          if (disposed || caller?.disposed || currentEntry?.disposed) throw new Error('Instance disposed');
          return approved;
        });
        if (!allowed.length) throw new Error('No approved overload: '+name);
        if (disposed) throw new Error('Instance disposed');
        if (options.checkHostReferences) checkedHostArguments(args,referenceMatches,entrySignal());
        return invoke(isStatic ? staticObject(type) : receiver,allowed,args,undefined,undefined,type);
      }
    }
    throw new Error('Unknown method: '+name);
  }
  // A session owns one module. Run its startup code before entry type
  // initialization, using only session globals, and remember failures.
  let moduleStarted = false, moduleFailure;
  function startModule() {
    if (moduleFailure) throw moduleFailure.error;
    if (moduleStarted) return;
    moduleStarted = true;
    try {
      const entries = moduleInitializers(unit.classes,imports,lookupType);
      validateInitializers(entries);
      if (entries.length) withEntry(undefined,()=>resume(()=>{
        for (const {owner,method} of entries)
          invoke(staticObject(owner),[method],[],undefined,{},owner);
      }));
    } catch (error) {
      moduleFailure = {error};
      throw error;
    }
  }
  function open(className,constructorArgs) {
    if (disposed) throw new Error('Instance disposed');
    if (!depth) budget = {steps:0};
    const entry = root(className);
    startModule();
    const instance = construct(fullName(entry),constructorArgs);
    const info = objects.get(instance);
    return {
      signal:entrySignal(),
      dispose:currentEntry?.dispose ?? dispose,
      invokeWhere:bindEntry((name,allow,...args)=>{
        return approvedCall(instance,name,allow,args,false);
      }),
      invokeOnWhere:bindEntry((receiver,name,allow,...args)=>{
        const caller = currentEntry;
        return withEntry(objects.get(receiver)?.entry,()=>approvedCall(receiver,name,allow,args,true,caller));
      }),
      invoke:bindEntry((name,...args)=>{
        if (disposed) throw new Error('Instance disposed');
        const fn = scriptMember(info,name)?.get();
        if (!callbacks.has(fn)) throw new Error('Unknown method: ' + name);
        if (options.checkHostReferences) checkedHostArguments(args,referenceMatches,entrySignal());
        return fn(...args);
      })
    };
  }
  function create(className,...args) {
    return perEntry ? createWithBindings({},className,...args) : open(className,args);
  }
  function createWithBindings(bindings,className,...args) {
    if (disposed) throw new Error('Instance disposed');
    const entry = entryLifetime(bindings,liveEntries,host);
    try { return withEntry(entry,()=>open(className,args)); }
    catch (error) {
      try { entry.dispose(); }
      catch (failure) { throw new AggregateError([error,failure],'Entry creation and cleanup failed',{cause:error}); }
      throw error;
    }
  }
  function createWithGlobals(entryGlobals,className,...args) {
    if (!entryGlobals || typeof entryGlobals !== 'object' || Array.isArray(entryGlobals))
      throw new TypeError('Expected an entry globals object');
    return createWithBindings({globals:entryGlobals},className,...args);
  }
  async function noFiles() {
    if (disposed) throw new Error('Instance disposed');
    return 0;
  }
  return {create,createWithGlobals,createWithBindings,dispose,flush:noFiles,refreshFiles:noFiles};
}
