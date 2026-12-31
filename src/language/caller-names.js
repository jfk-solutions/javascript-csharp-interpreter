// CallerMemberName uses the metadata name for special members.
const operators = new Map(Object.entries({
  '+':'Addition', '-':'Subtraction', '*':'Multiply', '/':'Division', '%':'Modulus',
  '&':'BitwiseAnd', '|':'BitwiseOr', '^':'ExclusiveOr', '<<':'LeftShift',
  '>>':'RightShift', '>>>':'UnsignedRightShift', '==':'Equality', '!=':'Inequality',
  '>':'GreaterThan', '<':'LessThan', '>=':'GreaterThanOrEqual', '<=':'LessThanOrEqual',
  '!':'LogicalNot', '~':'OnesComplement', true:'True', false:'False',
  '++':'Increment', '--':'Decrement'
}));

export function callerMemberName(cls, member) {
  const {name} = member;
  if (name === cls.name) return member.static ? '.cctor' : '.ctor';
  if (name === 'this') return 'Item';
  if (name === '~' + cls.name) return 'Finalize';
  const prefix = member.checked ? 'op_Checked' : 'op_';
  if (name.startsWith('explicit operator ')) return prefix + 'Explicit';
  if (name.startsWith('implicit operator ')) return prefix + 'Implicit';
  if (!name.startsWith('operator ')) return name;
  const symbol = name.slice(9);
  if (!member.static) {
    const operation = operators.get(symbol.endsWith('=') ? symbol.slice(0,-1) : symbol);
    return operation ? prefix + operation + 'Assignment' : name;
  }
  if (member.parameters.length === 1) {
    if (symbol === '+') return prefix + 'UnaryPlus';
    if (symbol === '-') return prefix + 'UnaryNegation';
  }
  return operators.has(symbol) ? prefix + operators.get(symbol) : name;
}
