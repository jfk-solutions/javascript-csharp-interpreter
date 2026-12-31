import { Thrown } from '../runtime/errors.js';
import { isReference } from '../runtime/references.js';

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
const systemNames = new Set([...Object.keys(TypeCode),...aliases.values(),
  'Type','TypeCode','Enum','Array','ValueType','TimeSpan','Guid','Exception','Math','Console',
  'ArgumentException','ArgumentNullException','ArgumentOutOfRangeException','FormatException',
  'InvalidOperationException','NotImplementedException','NotSupportedException','IndexOutOfRangeException',
  'DivideByZeroException','OverflowException','NullReferenceException','TimeoutException']);
const read = value => ({get:()=>value});

function className(cls) {
  const nested = [cls.declaringType?.replaceAll('.','+'), cls.name].filter(Boolean).join('+');
  return cls.namespace ? cls.namespace + '.' + nested : nested;
}

// Metadata is instance-local and derived from declarations and known CLR types.
// Never enumerate properties of host objects or follow JavaScript prototypes.
export function metadata(context = {}) {
  const {tick = () => {}, scriptType, lookupType, staticObject} = context;
  const cache = new Map(), declarations = new WeakMap(), codes = new WeakMap(), enumValues = new WeakMap();
  const Type = Object.freeze({GetTypeCode: value => value == null ? TypeCode.Empty : codes.get(value) ?? TypeCode.Object});
  const MethodBase = Object.freeze({
    GetCurrentMethod: () => Object.freeze({Name:context.currentMethod?.() ?? ''})
  });
  const Reflection = Object.freeze({BindingFlags,MethodBase});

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
      if (!Number.isSafeInteger(value)) invalid('Expected an integer enum value');
      return [field.name,value];
    });
    // Enum.GetValues orders by the unsigned magnitude of the underlying value.
    values.sort((a,b) => (a[1] < 0) - (b[1] < 0) || a[1] - b[1]);
    enumValues.set(type,values);
    return values;
  }
  function parseEnum(type,text,ignoreCase) {
    const values = entries(type);
    if (typeof text !== 'string') return;
    text = text.trim();
    if (/^[+-]?\d+$/.test(text)) {
      const number = Number(text);
      if (!Number.isSafeInteger(number)) return;
      const code = Type.GetTypeCode(type);
      const bits = [8,8,16,16,32,32,64,64][code-5];
      const signed = code % 2 === 1;
      const range = 2 ** (bits - Number(signed));
      return number < (signed ? -range : 0) || number >= range ? undefined : number;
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
    return Number(combined);
  }
  function enumText(type,value,format = 'G') {
    const values = entries(type);
    if (format === 'D' || format === 'd') return String(value);
    const exact = values.find(([,n])=>{ tick(); return n === value; });
    if (exact) return exact[0];
    if (format === 'F' || format === 'f' || declarations.get(type)?.attributes?.some(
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
  const Enum = Object.freeze({
    IsDefined:(type,value)=>entries(type).some(([name,n])=>{ tick(); return name === value || n === value; }),
    GetName:(type,value)=>entries(type).find(([,n])=>{ tick(); return n === value; })?.[0] ?? null,
    GetNames:type=>entries(type).map(([name])=>{ tick(); return name; }),
    GetValues:type=>entries(type).map(([,value])=>{ tick(); return value; }),
    GetUnderlyingType(type) {
      entries(type);
      return describe(declarations.get(type)?.base ?? 'int');
    },
    Parse(type,text,ignoreCase = false) {
      return parseEnum(type,text,ignoreCase) ?? invalid('Requested enum value was not found');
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

  function members(cls,property,flags = BindingFlags.Public | BindingFlags.Instance | BindingFlags.Static,name) {
    if (!Number.isInteger(flags)) invalid('Expected binding flags');
    const result = [], visited = new Set();
    while (cls && !visited.has(cls)) {
      tick();
      visited.add(cls);
      const declaring = cls;
      for (const field of cls.fields) {
        tick();
        if (!!field.property !== property || field.event) continue;
        if (!(flags & (field.static ? BindingFlags.Static : BindingFlags.Instance))) continue;
        if (!(flags & (field.public ? BindingFlags.Public : BindingFlags.NonPublic))) continue;
        if (name !== undefined && name !== field.name &&
            (!(flags & BindingFlags.IgnoreCase) || name.toUpperCase() !== field.name.toUpperCase())) continue;
        const type = describe(field.type,cls);
        const info = {
          Name:field.name, DeclaringType:describe(cls), IsStatic:!!field.static, IsPublic:!!field.public,
          GetValue(target) {
            tick();
            if (field.static) target = staticObject(declaring);
            else if (!scriptType?.(target) || !context.isType(target,declaring.name))
              invalid('Expected an instance of the declaring script type');
            return context.member(target,field.name).get();
          }
        };
        if (property) Object.assign(info,{PropertyType:type,CanRead:!!field.get || field.auto,CanWrite:!field.readonly});
        else Object.assign(info,{FieldType:type,IsInitOnly:!!field.readonly});
        result.push(Object.freeze(info));
      }
      if (flags & BindingFlags.DeclaredOnly || !cls.base) break;
      cls = lookupType(cls.base,cls);
    }
    return result;
  }
  function single(cls,property,name,flags) {
    if (typeof name !== 'string') invalid('Expected a member name');
    return members(cls,property,flags,name)[0] ?? null;
  }

  function describe(type, owner) {
    let raw = typeof type === 'string' ? type : type.name;
    if (typeof type === 'string' && owner?.usings) {
      const prefix = raw.split(/[.<[?]/,1)[0];
      const alias = owner.usings.findLast(u=>u.alias === prefix);
      if (alias) raw = alias.name + raw.slice(prefix.length);
    }
    const array = /\[,*\]$/.exec(raw);
    const suffix = /(?:\[,*\])+$/.exec(raw)?.[0] ?? '';
    const element = raw.slice(0,raw.length-suffix.length);
    const declared = typeof type === 'object' ? type : aliases.has(element) ? undefined : lookupType?.(element,owner);
    const cls = array ? undefined : declared;
    const canonical = aliases.get(element) ?? element;
    const basename = declared ? className(declared) : systemNames.has(canonical) ? 'System.' + canonical : canonical;
    const fullname = basename + suffix;
    const key = cls ?? fullname;
    if (cache.has(key)) return cache.get(key);
    const name = fullname.split(/[.+]/).at(-1);
    const isEnum = cls?.kind === 'enum' || fullname === 'System.TypeCode';
    const primitiveCode = fullname === 'System.' + name && Object.hasOwn(TypeCode,name) ? TypeCode[name] : 1;
    const isPrimitive = primitiveCode >= 3 && primitiveCode <= 14 || ['System.IntPtr','System.UIntPtr'].includes(fullname);
    const isValue = isPrimitive || isEnum || cls?.kind === 'struct' || cls?.recordStruct ||
      ['System.Decimal','System.DateTime','System.TimeSpan','System.Guid','System.Void'].includes(fullname);
    const descriptor = Object.freeze({
      Name:name, FullName:fullname, Namespace:fullname.includes('.') ? fullname.slice(0,fullname.lastIndexOf('.')) : null,
      IsArray:!!array, IsEnum:isEnum, IsPrimitive:isPrimitive, IsValueType:isValue,
      IsInterface:cls?.kind === 'interface', IsClass:!isValue && cls?.kind !== 'interface',
      GetTypeInfo:()=>descriptor, AsType:()=>descriptor, ToString:()=>fullname, Equals:other=>other === descriptor,
      GetElementType:()=>array ? describe(raw.slice(0,-array[0].length),owner) : null,
      GetArrayRank:()=>array ? array[0].length-1 : 0,
      GetField:(name,flags)=>single(cls,false,name,flags),
      GetFields:flags=>members(cls,false,flags),
      GetProperty:(name,flags)=>single(cls,true,name,flags),
      GetProperties:flags=>members(cls,true,flags),
      GetEnumNames:()=>Enum.GetNames(descriptor),
      GetEnumValues:()=>Enum.GetValues(descriptor),
      GetEnumName:value=>Enum.GetName(descriptor,value),
      IsEnumDefined:value=>Enum.IsDefined(descriptor,value),
      get BaseType() {
        if (fullname === 'System.Object' || cls?.kind === 'interface') return null;
        if (isEnum) return describe('System.Enum');
        if (array) return describe('System.Array');
        if (isValue) return describe('System.ValueType');
        if (!cls && fullname !== 'System.Exception' && fullname.endsWith('Exception')) return describe('System.Exception');
        return describe(cls?.base ?? 'object',cls);
      }
    });
    cache.set(key,descriptor);
    if (cls) declarations.set(descriptor,cls);
    codes.set(descriptor,isEnum ? Type.GetTypeCode(describe(cls?.base ?? 'int',cls)) : primitiveCode);
    return descriptor;
  }

  function member(value,key,{receiverType,types} = {}) {
    if (value === Enum && types?.length && Object.hasOwn(Enum,key))
      return read((...args)=>Enum[key](describe(types[0]),...args));
    if (typeof value === 'number' && Number.isSafeInteger(value)) {
      if (key === 'HasFlag') return read(flag=>{
        if (!Number.isSafeInteger(flag)) invalid('Expected an enum flag');
        return (BigInt(value) & BigInt(flag)) === BigInt(flag);
      });
      if (key === 'ToString' && receiverType) {
        const type = describe(receiverType);
        if (type.IsEnum) return read(format=>enumText(type,value,format));
      }
    }
    if (key === 'GetType' && value != null) {
      if (codes.has(value)) return read(()=>describe('System.Type'));
      const actualArray = Array.isArray(value) && value[Symbol.for('csharp.arrayType')];
      if (actualArray) return read(()=>describe(actualArray));
      const inferred = typeof value === 'string' ? 'string' : typeof value === 'boolean' ? 'bool' :
        typeof value === 'number' ? Number.isInteger(value) ? 'int' : 'double' :
        value instanceof Date ? 'DateTime' : Array.isArray(value) ? 'object[]' : 'object';
      const hint = receiverType?.replace(/\?$/,'');
      return read(()=>describe(scriptType?.(value) ?? (hint && !['object','Object','System.Object','dynamic','var'].includes(hint)
        ? hint : inferred)));
    }
  }

  return {globals:{Type,TypeCode,Enum,Reflection,BindingFlags,MethodBase},member,describe};
}
