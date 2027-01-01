import {arithmetic,arithmeticResult} from './integral.js';

// Bind an isolated integer loop to its current lexical cells. No generated
// JavaScript and no cache of frames across recursive calls or script instances.
// The fallback handles references, callbacks, declarations and control flow.
const comparisons = new Map(Object.entries({
  '<':(a,b)=>a<b, '>':(a,b)=>a>b, '<=':(a,b)=>a<=b,
  '>=':(a,b)=>a>=b, '==':(a,b)=>a===b, '!=':(a,b)=>a!==b
}));
// The bound operands and results stay Int32. Resolve each operation once,
// keeping exception-producing operations on the normal arithmetic path.
const unchecked = new Map(Object.entries({
  '+':(a,b)=>(a+b)|0, '-':(a,b)=>(a-b)|0, '*':Math.imul,
  '&':(a,b)=>a&b, '|':(a,b)=>a|b, '^':(a,b)=>a^b,
  '<<':(a,b)=>a<<b, '>>':(a,b)=>a>>b, '>>>':(a,b)=>(a>>>b)|0
}));
export function runIntLoop(node,frame,tick) {
  const update = node.update?.[0];
  if (node.kind!=='for' || node.update?.length!==1 || update.kind!=='unary' ||
      (update.op!=='++' && update.op!=='--') || node.test?.kind!=='binary' ||
      !comparisons.has(node.test.op)) return false;
  const block = node.body.kind==='block';
  const items = block ? node.body.items : [node.body];
  if (!items.length || items.length>8) return false;

  function local(expr) {
    if (expr.kind!=='name' || expr.receiver || expr.global || expr.aliasRoot) return;
    for (let cursor=frame;cursor;cursor=cursor.parent) {
      const cell=cursor.bindings.get(expr.name);
      if (!cell) continue;
      if (!cell.direct || cell.type!=='int') return;
      const value=cell.get();
      return typeof value==='number' && value===(value|0) ? cell : undefined;
    }
  }

  function operation(op) {
    return (!frame.checked && unchecked.get(op)) ||
      ((a,b)=>arithmeticResult(op,a,b,undefined,'int',frame));
  }
  let remaining=48;
  function operand(expr) {
    if (--remaining<0) return;
    if (expr.kind==='literal') {
      const value=expr.value;
      if (typeof value!=='number' || value!==(value|0) || expr.decimalText!==undefined ||
          expr.numericType && expr.numericType!=='int') return;
      return ()=>{ tick(); return value; };
    }
    if (expr.kind==='binary' && arithmetic.has(expr.op)) {
      const left=operand(expr.left), right=operand(expr.right), apply=operation(expr.op);
      if (left && right) return ()=>{
        tick();
        return apply(left(),right());
      };
      return;
    }
    const source=local(expr);
    if (source) return ()=>{ tick(); return source.get(); };
  }

  const cursor=local(update.arg);
  if (!cursor?.set) return false;
  const left=operand(node.test.left), right=operand(node.test.right);
  if (!left || !right) return false;
  const actions=[];
  for (const {kind,expr} of items) {
    if (kind!=='expr' || expr.kind!=='assign') return false;
    const target=local(expr.left), op=expr.op.slice(0,-1);
    if (!target?.set || !arithmetic.has(op)) return false;
    const rhs=operand(expr.right);
    if (!rhs) return false;
    actions.push({target,apply:operation(op),rhs});
  }

  // Match the normal evaluator's step boundaries, including the final test.
  const compare=comparisons.get(node.test.op), advance=operation(update.op[0]);
  for (;;) {
    tick();
    if (!compare(left(),right())) break;
    if (block) tick();
    for (let i=0;i<actions.length;i++) {
      const {target,apply,rhs}=actions[i];
      tick(); // expression statement
      tick(); // compound assignment
      target.set(apply(target.get(),rhs()));
    }
    tick();
    cursor.set(advance(cursor.get(),1));
  }
  return true;
}
