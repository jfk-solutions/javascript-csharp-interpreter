import {arithmeticResult} from '../runtime/integral.js';
import {Thrown,makeException} from '../runtime/errors.js';
import {mathOps,comparisons,jumps} from './instructions.js';

export function invalid(message) {
  throw new Thrown(makeException('InvalidProgramException',message));
}
const checked = {checked:true}, unchecked = {checked:false};
const numeric = type=>type==='int' || type==='double';
const floating = {Add:(a,b)=>a+b,Sub:(a,b)=>a-b,Mul:(a,b)=>a*b,Div:(a,b)=>a/b,Rem:(a,b)=>a%b};
const reference = type=>type===null || typeof type==='object' && !type.IsValueType;

// Verify without executing user code. Each reachable instruction receives
// exactly one stack signature, including at the back edge of a loop.
export function verify(code,parameters,locals,result,tick,assignable) {
  const states = new Map(), pending = [];
  function join(pc,stack) {
    if (!Number.isInteger(pc) || pc<0 || pc>=code.length) invalid('Invalid branch or missing return');
    const before = states.get(pc);
    if (before) {
      if (before.length!==stack.length || before.some((type,i)=>type!==stack[i])) invalid('Incompatible stack at branch');
      return;
    }
    if (stack.length>256) invalid('Stack depth limit');
    states.set(pc,stack.slice());
    pending.push(pc);
  }
  for (const {op,arg} of code) {
    tick();
    if (jumps.has(op) && (!Number.isInteger(arg) || arg<0 || arg>=code.length)) invalid('Invalid label target');
    if (op==='Ldarg' && arg>=parameters.length || (op==='Ldloc'||op==='Stloc') && arg>=locals.length)
      invalid('Invalid variable index');
  }
  join(0,[]);
  while (pending.length) {
    tick();
    const pc = pending.pop(), stack = states.get(pc).slice(), {op,arg} = code[pc];
    function pop(expected) {
      if (!stack.length) invalid('Stack underflow');
      const type = stack.pop();
      if (expected!==undefined && type!==expected &&
          !(reference(expected) && reference(type) && (type===null || assignable(expected,type))))
        invalid('Wrong stack type');
      return type;
    }
    switch (op) {
      case 'Nop': break;
      case 'Ldarg': stack.push(parameters[arg]); break;
      case 'Ldloc': stack.push(locals[arg]); break;
      case 'Stloc': pop(locals[arg]); break;
      case 'Ldc_I4': stack.push('int'); break;
      case 'Ldc_R8': stack.push('double'); break;
      case 'Ldnull': stack.push(null); break;
      case 'Dup': { const type = pop(); stack.push(type,type); break; }
      case 'Pop': pop(); break;
      case 'Neg': case 'Not': {
        const type = pop();
        if (!numeric(type) || op==='Not' && type!=='int') invalid('Invalid unary operand');
        stack.push(type);
        break;
      }
      case 'Br': join(arg,stack); continue;
      case 'Brtrue': case 'Brfalse': {
        const type = pop();
        if (type!=='int' && !reference(type)) invalid('Invalid branch condition');
        join(arg,stack);
        break;
      }
      case 'Call': case 'Callvirt':
        for (let i=arg.inputs.length-1;i>=0;i--) pop(arg.inputs[i]);
        if (arg.result!=='void') stack.push(arg.result);
        break;
      case 'Ret':
        if (result!=='void') pop(result);
        if (stack.length) invalid('Unexpected stack values on return');
        continue;
      default: {
        const right = pop(), left = pop();
        if (left!==right || !numeric(left)) invalid('Expected matching numeric operands');
        if (mathOps.has(op)) {
          if (left==='double' && !['Add','Sub','Mul','Div','Rem'].includes(op)) invalid('Expected int32');
          stack.push(left);
        } else if (comparisons.has(op)) {
          if (jumps.has(op)) join(arg,stack);
          else stack.push('int');
        } else invalid('Unsupported instruction');
      }
    }
    join(pc+1,stack);
  }
  return code.map(({op,arg},pc)=>({op,arg,type:states.get(pc)?.at(-1)}));
}

export function execute(code,args,locals,tick) {
  const stack = [], slots = locals.map(t=>numeric(t) ? 0 : null);
  let pc = 0;
  for (;;) {
    tick();
    const {op,arg,type} = code[pc++];
    switch (op) {
      case 'Nop': break;
      case 'Ldarg': stack.push(args[arg]); break;
      case 'Ldloc': stack.push(slots[arg]); break;
      case 'Stloc': slots[arg] = stack.pop(); break;
      case 'Ldc_I4': case 'Ldc_R8': stack.push(arg); break;
      case 'Ldnull': stack.push(null); break;
      case 'Dup': stack.push(stack.at(-1)); break;
      case 'Pop': stack.pop(); break;
      case 'Neg': stack.push(type==='int' ? -stack.pop()|0 : -stack.pop()); break;
      case 'Not': stack.push(~stack.pop()); break;
      case 'Br': pc = arg; break;
      case 'Brtrue': case 'Brfalse': {
        const value = stack.pop();
        if ((type==='int' ? value!==0 : value!=null)===(op==='Brtrue')) pc = arg;
        break;
      }
      case 'Call': case 'Callvirt': {
        const actual = stack.splice(stack.length-arg.inputs.length);
        const value = arg.invoke(actual);
        if (arg.result!=='void') stack.push(value);
        break;
      }
      case 'Ret': return stack.pop();
      default: {
        const b = stack.pop(), a = stack.pop();
        if (mathOps.has(op)) {
          const value = type==='double' ? floating[op](a,b)
            : arithmeticResult(mathOps.get(op),a,b,undefined,type,op.endsWith('_Ovf') ? checked : unchecked);
          stack.push(type==='int' ? value|0 : value);
        } else {
          const test = arithmeticResult(comparisons.get(op),a,b,undefined,type,unchecked);
          if (!jumps.has(op)) stack.push(+test);
          else if (test) pc = arg;
        }
      }
    }
  }
}
