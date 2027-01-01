import {nullableSyntax,widening} from './generics.js';
import {convert,simple} from './types.js';

function fitsConstant(type,value,target) {
  if (typeof value!=='number' && typeof value!=='bigint') return false;
  if (type==='long') return target==='ulong' && value>=0;
  if (type!=='int') return false;
  if (target==='ulong' || target==='uint') return value>=0;
  return ['byte','sbyte','short','ushort'].includes(target) && convert(value,target)===value;
}

function absent(hint) {
  return !hint?.type && hint?.constant && hint.value===null;
}

export function numericArmFits(hint,target,constants=true) {
  target = nullableSyntax(target);
  const b = simple(target);
  if (b==='object' || b==='dynamic') return true;
  if (!widening.has(b)) return false;
  if (absent(hint)) return target.endsWith('?');
  const source = nullableSyntax(hint.type);
  if (source.endsWith('?') && !target.endsWith('?')) return false;
  const a = simple(source);
  return a===b || widening.get(a)?.has(b) || constants && hint.constant && fitsConstant(a,hint.value,b);
}

// A numeric conditional first considers conversions between the operand
// types, then conversions of constant expressions. A null result means both
// arms need an external target. Undefined leaves non-numeric types alone.
export function numericConditional(left,right) {
  if (!widening.has(simple(nullableSyntax(left?.type))) && !absent(left)) return;
  if (!widening.has(simple(nullableSyntax(right?.type))) && !absent(right)) return;
  if (!left.type && !right.type) return;
  if (right.type && numericArmFits(left,right.type,false)) return right.type;
  if (left.type && numericArmFits(right,left.type,false)) return left.type;
  if (right.type && numericArmFits(left,right.type)) return right.type;
  if (left.type && numericArmFits(right,left.type)) return left.type;
  return null;
}
