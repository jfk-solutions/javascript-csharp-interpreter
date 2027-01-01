import { math } from './system/math.js';
import { Thrown } from '../runtime/errors.js';

// Only named CLR signatures are callable. Capture approved functions here
// so a reflection query never indexes a JS object with the supplied name.
const mathSignatures = new Map();
function approve(name,result,names,types=names.map(()=>result)) {
  if (!mathSignatures.has(name)) mathSignatures.set(name,[]);
  mathSignatures.get(name).push({name,result,names,types,fn:math[name]});
}
for (const name of ['Sqrt','Cbrt','Log','Log10','Exp','Cos','Asin','Acos','Atan','Asinh','Acosh','Atanh'])
  approve(name,'double',['d']);
for (const name of ['Sin','Tan']) approve(name,'double',['a']);
for (const name of ['Sinh','Cosh','Tanh']) approve(name,'double',['value']);
approve('Log2','double',['x']);
approve('Log','double',['a','newBase']);
approve('Pow','double',['x','y']);
approve('Atan2','double',['y','x']);
approve('IEEERemainder','double',['x','y']);
approve('BigMul','long',['a','b'],['int','int']);
approve('BigMul','ulong',['a','b'],['uint','uint']);
const signed = ['sbyte','short','int','long','nint','float','double','decimal'];
for (const type of signed) {
  approve('Abs',type,['value']);
  approve('Sign','int',['value'],[type]);
}
for (const type of [...signed,'byte','ushort','uint','ulong','nuint']) {
  approve('Min',type,['val1','val2']);
  approve('Max',type,['val1','val2']);
  approve('Clamp',type,['value','min','max']);
}
for (const type of ['double','decimal']) {
  const first = type==='decimal' ? 'd' : 'a';
  const value = type==='decimal' ? 'd' : 'value', digits = type==='decimal' ? 'decimals' : 'digits';
  approve('Floor',type,['d']);
  approve('Truncate',type,['d']);
  approve('Ceiling',type,[first]);
  approve('Round',type,[first]);
  approve('Round',type,[value,digits],[type,'int']);
  approve('Round',type,[value,'mode'],[type,'MidpointRounding']);
  approve('Round',type,[value,digits,'mode'],[type,'int','MidpointRounding']);
}

