import {verify} from '../cil/program.js';
import {lowerInt32} from '../cil/int32.js';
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
function eligible(method) {
  return (method.result==='int' || method.result==='bool') && method.body && !method.refReturn &&
    !method.body.async && !method.body.cooperative && !method.body.iterator &&
    !method.generic?.length && method.parameters.length<=16 &&
    method.parameters.every(p=>p.type==='int' && !p.modifier && !p.readonly);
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
    state.run = compileIntMethod(method,charge,{owner,fieldFor,bindHelper});
    if (!state.run) cache.set(method,null);
    return state.run;
  }
  // A deferred query may rebind the same syntax to different input types.
  // Callers check each invocation. Plans retain no delegate or captured cells.
  lookup.lambda = (node,locals)=>{
    let state = cache.get(node);
    if (state === undefined) {
      state = {calls:0};
      cache.set(node,state);
    }
    if (!state || state.run) return state?.run;
    if (++state.calls<warmup) return;
    let expr = node.body.expr;
    // Both arms are checked by the compiler below. Only use the leading
    // arm to choose whether to attempt a predicate or arithmetic plan.
    for (let i=0;i<256 && expr.kind==='conditional';i++) expr = expr.yes;
    const predicate = expr.kind==='binary' && (jumpFalse.has(expr.op) || expr.op==='&&' || expr.op==='||') ||
      expr.kind==='unary' && expr.op==='!' || expr.kind==='literal' && typeof expr.value==='boolean';
    const result = predicate ? 'bool' : 'int';
    const parameters = node.params.map(name=>({name}));
    const run = compileIntMethod({body:node.body,parameters,result},charge,{closure:locals});
    if (run) return state.run = {run,result};
    cache.set(node,null);
  };
  return lookup;
}

function compileIntMethod(method,charge,{owner,fieldFor,bindHelper,closure}={}) {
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
      const field = {name:node.name,depth};
      const slot = {field,load:'Ldarg',index:method.parameters.length+fields.size};
      fields.set(node.name,slot);
      return slot;
    }
    if (!owner || method.static || !fieldFor) skip();
    const field = fieldFor(owner,node.name,false);
    if (!field || field.type!=='int' || field.event || field.refReturn || field.bufferSize ||
        field.readonly || field.initOnly || field.parameters || field.get || field.set ||
        field.property && !field.auto || fields.size>=16 ||
        field.modifiers?.some(m=>m==='virtual' || m==='override' || m==='abstract')) skip();
    const slot = {field,load:'Ldarg',store:'Starg',index:method.parameters.length+fields.size};
    fields.set(node.name,slot);
    return slot;
  }
  function expression(node,argument=false) {
    visit();
    switch (node.kind) {
      case 'conditional':
        // The two arms produce a value in the same stack slot. Preserve
        // any earlier operands, including call arguments, across the join.
        depths ??= [];
        choose(node,expression,argument);
        break;
      case 'call': {
        const callee = node.callee;
        if (!bindHelper || !owner || callee.kind!=='name' || callee.receiver || callee.global ||
            callee.aliasRoot || callee.typeArgs?.length || node.types?.length || slots.has(callee.name) ||
            node.args.length>16 || node.args.some(a=>a.argName || a.modifier)) skip();
        visit(); // callee lookup
        let target = helpers.get(callee.name);
        if (!target) {
          if (helpers.size>=4) skip();
          target = bindHelper(owner,method,callee.name,leaf=>{
            // Leaf plans cannot access a receiver or call other methods.
            if (leaf.result==='int' && eligible(leaf)) return compileIntMethod(leaf,charge);
          });
          if (!target) skip();
          helpers.set(callee.name,target);
        }
        if (target.inputs.length!==node.args.length) skip();
        for (const arg of node.args) expression(arg,true);
        emit('Call',target);
        break;
      }
      case 'name': {
        const slot = resolve(node);
        emit(slot.load,slot.index);
        break;
      }
      case 'literal':
        if (!integer(node.value) || node.decimalText!==undefined ||
            node.numericType && node.numericType!=='int') skip();
        emit('Ldc_I4',node.value);
        break;
      case 'unary':
        if (!['-','+','~'].includes(node.op)) skip();
        expression(node.arg);
        if (node.op!=='+') emit(node.op==='-'?'Neg':'Not');
        break;
      case 'binary': {
        const op = arithmetic.get(node.op) ?? skip();
        expression(node.left);
        expression(node.right);
        emit(op);
        break;
      }
      default: skip();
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
    for (const [name,slot] of slots) frames[slot.level].bindings.set(name,{type:'int'});
    if (closure) for (const [name,{field}] of fields) {
      let frame=frames[0];
      for (let i=0;i<field.depth;i++) frame=frame.parent ??= {bindings:new Map()};
      frame.bindings.set(name,{type:'int'});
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
        expression(test.left);
        expression(test.right);
        branches.push(emit(jump));
      }
    } else skip();
    return branches;
  }
  function assignment(expr) {
    visit();
    if (expr.kind==='unary' && (expr.op==='++' || expr.op==='--')) {
      const slot = resolve(expr.arg);
      emit(slot.load,slot.index);
      emit('Ldc_I4',1);
      emit(expr.op==='++'?'Add':'Sub');
      emit(slot.store,slot.index);
      return;
    }
    if (expr.kind!=='assign') skip();
    const slot = resolve(expr.left);
    if (expr.op!=='=') {
      const op = arithmetic.get(expr.op.slice(0,-1)) ?? skip();
      emit(slot.load,slot.index);
      expression(expr.right);
      emit(op);
    } else expression(expr.right);
    emit(slot.store,slot.index);
  }
  function declare(child) {
    visit();
    if (child.kind!=='var' || child.type!=='int' || !child.init || child.modifier ||
        child.constant || slots.has(child.name) || locals.length>=32) skip();
    expression(child.init);
    const index = locals.push('int')-1;
    slots.set(child.name,{load:'Ldloc',store:'Stloc',index,level});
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
        } else expression(node.expr);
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
  try {
    const parameters = method.parameters.map(({name},index)=>{
      if (slots.has(name)) skip();
      slots.set(name,{load:'Ldarg',store:'Starg',index,level});
      return 'int';
    });
    if (!statement(method.body)) return;
    // Hidden slots are direct receiver fields or lexical captures.
    for (const _ of fields) parameters.push('int');
    // Verification is bounded by the source node cap and the small stack cap.
    // Charge source nodes at their first executed instruction, in evaluation
    // order, so a divide fault or a skipped branch keeps its original budget.
    const program = verify(code,parameters,locals,'int',()=>{},()=>false,64,depths);
    const execute = lowerInt32(program,costs,parameters.length,locals.length,charge,fields.size,depths);
    if (!execute) return;
    const run = method.result==='bool' ? (args,cells)=>!!execute(args,cells) : execute;
    if (run && fields.size) run.fields = Array.from(fields.values(),s=>s.field);
    return run;
  } catch (error) {
    if (error!==unsupported && error.value?.Name!=='InvalidProgramException') throw error;
  }
}
