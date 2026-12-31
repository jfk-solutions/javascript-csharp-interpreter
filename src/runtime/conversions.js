import {convert} from './types.js';
import {canonical,nullableSyntax,scalarType,widening} from './generics.js';
import {candidate,valueType} from './bindings.js';
import {checked as checkRange} from './integral.js';
import {scriptAssignable} from './assignability.js';
import {Thrown,makeException} from './errors.js';

const conversion = m=>m.static && m.body && m.parameters.length===1 &&
  /^(implicit|explicit) operator /.test(m.name);

function same(a,b) {
  return a.nullable===b.nullable && (a.cls ? a.cls===b.cls : a.name===b.name && !b.cls);
}

// C# chooses the source and result types independently. On the input side
// prefer the narrowest applicable parameter, on the output side the widest
// result. If only reverse standard conversions apply, reverse the ordering.
function endpoint(options,key,requested,implicit) {
  const exact = options.find(o=>same(o[key],requested));
  if (exact) return exact[key];
  const input = key==='input';
  const direct = options.filter(o=>input ? implicit(requested,o[key]) : implicit(o[key],requested));
  const pool = direct.length ? direct : options;
  const better = input===!!direct.length ? implicit : (a,b)=>implicit(b,a);
  let best = pool[0][key];
  for (const o of pool) if (better(o[key],best)) best = o[key];
  if (pool.every(o=>better(best,o[key]))) return best;
}

function standard(value,from,to,checked,isType) {
  if (value==null) {
    if (to.valueType && !to.nullable)
      throw new Thrown(makeException('InvalidOperationException','Nullable object must have a value.'));
    return null;
  }
  if (same(from,to)) return value;
  if (widening.has(from.name) && widening.has(to.name)) {
    if (from.name==='char' && typeof value==='string') value = value.charCodeAt(0);
    return convert(checkRange(value,to.name,{checked}),to.name);
  }
  if (to.cls && !isType(value,to.name))
    throw new Thrown(makeException('InvalidCastException','Cannot cast to '+to.name));
  return value;
}

