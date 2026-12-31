// Only inspect constants. Never evaluate script or host calls during binding.
function priorityValue(node, owner, budget) {
  if (!node || --budget.nodes < 0) return NaN;
  const read = item => priorityValue(item,owner,budget);
  if (node.kind === 'literal') return Number.isInteger(node.value) ? node.value : NaN;
  if (node.kind === 'name' || node.kind === 'member' &&
      node.target.kind === 'name' && node.target.name === owner?.name) {
    const field = owner?.fields?.find(f=>f.name === node.name && f.modifiers?.includes('const'));
    return read(field?.init);
  }
  if (node.kind === 'unary') {
    const n = read(node.arg);
    if (Number.isNaN(n)) return NaN;
    if (node.op === '-') return -n;
    if (node.op === '+') return n;
    if (node.op === '~') return ~n;
  }
  if (node.kind === 'binary') {
    const a = read(node.left), b = read(node.right);
    if (!Number.isInteger(a) || !Number.isInteger(b)) return NaN;
    switch (node.op) {
      case '+': return a+b;
      case '-': return a-b;
      case '*': return a*b;
      case '/': return Math.trunc(a/b);
      case '%': return a%b;
      case '<<': return a<<b;
      case '>>': return a>>b;
      case '>>>': return (a>>>b)|0;
      case '|': return a|b;
      case '&': return a&b;
      case '^': return a^b;
    }
  }
  return NaN;
}

const priorityName = /^(?:global::)?(?:System\.Runtime\.CompilerServices\.)?OverloadResolutionPriority(?:Attribute)?$/;
function priority(match) {
  const attr = match.method.attributes?.find(a=>priorityName.test(a.aliasTarget ?? a.name));
  if (!attr) return 0;
  const n = priorityValue(attr.args[0],match.owner ?? match.declaringType,{nodes:128});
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
