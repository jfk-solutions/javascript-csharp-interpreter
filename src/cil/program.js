import {fit64} from '../integer.js';
import {integer,numeric,calculate,compare,convert} from './numbers.js';
import {Thrown,makeException} from '../runtime/errors.js';
import {mathOps,comparisons,jumps,shifts,conversions} from './instructions.js';

export function invalid(message) {
  throw new Thrown(makeException('InvalidProgramException',message));
}
const reference = type=>type===null || typeof type==='object' && !type.IsValueType;
const stackType = type=>numeric(type) || type!==null && reference(type);
const noOperand = new Set(['Nop','Ret','Dup','Pop','Neg','Not','Ldnull',
  ...mathOps.keys(),...conversions.keys(),...[...comparisons.keys()].filter(op=>!jumps.has(op))]);

// Verify without executing user code. Each reachable instruction receives
// exactly one stack signature, including at the back edge of a loop.
export function verify(code,parameters,locals,result,tick,assignable,maxStack=256) {
  if (!Number.isInteger(maxStack) || maxStack<0 || maxStack>65535) invalid('Invalid maxStack');
  if (result!=='void' && !stackType(result)) invalid('Invalid return type');
  for (const types of [parameters,locals])
    for (const type of types) if (!stackType(type)) invalid('Invalid variable type');
  const states = new Map(), pending = [];
  function join(pc,stack) {
    if (!Number.isInteger(pc) || pc<0 || pc>=code.length) invalid('Invalid branch or missing return');
    const before = states.get(pc);
    if (before) {
      if (before.length!==stack.length) invalid('Incompatible stack at branch');
      let changed = false;
      for (let i=0;i<stack.length;i++) {
        const a = before[i], b = stack[i];
        if (a===b) continue;
        if (!reference(a) || !reference(b)) invalid('Incompatible stack at branch');
        if (b===null || a!==null && assignable(a,b)) continue;
        if (a!==null && !assignable(b,a)) invalid('Incompatible stack at branch');
        before[i] = b;
        changed = true;
      }
      if (changed) pending.push(pc);
      return;
    }
    if (stack.length>maxStack || stack.length>256) invalid('Stack depth limit');
    states.set(pc,stack.slice());
    pending.push(pc);
  }
  const validTarget = pc=>Number.isInteger(pc) && pc>=0 && pc<code.length;
  // Keep the decoded body reusable. In particular a later label or token
  // fixup must not change a branch or call that has already been checked.
  const program = [];
  for (const instruction of code) {
    tick();
    if (!instruction) invalid('Missing instruction');
    let {op,arg} = instruction;
    const slots = op==='Ldarg' || op==='Starg' ? parameters : op==='Ldloc'||op==='Stloc' ? locals : null;
    if (slots) {
      if (!Number.isInteger(arg) || arg<0 || arg>=slots.length) invalid('Invalid variable index');
    } else if (jumps.has(op)) {
      if (!validTarget(arg)) invalid('Invalid label target');
    } else if (op==='Switch') {
      if (!Array.isArray(arg)) invalid('Invalid switch table');
      const targets = [];
      for (const target of arg) {
        tick();
        if (!validTarget(target)) invalid('Invalid label target');
        targets.push(target);
      }
      arg = targets;
    } else if (op==='Call' || op==='Callvirt') {
      if (!Array.isArray(arg?.inputs) || typeof arg.invoke!=='function' ||
          arg.result!=='void' && !stackType(arg.result)) invalid('Invalid call signature');
      for (const input of arg.inputs) if (!stackType(input)) invalid('Invalid call parameter');
      if (op==='Callvirt' && !reference(arg.inputs[0])) invalid('Invalid virtual receiver');
      arg = {...arg,inputs:arg.inputs.slice()};
    } else if (op==='Ldstr') {
      if (typeof arg?.value!=='string' || !arg.type || !reference(arg.type)) invalid('Invalid string constant');
      arg = {...arg};
    } else if (op==='Ldc_I4') {
      if (!Number.isInteger(arg) || (arg|0)!==arg) invalid('Invalid int32 constant');
    } else if (op==='Ldc_I8') {
      if (typeof arg==='bigint' ? BigInt.asIntN(64,arg)!==arg : !Number.isSafeInteger(arg))
        invalid('Invalid int64 constant');
      arg = fit64(arg,'long');
    } else if (op==='Ldc_R8') {
      if (typeof arg!=='number') invalid('Invalid double constant');
    } else if (!noOperand.has(op)) invalid('Unsupported instruction');
    else if (arg!==undefined) invalid('Unexpected operand');
    program.push({op,arg});
  }
  join(0,[]);
  while (pending.length) {
    tick();
    const pc = pending.pop(), stack = states.get(pc).slice(), {op,arg} = program[pc];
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
      case 'Starg': pop(parameters[arg]); break;
      case 'Ldstr': stack.push(arg.type); break;
      case 'Switch':
        pop('int');
        for (const pc of arg) { tick(); join(pc,stack); }
        break;
      case 'Ldloc': stack.push(locals[arg]); break;
      case 'Stloc': pop(locals[arg]); break;
      case 'Ldc_I4': stack.push('int'); break;
      case 'Ldc_I8': stack.push('long'); break;
      case 'Ldc_R8': stack.push('double'); break;
      case 'Ldnull': stack.push(null); break;
      case 'Dup': { const type = pop(); stack.push(type,type); break; }
      case 'Pop': pop(); break;
      case 'Neg': case 'Not': {
        const type = pop();
        if (!numeric(type) || op==='Not' && !integer(type)) invalid('Invalid unary operand');
        stack.push(type);
        break;
      }
      case 'Br': join(arg,stack); continue;
      case 'Brtrue': case 'Brfalse': {
        const type = pop();
        if (!integer(type) && !reference(type)) invalid('Invalid branch condition');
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
        if (conversions.has(op)) {
          if (!integer(pop())) invalid('Expected an integer conversion operand');
          stack.push(conversions.get(op));
          break;
        }
        const right = pop(), left = pop();
        if (shifts.has(op)) {
          if (right!=='int' || !integer(left)) invalid('Expected integer and int32 shift count');
          stack.push(left);
          break;
        }
        const identity = reference(left) && reference(right) &&
          (['Ceq','Beq','Bne_Un'].includes(op) || op==='Cgt_Un' && right===null);
        if (!identity && (left!==right || !numeric(left))) invalid('Expected matching numeric operands');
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
  // An unconditional branch may terminate the body, even if it loops.
  // Dead code must not provide a fallthrough path past the method boundary.
  if (!['Ret','Br'].includes(program.at(-1).op)) invalid('Invalid fallthrough or missing return');
  for (const [pc,stack] of states)
    program[pc].type = stack.at(shifts.has(program[pc].op) ? -2 : -1);
  return program;
}

export function execute(code,args,locals,tick) {
  const stack = [], slots = locals.map(t=>numeric(t) ? 0 : null);
  let pc = 0, privateArgs = false;
  for (;;) {
    tick();
    const {op,arg,type} = code[pc++];
    switch (op) {
      case 'Nop': break;
      case 'Ldarg': stack.push(args[arg]); break;
      case 'Starg':
        if (!privateArgs) { args = args.slice(); privateArgs = true; }
        args[arg] = stack.pop();
        break;
      case 'Ldstr': stack.push(arg.value); break;
      case 'Switch': {
        const index = stack.pop();
        if (index>=0 && index<arg.length) pc = arg[index];
        break;
      }
      case 'Ldloc': stack.push(slots[arg]); break;
      case 'Stloc': slots[arg] = stack.pop(); break;
      case 'Ldc_I4': case 'Ldc_I8': case 'Ldc_R8': stack.push(arg); break;
      case 'Ldnull': stack.push(null); break;
      case 'Dup': stack.push(stack.at(-1)); break;
      case 'Pop': stack.pop(); break;
      case 'Neg': stack.push(type==='long' ? fit64(-BigInt(stack.pop()),'long') : type==='int' ? -stack.pop()|0 : -stack.pop()); break;
      case 'Not': stack.push(type==='long' ? fit64(~BigInt(stack.pop()),'long') : ~stack.pop()); break;
      case 'Br': pc = arg; break;
      case 'Brtrue': case 'Brfalse': {
        const value = stack.pop();
        if ((integer(type) ? value!==0 && value!==0n : value!=null)===(op==='Brtrue')) pc = arg;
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
        if (conversions.has(op)) { stack.push(convert(op,stack.pop(),type)); break; }
        const b = stack.pop(), a = stack.pop();
        if (mathOps.has(op)) {
          stack.push(calculate(op,a,b,type));
        } else {
          const test = op==='Cgt_Un' && type===null ? a!=null : compare(op,a,b,type);
          if (!jumps.has(op)) stack.push(+test);
          else if (test) pc = arg;
        }
      }
    }
  }
}