// Probing conversion availability must never execute a script, including
// static initializers. Only the winning overload invokes the returned thunk.
export function scriptConversions(classes,objects,lookupType,isType,execute,constructUnion) {
  const unions = classes.some(c=>c.kind==='union');
  const operators = classes.some(c=>c.methods.some(conversion));
  if (!operators && !unions) return;
  const probing = new Set();
  const methods = new WeakMap();
  // Keep a small session-local working set of successful type resolutions.
  // A plan contains only declarations and never a receiver or a converted value.
  const plans = [];
  function apply(plan,value) {
    const {best,from,to,checked} = plan;
    if (best.lifted && value==null) return null;
    const arg = standard(value,from,best.parameter,checked,isType);
    const result = execute(best.owner,best.method,arg,best.method.parameters[0].type);
    return standard(result,best.result,to,checked,isType);
  }
  function describe(raw,owner,known) {
    const type = nullableSyntax(canonical(raw));
    const name = type.replace(/\?$/,'');
    const cls = known ?? lookupType(name,owner);
    const value = cls ? cls.recordStruct || ['enum','struct','union'].includes(cls.kind) : valueType(name,isType);
    return {name:cls ? isType.fullName(cls) : name,cls,valueType:value,nullable:!!value && type.endsWith('?')};
  }
  function implicit(a,b) {
    if (b.name==='object') return true;
    if (a.nullable && !b.nullable) return false;
    if (a.cls || b.cls) return scriptAssignable(a.cls,b.cls,lookupType);
    return a.name===b.name || widening.get(a.name)?.has(b.name);
  }
  return function resolve(value,target,mode='implicit',checked=false,hint) {
    if (!target || /^(var|dynamic|object|System.Object|void)$/.test(target)) return;
    const source = objects.get(value);
    const destination = unions ? lookupType(target.replace(/\?$/,'')) : undefined;
    if (destination?.kind==='union' && source?.chain[0]!==destination) {
      if (value==null && target.endsWith('?') || probing.has(destination)) return;
      if (probing.size >= 64) throw new RangeError('Union conversion depth limit');
      const args = [value];
      Object.defineProperty(args,Symbol.for('csharp.hints'),{value:[{type:hint}]});
      // The union conversion uses overload resolution on case constructors.
      // Do not run any constructor while considering overload candidates.
      probing.add(destination);
      try {
        for (const method of destination.methods) {
          isType.tick();
          if (method.name===destination.name && !method.static && method.parameters.length===1 &&
              candidate(method,args,undefined,isType,v=>objects.get(v)?.chain[0]))
            return ()=>constructUnion(destination,args);
        }
      } finally { probing.delete(destination); }
    }
    if (!operators) return;
    const actual = source?.chain[0];
    const declared = hint && hint!=='var' && hint!=='dynamic' ? hint : undefined;
    const raw = declared ?? (actual ? isType.fullName(actual) : scalarType(value));
    if (!raw || raw===target) return;
    const known = declared ? undefined : actual;
    if (!known && widening.has(raw) && widening.has(target)) return;
    for (const plan of plans) {
      if (plan.raw===raw && plan.known===known && plan.target===target &&
          plan.mode===mode && plan.checked===checked) {
        for (let n=0;n<plan.probes;n++) isType.tick();
        return ()=>apply(plan,value);
      }
    }
    const from = describe(raw,undefined,known);
    const to = describe(target,undefined,destination);
    const explicit = mode==='explicit';
    // An ordinary cast (including unboxing) takes precedence. Do not retry
    // it by feeding the boxed object through unrelated conversion operators.
    if (!from.cls && !to.cls || implicit(from,to) || explicit && implicit(to,from)) return;
    const applies = (a,b)=>implicit(a,b) || explicit && implicit(b,a);
    const owners = new Set();
    for (let cls of [from.cls,to.cls]) {
      for (let depth=0; cls && !owners.has(cls); depth++) {
        if (depth>=64) throw new RangeError('Inheritance depth limit exceeded');
        owners.add(cls);
        if (!cls.base || cls===to.cls && !explicit) break;
        cls = lookupType(cls.base,cls.baseLexical ?? cls);
      }
    }
    const options = [];
    let probes = 0;
    for (const owner of owners) {
      if (!methods.has(owner)) methods.set(owner,owner.methods.filter(conversion));
      for (const method of methods.get(owner)) {
        if (method.checked && !checked || mode==='implicit' && method.name.startsWith('explicit')) continue;
        isType.tick();
        probes++;
        const parameter = describe(method.parameters[0].type,method.lexical ?? owner);
        const result = describe(method.result,method.lexical ?? owner);
        const lifted = from.nullable && to.nullable && parameter.valueType && result.valueType &&
          !parameter.nullable && !result.nullable;
        const input = lifted ? {...parameter,nullable:true} : parameter;
        const output = lifted ? {...result,nullable:true} : result;
        if (applies(from,input) && applies(output,to))
          options.push({owner,method,parameter,result,input,output,lifted});
      }
    }
    if (!options.length) return;
    const input = endpoint(options,'input',from,implicit);
    const output = endpoint(options,'output',to,implicit);
    let matches = options.filter(o=>input && output && same(o.input,input) && same(o.output,output));
    if (matches.some(o=>!o.lifted)) matches = matches.filter(o=>!o.lifted);
    if (matches.some(o=>o.method.checked)) matches = matches.filter(o=>o.method.checked);
    if (matches.length!==1) return ()=>{
      throw new TypeError('Ambiguous conversion from '+raw+' to '+target);
    };
    const plan = {best:matches[0],from,to,raw,known,target,mode,checked,probes};
    if (plans.length===8) plans.pop();
    plans.unshift(plan);
    return ()=>apply(plan,value);
  };
}
