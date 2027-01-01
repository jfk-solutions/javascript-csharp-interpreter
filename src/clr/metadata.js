import { Thrown, exceptionBase, exceptionNames, exceptionTypeName, isException } from '../runtime/errors.js';
import { isReference } from '../runtime/references.js';
import { withArgumentTypes, withCallContext } from '../runtime/host.js';
import { assemblyMetadata } from './assembly.js';
import { methodMetadata } from './methods.js';
import { typeArguments } from '../runtime/types.js';
import { isDecimal } from '../decimal.js';
import { blocked } from '../runtime/bindings.js';
import { typeRelations } from './type-relations.js';
import { MidpointRounding } from './system/decimal.js';
import { scriptAssignable } from '../runtime/assignability.js';

const aliases = new Map(Object.entries({
  object:'Object', string:'String', int:'Int32', uint:'UInt32', short:'Int16', ushort:'UInt16',
  long:'Int64', ulong:'UInt64', nint:'IntPtr', nuint:'UIntPtr', float:'Single', double:'Double',
  char:'Char', byte:'Byte', sbyte:'SByte', bool:'Boolean', decimal:'Decimal', void:'Void'
}));
const TypeCode = Object.freeze({
  Empty:0, Object:1, DBNull:2, Boolean:3, Char:4, SByte:5, Byte:6, Int16:7, UInt16:8, Int32:9,
  UInt32:10, Int64:11, UInt64:12, Single:13, Double:14, Decimal:15, DateTime:16, String:18
});
const BindingFlags = Object.freeze({
  Default:0, IgnoreCase:1, DeclaredOnly:2, Instance:4, Static:8, Public:16, NonPublic:32, FlattenHierarchy:64
});
const systemNames = new Set([...Object.keys(TypeCode),...aliases.values(),...exceptionNames,
  'Type','TypeCode','Enum','Array','ValueType','TimeSpan','Guid','Math','MidpointRounding','Console','Action']);
const read = value => ({get:()=>value});

const longMin = -(1n << 63n);
const longMax = (1n << 63n) - 1n;
const ulongMax = (1n << 64n) - 1n;
const isInteger = n => Number.isSafeInteger(n) ||
  (typeof n === 'bigint' && n >= longMin && n <= ulongMax);

function compactInteger(n) {
  return n >= Number.MIN_SAFE_INTEGER && n <= Number.MAX_SAFE_INTEGER ? Number(n) : n;
}

function sameInteger(a,b) {
  return a === b || isInteger(a) && isInteger(b) && BigInt(a) === BigInt(b);
}

// Host scalars and boxed values sometimes carry no declared type. Prefer
// Int32, then Int64, using UInt64 only where the signed range is insufficient.
function inferredType(value) {
  switch (typeof value) {
    case 'string': return 'string';
    case 'boolean': return 'bool';
    case 'number':
      if (!Number.isSafeInteger(value)) return 'double';
      return value >= -2147483648 && value <= 2147483647 ? 'int' : 'long';
    case 'bigint':
      if (value < longMin || value > ulongMax) return 'object';
      return value > longMax ? 'ulong' : 'long';
    default: return value instanceof Date ? 'DateTime' : Array.isArray(value) ? 'object[]' : 'object';
  }
}

const collectionInterfaces = new Set([
  'IEnumerable','IEnumerator','ICollection','IList','IDictionary','IDictionaryEnumerator','IComparer','IEqualityComparer'
]);
const genericCollections = new Set([
  'Dictionary','List','HashSet','KeyValuePair','IEnumerable','IEnumerator','IReadOnlyList',
  'ICollection','IList','IReadOnlyCollection','IDictionary','IReadOnlyDictionary','ISet','IReadOnlySet',
  'Queue','Stack','Comparer','EqualityComparer','IComparer','IEqualityComparer'
]);
function genericNamespace(name) {
  if (genericCollections.has(name)) return 'System.Collections.Generic';
  if (name === 'Task' || name === 'ValueTask') return 'System.Threading.Tasks';
  if (['Action','Func','Nullable','Tuple','ValueTuple','Predicate','EventHandler','IComparable','IEquatable'].includes(name))
    return 'System';
}

