import {calculate} from './numbers.js';

// Lower the compiler's verified Int32/Double CIL subset. Literals occupy
// immutable slots after arguments and locals. The remaining registers hold
// temporaries indexed by position on the evaluation stack.
const ids = Object.freeze({
  Nop:0, Stloc:1, Starg:1, Ret:2, Br:3,
  Beq:4, Bne_Un:5, Blt:6, Ble:7, Bgt:8, Bge:9,
  Neg:10, Not:11, Add:12, Sub:13, Mul:14, Div:15, Rem:16,
  And:17, Or:18, Xor:19, Shl:20, Shr:21, Shr_Un:22,
  Conv_R8:25
});
// Specialize once from the verified operand type, never from JS values.
const doubles = Object.freeze({
  Neg:26, Add:27, Sub:28, Mul:29, Div:30, Rem:31,
  Blt_Un:32, Ble_Un:33, Bgt_Un:34, Bge_Un:35
});
const jump = id => id>=3 && id<=9 || id>=32 && id<=35;
// Map keys use SameValueZero, but 1.0 / -0.0 must stay negative.
const negativeZero = Symbol('-0');
const literalKey = n => Object.is(n,-0) ? negativeZero : n;

export function lowerNumeric(program,costs,arity,locals,charge,fieldCount=0,depths) {
  const firstField = arity-fieldCount;
  const initial = Array(arity+locals).fill(0);
  const literals = new Map(), offsets = [], code = [], stack = [];
  const calls = [];
  for (const {op,arg} of program) {
    if (op==='Ldc_I4' || op==='Ldc_R8') {
      const key = literalKey(arg);
      if (!literals.has(key)) literals.set(key,initial.push(arg)-1);
    }
  }
  let pending = 0;
  for (let pc=0;pc<program.length;pc++) {
    const {op,arg,type} = program[pc];
    offsets.push(code.length);
    if (depths) {
      // Different predecessors may leave different values at the same stack
      // position. Give each position a fixed register on every incoming edge.
      const depth = depths[pc];
      if (depth===undefined) continue;
      if (stack.length>depth) stack.length = depth;
      while (stack.length<depth) stack.push(initial.length+stack.length);
    }
    if (type!==undefined && type!=='int' && type!=='double') return;
    pending += costs[pc];
    if (op==='Ldarg' || op==='Ldloc' || op==='Ldc_I4' || op==='Ldc_R8') {
      const left = op==='Ldarg' ? arg : op==='Ldloc' ? arity+arg : literals.get(literalKey(arg));
      if (!depths) {
        // With only empty-stack joins, fold loads into the next instruction.
        stack.push(left);
      } else {
        // The load and its cost belong to this path, even if the next PC
        // also receives branches from another arm of a conditional.
        const dest = initial.length+stack.length;
        code.push({id:1,left,right:0,dest,cost:pending});
        stack.push(dest);
        pending = 0;
      }
      continue;
    }
    if (op==='Call') {
      const inputs = stack.splice(stack.length-arg.inputs.length);
      const dest = initial.length+stack.length;
      const left = calls.push({inputs,invoke:arg.invoke})-1;
      code.push({id:24,left,right:0,dest,cost:pending});
      stack.push(dest);
      pending = 0;
      continue;
    }
    const id = type==='double' ? doubles[op] ?? ids[op] : ids[op];
    if (id===undefined || op==='Conv_R8' && type!=='int') return;
    const branch = jump(id);
    const binary = id>=12 && id<=22 || id>=27 || branch && id!==3;
    const right = binary ? stack.pop() : 0;
    const left = id===0 || id===3 ? 0 : stack.pop();
    let dest = 0;
    if (id>=10 && !branch) {
      dest = initial.length+stack.length;
      stack.push(dest);
    } else {
      if (!depths && stack.length) return;
      if (branch) dest = arg;
      if (id===1) dest = op==='Stloc' ? arity+arg : arg;
    }
    const storeField = op==='Starg' && arg>=firstField;
    const lowered = storeField ? (type==='double' ? 36 : 23) : id;
    code.push({id:lowered,left,right,dest,cost:pending});
    pending = 0;
  }
  for (const ins of code) {
    if (jump(ins.id)) ins.dest = offsets[ins.dest];
    // Include temporary registers in the frame template. Growing a sliced
    // array on its first store would allocate again on each invocation.
    else while (initial.length<=ins.dest) initial.push(0);
  }

  // Keep the common integer loop independent of floating-point register
  // feedback. This path contains no helper calls or externally visible writes.
  if (!fieldCount && code.every(ins=>ins.id<=14) &&
      !program.some(ins=>ins.type==='double' || ins.op==='Ldc_R8'))
    return integerLoop(initial,code,arity,charge);

  return function run(args,cells) {
    const r = initial.slice();
    for (let i=0;i<firstField;i++) r[i] = args[i];
    for (let i=0;i<fieldCount;i++) r[firstField+i] = cells[i].get();
    let pc = 0;
    for (;;) {
      const {id,left,right,dest,cost} = code[pc++];
      if (cost) charge(cost);
      const a = r[left], b = r[right];
      switch (id) {
        case 0: break;
        // All Int32 values are already exactly representable as JS doubles.
        case 1: case 25: r[dest]=a; break;
        case 2: return a;
        case 3: pc=dest; break;
        case 4: if (a===b) pc=dest; break;
        case 5: if (a!==b) pc=dest; break;
        case 6: if (a<b) pc=dest; break;
        case 7: if (a<=b) pc=dest; break;
        case 8: if (a>b) pc=dest; break;
        case 9: if (a>=b) pc=dest; break;
        case 10: r[dest]=-a|0; break;
        case 11: r[dest]=~a; break;
        case 12: r[dest]=(a+b)|0; break;
        case 13: r[dest]=(a-b)|0; break;
        case 14: r[dest]=Math.imul(a,b); break;
        case 15: case 16:
          // Both signed operations fault on MinValue / -1 and zero divisors.
          // The Int32 conversion truncates toward zero and clears JS -0.
          if (b===0 || a===-2147483648 && b===-1)
            r[dest]=calculate(id===15 ? 'Div' : 'Rem',a,b,'int');
          else r[dest]=(id===15 ? a/b : a%b)|0;
          break;
        case 17: r[dest]=a&b; break;
        case 18: r[dest]=a|b; break;
        case 19: r[dest]=a^b; break;
        case 20: r[dest]=a<<b; break;
        case 21: r[dest]=a>>b; break;
        case 22: r[dest]=(a>>>b)|0; break;
        // Publish immediately. A later fault must not roll back earlier writes.
        case 23: cells[dest-firstField].set(a,'int'); r[dest]=a; break;
        case 24: {
          const call = calls[left];
          const values = [];
          for (const slot of call.inputs) values.push(r[slot]);
          r[dest] = call.invoke(values);
          break;
        }
        case 26: r[dest]=-a; break;
        case 27: r[dest]=a+b; break;
        case 28: r[dest]=a-b; break;
        case 29: r[dest]=a*b; break;
        case 30: r[dest]=a/b; break;
        case 31: r[dest]=a%b; break;
        // Unordered branches also fire if either operand is NaN.
        case 32: if (!(a>=b)) pc=dest; break;
        case 33: if (!(a>b)) pc=dest; break;
        case 34: if (!(a<=b)) pc=dest; break;
        case 35: if (!(a<b)) pc=dest; break;
        case 36: cells[dest-firstField].set(a,'double'); r[dest]=a; break;
      }
    }
  };
}

function integerLoop(initial,code,arity,charge) {
  return args=>{
    const r=initial.slice();
    for (let i=0;i<arity;i++) r[i]=args[i];
    let pc=0;
    for (;;) {
      const {id,left,right,dest,cost}=code[pc++];
      if (cost) charge(cost);
      const a=r[left], b=r[right];
      switch (id) {
        case 0: break;
        case 1: r[dest]=a; break;
        case 2: return a;
        case 3: pc=dest; break;
        case 4: if (a===b) pc=dest; break;
        case 5: if (a!==b) pc=dest; break;
        case 6: if (a<b) pc=dest; break;
        case 7: if (a<=b) pc=dest; break;
        case 8: if (a>b) pc=dest; break;
        case 9: if (a>=b) pc=dest; break;
        case 10: r[dest]=-a|0; break;
        case 11: r[dest]=~a; break;
        case 12: r[dest]=(a+b)|0; break;
        case 13: r[dest]=(a-b)|0; break;
        case 14: r[dest]=Math.imul(a,b); break;
      }
    }
  };
}
