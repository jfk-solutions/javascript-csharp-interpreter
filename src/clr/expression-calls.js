import {blocked} from '../runtime/bindings.js';
import {Thrown,makeException} from '../runtime/errors.js';
import {canonical} from '../runtime/generics.js';
import {scriptAssignable} from '../runtime/assignability.js';
import {math} from './system/math.js';
import {stringMember,strings} from './system/strings.js';

const invalid = message=>new Thrown(makeException('InvalidOperationException',message));

function lowerCall(p,node,child,metadata) {
  const {call,type} = metadata.get(node);
  if (!call) throw new TypeError('Expected a factory method call');
  const target = node.Object && child(node.Object);
  const args = node.Arguments.map(child);
  const {Method,owner,types,native} = call;
  const hints = node.Arguments.map(arg=>({type:metadata.get(arg).type}));
  if (target) args.unshift(target);
  const invoke = p.callback((values,names,context)=>{
    const receiver = Method.IsStatic ? null : values.shift();
    if (!Method.IsStatic) {
      if (receiver == null) throw new Thrown(makeException('NullReferenceException','Null method receiver'));
      if (native ? typeof receiver !== 'string' : !p.scriptType(receiver) ||
          !scriptAssignable(p.scriptType(receiver),owner,p.lookupType))
        throw new TypeError('Invalid expression call receiver');
    }
    const actual = values.slice();
    Object.defineProperty(actual,Symbol.for('csharp.hints'),{value:hints});
    if (context) context.type = type;
    if (native) {
      // The delegate may be invoked from JavaScript with values that do
      // not match its declared signature. Never coerce an object to text.
      if (Method.DeclaringType.FullName === 'System.String' && values.some((value,i)=>
        call.parameters[i].FullName === 'System.Int32' ? !Number.isInteger(value)
          : value != null && typeof value !== 'string'))
        throw new TypeError('Invalid string method argument');
      return p.call(native(receiver),actual,[],{types});
    }
    const instance = Method.IsStatic ? call.staticObject(owner) : receiver;
    return call.invokeBound(instance,owner,call.method,actual,types);
  },args.length);
  return {kind:'call',callee:{kind:'literal',value:invoke},args};
}

// Only these CLR signatures are callable by name. Script methods are
// resolved separately, against declarations rather than live objects.
const stringMethods = [
  ...['Trim','TrimStart','TrimEnd','ToLower','ToUpper','ToLowerInvariant','ToUpperInvariant']
    .map(name=>[name,'string']),
  ['Substring','string','int'],['Substring','string','int','int'],['Replace','string','string','string'],
  ['IndexOf','int','string'],['LastIndexOf','int','string'],['CompareTo','int','string'],
  ...['Contains','StartsWith','EndsWith','Equals'].map(name=>[name,'bool','string'])
];
const staticStringMethods = [
  ['IsNullOrEmpty','bool','string'],['IsNullOrWhiteSpace','bool','string'],
  ['Equals','bool','string','string'],['CompareOrdinal','int','string','string'],
  ...[2,3,4].map(count=>['Concat','string',...Array(count).fill('string')])
];
const absTypes = new Set(['sbyte','short','int','long','float','double','decimal']);
const mathMethods = [['Abs',1],['Sign',1],['Min',2],['Max',2],['Clamp',3]];

