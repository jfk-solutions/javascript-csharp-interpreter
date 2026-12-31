import { Thrown } from '../runtime/errors.js';
import { makeTuple } from '../runtime/tuples.js';
import { isSequence } from './sequence.js';
import { equality } from './linq-equality.js';

function sequence(value) {
  if (value == null) throw new Thrown({Name:'ArgumentNullException',Message:'Missing sequence'});
  if (!isSequence(value)) throw new TypeError('Expected a sequence');
}

// Each source advances once, left to right. Dispose in reverse acquisition
// order even if a selector, comparer or iterator cleanup throws.
function close(first,second,third) {
  try { third?.return(); }
  finally {
    try { second.return(); }
    finally { first.return(); }
  }
}

export function zipped({items,values,element,context,typed,query,elementOf,selectorType,typedLambda,copyValue}) {
  return function Zip(second,other) {
    sequence(second);
    if (arguments.length > 2) throw new TypeError('Invalid Zip argument count');
    const project = typeof other === 'function' ? other : undefined;
    const triple = !project && arguments.length === 2;
    if (triple) sequence(other);
    const secondType = context.types?.[1] ?? elementOf(second,context.innerType);
    const thirdType = triple ? context.types?.[2] ?? elementOf(other,context.seedType) : undefined;
    const types = [element,secondType];
    if (triple) types.push(thirdType);
    const names = ['First','Second','Third'];
    const output = project ? context.types?.[2] ?? selectorType(project,element,secondType)
      : '(' + types.map((type,i)=>(type ?? 'object')+' '+names[i]).join(',') + ')';
    return typed(query(function* (box) {
      const hints = [{},{},{}];
      const combine = project && typedLambda(project,{declared:element,box:hints[0],output:box},
        {declared:secondType,box:hints[1]});
      const a = items(hints[0]), b = values(second,secondType,hints[1]);
      const c = triple ? values(other,thirdType,hints[2]) : undefined;
      try {
        while (true) {
          const x = a.next();
          if (x.done) return;
          const y = b.next();
          if (y.done) return;
          if (combine) {
            yield combine(x.value,y.value);
            continue;
          }
          const z = c?.next();
          if (z?.done) return;
          const row = [x.value,y.value];
          if (z) row.push(z.value);
          yield makeTuple(row,types.map((type,i)=>({
            name:names[i],type:type ?? 'object',boxedType:hints[i].type !== type ? hints[i].type : undefined
          })),copyValue);
        }
      } finally { close(a,b,c); }
    }),output);
  };
}

function countedArray(value) {
  return Array.isArray(value) && !Object.hasOwn(value,Symbol.for('csharp.dimensions'));
}

export function sequenceEqual({runtime,value,items,values,element,context,elementOf,boxedScalar}) {
  return function SequenceEqual(second,comparer) {
    sequence(second);
    const {equals} = equality(comparer,runtime);
    if (countedArray(value) && countedArray(second) && value.length !== second.length) return false;
    const secondType = elementOf(second,context.innerType) ?? element;
    const left = {}, right = {};
    const a = items(left), b = values(second,secondType,right);
    try {
      while (true) {
        const x = a.next(), y = b.next();
        if (x.done || y.done) return x.done === y.done;
        const declared = element ?? left.declared ?? right.declared;
        if (comparer == null) {
          if (boxedScalar(x.value,declared,left.type) !== boxedScalar(y.value,declared,right.type) ||
              !equals(x.value,y.value)) return false;
        } else if (!equals(x.value,y.value,{type:declared,boxedType:left.type},{type:declared,boxedType:right.type}))
          return false;
      }
    } finally { close(a,b); }
  };
}
