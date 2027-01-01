import {calculate} from './numbers.js';

// Lower the compiler's verified, all-Int32 CIL subset. Literals occupy
// immutable slots after arguments and locals. The remaining registers hold
// temporaries indexed by position on the evaluation stack.
const ids = Object.freeze({
  Nop:0, Stloc:1, Starg:1, Ret:2, Br:3,
  Beq:4, Bne_Un:5, Blt:6, Ble:7, Bgt:8, Bge:9,
  Neg:10, Not:11, Add:12, Sub:13, Mul:14, Div:15, Rem:16,
  And:17, Or:18, Xor:19, Shl:20, Shr:21, Shr_Un:22
});

export function lowerInt32(program,costs,arity,locals,charge,fieldCount=0,depths) {
  const firstField = arity-fieldCount;
  const initial = Array(arity+locals).fill(0);
  const literals = new Map(), offsets = [], code = [], stack = [];
  const calls = [];
  for (const {op,arg} of program) {
    if (op==='Ldc_I4' && !literals.has(arg)) literals.set(arg,initial.push(arg)-1);
  }
  let pending = 0;
  for (let pc=0;pc<program.length;pc++) {
    const {op,arg} = program[pc];
    offsets.push(code.length);
    if (depths) {
      // Different predecessors may leave different values at the same stack
      // position. Give each position a fixed register on every incoming edge.
      const depth = depths[pc];
      if (depth===undefined) continue;
      if (stack.length>depth) stack.length = depth;
      while (stack.length<depth) stack.push(initial.length+stack.length);
    }
    pending += costs[pc];
    if (op==='Ldarg' || op==='Ldloc' || op==='Ldc_I4') {
      const left = op==='Ldarg' ? arg : op==='Ldloc' ? arity+arg : literals.get(arg);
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
    const id = ids[op];
    if (id===undefined) return;
    const jump = id>=3 && id<=9;
    const binary = id>=12 || jump && id!==3;
    const right = binary ? stack.pop() : 0;
    const left = id===0 || id===3 ? 0 : stack.pop();
    let dest = 0;
    if (id>=10) {
      dest = initial.length+stack.length;
      stack.push(dest);
    } else {
      if (!depths && stack.length) return;
      if (jump) dest = arg;
      if (id===1) dest = op==='Stloc' ? arity+arg : arg;
    }
    const storeField = op==='Starg' && arg>=firstField;
    code.push({id:storeField ? 23 : id,left,right,dest,cost:pending});
    pending = 0;
  }
  for (const ins of code) {
    if (ins.id>=3 && ins.id<=9) ins.dest = offsets[ins.dest];
    // Include temporary registers in the frame template. Growing a sliced
    // array on its first store would allocate again on each invocation.
    else while (initial.length<=ins.dest) initial.push(0);
  }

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
      }
    }
  };
}
