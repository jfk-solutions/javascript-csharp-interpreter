// Only inspect constants. Never evaluate script or host calls during binding.
export function constantInteger(node, owner, budget = {nodes:128}) {
  if (!node || --budget.nodes < 0) return NaN;
  const read = item => constantInteger(item,owner,budget);
  if (node.kind === 'literal') return Number.isInteger(node.value) ? node.value : NaN;
  if (node.kind === 'name' || node.kind === 'member' && node.target.kind === 'name') {
    const type = node.kind === 'name' || node.target.name === owner?.name ? owner
      : budget.lookupType?.(node.target.name,owner);
    const field = type?.fields?.find(f=>f.name === node.name && f.modifiers?.includes('const'));
    return constantInteger(field?.init,type,budget);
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
