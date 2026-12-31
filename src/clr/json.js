import { Thrown } from '../runtime/errors.js';
import { fit64 } from '../integer.js';
import { decimal, decimalParts, decimalText, isDecimal } from '../decimal.js';
import { isReference } from '../runtime/references.js';
import { withArgumentTypes } from '../runtime/host.js';
import { compositeKinds } from '../runtime/composites.js';
import { defaultValue, primitiveMatch, simple, typeArguments } from '../runtime/types.js';
import { numbers } from './system/numbers.js';
import { byteArray, byteCodec } from './system/byte-codec.js';
import { isSequence, iterate } from './sequence.js';

const limit = 1048576;
const listTypes = new Set(['List','IEnumerable','ICollection','IList','IReadOnlyList','IReadOnlyCollection']);
const arrayType = Symbol.for('csharp.arrayType');
const binaryType = /^(?:byte|(?:System\.)?Byte)\[\]\??$/;

function invalid(message) {
  throw new Thrown({Name:'JsonException', Message:message});
}

function quote(value) {
  if (value.length > limit) throw new RangeError('JSON length limit exceeded');
  // Match the default encoder for HTML-sensitive and non-ASCII characters.
  return JSON.stringify(value).replace(/\\\\|\\"|[<>&'\x60+\x7f-\uffff]/g, c =>
    c === '\\\\' ? c : '\\u' + c.charCodeAt(c.length - 1).toString(16).toUpperCase().padStart(4,'0'));
}

const JsonValueKind = Object.freeze({Undefined:0,Object:1,Array:2,String:3,Number:4,True:5,False:6,Null:7});
const JsonIgnoreCondition = Object.freeze({
  Never:0,Always:1,WhenWritingDefault:2,WhenWritingNull:3,WhenWriting:4,WhenReading:5
});
const rawElements = new WeakMap();
const documents = new WeakSet();
const undefinedElement = Object.freeze({ValueKind:JsonValueKind.Undefined});

function camelCase(name) {
  if (typeof name !== 'string') throw new TypeError('Expected a JSON name');
  if (name.length > limit) throw new RangeError('JSON name length limit');
  // Keep the last capital of an initial acronym when it starts another word.
  return name.replace(/^\p{Lu}+/u, initial => {
    const tail = name.slice(initial.length);
    if (initial.length > 1 && tail && !tail.startsWith(' ')) {
      const last = Array.from(initial).at(-1);
      return initial.slice(0,-last.length).toLowerCase() + last;
    }
    return initial.toLowerCase();
  });
}
const JsonNamingPolicy = Object.freeze({CamelCase:Object.freeze({ConvertName:camelCase})});
const typedLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'length').get;

function jsonText(value,tick) {
  if (typeof value === 'string') return value;
  if (rawElements.has(value)) return value.GetRawText();
  if (documents.has(value)) return value.RootElement.GetRawText();
  if (!Array.isArray(value) && !(value instanceof Uint8Array)) invalid('Expected JSON text or UTF-8 bytes');
  const bytes = copyBytes(value,tick);
  try { return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes); }
  catch { invalid('Invalid UTF-8 JSON text'); }
}

function copyBytes(value,tick) {
  const length = Array.isArray(value) ? Object.getOwnPropertyDescriptor(value,'length').value : typedLength.call(value);
  if (length > limit) throw new RangeError('JSON length limit exceeded');
  const bytes = new Uint8Array(length);
  for (let i=0;i<bytes.length;i++) {
    tick();
    const byte = Object.getOwnPropertyDescriptor(value,i)?.value;
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) invalid('Invalid JSON byte');
    bytes[i] = byte;
  }
  return bytes;
}

function parseJson(text) {
  if (typeof text !== 'string') invalid('Expected JSON text');
  if (text.length > limit) throw new RangeError('JSON length limit exceeded');
  try { return JSON.parse(text); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    invalid(error.message);
  }
}

function output(ref,value) {
  if (!isReference(ref) || ref.modifier !== 'out') throw new TypeError('Expected an out argument');
  ref.set(value);
}