function typeShape(raw,cls) {
  if (!cls) {
    const base = raw.split('<',1)[0];
    const args = typeArguments(raw);
    const name = aliases.get(base) ?? base.split('.').at(-1);
    const namespace = base.includes('.') ? base.slice(0,base.lastIndexOf('.'))
      : args.length ? genericNamespace(name) : name === 'IUnion' ? 'System.Runtime.CompilerServices'
      : collectionInterfaces.has(name) ? 'System.Collections'
      : systemNames.has(name) ? 'System' : null;
    const params = args.map((_,i)=>args.length === 1 ? 'T' : 'T'+(i+1));
    if (args.length === 2 && ['Dictionary','KeyValuePair','IDictionary','IReadOnlyDictionary'].includes(name))
      params.splice(0,2,'TKey','TValue');
    return {namespace:namespace ?? null,parts:[{name,args,params}]};
  }
  const parts = [];
  for (let current=cls;current;current=current.enclosing) {
    if (parts.length >= 128) throw new RangeError('Nested type limit');
    const params = current.generic ?? [];
    parts.unshift({name:current.name,params,args:current.closedTypes ?? []});
    if (!current.enclosing && current.declaringType)
      parts.unshift(...current.declaringType.split('.').map(name=>({name,params:[],args:[]})));
  }
  return {namespace:cls.namespace || null,parts};
}

function sourceName(shape,args = []) {
  let offset = 0;
  const nested = shape.parts.map(({name,params})=>{
    if (!params.length) return name;
    return name+'<'+params.map(()=>args[offset++] ?? '').join(',')+'>';
  });
  return [shape.namespace,...nested].filter(Boolean).join('.');
}

