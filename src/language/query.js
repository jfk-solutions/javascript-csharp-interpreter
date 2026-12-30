// Lower query expressions to the same calls and lambdas as method syntax.
// The parser never needs to know how a particular LINQ provider runs them.
const nameOf = name => ({kind:'name', name});
const call = (target, name, args, typeArgs) => ({
  kind:'call', callee:{kind:'member', target, name, typeArgs}, args
});

function selector(names, expr, extra = []) {
  const result = {kind:'return', expr};
  if (names.length === 1) return {kind:'lambda', params:[...names,...extra], body:result};

  // An impossible C# identifier keeps the intermediate row out of user scope.
  // Bind each variable instead of rewriting its uses by name, which would
  // break nested lambdas or inferred anonymous member names.
  const row = '<query-row>';
  const items = names.map((name, value) => ({
    kind:'var', name, type:'var',
    init:{kind:'index', target:nameOf(row), args:[{kind:'literal', value}]}
  }));
  items.push(result);
  return {kind:'lambda', params:[row,...extra], body:{kind:'block',items}};
}

export function query(p) {
  const {mark, reset, take, peek, expect, type, id, expression, fail} = p;
  function rangeVariable() {
    const cast = peek(1) === 'in' ? null : type();
    const name = id();
    expect('in');
    return {name,cast};
  }
  function source({cast}) {
    const value = expression();
    return cast ? call(value,'Cast',[],[cast]) : value;
  }

  // "from" is contextual. Commit only after recognising the first "in".
  const start = mark();
  if (!take('from')) return null;
  let first;
  try { first = rangeVariable(); }
  catch (error) {
    if (!(error instanceof SyntaxError) || /limit exceeded/.test(error.message)) throw error;
    reset(start);
    return null;
  }

  let current = source(first), names = [first.name], stages = 0;
  function append(method, ...args) {
    if (++stages > 128) fail('Query length limit exceeded');
    current = call(current,method,args);
  }
  function extend(name, method, args, value) {
    if (names.includes(name)) fail('Duplicate range variable ' + name);
    const row = {kind:'array', items:[...names.map(nameOf), value ?? nameOf(name)]};
    append(method, ...args, selector(names,row,value ? [] : [name]));
    names.push(name);
  }

  for (;;) {
    if (take('where')) {
      append('Where',selector(names,expression()));
    } else if (take('let')) {
      const name = id();
      expect('=');
      extend(name,'Select',[],expression());
    } else if (take('from')) {
      const variable = rangeVariable();
      extend(variable.name,'SelectMany',[selector(names,source(variable))]);
    } else if (take('join')) {
      const inner = rangeVariable(), sequence = source(inner);
      expect('on');
      const left = selector(names,expression());
      expect('equals');
      const right = selector([inner.name],expression());
      const grouped = take('into');
      extend(grouped ? id() : inner.name,grouped ? 'GroupJoin' : 'Join',[sequence,left,right]);
    } else if (take('orderby')) {
      let method = 'OrderBy';
      do {
        const key = selector(names,expression());
        if (take('descending')) method += 'Descending';
        else take('ascending');
        append(method,key);
        method = 'ThenBy';
      } while (take(','));
    } else {
      if (take('group')) {
        const element = selector(names,expression());
        expect('by');
        append('GroupBy',selector(names,expression()),element);
      } else {
        expect('select');
        append('Select',selector(names,expression()));
      }
      if (!take('into')) return current;
      names = [id()];
    }
  }
}