export function expressionCalls(api) {
  const {runtime,make,info,immutable,typeName,list,error} = api;
  const stringStatics = strings(runtime.tick);
  // Only descriptors already bound in this session may act as capabilities.
  const methods = new WeakMap();
  function snapshot(array,read) {
    if (array == null) return [];
    if (!Array.isArray(array)) throw error('Expected an array');
    const result = [];
    for (let i=0;i<array.length;i++) {
      runtime.tick();
      const field = Object.getOwnPropertyDescriptor(array,i);
      if (!field || !Object.hasOwn(field,'value')) throw error('Invalid expression argument');
      result.push(read(field.value));
    }
    return result;
  }
  function compatible(node,descriptor) {
    info(node);
    if (node.Type === descriptor) return true;
    if (node.Type.IsValueType || descriptor.IsValueType) return false;
    if (descriptor.FullName === 'System.Object') return true;
    const actual = runtime.descriptorType(node.Type), expected = runtime.descriptorType(descriptor);
    return typeof actual === 'object' && typeof expected === 'object' &&
      scriptAssignable(actual,expected,runtime.lookupType);
  }
  function builtin(owner,key,isStatic,args) {
    const parameters = args.map(arg=>arg.Type);
    const input = parameters.map(type=>canonical(typeName(type)));
    if (owner === 'System.Math' && isStatic && absTypes.has(input[0]) && input.every(t=>t===input[0])) {
      const name = mathMethods.find(([method,arity])=>key===method.toUpperCase() && input.length===arity)?.[0];
      if (name) return {name,parameters,result:name==='Sign' ? runtime.describe('int') : parameters[0],native:()=>math[name]};
    }
    if (owner !== 'System.String') return;
    const methods = isStatic ? staticStringMethods : stringMethods;
    const signature = methods.find(([name,,...params])=>name.toUpperCase() === key &&
      params.length === input.length && params.every((type,i)=>type === input[i]));
    if (!signature) return;
    const [name,result] = signature;
    return {name,parameters,result:runtime.describe(result),
      native:target=>isStatic ? stringStatics[name] : stringMember(target,name,runtime.tick)};
  }
  function script(owner,key,isStatic,types,args,sourceName) {
    // Infer only from declared argument types. Visiting a call must never
    // evaluate its arguments to discover the method's type parameters.
    let placeholders;
    for (let depth=0;owner;depth++) {
      if (depth>=64) throw error('Invalid inheritance chain');
      let found,ambiguous = false;
      for (const method of owner.methods) {
        runtime.tick();
        if (!!method.static !== isStatic || method.explicitInterface || method.refReturn ||
            method.name === owner.name || method.name === '~'+owner.name || blocked.has(method.name) ||
            (sourceName ? method.name !== sourceName : method.name.toUpperCase() !== key) ||
            ((!sourceName || types.length) && (method.generic?.length ?? 0) !== types.length) ||
            method.parameters.length !== args.length || method.parameters.some(p=>['ref','out','in'].includes(p.modifier)))
          continue;
        const modifiers = method.modifiers ?? [];
        const visible = modifiers.includes('public') || owner.kind==='interface';
        if (depth && !(visible || modifiers.includes('internal') || modifiers.includes('protected'))) continue;
        if (!method.body && owner.kind!=='interface' && !modifiers.includes('abstract')) continue;
        const infer = sourceName && !types.length && method.generic?.length;
        if (infer && !placeholders) {
          placeholders = Array(args.length).fill(null);
          Object.defineProperty(placeholders,Symbol.for('csharp.hints'),{
            value:args.map(arg=>({type:typeName(arg.Type)}))
          });
        }
        const closed = runtime.isType.resolveMethod(method,infer ? placeholders : [],[],types,owner);
        if (!closed || infer && !closed.closedTypes) continue;
        const parameters = closed.parameters.map(p=>runtime.describe(p.type,closed.lexical ?? owner));
        if (!parameters.every((type,i)=>compatible(args[i],type))) continue;
        if (sourceName) {
          // Prefer the exact declared signature of a source lambda. A
          // name-based factory call still uses reflection's ambiguity rules.
          const rank = (parameters.every((type,i)=>type === args[i].Type) ? 2 : 0) + (infer ? 0 : 1);
          if (found && rank === found.rank) ambiguous = true;
          if (!found || rank > found.rank) {
            found = {owner,method,name:method.name,visible,parameters,rank,inferred:infer && closed.closedTypes,
              result:runtime.describe(closed.result,closed.lexical ?? owner)};
            ambiguous = false;
          }
          continue;
        }
        if (found && found.visible === visible) throw invalid('Ambiguous method');
        if (!found || visible) found = {owner,method,name:method.name,visible,parameters,
          result:runtime.describe(closed.result,closed.lexical ?? owner)};
      }
      if (found) return ambiguous ? undefined : found;
      owner = owner.base && runtime.lookupType(owner.base,owner.baseLexical ?? owner);
    }
  }
  function create(call,instance,args) {
    const node = make('Call',typeName(call.Method.ReturnType),{Method:call.Method,Object:instance,Arguments:list(args)});
    Object.assign(info(node),{call,lowerCall});
    return node;
  }
  function bind(call,instance,args) {
    if (!call || !(call.Method.IsStatic ? instance == null : compatible(instance,call.Method.DeclaringType)) ||
        args.length !== call.parameters.length || !call.parameters.every((type,i)=>compatible(args[i],type)))
      throw error('Invalid call arguments');
    return create(call,instance,[...args]);
  }
  api.updateCall = (node,instance,args)=>bind(info(node).call,instance,args);
  function argumentsOf(values) {
    return snapshot(values.length === 1 && (Array.isArray(values[0]) || values[0] == null) ? values[0] : values,
      node=>{ info(node); return node; });
  }
  function Call(source,name,typeArguments,...rest) {
    const binding = runtime.methodBinding?.(source);
    if (binding) return bind({...binding,staticObject:runtime.staticObject,invokeBound:runtime.invokeBound},
      null,argumentsOf(Array.prototype.slice.call(arguments,1)));
    if (methods.has(source))
      return bind(methods.get(source),null,argumentsOf(Array.prototype.slice.call(arguments,1)));
    const instanceBinding = runtime.methodBinding?.(name);
    if (instanceBinding) return bind({...instanceBinding,staticObject:runtime.staticObject,invokeBound:runtime.invokeBound},
      source,argumentsOf(Array.prototype.slice.call(arguments,2)));
    if (methods.has(name))
      return bind(methods.get(name),source,argumentsOf(Array.prototype.slice.call(arguments,2)));
    if (typeof name !== 'string' || !name || blocked.has(name)) throw error('Expected a method name');
    const isStatic = runtime.descriptorType(source) !== undefined;
    if (!isStatic) info(source);
    const descriptor = isStatic ? source : source.Type;
    const owner = runtime.descriptorType(descriptor);
    const types = snapshot(typeArguments,typeName);
    const args = argumentsOf(rest);
    const node = resolve(descriptor,isStatic ? null : source,owner,name,types,args);
    if (!node) throw invalid('No matching method');
    return node;
  }
  api.sourceCall = (descriptor,instance,name,types,args)=>{
    if (!descriptor || blocked.has(name)) return;
    return resolve(descriptor,instance,runtime.descriptorType(descriptor),name,types,args,true);
  };
  function resolve(descriptor,instance,owner,name,types,args,source=false) {
    const isStatic = !instance;
    const key = name.toUpperCase();
    const match = typeof owner === 'object' ? script(owner,key,isStatic,types,args,source ? name : undefined)
      : !types.length && builtin(owner,key,isStatic,args);
    if (!match || source && match.name !== name) return;
    if (match.inferred) types = match.inferred;
    const Method = immutable({Name:match.name,DeclaringType:match.owner ? runtime.describe(match.owner) : descriptor,
      IsStatic:isStatic,IsPublic:match.visible ?? true,ReturnType:match.result,IsGenericMethod:!!types.length,
      GetGenericArguments:()=>types.map(t=>runtime.describe(t)),
      GetParameters:()=>match.parameters.map((ParameterType,Position)=>immutable({ParameterType,Position}))});
    const call = {...match,Method,types,staticObject:runtime.staticObject,invokeBound:runtime.invokeBound};
    methods.set(Method,call);
    return create(call,instance,args);
  }
  return {Call};
}
