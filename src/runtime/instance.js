import { library } from '../clr/index.js';
import { asyncBody } from './async.js';
import { expressions } from './expressions.js';
import { statements } from './statements.js';
import { simple, defaultValue, convert, primitiveMatch } from './types.js';
import { blocked, own, read, scope, cell, declare, hostReference, select, bind } from './bindings.js';

export function instantiate(unit,className,options,extra) {
  const {globals,classes:factories,maxSteps,maxDepth,write} = options;
  const types = new Map(), aliases = new Map(), namespaces = new Map();
  for (const type of unit.classes) {
    types.set(type.name,type);
    types.set([type.namespace,type.declaringType,type.name].filter(Boolean).join('.'),type);
    if (type.namespace && !type.declaringType) {
      let parent = namespaces;
      for (const key of type.namespace.split('.')) {
        if (!parent.has(key)) parent.set(key,new Map());
        parent = parent.get(key);
      }
      parent.set(type.name,type);
    }
  }
  for (const u of unit.usings) if (u.alias) aliases.set(u.alias,u.name);
  const lookupType = name => types.get(aliases.get(name) ?? name) ?? types.get(simple(name));
  const matches = unit.classes.filter(c=>className
    ? c.name === className || [c.namespace,c.declaringType,c.name].filter(Boolean).join('.') === className
    : !c.declaringType);
  const root = matches.length === 1 ? matches[0] : undefined;
  if (!root) throw new Error('Expected one matching class');

  const objects = new WeakMap(), statics = new Map(), callbacks = new WeakMap();
  const namespaceObjects = new WeakMap();
  function namespaceRef(node) {
    if (!(node instanceof Map)) return read(staticObject(node));
    const target = Object.create(null);
    namespaceObjects.set(target,node);
    return read(target);
  }
  let disposed = false, budget = {steps:0}, depth = 0;
  function tick() {
    if (disposed) throw new Error('Instance disposed');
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
    const saved = budget;
    return fn => {
      const previous = budget;
      budget = saved;
      try { return resume(fn); }
      finally { budget = previous; }
    };
  }
  function hierarchy(type) {
    const chain = [];
    while (type) {
      if (chain.includes(type) || chain.length >= 64) throw new Error('Invalid inheritance chain');
      chain.push(type);
      type = lookupType(type.base);
    }
    return chain;
  }
  function isType(value,name) {
    const info = objects.get(value);
    if (info) return simple(name) === 'object' || info.chain.some(c =>
      c.name === simple(name) || c.bases.some(b=>simple(b) === simple(name)));
    return primitiveMatch(value,name) ?? (typeof value === 'object' && !lookupType(name));
  }
  const clr = library({tick,write,capture,isType,lookupType,construct,member,
    scriptType:value=>objects.get(value)?.chain[0]},extra);
  const p = {tick,capture,scope,invokeBody,declare,reference,member,construct,convert,isType,
    defaultValue,format:clr.format,clone,call,operator,statement:(...args)=>statement(...args)};
  p.scriptType = value=>objects.get(value)?.chain[0];
  Object.assign(p,expressions(p));
  const {evaluate,indexReference} = p;
  Object.assign(p,statements(p));
  const {statement} = p;

  function bodyValue(body,locals) {
    if (!body) throw new Error('Missing method implementation');
    if (body.async) return asyncBody(p,body,locals);
    if (body.iterator) locals.yields = [];
    const result = statement(body,locals);
    return body.iterator ? locals.yields : result?.value;
  }
  function invokeBody(body,locals) {
    return run(()=>bodyValue(body,locals));
  }
  function invoke(receiver,methods,args,names) {
    return run(()=>{
      const selection = select(methods,args,names,isType);
      const {method} = selection;
      const frame = scope(null,receiver);
      frame.result = method.result;
      bind(frame,selection,evaluate);
      return bodyValue(method.body,frame);
    });
  }
  function call(fn,args,names) {
    const dispatch = callbacks.get(fn);
    return dispatch ? dispatch(args,names) : fn(...args);
  }
  function operator(op,...args) {
    for (const arg of args) {
      const type = objects.get(arg)?.chain[0];
      if (!type) continue;
      const methods = type.methods.filter(m=>m.name === 'operator ' + op && m.static && m.params.length === args.length);
      if (methods.length) return {value:invoke(staticObject(type),methods,args)};
    }
  }
  function methodGroup(info,key,methods) {
    if (!info.methods.has(key)) {
      const dispatch = (args,names)=>invoke(info.receiver,methods,args,names);
      const fn = (...args)=>dispatch(args);
      callbacks.set(fn,dispatch);
      info.methods.set(key,fn);
    }
    return read(info.methods.get(key));
  }
  function scriptMember(info,key,index) {
    for (const type of info.chain) {
      if (info.static && type !== info.chain[0])
        return scriptMember(objects.get(staticObject(type)),key,index);
      const field = type.fields.find(f=>f.name === key && !!f.static === info.static);
      if (field) {
        const storage = info.fields.get(field);
        if (!field.property) return field.readonly && !info.initializing
          ? {get:storage.get,type:field.type} : storage;
        function accessor(body,value) {
          const frame = scope(null,info.receiver);
          if (field.params) declare(frame,field.params[0],index);
          if (body === field.set) declare(frame,'value',value,field.type);
          frame.result = field.type;
          frame.bindings.set('field',storage);
          return invokeBody(body,frame);
        }
        return {type:field.type,
          get:field.get ? ()=>accessor(field.get) : storage.get,
          set:field.set ? v=>accessor(field.set,v) : field.readonly && !info.initializing ? undefined : storage.set};
      }
      const methods = type.methods.filter(m=>m.name === key && !!m.static === info.static && m.body);
      if (methods.length) return methodGroup(info,key,methods);
    }
    if (!info.static) return scriptMember(objects.get(staticObject(info.chain[0])),key,index);
  }

  function member(target,key,context = {}) {
    if (context.index && target instanceof Map)
      return {get:()=>target.get(key),set:v=>target.set(key,v)};
    if (!['string','number'].includes(typeof key) || blocked.has(key))
      throw new Error('Unavailable member');
    const namespace = namespaceObjects.get(target);
    if (namespace?.has(key)) return namespaceRef(namespace.get(key));
    const info = objects.get(target);
    if (context.index && (Array.isArray(target) || typeof target === 'string')) {
      if (!Number.isInteger(key) || key < 0 || key >= target.length) throw new RangeError('Index out of range');
      if (typeof target === 'string') return read(target[key]);
    }
    if (info) {
      const ref = context.index ? scriptMember(info,'this',key) : scriptMember(info,key);
      if (ref) return ref;
      if (info.static) {
        const nested = unit.classes.find(c=>c.declaringType === info.chain[0].name && c.name === key);
        if (nested) return read(staticObject(nested));
      }
      if (key === 'GetType') return read(()=>({Name:info.chain[0].name,IsArray:false}));
    } else {
      const ref = clr.member(target,key,context) ?? hostReference(target,key);
      if (ref) return ref;
    }
    if (typeof target === 'function' && key === 'Invoke') return read(target);
    const extension = extensionMember(target,key,context);
    if (extension) return extension;
    if (context.optional) return;
    throw new Error('Unavailable member: ' + key);
  }
  function extensionMember(target,key,context) {
    const name = context.index ? 'this' : key;
    for (const type of unit.classes) {
      const candidates = type.methods.filter(m=>m.parameters[0]?.extension &&
        isType(target,m.parameters[0].type));
      const methods = candidates.filter(m=>m.name === name);
      if (methods.length) return read((...args)=>invoke(staticObject(type),methods,[target,...args]));
      const getters = candidates.filter(m=>m.name === 'get_' + name);
      const setters = candidates.filter(m=>m.name === 'set_' + name);
      if (getters.length || setters.length) {
        const args = context.index ? [target,key] : [target];
        return {
          get:()=>invoke(staticObject(type),getters,args),
          set:setters.length ? value=>invoke(staticObject(type),setters,[...args,value]) : undefined
        };
      }
    }
  }
  function reference(node,locals) {
    if (node.kind === 'index') return indexReference(node,locals);
    const key = node.name;
    if (node.kind === 'member') return member(evaluate(node.target,locals),key);
    if (node.kind !== 'name' || blocked.has(key)) throw new Error('Unavailable member: ' + key);
    if (key === 'this') return read(locals.receiver);
    for (let frame=locals;frame;frame=frame.parent)
      if (frame.bindings.has(key)) return frame.bindings.get(key);
    const info = objects.get(locals.receiver);
    if (info && key === 'base' && info.chain.length > 1) {
      const base = Object.create(null);
      objects.set(base,{...info,chain:info.chain.slice(1),methods:new Map()});
      return read(base);
    }
    const ref = info && scriptMember(info,key);
    if (ref) return ref;
    if (own(globals,key)) return hostReference(globals,key,true);
    if (namespaces.has(key)) return namespaceRef(namespaces.get(key));
    const type = lookupType(key);
    if (type) return read(staticObject(type));
    const alias = aliases.get(key)?.split('.').pop() ?? key;
    if (own(clr.globals,alias)) return read(clr.globals[alias]);
    for (const u of unit.usings) if (u.static) {
      const target = clr.globals[u.name.split('.').pop()];
      if (own(target,key)) return hostReference(target,key,true);
    }
    throw new Error('Unavailable member: ' + key);
  }

  function allocate(type,isStatic) {
    const receiver = Object.create(null);
    const info = {receiver,chain:hierarchy(type),static:isStatic,fields:new Map(),methods:new Map(),initializing:true};
    objects.set(receiver,info);
    for (const cls of isStatic ? [type] : info.chain) for (const f of cls.fields) if (!!f.static === isStatic) {
      if (blocked.has(f.name)) throw new Error('Invalid field ' + f.name);
      info.fields.set(f,cell(defaultValue(f.type),f.type));
    }
    return info;
  }
  function initialize(info,level,args,fields = true) {
    const cls = info.chain[level];
    if (!cls) return;
    const frame = scope(null,info.receiver);
    const ctors = cls.methods.filter(m=>m.name === cls.name && !!m.static === info.static);
    let ctor;
    if (ctors.length) {
      const selection = select(ctors,args,null,isType);
      bind(frame,selection,evaluate);
      ctor = selection.method;
    } else if (args.length) throw new Error('Wrong constructor argument count');
    if (fields) for (const f of cls.fields) {
      if (!!f.static === info.static && !f.get && f.init)
        info.fields.get(f).set(evaluate(f.init,frame,f.type));
    }
    const init = ctor?.initializer;
    const baseArgs = init?.args.map(n=>evaluate(n,frame)) ?? [];
    if (init?.target === 'this') resume(()=>initialize(info,level,baseArgs,false));
    else if (!info.static) initialize(info,level+1,baseArgs);
    if (ctor) bodyValue(ctor.body,frame);
  }
  function staticObject(type) {
    if (!statics.has(type)) {
      const info = allocate(type,true);
      statics.set(type,info.receiver);
      resume(()=>initialize(info,0,[]));
      info.initializing = false;
    }
    return statics.get(type);
  }

  function construct(name,args) {
    const cls = lookupType(name);
    if (cls) {
      const obj = staticObject(cls);
      if (cls.static) return obj;
      const info = allocate(cls,false);
      resume(()=>initialize(info,0,args));
      info.initializing = false;
      return info.receiver;
    }
    const key = simple(aliases.get(name) ?? name);
    if (own(factories,key)) return factories[key](...args);
    if (own(clr.classes,key)) return clr.classes[key](...args);
    throw new Error('Unavailable class: ' + name);
  }
  function clone(value) {
    const source = objects.get(value);
    if (!source) throw new TypeError('Expected script record');
    const info = allocate(source.chain[0],false);
    for (const [field,ref] of source.fields) info.fields.get(field).set(ref.get());
    info.initializing = false;
    return info.receiver;
  }
  const instance = construct([root.namespace,root.declaringType,root.name].filter(Boolean).join('.'),[]);
  return {
    invoke(name,...args) {
      if (disposed) throw new Error('Instance disposed');
      const fn = scriptMember(objects.get(instance),name)?.get();
      if (!callbacks.has(fn)) throw new Error('Unknown method: ' + name);
      return fn(...args);
    },
    dispose() { disposed = true; clr.dispose?.(); }
  };
}
