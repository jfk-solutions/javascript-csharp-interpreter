import { Thrown } from '../runtime/errors.js';
import { isReference } from '../runtime/references.js';
import { compositeKinds } from '../runtime/composites.js';
import { defaultValue, primitiveMatch, simple } from '../runtime/types.js';
import { numbers } from './system/numbers.js';
import { isSequence, iterate } from './sequence.js';

const limit = 1048576;

function invalid(message) {
  throw new Thrown({Name:'JsonException', Message:message});
}

// Parser type names are already canonicalized. Split only the outer generic
// arguments so a dictionary can itself contain lists or other dictionaries.
function argumentsOf(type) {
  const start = type.indexOf('<');
  if (start === -1 || !type.endsWith('>')) return [];
  const args = [];
  let from = start + 1, depth = 0;
  for (let i = from; i < type.length - 1; i++) {
    if (type[i] === '<') depth++;
    if (type[i] === '>') depth--;
    if (!depth && type[i] === ',') {
      args.push(type.slice(from,i));
      from = i + 1;
    }
  }
  return [...args,type.slice(from,-1)];
}

function quote(value) {
  if (value.length > limit) throw new RangeError('JSON length limit exceeded');
  // Match the default encoder for HTML-sensitive and non-ASCII characters.
  return JSON.stringify(value).replace(/\\\\|\\"|[<>&'\x60+\x7f-\uffff]/g, c =>
    c === '\\\\' ? c : '\\u' + c.charCodeAt(c.length - 1).toString(16).toUpperCase().padStart(4,'0'));
}

const JsonValueKind = Object.freeze({Undefined:0,Object:1,Array:2,String:3,Number:4,True:5,False:6,Null:7});
const JsonIgnoreCondition = Object.freeze({Never:0,Always:1,WhenWritingDefault:2,WhenWritingNull:3});
const rawElements = new WeakMap();
const undefinedElement = Object.freeze({ValueKind:JsonValueKind.Undefined});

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

