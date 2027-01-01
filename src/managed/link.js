import {methodBody} from './body.js';
import {localSignature} from './signatures.js';
import {decodeIL} from './decode.js';
import {resolveMath} from './math.js';
import {math} from '../clr/system/math.js';
import {verify,execute} from '../cil/program.js';
import {instructions,stackType,toStack,fromStack} from '../cil/stack.js';
import {withBudget} from '../runtime/host.js';

const stringType = Object.freeze({IsValueType:false});
const kind = type=>type==='string' ? stringType : type;
const slot = type=>stackType(kind(type));
function input(value,type) {
  return toStack(value,kind(type),stringType,()=>false,()=>{
    throw new TypeError('Expected managed '+type+' argument or result');
  });
}

// Link a complete call graph before publishing any delegate. Use a queue so
// recursive calls refer to the same entry without recursing during verification.
export function linker(image,byId,maxSteps,maxDepth) {
  const programs = new Map();
  let active, total = 0;
  function tick() {
    if (++active.steps>maxSteps) throw new RangeError('Managed step limit exceeded');
    active.parent?.tick();
  }
  function call(method,args) {
    if (active.depth>=maxDepth) throw new RangeError('Managed call depth limit exceeded');
    const {code,locals} = programs.get(method.rid);
    const run = ()=>execute(code,args,locals,tick);
    active.depth++;
    try { return active.parent ? active.parent.resume(run) : run(); }
    finally { active.depth--; }
  }
  function link(entry) {
    if (programs.has(entry.rid)) return;
    const queue = new Set([entry]), staged = new Map();
    const imports = new Map();
    let cost = 0, steps = 0;
    function charge() {
      if (++steps>500000) throw new RangeError('Managed verification limit exceeded');
    }
    function binding(token) {
      if (imports.has(token)) return imports.get(token);
      let method,invoke;
      if ((token>>>24)===0x06) {
        method = byId.get(token & 0xffffff);
        if (!method) throw new TypeError('Unavailable managed method token');
        if (!programs.has(method.rid)) queue.add(method);
        if (queue.size>256) throw new RangeError('Managed call graph limit exceeded');
        invoke = args=>{
          for (let i=0;i<args.length;i++) if (method.parameters[i]==='bool') args[i] &= 255;
          return call(method,args);
        };
      } else {
        method = resolveMath(token,image,math);
        invoke = args=>input(method.invoke(args.map((v,i)=>fromStack(v,method.parameters[i]))),method.result);
      }
      const target = {inputs:method.parameters.map(slot),result:slot(method.result),invoke};
      imports.set(token,target);
      return target;
    }
    for (const method of queue) {
      const section = image.section(method.rva);
      if ((section[0]&3)===3 && method.rva%4) throw new SyntaxError('Misaligned managed method');
      const body = methodBody(section);
      const locals = body.localsToken ? localSignature(image.heaps.blob(
        image.tables.row(0x11,body.localsToken & 0xffffff)[0])) : [];
      const records = decodeIL(body.code);
      cost += records.length + locals.length;
      for (const record of records) {
        if (record.op==='Ldstr') {
          if (record.arg>>>24!==0x70 || !(record.arg & 0xffffff)) throw new SyntaxError('Invalid string token');
          record.arg = {type:stringType,value:image.heaps.userString(record.arg & 0xffffff)};
        } else if (record.op==='Call') record.arg = binding(record.arg);
        else if (record.op==='Switch') cost += record.arg.length;
      }
      if (total+cost>131072) throw new RangeError('Managed assembly instruction limit exceeded');
      const slots = locals.map(slot);
      const code = verify(instructions(records,locals,method.parameters,i=>i),
        method.parameters.map(slot),slots,slot(method.result),charge,(a,b)=>a===b,body.maxStack);
      staged.set(method.rid,{code,locals:slots});
    }
    total += cost;
    for (const [id,program] of staged) programs.set(id,program);
  }
  return {
    bind(method) {
      link(method);
      function invoke(args,parent) {
        if (!image) throw new Error('Assembly disposed');
        if (args.length!==method.parameters.length) throw new TypeError('Managed method arity mismatch');
        const values = args.map((value,i)=>input(value,method.parameters[i]));
        active = {steps:0,depth:0,parent};
        try { return fromStack(call(method,values),method.result); }
        finally { active = undefined; }
      }
      return withBudget((...args)=>invoke(args),invoke);
    },
    dispose() {
      programs.clear();
      byId.clear();
      image = undefined;
    }
  };
}
