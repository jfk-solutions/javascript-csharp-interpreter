// Lower query expressions to the same calls and lambdas as method syntax.
// The parser never needs to know how a particular LINQ provider runs them.
const nameOf = name => ({kind:'name', name});
const call = (target, name, args, typeArgs) => ({
  kind:'call', callee:{kind:'member', target, name, typeArgs}, args, types:typeArgs
});
const keywords = new Set('from let where join on equals into orderby ascending descending select group by'.split(' '));
// The general id reader also accepts predefined types and several tokens
// used by other productions. Here they require an explicit @ escape.
export const reservedNames = new Set((
  'bool byte sbyte char short ushort int uint long ulong float double decimal object string void ' +
  'base checked unchecked explicit implicit event fixed extern volatile virtual __arglist __makeref __reftype __refvalue'
).split(' '));

// Query words end the preceding expression only inside a clause. Testing
// the original token also keeps escaped identifiers such as @select legal.
export function queryKeyword(p,offset = 0) {
  return p.inQuery && keywords.has(p.peek(offset));
}

// An explicit lambda starts a fresh declaration space. Outer variables are
// still captured, but only the new parameters conflict with a nested range.
export function withQueryParameters(p,params,read) {
  const previous = p.queryContext.conflicts;
  const conflicts = new Set(params);
  if (params.indexOf('_') !== params.lastIndexOf('_')) conflicts.delete('_');
  p.queryContext.conflicts = conflicts;
  try { return read(); }
  finally { p.queryContext.conflicts = previous; }
}

function selectorLambda(names, expr, extra = []) {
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

export function query(p, beforeColon = 0) {
  const {mark, reset, take, peek, expect, type, id, expression, fail} = p;
  const outer = p.queryContext.conflicts;
  const texts = p.callerText && new WeakMap();
  function selector(names,expr,extra) {
    const lambda = selectorLambda(names,expr,extra);
    if (texts?.has(expr)) lambda.callerText = texts.get(expr);
    return lambda;
  }
  function identifier() {
    if (keywords.has(peek()) || reservedNames.has(peek())) fail('Expected range variable');
    return id();
  }
  function check(name, names = []) {
    if (outer.has(name) || names.includes(name)) fail('Duplicate range variable ' + name);
    return name;
  }
  // A selector with several ranges receives one compiler-generated row.
  // Its fields remain accessible, but are no longer parameter names.
  const parameters = () => names.length === 1 ? names : [];
  function clause(visible = parameters(), terminal = false) {
    const previous = p.inQuery, previousColons = p.queryContext.outerColons;
    p.inQuery = true;
    // Only the final select or group key can reach an outer conditional's
    // colon. A continuation ("into") ends that clause early, so lookahead
    // needs to distinguish those outer colons from ones inside the clause.
    const outerColons = terminal ? beforeColon : 0;
    p.queryContext.outerColons = outerColons;
    const read = () => {
      const start = texts && mark();
      const expr = expression(1,outerColons);
      if (texts) texts.set(expr,p.callerText(start,mark()));
      return expr;
    };
    try { return visible === null ? read() : withQueryParameters(p,visible,read); }
    finally {
      p.inQuery = previous;
      p.queryContext.outerColons = previousColons;
    }
  }
  function rangeVariable() {
    // The query context includes the entire optional type, including type
    // arguments, qualified names and tuple labels in from and join clauses.
    // Restore it even when the speculative first "from" is just a name.
    const previous = p.inQuery;
    p.inQuery = true;
    try {
      const cast = peek(1) === 'in' ? null : type();
      const name = identifier();
      expect('in');
      return {name,cast};
    } finally { p.inQuery = previous; }
  }
  // The initial source and join source are arguments, not selector bodies.
  function source({cast}, visible = null) {
    const value = clause(visible);
    // The source is a complete expression. Its conditional access cannot
    // skip a generated Cast or a subsequent query-provider extension call.
    if (['member','index','call'].includes(value.kind)) value.parenthesized = true;
    if (texts) value.callerText = texts.get(value);
    if (!cast) return value;
    const converted = call(value,'Cast',[],[cast]);
    if (p.callerLocation) converted.callerLocation = p.callerLocation(site);
    // SelectMany's collection selector refers to the source expression.
    // The implicit Cast<T> does not extend its span to the whole from clause.
    if (texts) texts.set(converted,texts.get(value));
    return converted;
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

  let site = start;
  let names = [check(first.name)], current = source(first), stages = 0, startStage = 0;
  let receiverText = p.callerText?.(start,mark());
  function append(method, ...args) {
    if (++stages > 128) fail('Query length limit exceeded');
    if (texts) {
      current.callerText = receiverText;
      receiverText = p.callerText(site,mark());
    }
    current = call(current,method,args);
    if (p.callerLocation) current.callerLocation = p.callerLocation(site);
  }
  function extend(name, method, args, value) {
    check(name,names);
    // A final select is the two-argument result selector. Avoid creating a
    // transparent row (and requiring another Select on a custom provider).
    const projection = texts && mark();
    if (!value && take('select')) {
      append(method,...args,selector(names,clause([...parameters(),name],true),[name]));
      if (texts) receiverText = p.callerText(projection,mark());
      return true;
    }
    const row = {kind:'array', queryRow:true, items:[...names.map(nameOf), value ?? nameOf(name)]};
    const project = selector(names,row,value ? [] : [name]);
    if (texts) project.callerText = value ? texts.get(value) : p.callerText(site,mark());
    append(method,...args,project);
    names.push(name);
  }

  for (;;) {
    if (p.callerLocation) site = mark();
    let projected = false;
    if (take('where')) {
      append('Where',selector(names,clause()));
    } else if (take('let')) {
      const name = identifier();
      expect('=');
      extend(name,'Select',[],clause());
    } else if (take('from')) {
      const variable = rangeVariable();
      projected = extend(variable.name,'SelectMany',[selector(names,source(variable,parameters()))]);
    } else if (take('join')) {
      const inner = rangeVariable(), sequence = source(inner);
      check(inner.name,names);
      expect('on');
      const left = selector(names,clause());
      expect('equals');
      const right = selector([inner.name],clause([inner.name]));
      const grouped = take('into');
      const name = grouped ? identifier() : inner.name;
      if (texts && inner.cast) sequence.callerText = p.callerText(site,mark());
      projected = extend(name,grouped ? 'GroupJoin' : 'Join',[sequence,left,right]);
    } else if (take('orderby')) {
      const ordering = site;
      let method = 'OrderBy';
      do {
        if (p.callerLocation) site = mark();
        const key = selector(names,clause());
        if (take('descending')) method += 'Descending';
        else take('ascending');
        append(method,key);
        method = 'ThenBy';
      } while (take(','));
      if (texts) receiverText = p.callerText(ordering,mark());
    } else {
      // Only a bare identifier suppresses a projection. Parentheses and
      // postfix ! disappear from name nodes, but still affect query lowering.
      const grouping = take('group');
      if (!grouping) expect('select');
      const start = mark();
      const expr = clause(parameters(),!grouping);
      const identity = names.length === 1 && expr.kind === 'name' && !expr.receiver &&
        expr.name === names[0] && mark().i === start.i+1;
      if (grouping) {
        expect('by');
        const key = selector(names,clause(parameters(),true));
        if (identity) append('GroupBy',key);
        else append('GroupBy',key,selector(names,expr));
      } else if (stages === startStage || !identity) append('Select',selector(names,expr));
      projected = true;
    }
    if (projected) {
      if (!take('into')) return current;
      names = [check(identifier())];
      startStage = stages;
    }
  }
}
