import {simple,convert} from './types.js';

const numeric = new Set(['int','uint','long','ulong','short','ushort','byte','sbyte','float','double','decimal']);

// Operators ask only registered converters. Never probe Value, valueOf or
// toString on an arbitrary object. An absent conversion keeps identity intact.
export function hostOperands(converters,scalarTypes) {
  function operand(value,hint,preferred) {
    if (!value || typeof value !== 'object') return value;
    const converter = converters.get(value);
    if (!converter) return value;
    const type = simple(scalarTypes.get(value) ?? preferred);
    const expected = numeric.has(type) ? 'number' : type === 'bool' ? 'boolean' : type === 'string' ? 'string' : null;
    if (!expected) return value;
    const result = converter(type,'implicit');
    if (result === undefined) return value;
    if (typeof result !== expected && !(typeof result === 'bigint' && ['long','ulong'].includes(type)))
      throw new TypeError('Expected a ' + type + ' host operand');
    hint.type = type;
    return convert(result,type);
  }
  function paired(value,other,hint,otherHint) {
    if (other == null) return value;
    const type = typeof other === 'number'
      ? numeric.has(simple(otherHint.type)) ? simple(otherHint.type) : Number.isInteger(other) ? 'int' : 'double'
      : typeof other === 'bigint' ? (otherHint.type ?? (other > 9223372036854775807n ? 'ulong' : 'long'))
      : typeof other === 'boolean' ? 'bool' : typeof other === 'string' ? 'string' : undefined;
    return operand(value,hint,type);
  }
  return {operand,paired};
}
