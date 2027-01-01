import {verify} from '../cil/program.js';
import {lowerInt32} from '../cil/int32.js';

// The compiler sees an entire method or declines it. No speculative execution,
// shared invocation state or replay of partially executed source.
const arithmetic = new Map(Object.entries({
  '+':'Add','-':'Sub','*':'Mul','/':'Div','%':'Rem','&':'And','|':'Or',
  '^':'Xor','<<':'Shl','>>':'Shr','>>>':'Shr_Un'
}));
const jumpFalse = new Map(Object.entries({
  '<':'Bge','<=':'Bgt','>':'Ble','>=':'Blt','==':'Bne_Un','!=':'Beq'
}));
const unsupported = Symbol('unsupported source');
const skip = ()=>{ throw unsupported; };
const integer = n=>typeof n==='number' && n===(n|0);
const warmup = 24;

export function sourceBytecode(charge) {
  const cache = new WeakMap();
  return function lookup(method) {
    const state = cache.get(method);
    if (state === undefined) {
      cache.set(method,method.result==='int' && method.body && !method.refReturn &&
        !method.body.async && !method.body.cooperative && !method.body.iterator &&
        !method.generic?.length && method.parameters.length<=16 &&
        method.parameters.every(p=>p.type==='int' && !p.modifier && !p.readonly)
        ? {calls:1} : null);
      return;
    }
    if (!state) return;
    if (state.run) return state.run;
    if (++state.calls<warmup) return;
    state.run = compileIntMethod(method,charge);
    if (!state.run) cache.set(method,null);
    return state.run;
  };
}

function compileIntMethod(method,charge) {
  const slots = new Map(), locals = [], code = [], costs = [];
  let pending = 0, remaining = 256;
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
    return slots.get(node.name) ?? skip();
  }
  function expression(node) {
    visit();
    switch (node.kind) {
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
  function condition(test) {
    if (test?.kind!=='binary') skip();
    const jump = jumpFalse.get(test.op) ?? skip();
    visit();
    expression(test.left);
    expression(test.right);
    return emit(jump);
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
    slots.set(child.name,{load:'Ldloc',store:'Stloc',index});
    emit('Stloc',index);
  }
  // Returns whether all paths through this statement return a value.
  function statement(node) {
    visit();
    switch (node.kind) {
      case 'block': {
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
        return done;
      }
      case 'return':
        if (!node.expr || node.ref) skip();
        expression(node.expr);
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
        other.arg = code.length;
        const no = node.no && statement(node.no);
        if (pending) emit('Nop');
        if (end) end.arg = code.length;
        return yes && !!no;
      }
      case 'while': case 'for': {
        // The statement is visited once, the condition on every back edge.
        if (node.init) declare(node.init);
        else emit('Nop');
        const head = code.length;
        const exit = condition(node.test);
        if (!statement(node.body)) {
          for (const update of node.update ?? []) assignment(update);
          emit('Br',head);
        }
        exit.arg = code.length;
        if (node.init) slots.delete(node.init.name);
        return false;
      }
      case 'empty': return false;
      default: skip();
    }
  }
  try {
    const parameters = method.parameters.map(({name},index)=>{
      if (slots.has(name)) skip();
      slots.set(name,{load:'Ldarg',store:'Starg',index});
      return 'int';
    });
    if (!statement(method.body)) return;
    // Verification is bounded by the source node cap and the small stack cap.
    // Charge source nodes at their first executed instruction, in evaluation
    // order, so a divide fault or a skipped branch keeps its original budget.
    const program = verify(code,parameters,locals,'int',()=>{},()=>false,64);
    return lowerInt32(program,costs,parameters.length,locals.length,charge);
  } catch (error) {
    if (error!==unsupported && error.value?.Name!=='InvalidProgramException') throw error;
  }
}
