import { Thrown } from '../runtime/errors.js';
import { defaultValue, primitiveMatch } from '../runtime/types.js';

const limit = 1048576;

function invalid(message) {
  throw new Thrown({Name:'JsonException', Message:message});
}

function properties(cls) {
  return cls.fields.filter(f => f.property && f.public && !f.static && !f.parameters);
}

export function json({tick, scriptType, lookupType, construct, member}) {
  // Build JSON only from C# properties and scalar data. JSON.stringify on
  // arbitrary host objects could invoke toJSON or expose non-script state.
  function serialize(item) {
    const parts = [], stack = new Set();
    let size = 0;
    function append(text) {
      size += text.length;
      if (size > limit) throw new RangeError('JSON length limit exceeded');
      parts.push(text);
    }
    function visit(value) {
      tick();
      if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) {
        if (typeof value === 'string' && value.length > limit) throw new RangeError('JSON length limit exceeded');
        append(JSON.stringify(value));
        return;
      }
      if (stack.size >= 64 || stack.has(value)) invalid('A cycle or excessive JSON depth was detected');
      stack.add(value);
      if (Array.isArray(value)) {
        append('[');
        for (let i = 0; i < value.length; i++) {
          if (i) append(',');
          visit(member(value,i,{index:true}).get());
        }
        append(']');
      } else {
        const cls = scriptType(value);
        if (!cls) invalid('Expected a script instance, array or scalar');
        append('{');
        let first = true;
        for (const {name} of properties(cls)) {
          if (!first) append(',');
          first = false;
          append(JSON.stringify(name) + ':');
          visit(member(value,name).get());
        }
        append('}');
      }
      stack.delete(value);
    }
    visit(item);
    return parts.join('');
  }

  function bind(value,type,depth = 0) {
    tick();
    if (depth > 64) invalid('JSON depth limit exceeded');
    if (value === null && defaultValue(type) === null) return null;
    if (Array.isArray(value) && type?.endsWith('[]'))
      return value.map(v => bind(v,type.slice(0,-2),depth+1));
    if (value === null || typeof value !== 'object') {
      if (primitiveMatch(value,type)) return value;
      invalid('Unexpected scalar for ' + type);
    }
    const cls = lookupType(type);
    if (!cls || Array.isArray(value)) invalid('Expected a script class for ' + type);
    const fields = properties(cls);
    const ctors = cls.methods.filter(m => !m.static && m.name === cls.name);
    const ctor = ctors.find(m => !m.parameters.length) ?? ctors[0];
    const used = new Set();
    const args = (ctor?.parameters ?? []).map(param => {
      const field = fields.find(f => f.name.toLowerCase() === param.name.toLowerCase());
      if (!field) invalid('Missing matching property for ' + param.name);
      used.add(field.name);
      return Object.hasOwn(value,field.name) ?
        bind(value[field.name],param.type,depth+1) : defaultValue(param.type);
    });
    const instance = construct(type,args);
    for (const field of fields) {
      if (field.readonly || used.has(field.name) || !Object.hasOwn(value,field.name)) continue;
      member(instance,field.name).set(bind(value[field.name],field.type,depth+1));
    }
    return instance;
  }

  function deserialize(text,type) {
    if (typeof text !== 'string' || !type) invalid('Expected JSON text and a result type');
    if (text.length > limit) throw new RangeError('JSON length limit exceeded');
    let value;
    try { value = JSON.parse(text); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      invalid(error.message);
    }
    return bind(value,type);
  }

  const JsonSerializer = Object.freeze({Serialize:serialize});
  return {
    globals:{JsonSerializer},
    classes:{JsonException: Message => ({Name:'JsonException', Message})},
    member(target,key,{types} = {}) {
      if (target === JsonSerializer && key === 'Deserialize')
        return {get: () => text => deserialize(text,types?.[0])};
    }
  };
}
