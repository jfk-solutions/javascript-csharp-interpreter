import {candidate} from './bindings.js';
import {referenceArgument} from './references.js';

const hints = Symbol.for('csharp.hints');
const handlerAttribute = /^(?:global::)?(?:System\.Runtime\.CompilerServices\.)?InterpolatedStringHandler(?:Attribute)?$/;

export function isHandler(cls) {
  return !!cls?.attributes?.some(attr=>handlerAttribute.test(attr.aliasTarget ?? attr.name));
}

function typed(values,types) {
  return Object.defineProperty(values,hints,{value:types});
}

export function interpolationHandlers(p) {
  return function handle(type,parts,locals,context = {},extra = []) {
    if (!type || type === 'var' || type === 'string' || type === 'object') return;
    const owner = locals.owner ?? p.scriptType(locals.receiver);
    const cls = p.lookupType(type,owner);
    if (!isHandler(cls)) return;

    // Length counts decoded UTF-16 code units, including escaped braces.
    // No interpolation expression runs before the constructor's out flag.
    let length = 0, count = 0;
    for (const part of parts) {
      p.tick();
      if (typeof part === 'string') length += part.length;
      else count++;
    }
    const args = typed([length,count,...extra],
      [{type:'int'},{type:'int'},...extra.map((_,i)=>extra[hints]?.[i] ?? {})]);
    const gated = cls.methods.filter(m=>!m.static && m.name === cls.name &&
      m.parameters[args.length]?.modifier === 'out');
    let flag;
    if (gated.length) {
      let enabled;
      flag = referenceArgument('bool','out',()=>enabled,value=>{ enabled = value; },p.signal);
      args.push(flag);
      args[hints].push({type:'bool',modifier:'out'});
      // Check applicability without running either overload. A constructor
      // exception must propagate instead of triggering a second construction.
      if (!gated.some(m=>candidate(m,args,undefined,p.isType,p.scriptType,cls))) {
        args.pop();
        args[hints].pop();
        flag = undefined;
      }
    }
    const value = p.construct(type,args,locals,undefined,cls);
    context.type = type;
    if (flag && !flag.get()) return {value};

    for (const part of parts) {
      if (part === '') continue;
      p.tick();
      const literal = typeof part === 'string';
      const method = literal ? 'AppendLiteral' : 'AppendFormatted';
      const fn = p.member(value,method,{call:true}).get();
      const hint = literal ? {type:'string'} : {typeOwner:owner};
      const item = literal ? part : p.evaluate(part.expr,locals,undefined,hint);
      const values = typed([item],[hint]);
      const names = [undefined];
      // Alignment and format are named arguments. A format-only hole must
      // skip an optional alignment parameter and still select its overload.
      if (!literal && part.alignment != null) {
        const width = typeof part.alignment === 'number' ? part.alignment : p.evaluate(part.alignment,locals);
        values.push(width);
        values[hints].push({type:'int'});
        names.push('alignment');
      }
      if (!literal && part.format != null) {
        values.push(part.format);
        values[hints].push({type:'string'});
        names.push('format');
      }
      if (p.call(fn,values,names,{}) === false) break;
    }
    return {value};
  };
}
