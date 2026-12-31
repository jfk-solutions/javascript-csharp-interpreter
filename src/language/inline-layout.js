import {constantInteger} from './constant-integer.js';

const name = /^(?:global::)?(?:System\.Runtime\.CompilerServices\.)?InlineArray(?:Attribute)?$/;

// Keep managed indexing and Marshal.SizeOf on the same constant-expression
// rules and bounds. An absent attribute is distinct from an invalid length.
export function inlineLength(type,lookupType) {
  let length;
  for (const attr of type.attributes ?? []) {
    if (!name.test(attr.aliasTarget ?? attr.name)) continue;
    if (length !== undefined || attr.args.length !== 1) return NaN;
    length = constantInteger(attr.args[0],type,{nodes:128,lookupType});
    if (!Number.isSafeInteger(length) || length < 1 || length > 100000) return NaN;
  }
  return length;
}
