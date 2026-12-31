// Only infer types evident in the syntax. An unknown local still shadows a
// field or type of the same name, so callers should check scope.has(name).
function inferred(expr, scope) {
  switch (expr?.kind) {
    case 'name': return scope.get(expr.name);
    case 'new': case 'cast': case 'default':
      return expr.name && !expr.name.startsWith('[') ? expr.name : undefined;
    case 'literal':
      return expr.numericType ?? ({string:'string',boolean:'bool',number:'int'})[typeof expr.value];
  }
}

function elementType(type) {
  if (!type) return;
  if (type === 'string' || type === 'System.String') return 'char';
  return /^(.*)\[,*\]\??$/.exec(type)?.[1] ??
    /^(?:System\.Collections\.Generic\.)?(?:List|IList|IReadOnlyList|IEnumerable|ICollection|IReadOnlyCollection|HashSet|Queue|Stack|IAsyncEnumerable)<(.+)>\??$/.exec(type)?.[1];
}

// Visit in source order. The scope passed to visit is a live, read-only view
// for the duration of that callback. Restore shadowed bindings on scope exit
// rather than cloning the full enclosing environment at every block.
export function walkBody(body, bindings, visit) {
  const scope = new Map(bindings);
  const undo = [], work = [];
  const seen = new WeakSet();

  function bind(name, type) {
    if (!name) return;
    undo.push({name, present:scope.has(name), value:scope.get(name)});
    scope.set(name, type === 'var' ? undefined : type);
  }
  function variables(node, type) {
    if (!node.names) bind(node.name, type);
    else for (const part of node.names) {
      if (part.name !== '_') bind(part.name, part.type);
    }
  }
  function enterScope() {
    const mark = undo.length;
    work.push(() => {
      while (undo.length > mark) {
        const old = undo.pop();
        if (old.present) scope.set(old.name, old.value);
        else scope.delete(old.name);
      }
    });
  }
  function push(node, parent, nested = false) {
    if (node && typeof node === 'object') work.push({node, parent, nested});
  }
  function children(node, parent) {
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) push(node[i], parent);
    } else {
      const keys = Object.keys(node);
      for (let i = keys.length - 1; i >= 0; i--) {
        const key = keys[i];
        if (key !== 'lexical' && key !== 'location') push(node[key], parent);
      }
    }
  }

  // An explicit stack also handles long chains of expression nodes. Schedule
  // siblings in reverse so a declaration takes effect before the next sibling.
  push(body);
  while (work.length) {
    const task = work.pop();
    if (typeof task === 'function') { task(); continue; }
    const {node, parent, nested} = task;
    if (seen.has(node)) continue;
    seen.add(node);
    if (nested) {
      enterScope();
      if (typeof nested === 'function') nested(node);
    }
    if (!node.kind) { children(node, parent); continue; }
    visit(node, scope, parent);
    if (node.binding && node.binding !== '_') bind(node.binding, node.name);
    switch (node.kind) {
      case 'block':
        enterScope();
        for (const item of node.items) if (item.kind === 'function') bind(item.name);
        push(node.items, node);
        break;
      case 'function': case 'lambda':
        enterScope();
        for (const name of node.generic ?? []) bind(name);
        node.params.forEach((name, i) => bind(name, node.parameters?.[i]?.type ?? node.types?.[i]));
        children(node, node);
        break;
      case 'var':
        if (!node.binding) {
          work.push(() => variables(node, node.type === 'var' ? inferred(node.init, scope) : node.type));
          push(node.init, node);
        }
        break;
      case 'out':
        if (node.name !== '_') bind(node.name, node.type);
        break;
      case 'if':
        // A test pattern can remain in scope after an early return. A local
        // introduced in an unbraced branch belongs to that branch alone.
        push(node.no, node, true);
        push(node.yes, node, true);
        push(node.test, node);
        break;
      case 'foreach':
        push(node.body, node, () => {
          const type = node.type === 'var' ? elementType(inferred(node.source, scope)) : node.type;
          variables(node, type);
        });
        push(node.source, node);
        break;
      case 'for': case 'while': case 'do': case 'fixed':
        enterScope();
        children(node, node);
        break;
      case 'using':
        if (node.body) enterScope();
        children(node, node);
        break;
      case 'try':
        push(node.cleanup, node);
        for (let i = node.catches.length - 1; i >= 0; i--)
          push(node.catches[i], node, clause => bind(clause.name, clause.type));
        push(node.body, node);
        break;
      case 'switch': {
        const branches = node.arms ?? node.sections;
        for (let i = branches.length - 1; i >= 0; i--) push(branches[i], node, true);
        push(node.arg ?? node.test, node);
        break;
      }
      default:
        children(node, node);
    }
  }
}