// Consume validated JSON number spans directly to retain all significant
// digits and the decimal scale. Both 64-bit integer bounds fit in 20 chars.
function exactNumber(text,type) {
  try {
    if (type === 'decimal') return decimal(text);
    if (text.length > 20 || (type === 'ulong' && text.startsWith('-')) || !/^-?\d+$/.test(text))
      return undefined;
    return fit64(BigInt(text),type,true);
  } catch (error) {
    if (error instanceof Thrown && ['OverflowException','FormatException'].includes(error.value?.Name))
      return undefined;
    throw error;
  }
}

// Validate syntax once, then retain token spans. GetRawText must preserve
// whitespace, number spellings, escapes and repeated property names.
function parseTree(text,tick) {
  parseJson(text);
  let codec;
  const token = /\s*("(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s,}\]]+)/y;
  let disposed = false, current, start;
  function next() {
    tick();
    current = token.exec(text)?.[1];
    if (!current) invalid('Unexpected end of JSON');
    start = token.lastIndex - current.length;
  }
  function check() {
    if (disposed) throw new Thrown({Name:'ObjectDisposedException',Message:'JSON document disposed'});
  }
  function read(depth) {
    const from = start, array = current === '[', object = current === '{';
    const items = [], properties = new Map();
    let value;
    if (object || array) {
      if (depth >= 64) invalid('JSON depth limit exceeded');
      const end = array ? ']' : '}';
      next();
      while (current !== end) {
        if (items.length) next(); // comma
        if (object) {
          const name = JSON.parse(current);
          next(); // colon
          next();
          const child = read(depth+1);
          items.push({name,child});
          properties.set(name,child);
        } else items.push(read(depth+1));
        next();
      }
    } else value = JSON.parse(current);
    const to = token.lastIndex;
    const kind = object ? 1 : array ? 2 : typeof value === 'string' ? 3 :
      typeof value === 'number' ? 4 : value === true ? 5 : value === false ? 6 : 7;
    let element;
    function expect(k) {
      check();
      if (kind !== k) throw new Thrown({Name:'InvalidOperationException',Message:'Unexpected JSON value kind'});
    }
    function numeric(type,ref) {
      expect(JsonValueKind.Number);
      const exact = type === 'long' || type === 'ulong' || type === 'decimal';
      const n = exact ? exactNumber(text.slice(from,to),type) : type === 'float' ? Math.fround(value) : value;
      const ok = exact ? n !== undefined : Number.isFinite(n) &&
        (type !== 'int' || (Number.isSafeInteger(n) && n >= numbers.int.MinValue &&
          n <= numbers.int.MaxValue && !/[.eE]/.test(text.slice(from,to))));
      if (ref !== undefined) {
        output(ref,ok ? n : type === 'decimal' ? decimal(0) : 0);
        return ok;
      }
      if (!ok) throw new Thrown({Name:'FormatException',Message:'JSON number outside ' + type + ' range'});
      return n;
    }
    function wrap() {
      check();
      if (element) return element;
      element = Object.freeze({
        get ValueKind() { check(); return kind; },
        Clone() { check(); return parseTree(text.slice(from,to),tick).root(); },
        GetRawText() { check(); return text.slice(from,to); },
        ToString() {
          check();
          if (array || object || kind === JsonValueKind.Number) return text.slice(from,to);
          return value === null ? '' : value === true ? 'True' : value === false ? 'False' : value;
        },
        GetString() { expect(kind === 7 ? 7 : 3); return value; },
        GetBytesFromBase64() {
          expect(JsonValueKind.String);
          return (codec ??= byteCodec(tick)).FromBase64String(value);
        },
        TryGetBytesFromBase64(ref) {
          expect(JsonValueKind.String);
          let bytes = null;
          try { bytes = (codec ??= byteCodec(tick)).FromBase64String(value); }
          catch (error) {
            if (!(error instanceof Thrown && error.value.Name === 'FormatException')) throw error;
          }
          output(ref,bytes);
          return bytes !== null;
        },
        ValueEquals(other) { expect(kind === 7 ? 7 : 3); return value === other; },
        GetBoolean() { expect(kind === 6 ? 6 : 5); return value; },
        GetArrayLength() { expect(2); return items.length; },
        EnumerateArray() { expect(2); return items.map(child=>{tick(); return child();}); },
        EnumerateObject() {
          expect(1);
          return items.map(({name,child})=>{
            tick();
            return Object.freeze({Name:name,Value:child(),NameEquals:key=>{check();return key===name;}});
          });
        },
        GetProperty(key) {
          expect(1);
          if (!properties.has(key)) throw new Thrown({Name:'KeyNotFoundException',Message:'Missing JSON property'});
          return properties.get(key)();
        },
        TryGetProperty(key,ref) {
          expect(1);
          output(ref,properties.get(key)?.() ?? undefinedElement);
          return properties.has(key);
        },
        GetInt32:()=>numeric('int'), GetInt64:()=>numeric('long'), GetUInt64:()=>numeric('ulong'),
        GetDouble:()=>numeric('double'), GetDecimal:()=>numeric('decimal'), GetSingle:()=>numeric('float'),
        TryGetInt32:ref=>numeric('int',ref), TryGetInt64:ref=>numeric('long',ref),
        TryGetUInt64:ref=>numeric('ulong',ref),
        TryGetDouble:ref=>numeric('double',ref), TryGetDecimal:ref=>numeric('decimal',ref),
        TryGetSingle:ref=>numeric('float',ref),
      });
      rawElements.set(element,index=>{
        expect(2);
        if (!Number.isInteger(index) || index < 0 || index >= items.length) throw new RangeError('JSON array index');
        return items[index]();
      });
      return element;
    }
    // Keep source spans private to the CLR. Typed deserialization shares this
    // tree with JsonDocument so nested numbers never pass through stringify.
    return Object.assign(wrap,{kind,items,properties,value,raw:()=>text.slice(from,to)});
  }
  next();
  const root = read(0);
  return {root,dispose() { disposed = true; }};
}

function document(text,tick) {
  const tree = parseTree(text,tick);
  const result = Object.freeze({get RootElement() { return tree.root(); },Dispose:tree.dispose});
  documents.add(result);
  return result;
}

function attribute(node,key) {
  return node.attributes?.find(a => a.name.split('.').pop().replace(/Attribute$/,'') === key);
}

function ignoreCondition(field) {
  const attr = attribute(field,'JsonIgnore');
  if (!attr) return;
  const key = attr.args.find(a=>a.kind === 'assign' && a.left.name === 'Condition')?.right?.name;
  if (key && Object.hasOwn(JsonIgnoreCondition,key)) return JsonIgnoreCondition[key];
  return JsonIgnoreCondition.Always;
}

function publicAccessor(field,key) {
  if (!field.accessors) return true;
  const access = field.accessors[key];
  return !!access && !access.modifiers.some(m=>['private','protected','internal'].includes(m));
}

function propertyName(field,options) {
  return field.jsonName ?? (options?.PropertyNamingPolicy ? camelCase(field.name) : field.name);
}

export function json(context) {
  const {tick,scriptType,lookupType,construct,member} = context;
  const {ToBase64String,FromBase64String} = byteCodec(tick);
  const schemas = new WeakMap();
  const serializerOptions = new WeakSet();
  function JsonSerializerOptions(source) {
    validateOptions(source);
    const options = {WriteIndented:false,PropertyNameCaseInsensitive:false,DefaultIgnoreCondition:0,
      IncludeFields:false,IgnoreReadOnlyProperties:false,PropertyNamingPolicy:null,DictionaryKeyPolicy:null};
    if (source) for (const key of Object.keys(options)) options[key] = source[key];
    serializerOptions.add(options);
    return options;
  }
  function validateOptions(value) {
    if (value != null && !serializerOptions.has(value)) throw new TypeError('Expected JsonSerializerOptions');
    for (const policy of [value?.PropertyNamingPolicy,value?.DictionaryKeyPolicy]) {
      if (policy != null && policy !== JsonNamingPolicy.CamelCase) throw new TypeError('Unsupported JSON naming policy');
    }
  }
  function properties(cls,options) {
    if (!schemas.has(cls)) {
      const fields = new Map(), seen = new Set();
      for (let base = cls; base; base = lookupType(base.base,base)) {
        if (seen.has(base) || seen.size >= 64) invalid('Invalid class hierarchy');
        seen.add(base);
        for (const f of base.fields) {
          tick();
          if (f.public && !f.static && !f.parameters && !f.event && !fields.has(f.name)) {
            const name = attribute(f,'JsonPropertyName')?.args[0]?.value;
            const ignore = ignoreCondition(f);
            fields.set(f.name,{...f,owner:base,jsonName:typeof name === 'string' ? name : undefined,
              ignore,skipInput:ignore === JsonIgnoreCondition.Always || ignore === JsonIgnoreCondition.WhenReading,
              readable:publicAccessor(f,'get'),
              writable:!f.readonly && publicAccessor(f,'set')});
          }
        }
      }
      schemas.set(cls,[...fields.values()]);
    }
    return schemas.get(cls).filter(f=>f.property || options?.IncludeFields === true);
  }

  // Build JSON only from C# properties and scalar data. JSON.stringify on
  // arbitrary host objects could invoke toJSON or expose non-script state.
  function serialize(item,options,declared) {
    validateOptions(options);
    const parts = [], stack = new Set();
    const pretty = options?.WriteIndented === true;
    const ignore = options?.DefaultIgnoreCondition;
    let size = 0;
    function append(text) {
      size += text.length;
      if (size > limit) throw new RangeError('JSON length limit exceeded');
      parts.push(text);
    }
    function separate(first) {
      if (!first) append(',');
      if (pretty) append('\n' + '  '.repeat(stack.size));
    }
    function finish(first,end) {
      if (pretty && !first) append('\n' + '  '.repeat(stack.size - 1));
      append(end);
    }
    function visit(value,type) {
      tick();
      if (typeof value === 'string') {
        append(quote(value));
        return;
      }
      if (isDecimal(value)) {
        append(decimalText(value));
        return;
      }
      if (typeof value === 'bigint') {
        if (value < -9223372036854775808n || value > 18446744073709551615n)
          invalid('Integer outside 64-bit range');
        append(String(value));
        return;
      }
      if (value === null || typeof value === 'boolean' || Number.isFinite(value)) {
        append(JSON.stringify(value));
        return;
      }
      if (Array.isArray(value) || value instanceof Uint8Array) {
        const tag = Object.getOwnPropertyDescriptor(value,arrayType)?.value;
        if (value instanceof Uint8Array || binaryType.test(type) || typeof tag === 'string' && binaryType.test(tag)) {
          // Use the intrinsic length for typed host buffers, even if shadowed.
          const bytes = Array.isArray(value) ? value : copyBytes(value,tick);
          append('"' + ToBase64String(bytes) + '"');
          return;
        }
      }
      if (documents.has(value)) value = value.RootElement;
      if (stack.size >= 64 || stack.has(value)) invalid('A cycle or excessive JSON depth was detected');
      stack.add(value);
      if (rawElements.has(value)) {
        // Walk DOM containers so WriteIndented applies at the current depth.
        // Numeric spellings must survive without conversion to JS numbers.
        const kind = value.ValueKind;
        if (kind === JsonValueKind.Object || kind === JsonValueKind.Array) {
          const object = kind === JsonValueKind.Object;
          append(object ? '{' : '[');
          let first = true;
          for (const entry of object ? value.EnumerateObject() : value.EnumerateArray()) {
            separate(first);
            first = false;
            if (object) append(quote(entry.Name) + (pretty ? ': ' : ':'));
            visit(object ? entry.Value : entry);
          }
          finish(first,object ? '}' : ']');
        } else append(kind === JsonValueKind.String ? quote(value.GetString()) : value.GetRawText());
      } else if (value instanceof Map) {
        append('{');
        let first = true;
        for (const {Key,Value} of iterate(value,tick)) {
          if (typeof Key !== 'string') invalid('Expected a string dictionary key');
          separate(first);
          first = false;
          append(quote(options?.DictionaryKeyPolicy ? camelCase(Key) : Key) + (pretty ? ': ' : ':'));
          visit(Value);
        }
        finish(first,'}');
      } else if (isSequence(value)) {
        append('[');
        let first = true;
        for (const element of iterate(value,tick)) {
          separate(first);
          first = false;
          visit(element);
        }
        finish(first,']');
      } else {
        const cls = scriptType(value), anonymous = compositeKinds.get(value) === 'anonymous';
        if (!cls && !anonymous) invalid('Expected a script instance, array or scalar');
        const fields = anonymous ? Object.keys(value).map(name=>({name,readable:true})) : properties(cls,options);
        append('{');
        let first = true;
        for (const info of fields) {
          tick();
          const {name,type} = info;
          if (!info.readable || info.ignore === JsonIgnoreCondition.Always ||
              info.ignore === JsonIgnoreCondition.WhenWriting) continue;
          if (options?.IgnoreReadOnlyProperties && info.property && !info.writable && info.ignore === undefined) continue;
          const condition = info.ignore ?? ignore;
          const field = member(value,name).get();
          if (condition === JsonIgnoreCondition.WhenWritingNull && field === null) continue;
          if (condition === JsonIgnoreCondition.WhenWritingDefault) {
            const fallback = defaultValue(type);
            if (field === fallback || (isDecimal(field) && fallback !== null && simple(type) === 'decimal' &&
                decimalParts(field).coefficient === 0n)) continue;
          }
          separate(first);
          first = false;
          append(quote(propertyName(info,options)) + (pretty ? ': ' : ':'));
          visit(field,type);
        }
        finish(first,'}');
      }
      stack.delete(value);
    }
    visit(item,declared);
    return parts.join('');
  }

  function bind(node,type,options,owner) {
    tick();
    if (node.kind === JsonValueKind.Null && defaultValue(type) === null &&
        (type.endsWith('?') || simple(type) !== 'JsonElement')) return null;
    type = type.replace(/\?$/,'');
    if (binaryType.test(type)) {
      if (node.kind !== JsonValueKind.String) invalid('Expected a Base64 string for byte[]');
      try { return FromBase64String(node.value); }
      catch (error) {
        if (error instanceof Thrown && error.value.Name === 'FormatException') invalid('Invalid JSON Base64 string');
        throw error;
      }
    }
    if (/^(System\.)?Nullable<.*>$/.test(type)) type = typeArguments(type)[0];
    const name = simple(type);
    if (['JsonElement','object','dynamic'].includes(name) && !type.endsWith('[]')) return node();
    if (name === 'JsonDocument') return document(node.raw(),tick);
    const array = node.kind === JsonValueKind.Array;
    if (!array && node.kind !== JsonValueKind.Object) {
      const value = node.value;
      if (typeof value === 'number') {
        if (name === 'long' || name === 'ulong' || name === 'decimal')
          return exactNumber(node.raw(),name) ?? invalid('Number outside ' + type + ' range');
        const numeric = Object.hasOwn(numbers,name) ? numbers[name] : null;
        if (!Number.isFinite(value) || value < numeric?.MinValue || value > numeric?.MaxValue)
          invalid('Number outside ' + type + ' range');
      }
      if (primitiveMatch(value,type)) return value;
      invalid('Unexpected scalar for ' + type);
    }
    if (type.endsWith('[]')) {
      if (!array) invalid('Expected an array for ' + type);
      const values = node.items.map(v => bind(v,type.slice(0,-2),options,owner));
      return Object.defineProperty(values,arrayType,{value:type});
    }
    const generic = typeArguments(type);
    if ((listTypes.has(name) || name === 'HashSet') && generic.length === 1) {
      if (!array) invalid('Expected an array for ' + type);
      const items = node.items.map(v => bind(v,generic[0],options,owner));
      if (name === 'HashSet') return construct(type,[items]);
      // Empty lists and null items carry no runtime evidence of T.
      // Keep the declared element type for subsequent indexer and method calls.
      if (!context.createList) invalid('JSON lists require System.Collections.Generic');
      const result = context.createList(items);
      context.tag(result,'List<'+generic[0]+'>','List');
      return result;
    }
    if (['Dictionary','IDictionary','IReadOnlyDictionary'].includes(name) && generic.length === 2) {
      if (array || simple(generic[0]) !== 'string')
        invalid('Expected an object with string keys');
      const result = context.createDictionary?.() ?? new Map();
      for (const [key,child] of node.properties) result.set(key,bind(child,generic[1],options,owner));
      context.tag(result,'Dictionary<'+generic.join(',')+'>','Dictionary');
      return result;
    }
    const cls = lookupType(type,owner);
    if (!cls || array) invalid('Expected a script class for ' + type);
    const fields = properties(cls,options);
    const normalize = key => options?.PropertyNameCaseInsensitive === true ? key.toLowerCase() : key;
    const incoming = new Map();
    for (const {name:key,child} of node.items) {
      tick();
      incoming.set(normalize(key),child);
    }
    const ctors = cls.methods.filter(m => !m.static && m.name === cls.name);
    const ctor = ctors.find(m => attribute(m,'JsonConstructor')) ??
      ctors.find(m => !m.parameters.length) ?? ctors[0];
    const used = new Set();
    const args = (ctor?.parameters ?? []).map(param => {
      const field = fields.find(f => f.name.toLowerCase() === param.name.toLowerCase());
      if (!field) invalid('Missing matching property for ' + param.name);
      used.add(field.name);
      const key = normalize(propertyName(field,options));
      return !field.skipInput && incoming.has(key) ?
        bind(incoming.get(key),param.type,options,cls) : defaultValue(param.type);
    });
    // Keep the resolved declaration: a short name may be ambiguous outside
    // the namespace of the property or constructor parameter that used it.
    const instance = construct(type,args,null,undefined,cls);
    for (const field of fields) {
      tick();
      const key = normalize(propertyName(field,options));
      if (field.skipInput || !field.writable ||
          used.has(field.name) || !incoming.has(key)) continue;
      member(instance,field.name).set(bind(incoming.get(key),field.type,options,field.owner));
    }
    return instance;
  }

  function deserialize(text,type,options,owner) {
    validateOptions(options);
    if (!type) invalid('Expected JSON text and a result type');
    return bind(parseTree(jsonText(text,tick),tick).root,type,options,owner);
  }

  function writer(convert) {
    return withArgumentTypes((value,options)=>convert(serialize(value,options)),
      ([type],value,options)=>convert(serialize(value,options,type)));
  }
  const JsonSerializer = Object.freeze({
    Serialize:writer(text=>text),
    SerializeToDocument:writer(text=>document(text,tick)),
    SerializeToElement:writer(text=>parseTree(text,tick).root()),
    SerializeToUtf8Bytes:writer(text=>byteArray(Array.from(new TextEncoder().encode(text),v=>{tick();return v;}))),
  });
  const JsonDocument = Object.freeze({Parse:text=>document(jsonText(text,tick),tick)});
  return {
    globals:{JsonSerializer,JsonDocument,JsonValueKind,JsonIgnoreCondition,JsonNamingPolicy,
      JsonSerializerOptions:Object.freeze({Default:Object.freeze(JsonSerializerOptions())}),
      Serialization:Object.freeze({JsonIgnoreCondition})},
    classes:{
      JsonException: Message => ({Name:'JsonException', Message}),
      JsonSerializerOptions,
    },
    member(target,key,{types,index,owner} = {}) {
      if (target === JsonSerializer && key === 'Deserialize')
        return {get: () => (text,options) => deserialize(text,types?.[0],options,owner),result:types?.[0]};
      if ((rawElements.has(target) || documents.has(target)) && key === 'Deserialize')
        return {get: () => options => deserialize(target,types?.[0],options,owner),result:types?.[0]};
      if (!index && rawElements.has(target)) {
        const results = {GetInt64:'long',GetUInt64:'ulong',GetDecimal:'decimal',GetBytesFromBase64:'byte[]'};
        if (Object.hasOwn(results,key)) return {get:()=>target[key],result:results[key]};
      }
      if (index && rawElements.has(target)) return {get:()=>rawElements.get(target)(key)};
    }
  };
}
