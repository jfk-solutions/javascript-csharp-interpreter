import {verify} from '../cil/program.js';
import {lowerNumeric} from '../cil/numeric-registers.js';
import {inferExpressionType} from './generics.js';

// The compiler sees an entire method or declines it. No speculative execution,
// shared invocation state or replay of partially executed source.
const arithmetic = new Map(Object.entries({
  '+':'Add','-':'Sub','*':'Mul','/':'Div','%':'Rem','&':'And','|':'Or',
  '^':'Xor','<<':'Shl','>>':'Shr','>>>':'Shr_Un'
}));
const jumpFalse = new Map(Object.entries({
  '<':'Bge','<=':'Bgt','>':'Ble','>=':'Blt','==':'Bne_Un','!=':'Beq'
}));
const jumpTrue = new Map(Object.entries({
  '<':'Blt','<=':'Ble','>':'Bgt','>=':'Bge','==':'Beq','!=':'Bne_Un'
}));
const unsupported = Symbol('unsupported source');
const skip = ()=>{ throw unsupported; };
const integer = n=>typeof n==='number' && n===(n|0);
const warmup = 24;
const numeric = type=>type==='int' || type==='double';
function eligible(method) {
  return (numeric(method.result) || method.result==='bool') && method.body && !method.refReturn &&
    !method.body.async && !method.body.cooperative && !method.body.iterator &&
    !method.generic?.length && method.parameters.length<=16 &&
    method.parameters.every(p=>numeric(p.type) && !p.modifier && !p.readonly);
}

export function sourceBytecode(charge,fieldFor,bindHelper) {
  const cache = new WeakMap();
  function lookup(method,owner) {
    const state = cache.get(method);
    if (state === undefined) {
      cache.set(method,eligible(method) ? {calls:1} : null);
      return;
    }
    if (!state) return;
    if (state.run) return state.run;
    if (++state.calls<warmup) return;
    state.run = compileNumeric(method,charge,{owner,fieldFor,bindHelper});
    if (!state.run) cache.set(method,null);
    return state.run;
  }
  // A deferred query may rebind the same syntax to different input types.
  // Callers check each invocation. Plans retain no delegate or captured cells.
  const variants = [cache];
  lookup.lambda = (node,locals,first='int',second='int')=>{
    if (!numeric(first) || !numeric(second)) return;
    const key = (first==='double'?1:0) + (second==='double'?2:0);
    const plans = variants[key] ??= new WeakMap();
    let state = plans.get(node);
    if (state === undefined) {
      state = {calls:0};
      plans.set(node,state);
    }
    if (!state || state.run) return state?.run;
    if (++state.calls<warmup) return;
    let expr = node.body.expr;
    // Both arms are checked by the compiler below. Only use the leading
    // arm to choose whether to attempt a predicate or arithmetic plan.
    for (let i=0;i<256 && expr.kind==='conditional';i++) expr = expr.yes;
    const predicate = expr.kind==='binary' && (jumpFalse.has(expr.op) || expr.op==='&&' || expr.op==='||') ||
      expr.kind==='unary' && expr.op==='!' || expr.kind==='literal' && typeof expr.value==='boolean';
    const result = predicate ? 'bool' : undefined;
    const parameters = node.params.map((name,i)=>({name,type:i===0?first:second}));
    const run = compileNumeric({body:node.body,parameters,result},charge,{closure:locals});
    if (run) return state.run = {run,result:run.result};
    plans.set(node,null);
  };
  return lookup;
}