// Metadata is instance-local and derived from declarations and known CLR types.
// Never enumerate properties of host objects or follow JavaScript prototypes.
export function metadata(context = {}) {
  const {tick = () => {}, scriptType, lookupType, staticObject} = context;
  const cache = new Map(), declarations = new WeakMap(), codes = new WeakMap(), enumValues = new WeakMap();
  const sourceNames = new WeakMap();
  const {assignable,subclass} = typeRelations({sourceNames,declarations,tick,lookupType});
  // Namespace modules register only their own declarations when loaded.
  // Keep the dynamic GetType tag separate from host capability allowlists.
  const namespaces = new Map(), enumTypes = new Set(), runtimeTypes = new WeakMap();
  function registerTypes(namespace,names) {
    for (const name of names) namespaces.set(name,namespace);
    return (value,name)=>runtimeTypes.set(value,name);
  }
  const flagsEnums=new WeakSet();
  function registerEnum(fullname,values,flags=false) {
    const dot = fullname.lastIndexOf('.');
    namespaces.set(fullname.slice(dot+1),fullname.slice(0,dot));
    enumTypes.add(fullname);
    const type=describe(fullname);
    enumValues.set(type,Object.entries(values));
    if (flags) flagsEnums.add(type);
  }
  let descriptionDepth = 0;
  const Type = Object.freeze({
    get EmptyTypes() { return methods.snapshot([], 'System.Type'); },
    GetTypeCode: value => value == null ? TypeCode.Empty : codes.get(value) ?? TypeCode.Object
  });
  const methods = methodMetadata({tick,lookupType,describe,codes,BindingFlags,invalid});
  const MethodBase = Object.freeze({
    GetCurrentMethod: () => Object.freeze({Name:context.currentMethod?.() ?? ''})
  });
  const assemblies = assemblyMetadata(context,codes);
  const {Assembly} = assemblies;
  const Reflection = Object.freeze({BindingFlags,MethodBase,Assembly,...(context.emitNamespace && {Emit:context.emitNamespace})});

  function invalid(message) {
    throw new Thrown({Name:'ArgumentException',Message:message});
  }
  function entries(type) {
    if (enumValues.has(type)) return enumValues.get(type);
    const cls = declarations.get(type);
    if (cls?.kind !== 'enum') invalid('Expected an enum type');
    const target = staticObject(cls);
    const values = cls.fields.map(field => {
      tick();
      const value = context.member(target,field.name).get();
      if (!isInteger(value)) invalid('Expected an integer enum value');
      return [field.name,compactInteger(value)];
    });
    // Enum.GetValues orders by the unsigned magnitude of the underlying value.
    values.sort(([,a],[,b]) => (a < 0) - (b < 0) || Number(a > b) - Number(a < b));
    enumValues.set(type,values);
    return values;
  }
  function enumWidth(type) {
    const code = Type.GetTypeCode(type);
    const width = [8,8,16,16,32,32,64,64][code-5];
    if (!width || !enumValues.has(type)) invalid('Expected an integer enum type');
    return width;
  }
  function narrowEnum(type,value) {
    const narrow = Type.GetTypeCode(type) % 2 === 1 ? BigInt.asIntN : BigInt.asUintN;
    return narrow(enumWidth(type),value);
  }
  function parseEnum(type,text,ignoreCase,throwOnFailure = false) {
    const values = entries(type);
    if (throwOnFailure && text == null) throw new Thrown({Name:'ArgumentNullException',Message:'Missing enum text'});
    if (typeof text !== 'string') return;
    text = text.trim();
    if (/^[+-]?\d+$/.test(text)) {
      const digits = text.replace(/^([+-]?)0+(?=\d)/,'$1');
      if (digits.length <= 21) {
        const number = BigInt(digits);
        if (narrowEnum(type,number) === number) return compactInteger(number);
      }
      if (throwOnFailure) throw new Thrown({Name:'OverflowException',Message:'Enum value is out of range'});
      return;
    }
    let combined = 0n;
    for (const raw of text.split(',')) {
      tick();
      const key = raw.trim();
      const name = ignoreCase ? key.toUpperCase() : key;
      const match = values.find(([candidate]) => {
        tick();
        return (ignoreCase ? candidate.toUpperCase() : candidate) === name;
      });
      if (!match) return;
      combined |= BigInt(match[1]);
    }
    return compactInteger(combined);
  }
  function enumText(type,value,format = 'G') {
    const values = entries(type);
    if (!isInteger(value)) invalid('Expected an integer enum value');
    if (typeof format !== 'string' || !/^[gGfFdDxX]$/.test(format))
      throw new Thrown({Name:'FormatException',Message:'Invalid enum format'});
    if (format === 'D' || format === 'd') return String(value);
    if (format === 'X' || format === 'x') {
      const width = enumWidth(type);
      return BigInt.asUintN(width,BigInt(value)).toString(16).toUpperCase().padStart(width/4,'0');
    }
    const exact = values.find(([,n])=>{ tick(); return sameInteger(n,value); });
    if (exact) return exact[0];
    if (format === 'F' || format === 'f' || type === bindingFlagsType || flagsEnums.has(type) || declarations.get(type)?.attributes?.some(
      a=> /(^|\.)Flags(Attribute)?$/.test(a.name))) {
      const parts = [];
      let bits = BigInt(value);
      for (let i=values.length-1;i>=0 && bits;i--) {
        tick();
        const [name,n] = values[i], mask = BigInt(n);
        if (mask && (bits & mask) === mask) { parts.push(name); bits &= ~mask; }
      }
      if (!bits && parts.length) return parts.reverse().join(', ');
    }
    return String(value);
  }
  // Only an explicitly typed integer can name an enum member. Resolve it in
  // its source scope so identical short names cannot affect one another.
  function formatEnum(value,spec,name,owner) {
    if (!isInteger(value) || typeof name!=='string' || aliases.has(name) ||
        name==='var' || name==='dynamic') return;
    const raw = /^(?:System\.)?Nullable<(.+)>$/.exec(name)?.[1] ?? name.replace(/\?$/,'');
    const type = describe(raw,owner);
    if (type.IsEnum) return enumText(type,value,spec==null || spec==='' ? 'G' : spec);
  }
  function enumArray(type,element,select) {
    const values = entries(type).map(pair=>{ tick(); return select(pair); });
    Object.defineProperty(values,Symbol.for('csharp.arrayType'),{value:element+'[]'});
    return values;
  }
  const Enum = Object.freeze({
    IsDefined:(type,value)=>entries(type).some(([name,n])=>{ tick(); return name === value || sameInteger(n,value); }),
    GetName:(type,value)=>entries(type).find(([,n])=>{ tick(); return sameInteger(n,value); })?.[0] ?? null,
    GetNames:type=>enumArray(type,'string',([name])=>name),
    GetValues:type=>enumArray(type,sourceNames.get(type),([,value])=>value),
    GetValuesAsUnderlyingType:type=>enumArray(type,sourceNames.get(Enum.GetUnderlyingType(type)),([,value])=>value),
    GetUnderlyingType(type) {
      entries(type);
      const cls = declarations.get(type);
      return describe(cls?.base ?? 'int',cls);
    },
    ToObject(type,value) {
      entries(type);
      if (!isInteger(value)) invalid('Expected an integer enum value');
      return compactInteger(narrowEnum(type,BigInt(value)));
    },
    Format(type,value,format) {
      if (format == null) throw new Thrown({Name:'ArgumentNullException',Message:'Missing enum format'});
      return enumText(type,value,format);
    },
    Parse(type,text,ignoreCase = false) {
      return parseEnum(type,text,ignoreCase,true) ?? invalid('Requested enum value was not found');
    },
    TryParse(...args) {
      const out = args.pop();
      if (!isReference(out) || out.modifier !== 'out') invalid('Expected an out argument');
      const type = codes.has(args[0]) ? args.shift() : describe(out.type ?? 'object');
      const value = parseEnum(type,args[0],args[1]);
      out.set(value ?? 0);
      return value !== undefined;
    }
  });
  enumValues.set(describe('System.TypeCode'),Object.entries(TypeCode));
  enumTypes.add('System.MidpointRounding');
  enumValues.set(describe('System.MidpointRounding'),Object.entries(MidpointRounding));
  const bindingFlagsType = describe('System.Reflection.BindingFlags');
  enumValues.set(bindingFlagsType,Object.entries(BindingFlags));

  // Only immutable descriptors built in this session may be consumed by
  // expression factories. A look-alike host object must never be inspected.
  const memberCache = new WeakMap(), scriptMembers = new WeakSet();
  function members(cls,property,flags = BindingFlags.Public | BindingFlags.Instance | BindingFlags.Static,name) {
    if (!Number.isInteger(flags)) invalid('Expected binding flags');
    const result = [], visited = new Set();
    const reflected = cls && describe(cls);
    const kind = property ? 'PropertyInfo' : 'FieldInfo';
    let cache = reflected && memberCache.get(reflected);
    if (reflected && !cache) memberCache.set(reflected,cache = new WeakMap());
    while (cls && !visited.has(cls)) {
      tick();
      const inherited = visited.size > 0;
      visited.add(cls);
      const declaring = cls;
      for (const field of cls.fields) {
        tick();
        if (!!field.property !== property || field.event || field.explicitInterface || field.parameters ||
            field.primary && !property || blocked.has(field.name)) continue;
        if (inherited && !field.public && !field.modifiers?.some(m=>m==='internal' || m==='protected')) continue;
        if (inherited && field.static && !(flags & BindingFlags.FlattenHierarchy)) continue;
        if (!(flags & (field.static ? BindingFlags.Static : BindingFlags.Instance))) continue;
        if (!(flags & (field.public ? BindingFlags.Public : BindingFlags.NonPublic))) continue;
        if (name !== undefined && name !== field.name &&
            (!(flags & BindingFlags.IgnoreCase) || name.toUpperCase() !== field.name.toUpperCase())) continue;
        if (cache.has(field)) { result.push(cache.get(field)); continue; }
        const declaringType = describe(cls);
        const parameter = declaringType.IsGenericTypeDefinition &&
          declaringType.GetGenericArguments().findLast(t=>t.Name === field.type);
        const type = parameter || describe(field.type,field.lexical ?? cls);
        const literal = cls.kind === 'enum' || !!field.modifiers?.includes('const');
        const info = {
          Name:field.name, DeclaringType:declaringType, ReflectedType:reflected,
          IsStatic:!!field.static, IsPublic:!!field.public,
          GetValue(target) {
            tick();
            if (property && !info.CanRead) invalid('Property has no getter');
            if (field.static) target = staticObject(declaring);
            else if (!scriptAssignable(scriptType?.(target),declaring,lookupType))
              invalid('Expected an instance of the declaring script type');
            return context.member(target,field.name,{receiverType:sourceNames.get(declaringType)}).get();
          }
        };
        if (property) Object.assign(info,{PropertyType:type,
          CanRead:!!field.get || !!field.accessors?.get || !!field.primary,CanWrite:!field.readonly});
        else Object.assign(info,{FieldType:type,IsInitOnly:!!field.readonly && !literal,IsLiteral:literal});
        Object.freeze(info);
        methods.kind.set(info,'System.Reflection.'+kind);
        context.tag?.(info,kind,'System.Reflection.'+kind,'MemberInfo','System.Reflection.MemberInfo');
        scriptMembers.add(info);
        cache.set(field,info);
        result.push(info);
      }
      if (flags & BindingFlags.DeclaredOnly || !cls.base) break;
      cls = lookupType(cls.base,cls.baseLexical ?? cls);
    }
    Object.defineProperty(result,Symbol.for('csharp.arrayType'),{value:'System.Reflection.'+kind+'[]'});
    return result;
  }
  function single(cls,property,name,flags) {
    if (typeof name !== 'string') invalid('Expected a member name');
    return members(cls,property,flags,name)[0] ?? null;
  }

  function describe(type, owner) {
    if (descriptionDepth >= 128) throw new RangeError('Metadata nesting limit');
    descriptionDepth++;
    try { return createDescriptor(type,owner); }
    finally { descriptionDepth--; }
  }
  function createDescriptor(type, owner) {
    let raw = typeof type === 'string' ? type : type.closedName ?? type.name;
    if (typeof type === 'string' && owner?.usings) {
      const prefix = raw.split(/[.<[?]/,1)[0];
      const alias = owner.usings.findLast(u=>u.alias === prefix);
      if (alias) raw = alias.name + raw.slice(prefix.length);
    }
    const array = /\[,*\]$/.exec(raw);
    const suffix = /(?:\[,*\])+$/.exec(raw)?.[0] ?? '';
    let element = raw.slice(0,raw.length-suffix.length);
    if (element.endsWith('?')) {
      const underlying = element.slice(0,-1);
      return describe((describe(underlying,owner).IsValueType ? 'System.Nullable<'+underlying+'>' : underlying)+suffix,owner);
    }
    const cls = array ? undefined : typeof type === 'object' ? type :
      aliases.has(element) ? undefined : lookupType?.(element,owner);
    if (!cls && ['BindingFlags','MethodInfo','ParameterInfo','MethodBase','ConstructorInfo','PropertyInfo','FieldInfo','MemberInfo'].includes(element))
      element = 'System.Reflection.'+element;
    if (!cls && !array && namespaces.size) {
      const namespace = namespaces.get(element.split('<',1)[0]);
      if (namespace) element = namespace+'.'+element;
    }
    const item = array ? describe(element,owner) : null;
    const shape = array ? null : typeShape(element,cls);
    const names = shape?.parts.map(({name,params})=>name+(params.length ? '`'+params.length : ''));
    const namespace = array ? item.Namespace : shape.namespace;
    const name = array ? item.Name+suffix : names.at(-1);
    const params = shape?.parts.flatMap(part=>part.params) ?? [];
    const args = shape?.parts.flatMap(part=>part.args) ?? [];
    const generic = params.length > 0;
    const open = generic && !args.some(Boolean);
    let argumentLength = 0;
    const argumentsList = open ? [] : args.map(arg=>{
      tick();
      const argument = describe(arg,owner ?? cls);
      if ((argumentLength += argument.FullName.length) > 65536) throw new RangeError('Metadata name limit');
      return argument;
    });
    const basename = array ? item.FullName+suffix : [namespace,names.join('+')].filter(Boolean).join('.');
    // This runtime has no assemblies. Preserve CLR nesting and arity without
    // inventing assembly identities for the arguments of a constructed type.
    const fullname = generic && !open ? basename+'['+argumentsList.map(t=>t.FullName).join(',')+']' : basename;
    if (cache.has(fullname)) return cache.get(fullname);
    const source = array ? sourceNames.get(item)+suffix : sourceName(shape,argumentsList.map(t=>sourceNames.get(t)));
    if (source.length > 65536 || fullname.length > 65536) throw new RangeError('Metadata name limit');
    const isEnum = cls?.kind === 'enum' || fullname === 'System.TypeCode' ||
      fullname === 'System.Reflection.BindingFlags' || enumTypes.has(fullname);
    const isInterface = cls?.kind === 'interface' || fullname === 'System.Runtime.CompilerServices.IUnion' ||
      (!cls && namespace === 'System.Collections' && collectionInterfaces.has(name)) ||
      (!cls && generic && /^I[A-Z]/.test(name) &&
      (namespace === 'System' || namespace === 'System.Collections.Generic'));
    const primitiveCode = fullname === 'System.' + name && Object.hasOwn(TypeCode,name) ? TypeCode[name] : 1;
    const isPrimitive = primitiveCode >= 3 && primitiveCode <= 14 || ['System.IntPtr','System.UIntPtr'].includes(fullname);
    const isValue = isPrimitive || isEnum || cls?.kind === 'struct' || cls?.kind === 'union' || cls?.recordStruct ||
      basename === 'System.Nullable`1' || basename === 'System.Collections.Generic.KeyValuePair`2' ||
      ['System.Decimal','System.DateTime','System.TimeSpan','System.Guid','System.Void'].includes(fullname);
    const parameters = open ? params.map((label,position)=>Object.freeze({
      Name:label, FullName:null, Namespace:namespace, IsGenericParameter:true,
      IsGenericType:false, IsGenericTypeDefinition:false, ContainsGenericParameters:true,
      GenericParameterPosition:position, get DeclaringType() { return descriptor; },
      ToString:()=>label, GetGenericArguments:()=>[]
    })) : [];
    const descriptor = Object.freeze({
      Name:name, FullName:fullname, Namespace:namespace,
      Assembly:item?.Assembly ?? (cls ? assemblies.script : assemblies.core),
      IsArray:!!array, IsEnum:isEnum, IsPrimitive:isPrimitive, IsValueType:isValue,
      IsInterface:isInterface, IsClass:!isValue && !isInterface,
      IsGenericType:generic, IsConstructedGenericType:generic && !open, IsGenericTypeDefinition:open,
      IsGenericParameter:false, ContainsGenericParameters:array ? item.ContainsGenericParameters : open,
      get GenericTypeArguments() { return argumentsList.slice(); },
      get GenericTypeParameters() { return parameters.slice(); },
      get DeclaringType() {
        if (!cls?.declaringType) return null;
        return describe(sourceName({...shape,parts:shape.parts.slice(0,-1)}),cls);
      },
      GetGenericArguments:()=>(open ? parameters : argumentsList).slice(),
      GetGenericTypeDefinition() {
        if (!generic) throw new Thrown({Name:'InvalidOperationException',Message:'Expected a generic type'});
        return open ? descriptor : describe(sourceName(shape),cls);
      },
      MakeGenericType(...types) {
        if (!open) throw new Thrown({Name:'InvalidOperationException',Message:'Expected a generic type definition'});
        if (types.length === 1 && Array.isArray(types[0])) types = types[0];
        if (types.length !== params.length) invalid('Wrong number of generic arguments');
        const values = [];
        let length = 0;
        for (let i=0;i<types.length;i++) {
          tick();
          const value = Object.hasOwn(types,i) && types[i];
          const arg = sourceNames.get(value);
          if (!arg || value.ContainsGenericParameters || arg === 'System.Void') invalid('Expected a closed type');
          if ((length += arg.length) > 65536) throw new RangeError('Metadata name limit');
          values.push(arg);
        }
        return describe(sourceName(shape,values),cls);
      },
      GetTypeInfo:()=>descriptor, AsType:()=>descriptor, ToString:()=>fullname, Equals:other=>other === descriptor,
      GetElementType:()=>array ? describe(raw.slice(0,-array[0].length),owner) : null,
      GetArrayRank:()=>array ? array[0].length-1 : 0,
      IsByRef:false,
      MakeByRefType:()=>methods.byRef(descriptor),
      GetConstructor:(...args)=>{
        if (args.length!==1) invalid('Expected constructor parameter types');
        return methods.findConstructor(cls,args[0]);
      },
      GetConstructors:(...args)=>{
        if (args.length) invalid('Expected no arguments to GetConstructors');
        return methods.constructors(cls);
      },
      GetMethod:(...args)=>fullname==='System.Math' && !cls ? methods.mathMethod(descriptor,...args) : methods.single(cls,...args),
      GetMethods:flags=>fullname==='System.Math' && !cls ? methods.mathMethods(descriptor,flags) : methods.all(cls,flags),
      GetField:(name,flags)=>single(cls,false,name,flags),
      GetFields:flags=>members(cls,false,flags),
      GetProperty:(name,flags)=>single(cls,true,name,flags),
      GetProperties:flags=>members(cls,true,flags),
      GetEnumNames:()=>Enum.GetNames(descriptor),
      GetEnumValues:()=>Enum.GetValues(descriptor),
      GetEnumValuesAsUnderlyingType:()=>Enum.GetValuesAsUnderlyingType(descriptor),
      GetEnumUnderlyingType:()=>Enum.GetUnderlyingType(descriptor),
      GetEnumName:value=>Enum.GetName(descriptor,value),
      IsEnumDefined:value=>Enum.IsDefined(descriptor,value),
      get BaseType() {
        if (fullname === 'System.Object' || isInterface) return null;
        if (isEnum) return describe('System.Enum');
        if (array) return describe('System.Array');
        if (isValue || fullname === 'System.Enum') return describe('System.ValueType');
        if (!cls && namespace === 'System' && exceptionBase(name)) return describe('System.'+exceptionBase(name));
        const base = describe(cls?.base ?? 'object',cls);
        return base.IsInterface ? describe('object') : base;
      }
    });
    cache.set(fullname,descriptor);
    sourceNames.set(descriptor,source);
    for (const parameter of parameters) codes.set(parameter,TypeCode.Object);
    if (cls) declarations.set(descriptor,cls);
    codes.set(descriptor,isEnum ? Type.GetTypeCode(describe(cls?.base ?? 'int',cls)) : primitiveCode);
    return descriptor;
  }

  function member(value,key,{receiverType,types,owner} = {}) {
    if (sourceNames.has(value)) {
      if (key === 'IsAssignableFrom') return read(source=>assignable(value,source));
      if (key === 'IsAssignableTo') return read(target=>assignable(target,value));
      if (key === 'IsSubclassOf') return read(target=>subclass(value,target));
      if (key === 'IsInstanceOfType') {
        const check = (item,hint)=>{
          if (item == null) return false;
          if (context.isType(item,sourceNames.get(value),hint)) return true;
          // A declared reference type alone cannot grant a host object a runtime type.
          const receiverType = typeof item === 'object' || typeof item === 'function' ? undefined : hint;
          return assignable(value,member(item,'GetType',{receiverType,owner}).get()());
        };
        return read(withCallContext(item=>check(item),(_,[hint],item)=>check(item,hint?.boxedType ?? hint?.type)));
      }
    }
    if (value === Type && key === 'GetTypeCode') return {...read(Type.GetTypeCode),result:'TypeCode'};
    if (value === TypeCode && Object.hasOwn(TypeCode,key)) return {...read(TypeCode[key]),type:'TypeCode'};
    if (value === BindingFlags && Object.hasOwn(BindingFlags,key))
      return {...read(BindingFlags[key]),type:'System.Reflection.BindingFlags'};
    if (value === Enum && Object.hasOwn(Enum,key)) {
      const fn = Enum[key];
      if (types?.length) {
        const result = key === 'Parse' ? types[0] : key === 'GetValues' ? types[0]+'[]' : undefined;
        return {...read((...args)=>fn(describe(types[0],owner),...args)),result};
      }
      if (key === 'IsDefined' || key === 'GetName') {
        return read(withArgumentTypes((...args)=>fn(...args),(hints,...args)=>
          args.length === 1 && hints[0] ? fn(describe(hints[0],owner),args[0]) : fn(...args)));
      }
    }
    if (isInteger(value)) {
      if (key === 'HasFlag') return read(flag=>{
        if (!isInteger(flag)) invalid('Expected an enum flag');
        return (BigInt(value) & BigInt(flag)) === BigInt(flag);
      });
      if (receiverType && ['ToString','GetTypeCode','CompareTo'].includes(key)) {
        const type = describe(receiverType,owner);
        if (type.IsEnum && key === 'ToString') return read(format=>enumText(type,value,format == null || format === '' ? 'G' : format));
        if (type.IsEnum && key === 'GetTypeCode') return {...read(()=>Type.GetTypeCode(type)),result:'TypeCode'};
        if (type.IsEnum && key === 'CompareTo') return read(other=>{
          if (other == null) return 1;
          if (!isInteger(other)) invalid('Expected an integer enum value');
          return Number(value > other) - Number(value < other);
        });
      }
    }
    if (key === 'GetType' && value != null) {
      if (runtimeTypes.has(value)) return read(()=>describe(runtimeTypes.get(value)));
      if (methods.kind.has(value)) return read(()=>describe(methods.kind.get(value)));
      if (isDecimal(value)) return read(()=>describe('System.Decimal'));
      if (isException(value)) return read(()=>describe('System.'+exceptionTypeName(value)));
      if (codes.has(value)) return read(()=>describe('System.Type'));
      const actualArray = Array.isArray(value) && value[Symbol.for('csharp.arrayType')];
      if (actualArray) return read(()=>describe(actualArray,owner));
      const hint = /^(?:System\.)?Nullable<(.+)>$/.exec(receiverType)?.[1] ?? receiverType?.replace(/\?$/,'');
      return read(()=>describe(scriptType?.(value) ?? (hint && !['object','Object','System.Object','dynamic','var'].includes(hint)
        ? hint : inferredType(value)),owner));
    }
  }

  return {globals:{Type,TypeCode,Enum,Reflection,BindingFlags,MethodBase,Assembly},member,describe,registerTypes,registerEnum,formatEnum,
    methodBinding:methods.methodBinding,assignable,
    isScriptMember:value=>scriptMembers.has(value),
    constructorInfo:methods.constructorInfo,
    descriptorType:value=>declarations.get(value) ?? sourceNames.get(value)};
}
