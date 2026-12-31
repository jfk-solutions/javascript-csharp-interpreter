import { Thrown } from '../runtime/errors.js';

export function methodMetadata({tick,lookupType,describe,codes,BindingFlags:flags,invalid}) {
  const kind = new WeakMap(), references = new WeakMap(), cache = new WeakMap();
  function snapshot(items,type) {
    const result = items.map(item=>{ tick(); return item; });
    Object.defineProperty(result,Symbol.for('csharp.arrayType'),{value:type+'[]'});
    return result;
  }
  function byRef(type) {
    if (references.has(type)) return references.get(type);
    const target = Object.freeze({
      Name:type.Name+'&',FullName:type.FullName == null ? null : type.FullName+'&',
      Namespace:type.Namespace,IsByRef:true,IsArray:false,IsValueType:false,
      IsGenericType:false,IsGenericParameter:false,ContainsGenericParameters:type.ContainsGenericParameters,
      GetElementType:()=>type,ToString:()=>type.ToString()+'&'
    });
    references.set(type,target);
    codes.set(target,1);
    return target;
  }
  // Only script declarations enter this walk. No target object, method body,
  // initializer or host function is needed to inspect a signature.
  function signature(cls,method,reflected,visibility) {
    let entries = cache.get(reflected);
    if (!entries) cache.set(reflected,entries = new WeakMap());
    if (entries.has(method)) return entries.get(method);
    const declaring = describe(cls);
    const modifiers = method.modifiers ?? [];
    const generic = (method.generic ?? []).map((name,index)=>{
      tick();
      const parameter = Object.freeze({
        Name:name, FullName:null, Namespace:null, IsGenericParameter:true,
        GenericParameterPosition:index, ContainsGenericParameters:true,
        DeclaringType:declaring, get DeclaringMethod() { return info; },
        ToString:()=>name, MakeByRefType:()=>byRef(parameter)
      });
      codes.set(parameter,1);
      return parameter;
    });
    const scope = new Map();
    if (declaring.IsGenericTypeDefinition)
      for (const t of declaring.GetGenericArguments()) { tick(); scope.set(t.Name,t); }
    for (const t of generic) scope.set(t.Name,t);
    function resolve(name,reference) {
      const type = scope.get(name) ?? describe(name,cls);
      return reference ? byRef(type) : type;
    }
    const parameters = method.parameters.map(({type,modifier,name,init},index)=>{
      tick();
      const literal = init?.kind === 'literal';
      const parameter = Object.freeze({
        Name:name, Position:index, ParameterType:resolve(type,['in','ref','out'].includes(modifier)),
        IsIn:modifier === 'in', IsOut:modifier === 'out', IsOptional:!!init,
        HasDefaultValue:literal, DefaultValue:literal ? init.value : null,
        get Member() { return info; }
      });
      kind.set(parameter,'System.Reflection.ParameterInfo');
      return parameter;
    });
    const abstract = modifiers.includes('abstract') || (cls.kind === 'interface' && !method.body);
    const info = Object.freeze({
      Name:method.name, DeclaringType:declaring, ReflectedType:reflected, ...visibility,
      IsStatic:!!method.static, IsAbstract:abstract, IsFinal:modifiers.includes('sealed'),
      IsVirtual:abstract || modifiers.includes('virtual') || modifiers.includes('override'),
      ReturnType:resolve(method.result,method.refReturn),
      IsGenericMethod:!!generic.length, IsGenericMethodDefinition:!!generic.length,
      ContainsGenericParameters:!!generic.length || declaring.ContainsGenericParameters,
      GetGenericArguments:()=>snapshot(generic,'System.Type'),
      GetParameters:()=>snapshot(parameters,'System.Reflection.ParameterInfo')
    });
    kind.set(info,'System.Reflection.MethodInfo');
    const entry = {info,parameters,generic};
    entries.set(method,entry);
    return entry;
  }
  function collect(cls,mask = flags.Public | flags.Instance | flags.Static,name,types) {
    if (!Number.isInteger(mask)) invalid('Expected binding flags');
    const matches = [], visited = new Set(), overrides = new Set();
    const reflected = cls && describe(cls);
    const normalize = s=>mask & flags.IgnoreCase ? s.toUpperCase() : s;
    const requested = name === undefined ? undefined : normalize(name);
    while (cls && !visited.has(cls)) {
      tick();
      const inherited = visited.size > 0;
      visited.add(cls);
      for (const method of cls.methods) {
        tick();
        if (method.name === cls.name || method.name === '~'+cls.name) continue;
        if (requested !== undefined && requested !== normalize(method.name)) continue;
        if (!(mask & (method.static ? flags.Static : flags.Instance))) continue;
        if (method.static && inherited && !(mask & flags.FlattenHierarchy)) continue;
        const mods = method.modifiers ?? [];
        const internal = mods.includes('internal'), family = mods.includes('protected');
        const visible = mods.includes('public') || cls.kind === 'delegate' ||
          (cls.kind === 'interface' && !internal && !family && !mods.includes('private'));
        const hidden = !visible && !family && !internal;
        if (inherited && hidden || !(mask & (visible ? flags.Public : flags.NonPublic))) continue;
        if (types && types.length !== method.parameters.length) continue;
        const {info,parameters,generic} = signature(cls,method,reflected,{
          IsPublic:visible,IsPrivate:hidden,IsFamily:family && !internal && !mods.includes('private'),
          IsAssembly:internal && !family
        });
        if (types && parameters.some((p,i)=>{ tick(); return p.ParameterType !== types[i]; })) continue;
        if (info.IsVirtual) {
          const key = JSON.stringify([method.name,generic.length,parameters.map(({ParameterType:t})=>{
            tick();
            return t.FullName ?? t.GenericParameterPosition;
          })]);
          if (overrides.has(key)) continue;
          if (mods.includes('override')) overrides.add(key);
        }
        matches.push(info);
      }
      if (mask & flags.DeclaredOnly || !cls.base) break;
      cls = lookupType(cls.base,cls);
    }
    return matches;
  }
  function single(cls,name,mask,types,...rest) {
    if (typeof name !== 'string') invalid('Expected a method name');
    if (Array.isArray(mask) && types === undefined) { types = mask; mask = undefined; }
    if (rest.length) {
      if (rest.length !== 2 || types !== null || rest[1] !== null) invalid('Unsupported method binder');
      types = rest[0];
    }
    let filter;
    if (types !== undefined) {
      if (!Array.isArray(types)) invalid('Expected parameter types');
      filter = [];
      for (let i=0;i<types.length;i++) {
        tick();
        const value = Object.getOwnPropertyDescriptor(types,i)?.value;
        if (!codes.has(value)) invalid('Expected a type descriptor');
        filter.push(value);
      }
    }
    const matches = collect(cls,mask,name,filter);
    if (matches.length > 1)
      throw new Thrown({Name:'AmbiguousMatchException',Message:'Multiple methods match the requested signature'});
    return matches[0] ?? null;
  }
  return {kind,snapshot,byRef,single,all:(cls,mask)=>snapshot(collect(cls,mask),'System.Reflection.MethodInfo')};
}
