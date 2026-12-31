import {scriptAssignable} from '../runtime/assignability.js';
import {widening} from '../runtime/generics.js';
import {simple} from '../runtime/types.js';

// Only reflection can provide a constructor binding in this session.
export function expressionNew(api) {
  const {runtime,info,make,typeName,list,error} = api;
  function argumentsOf(values) {
    const source = values.length===1 && Array.isArray(values[0]) ? values[0] : values;
    const args = [];
    for (let i=0;i<source.length;i++) {
      runtime.tick();
      const slot = Object.getOwnPropertyDescriptor(source,i);
      if (!slot || !Object.hasOwn(slot,'value')) throw error('Invalid constructor argument');
      info(slot.value);
      args.push(slot.value);
    }
    return args;
  }
  function compatible(from,type) {
    if (from === type) return true;
    if (from.IsValueType || type.IsValueType) return false;
    if (type.FullName === 'System.Object') return true;
    const actual = runtime.descriptorType(from), expected = runtime.descriptorType(type);
    return typeof actual==='object' && typeof expected==='object' &&
      scriptAssignable(actual,expected,runtime.lookupType);
  }
  function construct(ctor,args) {
    const binding = runtime.constructorInfo(ctor);
    if (!binding || ctor.DeclaringType.ContainsGenericParameters || binding.owner.modifiers?.includes('abstract') ||
        binding.parameters.length !== args.length ||
        !binding.parameters.every((type,i)=>compatible(args[i].Type,type)))
      throw error('Expected a matching script constructor');
    const node = make('New',typeName(ctor.DeclaringType),{Constructor:ctor,Arguments:list(args),Members:null});
    Object.assign(info(node),{constructorOwner:binding.owner,constructorParameters:binding.parameters.map(typeName)});
    return node;
  }
  // An implicit value-type constructor has no ConstructorInfo, including
  // when the struct declares other constructors with parameters.
  function zero(type,owner) {
    if (type.ContainsGenericParameters || type.FullName==='System.Void') throw error('Expected a closed value type');
    const node = make('New',typeName(type),{Constructor:null,Arguments:list([]),Members:null});
    Object.assign(info(node),{constructorOwner:typeof owner==='object' ? owner : undefined,
      constructorParameters:[],zeroInitialize:true});
    return node;
  }
  api.updateNew = (node,args)=>{
    if (!node.Constructor) throw error('A default value constructor takes no arguments');
    return construct(node.Constructor,argumentsOf([args]));
  };
  // Source calls can insert implicit conversions. The reflection overload
  // Expression.New(ConstructorInfo, ...) requires a directly compatible tree.
  function converts(from,to) {
    if (from===to || to.FullName==='System.Object') return true;
    if (!from.IsValueType || !to.IsValueType) return compatible(from,to);
    if (from.IsEnum || to.IsEnum) return false;
    return widening.get(simple(typeName(from)))?.has(simple(typeName(to)));
  }
  function better(left,right) {
    let strict = false;
    for (let i=0;i<left.length;i++) {
      runtime.tick();
      if (left[i]===right[i]) continue;
      if (!converts(left[i],right[i])) return false;
      if (!converts(right[i],left[i])) strict = true;
    }
    return strict;
  }
  api.sourceNew = (type,args,promote)=>{
    const owner = runtime.descriptorType(type);
    if (!owner) return;
    const ctor = typeof owner==='object' && type.GetConstructor(args.map(arg=>arg.Type));
    if (ctor) return construct(ctor,args);
    if (!args.length && type.IsValueType) return zero(type,owner);
    if (!args.length || !promote || typeof owner!=='object') return;
    const candidates = [];
    for (const candidate of type.GetConstructors()) {
      const {parameters} = runtime.constructorInfo(candidate);
      if (parameters.length===args.length && parameters.every((p,i)=>converts(args[i].Type,p)))
        candidates.push({candidate,parameters});
    }
    const selected = candidates.find(a=>candidates.every(b=>a===b || better(a.parameters,b.parameters)));
    if (selected) return construct(selected.candidate,
      args.map((arg,i)=>promote(arg,typeName(selected.parameters[i]))));
  };
  function New(source,...values) {
    const owner = runtime.descriptorType(source);
    if (owner) {
      if (values.length) throw error('Expected a type without constructor arguments');
      const node = api.sourceNew(source,[]);
      if (!node) throw error('Expected a parameterless script constructor or value type');
      return node;
    }
    return construct(source,argumentsOf(values));
  }
  return {New};
}