function compileNumeric(method,charge,{owner,fieldFor,bindHelper,closure}={}) {
  const slots = new Map(), locals = [], code = [], costs = [];
  const fields = new Map();
  const helpers = new Map();
  // Only ternaries need the lexical frame chain. Reconstruct the type-only
  // bindings lazily from the slots so cold methods retain no extra frames.
  let level = 0;
  let pending = 0, remaining = 256, depths;
  function visit() {
    if (--remaining<0) skip();
    pending++;
  }
  function emit(op,arg) {
    costs.push(pending);
    pending = 0;
    const instruction = {op,arg};
    code.push(instruction);
    return instruction;
  }
  function resolve(node) {
    if (node.kind!=='name' || node.global || node.receiver || node.aliasRoot || node.typeArgs?.length) skip();
    const local = slots.get(node.name);
    if (local) return local;
    const existing = fields.get(node.name);
    if (existing) return existing;
    // Expression lambdas can only read these hidden arguments. Record the
    // name and lexical distance for type probes, never a particular frame.
    if (closure) {
      if (fields.size>=16) skip();
      let frame=closure, depth=1;
      while (frame && !frame.bindings.has(node.name)) {
        if (++depth>64) skip();
        frame=frame.parent;
      }
      if (!frame) skip();
      const type = frame.bindings.get(node.name)?.type;
      if (!numeric(type)) skip();
      const field = {name:node.name,depth,type};
      const slot = {field,type,load:'Ldarg',index:method.parameters.length+fields.size};
      fields.set(node.name,slot);
      return slot;
    }
    if (!owner || method.static || !fieldFor) skip();
    const field = fieldFor(owner,node.name,false);
    if (!field || !numeric(field.type) || field.event || field.refReturn || field.bufferSize ||
        field.readonly || field.initOnly || field.parameters || field.get || field.set ||
        field.property && !field.auto || fields.size>=16 ||
        field.modifiers?.some(m=>m==='virtual' || m==='override' || m==='abstract')) skip();
    const slot = {field,type:field.type,load:'Ldarg',store:'Starg',index:method.parameters.length+fields.size};
    fields.set(node.name,slot);
    return slot;
  }
  // Decide the common operand type before emitting either side. Widen only
  // the completed operand: (3 / 2) * 1.0 must still perform integer division.
  const inferred = new Map();
  function common(a,b) {
    return numberType(a)==='double' || numberType(b)==='double' ? 'double' : 'int';
  }
  function numberType(node) {
    if (inferred.has(node)) return inferred.get(node);
    if (inferred.size>=256) skip();
    inferred.set(node,undefined);
    let type;
    switch (node.kind) {
      case 'name': type=resolve(node).type; break;
      case 'literal': type=node.numericType ?? 'int'; break;
      case 'unary': type=numberType(node.arg); break;
      case 'binary': type=common(node.left,node.right); break;
      case 'conditional': type=common(node.yes,node.no); break;
      case 'call': type=helper(node).result; break;
      default: skip();
    }
    if (!numeric(type)) skip();
    inferred.set(node,type);
    return type;
  }
  function helper(node) {
    const callee = node.callee;
    if (!bindHelper || !owner || callee.kind!=='name' || callee.receiver || callee.global ||
        callee.aliasRoot || callee.typeArgs?.length || node.types?.length || slots.has(callee.name) ||
        node.args.length>16 || node.args.some(a=>a.argName || a.modifier)) skip();
    let target = helpers.get(callee.name);
    if (!target) {
      if (helpers.size>=4) skip();
      target = bindHelper(owner,method,callee.name,leaf=>{
        if (numeric(leaf.result) && eligible(leaf)) return compileNumeric(leaf,charge);
      });
      if (!target) skip();
      helpers.set(callee.name,target);
    }
    if (target.inputs.length!==node.args.length) skip();
    return target;
  }
  function expression(node,expected,argument=false) {
    visit();
    const type = numberType(node);
    switch (node.kind) {
      case 'conditional':
        // The two arms produce a value in the same stack slot. Preserve
        // any earlier operands, including call arguments, across the join.
        depths ??= [];
        choose(node,arm=>expression(arm,type),argument);
        break;
      case 'call': {
        visit(); // callee lookup
        const target = helper(node);
        node.args.forEach((arg,i)=>expression(arg,target.inputs[i],true));
        emit('Call',target);
        break;
      }
      case 'name': {
        const slot = resolve(node);
        emit(slot.load,slot.index);
        break;
      }
      case 'literal':
        if (node.decimalText!==undefined || typeof node.value!=='number' ||
            type==='int' && !integer(node.value)) skip();
        emit(type==='double'?'Ldc_R8':'Ldc_I4',node.value);
        break;
      case 'unary':
        if (!['-','+','~'].includes(node.op)) skip();
        expression(node.arg);
        if (node.op!=='+') emit(node.op==='-'?'Neg':'Not');
        break;
      case 'binary': {
        const op = arithmetic.get(node.op) ?? skip();
        expression(node.left,type);
        expression(node.right,type);
        emit(op);
        break;
      }
      default: skip();
    }
    if (expected && type!==expected) {
      if (expected!=='double' || type!=='int') skip();
      emit('Conv_R8');
    }
  }
  function patch(branches) {
    for (const branch of branches) branch.arg = code.length;
  }
  function choose(node,arm,argument=false) {
    const start = code.length;
    const other = condition(node.test);
    const yes = code.length;
    arm(node.yes);
    const end = emit('Br');
    patch(other);
    const no = code.length;
    arm(node.no);
    end.arg = code.length;
    // The evaluator probes the other arm's static type before evaluating
    // the chosen value. Charge those same lookups without reading any value.
    // Both arms have already passed the compiler's size and syntax checks.
    const frames = [];
    for (let i=0;i<=level;i++) frames.push({parent:frames[i-1],bindings:new Map()});
    for (const [name,slot] of slots) frames[slot.level].bindings.set(name,{type:slot.type});
    if (closure) for (const [name,{field}] of fields) {
      let frame=frames[0];
      for (let i=0;i<field.depth;i++) frame=frame.parent ??= {bindings:new Map()};
      frame.bindings.set(name,{type:field.type});
    }
    function probe(expr,entry) {
      let ticks = 0;
      if (!inferExpressionType(expr,frames[level],()=>ticks++)) skip();
      costs[entry]+=ticks;
      // Argument targeting inspects both arm types before the test runs.
      if (argument) costs[start]+=ticks;
    }
    probe(node.no,yes);
    probe(node.yes,no);
  }
  // Branch on the requested truth value and fall through on its opposite.
  // Every exit restores the stack to its height before the condition.
  function condition(test,when=false,branches=[]) {
    if (!test) skip();
    visit();
    if (test.kind==='literal' && typeof test.value==='boolean') {
      // Even a fall-through literal consumes a source tick, which must not
      // be charged on a path that skips this operand.
      if (test.value===when) branches.push(emit('Br'));
      else emit('Nop');
    } else if (test.kind==='unary' && test.op==='!' && !test.postfix) {
      condition(test.arg,!when,branches);
    } else if (test.kind==='conditional') {
      choose(test,arm=>condition(arm,when,branches));
    } else if (test.kind==='binary') {
      if (test.op==='&&' || test.op==='||') {
        const stop = test.op==='||';
        const short = stop===when ? branches : [];
        condition(test.left,stop,short);
        condition(test.right,when,branches);
        if (short!==branches) patch(short);
      } else {
        const jump = (when ? jumpTrue : jumpFalse).get(test.op) ?? skip();
        const type = common(test.left,test.right);
        expression(test.left,type);
        expression(test.right,type);
        // A false relational branch must also fire for unordered NaN inputs.
        const unordered = type==='double' && !when && jump!=='Beq' && jump!=='Bne_Un';
        branches.push(emit(unordered ? jump+'_Un' : jump));
      }
    } else skip();
    return branches;
  }
  function assignment(expr) {
    visit();
    if (expr.kind==='unary' && (expr.op==='++' || expr.op==='--')) {
      const slot = resolve(expr.arg);
      emit(slot.load,slot.index);
      emit(slot.type==='double'?'Ldc_R8':'Ldc_I4',1);
      emit(expr.op==='++'?'Add':'Sub');
      emit(slot.store,slot.index);
      return;
    }
    if (expr.kind!=='assign') skip();
    const slot = resolve(expr.left);
    if (expr.op!=='=') {
      const op = arithmetic.get(expr.op.slice(0,-1)) ?? skip();
      emit(slot.load,slot.index);
      expression(expr.right,slot.type);
      emit(op);
    } else expression(expr.right,slot.type);
    emit(slot.store,slot.index);
  }
  function declare(child) {
    visit();
    if (child.kind!=='var' || !numeric(child.type) || !child.init || child.modifier ||
        child.constant || slots.has(child.name) || locals.length>=32) skip();
    expression(child.init,child.type);
    const index = locals.push(child.type)-1;
    slots.set(child.name,{type:child.type,load:'Ldloc',store:'Stloc',index,level});
    emit('Stloc',index);
  }
  // Returns whether all paths through this statement return a value.
  function statement(node) {
    visit();
    switch (node.kind) {
      case 'block': {
        level++;
        const declared = [];
        let done = false;
        for (const child of node.items) {
          if (done) skip();
          if (child.kind==='var') {
            declare(child);
            declared.push(child.name);
          } else done = statement(child);
        }
        for (const name of declared) slots.delete(name);
        level--;
        return done;
      }
      case 'return':
        if (!node.expr || node.ref) skip();
        if (method.result==='bool') {
          const other = condition(node.expr);
          emit('Ldc_I4',1);
          emit('Ret');
          patch(other);
          emit('Ldc_I4',0);
        } else expression(node.expr,resultType);
        emit('Ret');
        return true;
      case 'expr':
        assignment(node.expr);
        return false;
      case 'if': {
        const other = condition(node.test);
        const yes = statement(node.yes);
        const end = node.no && !yes ? emit('Br') : null;
        if (pending) emit('Nop');
        patch(other);
        const no = node.no && statement(node.no);
        if (pending) emit('Nop');
        if (end) end.arg = code.length;
        return yes && !!no;
      }
      case 'while': case 'for': {
        // The statement is visited once, the condition on every back edge.
        level++;
        if (node.init) declare(node.init);
        else emit('Nop');
        level++;
        const head = code.length;
        const exit = condition(node.test);
        if (!statement(node.body)) {
          for (const update of node.update ?? []) assignment(update);
          emit('Br',head);
        }
        patch(exit);
        if (node.init) slots.delete(node.init.name);
        level-=2;
        return false;
      }
      case 'empty': return false;
      default: skip();
    }
  }
  let resultType=method.result;
  try {
    const parameters = method.parameters.map(({name,type},index)=>{
      if (slots.has(name)) skip();
      slots.set(name,{type,load:'Ldarg',store:'Starg',index,level});
      return type;
    });
    resultType ??= numberType(method.body.expr);
    if (!statement(method.body)) return;
    // Hidden slots are direct receiver fields or lexical captures.
    for (const slot of fields.values()) parameters.push(slot.type);
    // Verification is bounded by the source node cap and the small stack cap.
    // Charge source nodes at their first executed instruction, in evaluation
    // order, so a divide fault or a skipped branch keeps its original budget.
    const program = verify(code,parameters,locals,resultType==='bool'?'int':resultType,()=>{},()=>false,64,depths);
    const execute = lowerNumeric(program,costs,parameters.length,locals.length,charge,fields.size,depths);
    if (!execute) return;
    const run = method.result==='bool' ? (args,cells)=>!!execute(args,cells) : execute;
    run.result = resultType;
    if (run && fields.size) run.fields = Array.from(fields.values(),s=>s.field);
    return run;
  } catch (error) {
    if (error!==unsupported && error.value?.Name!=='InvalidProgramException') throw error;
  }
}
