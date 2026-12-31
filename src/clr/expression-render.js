import {expressionName} from './expression-types.js';
import {isDecimal,decimalText} from '../decimal.js';

const binary = new Map(Object.entries({
  Add:'+',AddChecked:'+',Subtract:'-',SubtractChecked:'-',Multiply:'*',MultiplyChecked:'*',
  Divide:'/',Modulo:'%',Power:'**',LeftShift:'<<',RightShift:'>>',ExclusiveOr:'^',
  And:'&',Or:'|',AndAlso:'AndAlso',OrElse:'OrElse',Equal:'==',NotEqual:'!=',
  GreaterThan:'>',LessThan:'<',GreaterThanOrEqual:'>=',LessThanOrEqual:'<=',Coalesce:'??',
  Assign:'=',AddAssign:'+=',AddAssignChecked:'+=',SubtractAssign:'-=',SubtractAssignChecked:'-=',
  MultiplyAssign:'*=',MultiplyAssignChecked:'*=',DivideAssign:'/=',ModuloAssign:'%=',
  PowerAssign:'**=',LeftShiftAssign:'<<=',RightShiftAssign:'>>=',ExclusiveOrAssign:'^=',
  AndAssign:'&=',OrAssign:'|='
}));
const logical = new Map([['And','And'],['Or','Or'],['AndAssign','&&='],['OrAssign','||=']]);

// Constant.Value may be a host object. Never inspect its members or invoke
// conversion hooks, even when it happens to expose a ToString method.
function literal(node,descriptorType) {
  const value = node.Value;
  if (value == null) return 'null';
  if (isDecimal(value)) return decimalText(value);
  // Only runtime-issued descriptors pass the session's WeakMap check.
  if (descriptorType?.(value) != null) return value.FullName ?? value.Name;
  switch (typeof value) {
    case 'string': return node.Type?.Name==='Char' ? value : '"'+value+'"';
    case 'boolean': return value ? 'True' : 'False';
    case 'number': case 'bigint': return String(value);
    default: {
      const type = node.Type?.FullName;
      return 'value('+(typeof type==='string' ? type : 'System.Object')+')';
    }
  }
}

// Expression.ToString() uses tree notation such as IIF, AndAlso and Convert.
// Emit to a bounded buffer to avoid repeatedly copying nested subexpressions.
export function renderExpression(node,tick,descriptorType) {
  const parts = [], unnamed = new Map();
  let length = 0, depth = 0, count = 0;
  function write(text) {
    if (typeof text!=='string') throw new TypeError('Expected expression metadata');
    if ((length+=text.length)>1048576) throw new RangeError('Expression text limit');
    parts.push(text);
  }
  function list(items,first=0,members) {
    for (let i=first;i<items.length;i++) {
      if (i!==first) write(', ');
      if (members?.[i]) { write(members[i].Name); write(' = '); }
      visit(items[i]);
    }
  }
  function visit(item) {
    if (++depth>128 || ++count>100000) throw new RangeError('Expression rendering limit');
    tick?.();
    const kind = expressionName(item.NodeType);
    const op = binary.get(kind);
    if (op) {
      write('('); visit(item.Left); write(' ');
      write(item.Type?.Name==='Boolean' ? logical.get(kind) ?? op : op);
      write(' '); visit(item.Right); write(')');
    } else switch (kind) {
      case 'Lambda': {
        const parameters = item.Parameters;
        if (parameters.length!==1) write('(');
        list(parameters);
        if (parameters.length!==1) write(')');
        write(' => '); visit(item.Body);
        break;
      }
      case 'Parameter':
        if (item.IsByRef) write('ref ');
        if (item.Name) write(item.Name);
        else {
          if (!unnamed.has(item)) unnamed.set(item,'Param_'+unnamed.size);
          write(unnamed.get(item));
        }
        break;
      case 'Constant': write(literal(item,descriptorType)); break;
      case 'MemberAccess':
        if (item.Expression) visit(item.Expression);
        else write(item.Member.DeclaringType.Name);
        write('.'); write(item.Member.Name);
        break;
      case 'Call': {
        const extension = !item.Object && item.Method.IsExtension;
        if (item.Object || extension) {
          visit(item.Object ?? item.Arguments[0]); write('.');
        }
        write(item.Method.Name); write('(');
        list(item.Arguments,extension ? 1 : 0); write(')');
        break;
      }
      case 'Conditional':
        write('IIF('); visit(item.Test); write(', '); visit(item.IfTrue);
        write(', '); visit(item.IfFalse); write(')');
        break;
      case 'Invoke':
        write('Invoke('); visit(item.Expression);
        if (item.Arguments.length) write(', ');
        list(item.Arguments); write(')');
        break;
      case 'ArrayIndex':
        visit(item.Left); write('['); visit(item.Right); write(']');
        break;
      case 'Index':
        visit(item.Object); write('['); list(item.Arguments); write(']');
        break;
      case 'NewArrayInit':
        write('new [] {'); list(item.Expressions); write('}');
        break;
      case 'NewArrayBounds':
        write('new '); write(item.Type.FullName); write('('); list(item.Expressions); write(')');
        break;
      case 'New':
        write('new '); write(item.Type.Name); write('('); list(item.Arguments,0,item.Members); write(')');
        break;
      case 'MemberInit': {
        const created = item.NewExpression;
        // .NET omits the generated type name for an empty anonymous constructor.
        if (!created.Arguments.length && typeof created.Type.Name==='string' && created.Type.Name.startsWith('<'))
          write('new');
        else visit(created);
        write(' {');
        for (let i=0;i<item.Bindings.length;i++) {
          if (i) write(', ');
          const binding = item.Bindings[i];
          write(binding.Member.Name); write(' = '); visit(binding.Expression);
        }
        write('}');
        break;
      }
      case 'TypeIs': case 'TypeEqual': case 'TypeAs':
        write('('); visit(kind==='TypeAs' ? item.Operand : item.Expression);
        write(kind==='TypeAs' ? ' As ' : kind==='TypeIs' ? ' Is ' : ' TypeEqual ');
        write((kind==='TypeAs' ? item.Type : item.TypeOperand).Name); write(')');
        break;
      case 'Default':
        write('default('); write(item.Type.Name); write(')');
        break;
      case 'Block':
        write('{');
        for (const variable of item.Variables) {
          write('var '); visit(variable); write(';');
        }
        write(' ... }');
        break;
      case 'Quote': visit(item.Operand); break;
      case 'PreIncrementAssign': case 'PreDecrementAssign':
        write(kind==='PreIncrementAssign' ? '++' : '--'); visit(item.Operand);
        break;
      case 'PostIncrementAssign': case 'PostDecrementAssign':
        visit(item.Operand); write(kind==='PostIncrementAssign' ? '++' : '--');
        break;
      case 'Negate': case 'NegateChecked': case 'UnaryPlus':
        write(kind==='UnaryPlus' ? '+' : '-'); visit(item.Operand);
        break;
      default:
        if (!item.Operand || !kind) throw new TypeError('Unsupported expression node');
        write(kind==='OnesComplement' ? '~' : kind); write('('); visit(item.Operand);
        if (kind==='Convert' || kind==='ConvertChecked') {
          write(', '); write(item.Type.Name);
        }
        write(')');
    }
    depth--;
  }
  visit(node);
  return parts.join('');
}
