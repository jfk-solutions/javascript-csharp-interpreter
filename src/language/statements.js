export function statements(p) {
  const {peek, take, next, expect, fail, enter, leave, id, identifier, type,
    mark, reset, expression, pattern, parameters, methodBody} = p;

  function statement() {
    enter();
    try {
      const node = parseStatement();
      if (node.kind === 'yield' || (node.kind !== 'function' && node.body?.iterator)
          || node.yes?.iterator || node.no?.iterator || node.items?.some(item => item.iterator)
          || node.sections?.some(section => section.body.items.some(item => item.iterator)))
        node.iterator = true;
      return node;
    }
    finally { leave(); }
  }

  function block() {
    if (peek() !== '{') fail('Expected block');
    return statement();
  }

  function grouped() {
    expect('(');
    const value = expression();
    expect(')');
    return value;
  }

  function expressions() {
    const items = [];
    do { items.push(expression()); } while (take(','));
    return items;
  }

  function initializer() {
    if (!take('{')) return expression();
    enter();
    const items = [];
    while (!take('}')) {
      items.push(initializer());
      if (!take(',')) { expect('}'); break; }
    }
    leave();
    return {kind:'array',items};
  }

  function attempt(read) {
    const start = mark();
    try { return read(); }
    catch (error) {
      if (!(error instanceof SyntaxError) || /limit/i.test(error.message)) throw error;
      reset(start);
      return null;
    }
  }

  // Distinguish a tuple type followed by a variable from a deconstruction.
  // In particular, foreach ((int x, int y) pair in points) declares one local.
  function followsTuple(token) {
    if (peek() !== '(') return false;
    let level = 1, n = 1;
    while (level && peek(n)) {
      if (peek(n) === '(') level++;
      else if (peek(n) === ')') level--;
      n++;
    }
    return !level && peek(n) === token;
  }

  // Lower nested designations into one binding per level. Internal locals
  // cannot collide with C# identifiers. The source expression runs only once.
  function binding(inferred, steps) {
    expect('(');
    enter();
    const names = [];
    do {
      const nestedVar = !inferred && peek() === 'var' && peek(1) === '(';
      if (nestedVar) next();
      const nested = peek() === '(' && (followsTuple(',') || followsTuple(')'));
      if (nested) {
        const name = '$tuple' + mark().i;
        names.push({name});
        const tails = [];
        const target = binding(inferred || nestedVar,tails);
        steps.push({kind:'var',type:'var',...target,init:{kind:'name',name}},...tails);
      } else if (inferred || (peek() === '_' && [',',')'].includes(peek(1)))) {
        names.push({name:id()});
      } else {
        const local = attempt(() => ({type:type(),name:id()}));
        if (local) names.push(local);
        else {
          // A mixed declaration can assign some elements to existing locals.
          const name = '$target' + mark().i;
          const left = expression();
          if (!['name','member','index'].includes(left.kind)) fail('Expected deconstruction target');
          names.push({name});
          steps.push({kind:'expr',expr:{kind:'assign',op:'=',left,right:{kind:'name',name}}});
        }
      }
    } while (take(','));
    if (names.length < 2) fail('Expected at least two elements');
    expect(')');
    leave();
    return {names};
  }

  function referenceModifier() {
    if (!take('ref')) return null;
    return take('readonly') ? 'ref readonly' : 'ref';
  }

  function contextualModifier() {
    return ['scoped','async','safe'].includes(peek()) &&
      (['ref','static','unsafe','delegate','('].includes(peek(1)) ||
        (identifier(peek(1)) && ![';', '=', ',', '(', 'in'].includes(peek(2))));
  }

  function localTypeParameters() {
    const names = [];
    if (take('<')) {
      do { p.attributes(); names.push(id()); } while (take(','));
      expect('>');
    }
    return names;
  }

  // A qualified name or a generic invocation may look like a type.
  // Speculate only up to the declarator, never through an initializer/body.
  function declaration(allowFunction = false) {
    if ((peek() === 'await' && p.isAsync()) || (!identifier() && !['(', '[', 'static', 'const', 'delegate','ref','unsafe'].includes(peek()))) return null;
    const start = mark();
    if (followsTuple('=') || (peek() === 'var' && peek(1) === '(')) {
      const inferred = take('var'), steps = [];
      const target = attempt(() => binding(inferred,steps));
      if (target && take('=')) {
        const first = {kind:'var',type:'var',...target,init:expression()};
        return steps.length ? {kind:'declarations',items:[first,...steps]} : first;
      }
      reset(start);
    }
    const constant = take('const');
    const modifiers = [];
    let attributes = [];
    if (allowFunction) {
      attributes = p.attributes();
      while (['static','unsafe','extern'].includes(peek()) ||
          (peek() !== 'scoped' && contextualModifier())) modifiers.push(next());
    }
    const scoped = contextualModifier() && take('scoped');
    const modifier = referenceModifier();
    const head = attempt(() => ({result:type(),name:id(),generic:allowFunction ? localTypeParameters() : []}));
    if (!head) {
      reset(start);
      return null;
    }
    const {result,generic} = head;
    let name = head.name;
    if (allowFunction && peek() === '(') {
      const signature = parameters();
      const constraints = p.constraints();
      const body = modifiers.includes('extern') && take(';') ? null :
        p.withAsync(modifiers.includes('async'),()=>methodBody(result));
      if (body && modifiers.includes('async')) body.async = true;
      return {kind:'function',name,result,generic,constraints,attributes,modifiers,...signature,body,modifier};
    }
    if (modifiers.length || attributes.length || generic.length) fail('Expected local function');
    const items = [];
    do {
      const init = take('=') ? initializer() : null;
      if (!init && constant) fail('Expected initializer');
      if (modifier && init?.op !== 'ref') fail('Expected ref initializer');
      items.push({kind:'var',type:result,name,init,constant,modifier,scoped});
      if (!take(',')) break;
      name = id();
    } while (true);
    return items.length === 1 ? items[0] : {kind:'declarations',items};
  }

  function parseSwitch() {
    const test = grouped();
    const sections = [];
    expect('{');
    while (!take('}')) {
      const labels = [], items = [];
      do {
        if (take('default')) labels.push({fallback:true});
        else {
          expect('case');
          labels.push({pattern:pattern(),guard:take('when') ? expression() : null});
        }
        expect(':');
      } while (peek() === 'case' || peek() === 'default');
      while (!['case','default','}'].includes(peek())) items.push(statement());
      sections.push({labels,body:{kind:'block',items}});
    }
    return {kind:'switch',test,sections};
  }

  function parseTry() {
    const body = block(), catches = [];
    while (take('catch')) {
      let name, caught;
      if (take('(')) {
        caught = type();
        if (peek() !== ')') name = id();
        expect(')');
      }
      const guard = take('when') ? grouped() : null;
      catches.push({name,type:caught,guard,body:block()});
    }
    const cleanup = take('finally') ? block() : null;
    if (!cleanup && !catches.length) fail('Expected catch or finally');
    return {kind:'try',body,catches,cleanup};
  }

  function parseStatement() {
    if (take(';')) return {kind:'empty'};
    if (take('{')) {
      const items = [];
      while (!take('}')) items.push(statement());
      return {kind:'block',items};
    }
    if (take('if')) {
      const test = grouped(), yes = statement();
      return {kind:'if',test,yes,no:take('else') ? statement() : null};
    }
    if (take('while')) return {kind:'while',test:grouped(),body:statement()};
    if (take('do')) {
      const body = statement();
      expect('while');
      const test = grouped();
      expect(';');
      return {kind:'do',test,body};
    }
    if (take('for')) {
      expect('(');
      const init = peek() === ';' ? null : declaration() ?? {kind:'expressions',items:expressions()};
      expect(';');
      const test = peek() === ';' ? null : expression();
      expect(';');
      const update = peek() === ')' ? [] : expressions();
      expect(')');
      return {kind:'for',init,test,update,body:statement()};
    }
    const awaited = ['using','foreach'].includes(peek(1)) && take('await');
    if (take('foreach')) {
      expect('(');
      const scoped = contextualModifier() && take('scoped');
      const modifier = referenceModifier();
      const steps = [];
      const typed = followsTuple('in');
      const itemType = typed ? 'var' : type();
      const target = typed || (itemType === 'var' && peek() === '(') ? binding(!typed,steps) : {name:id()};
      expect('in');
      const source = expression();
      expect(')');
      let body = statement();
      if (steps.length) body = {kind:'block',items:[...steps,body],iterator:body.iterator};
      return {kind:'foreach',source,type:itemType,...target,body,awaited,modifier,scoped};
    }
    if (take('using')) {
      if (take('(')) {
        const resource = declaration() ?? {kind:'expr',expr:expression()};
        expect(')');
        return {kind:'using',resource,body:statement(),awaited};
      }
      const resource = declaration();
      if (!resource) fail('Expected using declaration');
      expect(';');
      return {kind:'using',resource,awaited};
    }
    if (take('switch')) return parseSwitch();
    if (take('try')) return parseTry();
    if (take('lock')) return {kind:'lock',expr:grouped(),body:statement()};
    if (take('fixed')) {
      expect('(');
      const pointers = declaration();
      if (!pointers || !(pointers.items ?? [pointers]).every(item => item.type.endsWith('*') && item.init))
        fail('Expected fixed pointer initializer');
      expect(')');
      return {kind:'fixed',pointers,body:statement()};
    }
    if (peek(1) === '{' && ['checked','unchecked','unsafe'].includes(peek()))
      return {kind:next(),body:block()};
    if (peek() === 'yield' && ['break','return'].includes(peek(1))) {
      next();
      const expr = next() === 'return' ? expression() : null;
      expect(';');
      return {kind:'yield',expr};
    }
    if (peek() === 'break' || peek() === 'continue') {
      const kind = next(), label = identifier() ? id() : undefined;
      expect(';');
      return {kind,label};
    }
    if (peek() === 'throw' || peek() === 'return') {
      const kind = next();
      const expr = peek() !== ';' ? expression() : null;
      expect(';');
      return {kind,expr};
    }
    if (take('goto')) {
      const target = take('case') ? {expr:expression()} : take('default') ? {fallback:true} : {name:id()};
      expect(';');
      return {kind:'goto',...target};
    }
    if (identifier(peek()) && peek(1) === ':') {
      const name = id();
      expect(':');
      const body = statement();
      if (['for','foreach','while','do','switch'].includes(body.kind)) body.label = name;
      return {kind:'label',name,body};
    }
    const local = declaration(true);
    if (local?.kind === 'function') return local;
    const result = local ?? {kind:'expr',expr:expression()};
    expect(';');
    return result;
  }

  return {statement};
}
