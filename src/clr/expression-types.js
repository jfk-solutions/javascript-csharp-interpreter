// ExpressionType is an Int32 enum. The declaration order is also the
// numeric order, including assignment and increment nodes added after LINQ.
const names = Object.freeze((
  'Add AddChecked And AndAlso ArrayLength ArrayIndex Call Coalesce Conditional Constant ' +
  'Convert ConvertChecked Divide Equal ExclusiveOr GreaterThan GreaterThanOrEqual Invoke Lambda LeftShift ' +
  'LessThan LessThanOrEqual ListInit MemberAccess MemberInit Modulo Multiply MultiplyChecked Negate UnaryPlus ' +
  'NegateChecked New NewArrayInit NewArrayBounds Not NotEqual Or OrElse Parameter Power ' +
  'Quote RightShift Subtract SubtractChecked TypeAs TypeIs Assign Block DebugInfo Decrement ' +
  'Dynamic Default Extension Goto Increment Index Label RuntimeVariables Loop Switch ' +
  'Throw Try Unbox AddAssign AndAssign DivideAssign ExclusiveOrAssign LeftShiftAssign ModuloAssign MultiplyAssign ' +
  'OrAssign PowerAssign RightShiftAssign SubtractAssign AddAssignChecked MultiplyAssignChecked SubtractAssignChecked ' +
  'PreIncrementAssign PreDecrementAssign PostIncrementAssign PostDecrementAssign TypeEqual OnesComplement IsTrue IsFalse'
).split(' '));

export const ExpressionType = Object.freeze(Object.fromEntries(names.map((name,index)=>[name,index])));

export function expressionName(value) {
  return Number.isInteger(value) ? names[value] ?? String(value) : undefined;
}

const kinds = Object.fromEntries(names.map(name=>[name,name+'Expression']));
for (const name of (
  'Add AddChecked And AndAlso ArrayIndex Coalesce Divide Equal ExclusiveOr GreaterThan GreaterThanOrEqual ' +
  'LeftShift LessThan LessThanOrEqual Modulo Multiply MultiplyChecked NotEqual Or OrElse Power RightShift ' +
  'Subtract SubtractChecked Assign AddAssign AndAssign DivideAssign ExclusiveOrAssign LeftShiftAssign ' +
  'ModuloAssign MultiplyAssign OrAssign PowerAssign RightShiftAssign SubtractAssign AddAssignChecked ' +
  'MultiplyAssignChecked SubtractAssignChecked'
).split(' ')) kinds[name] = 'BinaryExpression';
for (const name of (
  'ArrayLength Convert ConvertChecked Negate NegateChecked UnaryPlus Not Quote TypeAs Decrement Increment ' +
  'Throw Unbox PreIncrementAssign PreDecrementAssign PostIncrementAssign PostDecrementAssign OnesComplement IsTrue IsFalse'
).split(' ')) kinds[name] = 'UnaryExpression';
export const nodeKinds = Object.freeze({...kinds,
  Call:'MethodCallExpression', Invoke:'InvocationExpression', MemberAccess:'MemberExpression',
  NewArrayInit:'NewArrayExpression', NewArrayBounds:'NewArrayExpression',
  TypeEqual:'TypeBinaryExpression', TypeIs:'TypeBinaryExpression', Extension:'Expression'
});

const ns = 'System.Linq.Expressions';
const enumName = ns+'.ExpressionType';
export function expressionTypes(runtime) {
  const members = new WeakSet();
  runtime.registerEnum(enumName,ExpressionType);
  const assign = runtime.registerTypes(ns,new Set(Object.values(nodeKinds)));
  function register(node,className) {
    const kind = className ?? nodeKinds[expressionName(node.NodeType)] ?? 'Expression';
    const short = kind.startsWith(ns+'.') ? kind.slice(ns.length+1) : kind;
    const types = new Set([short,'Expression']);
    if (node.NodeType===ExpressionType.Lambda) types.add('LambdaExpression');
    runtime.tag(node,...types,...Array.from(types,name=>ns+'.'+name));
    assign(node,ns+'.'+short);
    members.add(node);
    return node;
  }
  function member(target,key) {
    if (target===ExpressionType && Object.hasOwn(ExpressionType,key))
      return {type:enumName,constant:true,get:()=>ExpressionType[key]};
    if (!members.has(target)) return;
    if (key==='NodeType') return {type:enumName,get:()=>target.NodeType};
    if (key==='Type') return {type:'System.Type',get:()=>target.Type};
  }
  return {describe:runtime.describe,register,member};
}
