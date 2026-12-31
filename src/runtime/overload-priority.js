import {constantInteger} from '../language/constant-integer.js';

const priorityName = /^(?:global::)?(?:System\.Runtime\.CompilerServices\.)?OverloadResolutionPriority(?:Attribute)?$/;
function priority(match) {
  const attr = match.method.attributes?.find(a=>priorityName.test(a.aliasTarget ?? a.name));
  if (!attr) return 0;
  const n = constantInteger(attr.args[0],match.owner ?? match.declaringType,{nodes:128});
  return Number.isInteger(n) && n >= -2147483648 && n <= 2147483647 ? n : 0;
}

// C# 13 filters applicable candidates per declaring type before comparing
// conversions. Extension methods may come from several unrelated classes.
export function prioritize(options) {
  if (!options.some(o=>o.method.attributes?.length)) return options;
  const highest = new Map(), values = options.map(priority);
  for (let i=0;i<options.length;i++) {
    const type = options[i].owner ?? options[i].declaringType;
    if (!highest.has(type) || values[i] > highest.get(type)) highest.set(type,values[i]);
  }
  return options.filter((o,i)=>values[i] === highest.get(o.owner ?? o.declaringType));
}