export function methodMetadata({tick,lookupType,describe,codes,BindingFlags:flags,invalid}) {
  const kind = new WeakMap(), references = new WeakMap(), cache = new WeakMap();
  const constructors = new WeakMap(), constructorData = new WeakMap();
  const bindings = new WeakMap(), builtins = new Map();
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
    const isConstructor = method.name === cls.name;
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
      Name:isConstructor ? '.ctor' : method.name, IsConstructor:isConstructor,
      DeclaringType:declaring, ReflectedType:reflected, ...visibility,
      IsStatic:!!method.static, IsAbstract:abstract, IsFinal:modifiers.includes('sealed'),
      IsVirtual:abstract || modifiers.includes('virtual') || modifiers.includes('override'),
      ...(isConstructor ? {} : {ReturnType:resolve(method.result,method.refReturn)}),
      IsGenericMethod:!!generic.length, IsGenericMethodDefinition:!!generic.length,
      ContainsGenericParameters:!!generic.length || declaring.ContainsGenericParameters,
      GetGenericArguments:()=>snapshot(generic,'System.Type'),
      GetParameters:()=>snapshot(parameters,'System.Reflection.ParameterInfo')
    });
    kind.set(info,isConstructor ? 'System.Reflection.ConstructorInfo' : 'System.Reflection.MethodInfo');
    if (!isConstructor && visibility.IsPublic && !info.ContainsGenericParameters && !method.refReturn &&
        !method.parameters.some(p=>['ref','out','in'].includes(p.modifier)) &&
        (abstract ? !method.static : method.body))
      bindings.set(info,{Method:info,owner:cls,method,types:[],parameters:parameters.map(p=>p.ParameterType)});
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
  function parameterTypes(types) {
    if (!Array.isArray(types)) invalid('Expected parameter types');
    const filter = [];
    for (let i=0;i<types.length;i++) {
      tick();
      const value = Object.getOwnPropertyDescriptor(types,i)?.value;
      if (!codes.has(value)) invalid('Expected a type descriptor');
      filter.push(value);
    }
    return filter;
  }
  // Constructors are never inherited. The public descriptor stores no
  // executable reference; the session's private map retains its declaration.
  function publicConstructors(cls) {
    if (!cls || cls.static || !['class','record','struct','union'].includes(cls.kind)) return [];
    if (constructors.has(cls)) return constructors.get(cls);
    const reflected = describe(cls), result = [];
    const abstract = cls.modifiers?.includes('abstract');
    function add(method) {
      const {info,parameters} = signature(cls,method ?? {name:cls.name,parameters:[]},reflected,
        {IsPublic:true,IsPrivate:false,IsFamily:false,IsAssembly:false});
      constructorData.set(info,{owner:cls,method,parameters:parameters.map(p=>p.ParameterType)});
      result.push(info);
    }
    let declared = false;
    for (const method of cls.methods) {
      tick();
      if (method.static || method.name !== cls.name) continue;
      declared = true;
      if (method.primary ? !abstract : method.modifiers?.includes('public')) add(method);
    }
    // Implicit zero initialization of a value type has no .ctor metadata.
    if (!declared && !abstract && (cls.kind==='class' || cls.kind==='record' && !cls.recordStruct))
      add(null);
    constructors.set(cls,result);
    return result;
  }
  function findConstructor(cls,types) {
    const filter = parameterTypes(types);
    for (const info of publicConstructors(cls)) {
      tick();
      const {parameters} = constructorData.get(info);
      if (parameters.length === filter.length && parameters.every((p,i)=>{ tick(); return p===filter[i]; }))
        return info;
    }
    return null;
  }
  function request(name,mask,types,...rest) {
    if (typeof name !== 'string') invalid('Expected a method name');
    if (Array.isArray(mask) && types === undefined) { types = mask; mask = undefined; }
    if (rest.length) {
      if (rest.length !== 2 || types !== null || rest[1] !== null) invalid('Unsupported method binder');
      types = rest[0];
    }
    const filter = types === undefined ? undefined : parameterTypes(types);
    return {mask,filter};
  }
  function unique(matches) {
    if (matches.length > 1)
      throw new Thrown({Name:'AmbiguousMatchException',Message:'Multiple methods match the requested signature'});
    return matches[0] ?? null;
  }
  function single(cls,name,...args) {
    const {mask,filter} = request(name,...args);
    return unique(collect(cls,mask,name,filter));
  }
  function mathInfo(owner,signature) {
    if (builtins.has(signature)) return builtins.get(signature);
    const {name,result,types,names,fn} = signature;
    const parameters = types.map(type=>describe(type));
    const entries = parameters.map((ParameterType,Position)=>{
      const entry = Object.freeze({ParameterType,Position,Name:names[Position],get Member(){return Method;},
        IsIn:false,IsOut:false,IsOptional:false,HasDefaultValue:false,DefaultValue:null});
      kind.set(entry,'System.Reflection.ParameterInfo');
      return entry;
    });
    const Method = Object.freeze({Name:name,DeclaringType:owner,ReflectedType:owner,IsStatic:true,
      IsPublic:true,IsPrivate:false,IsFamily:false,IsAssembly:false,IsConstructor:false,
      IsVirtual:false,IsFinal:false,IsAbstract:false,ReturnType:describe(result),
      ContainsGenericParameters:false,IsGenericMethod:false,IsGenericMethodDefinition:false,
      GetParameters:()=>snapshot(entries,'System.Reflection.ParameterInfo'),GetGenericArguments:()=>snapshot([],'System.Type')});
    kind.set(Method,'System.Reflection.MethodInfo');
    bindings.set(Method,{Method,parameters,types:[],native:()=>fn});
    builtins.set(signature,Method);
    return Method;
  }
  function mathMatches(owner,mask=flags.Public|flags.Static,name,filter) {
    if (!Number.isInteger(mask)) invalid('Expected binding flags');
    if (!(mask & flags.Public) || !(mask & flags.Static)) return [];
    if (name!==undefined && mask & flags.IgnoreCase) {
      const requested = name.toUpperCase();
      name = [...mathSignatures.keys()].find(key=>key.toUpperCase()===requested);
      if (!name) return [];
    }
    const groups = name===undefined ? mathSignatures.values() : [mathSignatures.get(name) ?? []];
    const matches = [];
    for (const group of groups) for (const signature of group) {
      tick();
      if (filter && (filter.length!==signature.types.length ||
          filter.some((type,i)=>type!==describe(signature.types[i])))) continue;
      matches.push(mathInfo(owner,signature));
    }
    return matches;
  }
  function mathMethod(owner,name,...args) {
    const {mask,filter} = request(name,...args);
    return unique(mathMatches(owner,mask,name,filter));
  }
  return {kind,snapshot,byRef,single,all:(cls,mask)=>snapshot(collect(cls,mask),'System.Reflection.MethodInfo'),
    mathMethod,mathMethods:(owner,mask)=>snapshot(mathMatches(owner,mask),'System.Reflection.MethodInfo'),
    methodBinding(info,virtual=false) {
      // Check session ownership before inspecting a possibly foreign object.
      // An abstract signature is a dispatch slot, never a direct call target.
      const binding = bindings.get(info);
      if (binding && (virtual || !info.IsAbstract)) return binding;
    },
    findConstructor,constructorInfo:info=>constructorData.get(info),
    constructors:cls=>snapshot(publicConstructors(cls),'System.Reflection.ConstructorInfo')};
}
