export function statements(p) {
  const {peek, take, next, expect, fail, enter, leave, id, identifier, type,
    typeArgs, mark, reset, expression, pattern, parameters, methodBody} = p;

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

  function binding(typed = false) {
    if (!take('(')) return {name:id()};
    const names = [];
    do {
      const itemType = typed ? type() : undefined;
      names.push({type:itemType, name:id()});
    } while (take(','));
    expect(')');
    return {names};
  }

  function referenceModifier() {
    if (peek() === 'scoped' && peek(1) === 'ref') next();
    if (!take('ref')) return null;
    return take('readonly') ? 'ref readonly' : 'ref';
  }

  // A qualified name or a generic invocation may look like a type.
  // Speculate only up to the declarator, never through an initializer/body.
  function declaration(allowFunction = false) {
    if (peek() === 'await' || (!identifier() && !['(', '[', 'static', 'const', 'delegate','ref','unsafe'].includes(peek()))) return null;
    const start = mark();
    if (peek() === '(') {
      let tuple;
      try { tuple = binding(true); }
      catch (error) {
        if (!(error instanceof SyntaxError) || /limit/i.test(error.message)) throw error;
      }
      if (tuple?.names?.length >= 2 && take('='))
        return {kind:'var', type:'var', ...tuple, init:expression()};
      reset(start);
    }
    const constant = take('const');
    let async = false;
    if (allowFunction) {
      p.attributes();
      take('static');
      take('unsafe');
      if (peek() === 'async' && identifier(peek(1))) async = take('async');
    }
    const modifier = referenceModifier();
    let result, target;
    try {
      if (peek() === 'var' && peek(1) === '(') {
        result = next();
        target = binding();
      } else {
        result = type({pointer:true});
        target = {name:id()};
        if (allowFunction && peek() === '<') typeArgs();
      }
    } catch (error) {
      if (!(error instanceof SyntaxError) || /limit/i.test(error.message)) throw error;
      reset(start);
      return null;
    }
    if (allowFunction && peek() === '(') {
      const signature = parameters();
      p.constraints();
      const body = methodBody(result);
      if (async) body.async = true;
      return {kind:'function',result,...target,...signature,body,modifier};
    }
    const items = [];
    do {
      const init = take('=') ? initializer() : null;
      if (!init && (constant || target.names)) fail('Expected initializer');
      if (modifier && init?.op !== 'ref') fail('Expected ref initializer');
      items.push({kind:'var',type:result,...target,init,constant,modifier});
      if (!take(',')) break;
      target = {name:id()};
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
      const modifier = referenceModifier();
      const typed = peek() === '(';
      const itemType = typed ? 'var' : type();
      const target = binding(typed);
      expect('in');
      const source = expression();
      expect(')');
      return {kind:'foreach',source,type:itemType,...target,body:statement(),awaited,modifier};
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