// Validate syntax once, then retain token spans. GetRawText must preserve
// whitespace, number spellings, escapes and repeated property names.
function document(text,tick) {
  parseJson(text);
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
      const n = type === 'float' ? Math.fround(value) : value;
      const integral = type === 'int' || type === 'long';
      const ok = Number.isFinite(n) && (!integral || (Number.isSafeInteger(n) &&
        n >= numbers[type].MinValue && n <= numbers[type].MaxValue && !/[.eE]/.test(text.slice(from,to))));
      if (ref !== undefined) { output(ref,ok ? n : 0); return ok; }
      if (!ok) throw new Thrown({Name:'FormatException',Message:'JSON number outside ' + type + ' range'});
      return n;
    }
    function wrap() {
      check();
      if (element) return element;
      element = Object.freeze({
        get ValueKind() { check(); return kind; },
        GetRawText() { check(); return text.slice(from,to); },
        ToString() {
          check();
          if (array || object || kind === JsonValueKind.Number) return text.slice(from,to);
          return value === null ? '' : value === true ? 'True' : value === false ? 'False' : value;
        },
        GetString() { expect(kind === 7 ? 7 : 3); return value; },
        GetBoolean() { expect(kind === 6 ? 6 : 5); return value; },
        GetArrayLength() { expect(2); return items.length; },
        EnumerateArray() { expect(2); return items.map(child=>{tick(); return child();}); },
        EnumerateObject() {
          expect(1);
          return items.map(({name,child})=>{tick(); return Object.freeze({Name:name,Value:child()});});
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
        GetInt32:()=>numeric('int'), GetInt64:()=>numeric('long'),
        GetDouble:()=>numeric('double'), GetDecimal:()=>numeric('decimal'), GetSingle:()=>numeric('float'),
        TryGetInt32:ref=>numeric('int',ref), TryGetInt64:ref=>numeric('long',ref),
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
    return wrap;
  }
  next();
  const root = read(0);
  return Object.freeze({get RootElement() { return root(); },Dispose() { disposed = true; }});
}

function attribute(node,key) {
  return node.attributes?.find(a => a.name.split('.').pop().replace(/Attribute$/,'') === key);
}

export function json({tick, scriptType, lookupType, construct, member}) {
  const schemas = new WeakMap();
  const serializerOptions = new WeakSet();
  function JsonSerializerOptions() {
    const options = {WriteIndented:false,PropertyNameCaseInsensitive:false,DefaultIgnoreCondition:0};
    serializerOptions.add(options);
    return options;
  }
  function validateOptions(value) {
    if (value != null && !serializerOptions.has(value)) throw new TypeError('Expected JsonSerializerOptions');
  }
  function properties(cls) {
    if (!schemas.has(cls)) {
      const fields = new Map(), seen = new Set();
      for (let base = cls; base; base = lookupType(base.base)) {
        if (seen.has(base) || seen.size >= 64) invalid('Invalid class hierarchy');
        seen.add(base);
        for (const f of base.fields) {
          tick();
          if (f.property && f.public && !f.static && !f.parameters && !fields.has(f.name)) {
            const name = attribute(f,'JsonPropertyName')?.args[0]?.value;
            fields.set(f.name,{...f,jsonName:typeof name === 'string' ? name : f.name});
          }
        }
      }
      schemas.set(cls,[...fields.values()]);
    }
    return schemas.get(cls);
  }

  // Build JSON only from C# properties and scalar data. JSON.stringify on
  // arbitrary host objects could invoke toJSON or expose non-script state.
  function serialize(item,options) {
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
    function visit(value) {
      tick();
      if (typeof value === 'string') {
        append(quote(value));
        return;
      }
      if (value === null || typeof value === 'boolean' || Number.isFinite(value)) {
        append(JSON.stringify(value));
        return;
      }
      if (rawElements.has(value)) {
        append(value.GetRawText());
        return;
      }
      if (stack.size >= 64 || stack.has(value)) invalid('A cycle or excessive JSON depth was detected');
      stack.add(value);
      if (value instanceof Map) {
        append('{');
        let first = true;
        for (const {Key,Value} of iterate(value,tick)) {
          if (typeof Key !== 'string') invalid('Expected a string dictionary key');
          separate(first);
          first = false;
          append(quote(Key) + (pretty ? ': ' : ':'));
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
        const fields = anonymous ? Object.keys(value).map(name=>({name,jsonName:name})) : properties(cls);
        append('{');
        let first = true;
        for (const {name,jsonName,type} of fields) {
          tick();
          const field = member(value,name).get();
          if (ignore === JsonIgnoreCondition.WhenWritingNull && field === null) continue;
          if (ignore === JsonIgnoreCondition.WhenWritingDefault && field === defaultValue(type)) continue;
          separate(first);
          first = false;
          append(quote(jsonName) + (pretty ? ': ' : ':'));
          visit(field);
        }
        finish(first,'}');
      }
      stack.delete(value);
    }
    visit(item);
    return parts.join('');
  }

  function bind(value,type,ignoreCase,depth = 0) {
    tick();
    if (depth >= 64 && value && typeof value === 'object') invalid('JSON depth limit exceeded');
    if (simple(type) === 'JsonElement' && !type.endsWith('[]'))
      return document(JSON.stringify(value),tick).RootElement;
    if (value === null && defaultValue(type) === null) return null;
    type = type.replace(/\?$/,'');
    const name = simple(type);
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'number') {
        const numeric = Object.hasOwn(numbers,name) ? numbers[name] : null;
        if (!Number.isFinite(value) || value < numeric?.MinValue || value > numeric?.MaxValue)
          invalid('Number outside ' + type + ' range');
      }
      if (primitiveMatch(value,type)) return value;
      invalid('Unexpected scalar for ' + type);
    }
    if (type.endsWith('[]')) {
      if (!Array.isArray(value)) invalid('Expected an array for ' + type);
      return value.map(v => bind(v,type.slice(0,-2),ignoreCase,depth+1));
    }
    const generic = argumentsOf(type);
    if (['List','HashSet','IEnumerable','IList'].includes(name) && generic.length === 1) {
      if (!Array.isArray(value)) invalid('Expected an array for ' + type);
      const items = value.map(v => bind(v,generic[0],ignoreCase,depth+1));
      return construct(name === 'HashSet' ? 'HashSet' : 'List',[items]);
    }
    if (name === 'Dictionary' && generic.length === 2) {
      if (Array.isArray(value) || simple(generic[0]) !== 'string')
        invalid('Expected an object with string keys');
      const result = new Map();
      for (const key of Object.keys(value)) result.set(key,bind(value[key],generic[1],ignoreCase,depth+1));
      return result;
    }
    const cls = lookupType(type);
    if (!cls || Array.isArray(value)) invalid('Expected a script class for ' + type);
    const fields = properties(cls);
    const normalize = key => ignoreCase ? key.toLowerCase() : key;
    const incoming = new Map();
    for (const key of Object.keys(value)) {
      tick();
      incoming.set(normalize(key),value[key]);
    }
    const ctors = cls.methods.filter(m => !m.static && m.name === cls.name);
    const ctor = ctors.find(m => attribute(m,'JsonConstructor')) ??
      ctors.find(m => !m.parameters.length) ?? ctors[0];
    const used = new Set();
    const args = (ctor?.parameters ?? []).map(param => {
      const field = fields.find(f => f.name.toLowerCase() === param.name.toLowerCase());
      if (!field) invalid('Missing matching property for ' + param.name);
      used.add(field.name);
      const key = normalize(field.jsonName);
      return incoming.has(key) ?
        bind(incoming.get(key),param.type,ignoreCase,depth+1) : defaultValue(param.type);
    });
    const instance = construct(type,args);
    for (const field of fields) {
      tick();
      const key = normalize(field.jsonName);
      if (field.readonly || used.has(field.name) || !incoming.has(key)) continue;
      member(instance,field.name).set(bind(incoming.get(key),field.type,ignoreCase,depth+1));
    }
    return instance;
  }

  function deserialize(text,type,options) {
    validateOptions(options);
    if (typeof text !== 'string' || !type) invalid('Expected JSON text and a result type');
    if (simple(type) === 'JsonElement') return document(text,tick).RootElement;
    return bind(parseJson(text),type,options?.PropertyNameCaseInsensitive === true);
  }

  const JsonSerializer = Object.freeze({
    Serialize:serialize,
    SerializeToUtf8Bytes(value,options) {
      return Array.from(new TextEncoder().encode(serialize(value,options)),v=>{tick();return v;});
    },
  });
  const JsonDocument = Object.freeze({Parse:text=>document(text,tick)});
  return {
    globals:{JsonSerializer,JsonDocument,JsonValueKind,JsonIgnoreCondition,
      Serialization:Object.freeze({JsonIgnoreCondition})},
    classes:{
      JsonException: Message => ({Name:'JsonException', Message}),
      JsonSerializerOptions,
    },
    member(target,key,{types,index} = {}) {
      if (target === JsonSerializer && key === 'Deserialize')
        return {get: () => (text,options) => deserialize(text,types?.[0],options)};
      if (index && rawElements.has(target)) return {get:()=>rawElements.get(target)(key)};
    }
  };
}
