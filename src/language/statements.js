import {withQueryParameters} from './query.js';

const expressionSuffixes = new Set(['++', '--', ';', ')', '?.', '!']);

export function statements(p) {
  const {peek, take, next, expect, fail, enter, leave, id, identifier, type,
    mark, reset, expression, pattern, parameters, methodBody} = p;

  function statement() {
    const location = p.location?.();
    enter();
    try {
      const node = parseStatement();
      if (location) node.location ??= location;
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

  function bindingLocal() {
    // Only treat scoped as a modifier when a type and name follow it.
    // In (scoped item, int n) it can still be the name of a type.
    if (peek() === 'scoped') {
      const local = attempt(() => {
        next();
        return {scoped:true,type:type(),name:id()};
      });
      if (local) return local;
    }
    return attempt(() => ({type:type(),name:id()}));
  }

  // In a writable target, nameof(x) can only denote a user method returning
  // by reference. Grouping and null suppression preserve that location.
  function nameofTarget() {
    let node;
    if (peek() === 'nameof' && peek(1) === '(') {
      const location = p.callerLocation?.(mark());
      node = {kind:'call',callee:{kind:'name',name:id()},args:p.args()};
      if (location) node.callerLocation = location;
    } else {
      const op = ['checked','unchecked'].includes(peek()) ? next() : null;
      expect('(');
      enter();
      const arg = nameofTarget();
      leave();
      expect(')');
      node = op ? {kind:'unary',op,arg} : arg;
    }
    take('!');
    if (peek() !== ',' && peek() !== ')') fail('Expected end of deconstruction target');
    return node;
  }

  function writableTarget() {
    const special = ['nameof','(','checked','unchecked'].includes(peek()) ? attempt(nameofTarget) : null;
    const left = special ?? expression();
    // Keep overflow contexts on the tree for index and argument evaluation.
    let target = left;
    while (target.kind === 'unary' && ['checked','unchecked'].includes(target.op)) target = target.arg;
    const byRef = target.kind === 'conditional' && target.yes.op === 'ref' && target.no.op === 'ref'
      || target.kind === 'assign' && target.op === '=' && target.right.op === 'ref';
    if (!['name','member','index','call','pointer'].includes(target.kind) &&
        !(target.kind === 'unary' && target.op === '*') && !byRef)
      fail('Expected deconstruction target');
    return left;
  }

  // Lower nested designations into one binding per level. Internal locals
  // cannot collide with C# identifiers. The source expression runs only once.
  function binding(inferred, steps) {
    expect('(');
    enter();
    const names = [];
    do {
      const start = mark(), tails = [];
      const nestedVar = !inferred && peek() === 'var' && peek(1) === '(';
      if (nestedVar) next();
      // ((a, b), int n) starts with a nested binding, but ((a), int n)
      // and ((flag ? ref a : ref b), int n) have a single grouped target.
      // Keep provisional steps separate until the nested binding succeeds.
      const nested = peek() === '(' && (followsTuple(',') || followsTuple(')')) &&
        attempt(() => binding(inferred || nestedVar,tails));
      if (nested) {
        const name = '$tuple' + start.i;
        names.push({name});
        steps.push({kind:'var',type:'var',...nested,init:{kind:'name',name}},...tails);
      } else if (inferred || (peek() === '_' && [',',')'].includes(peek(1)))) {
        names.push({name:id()});
      } else {
        // A failed nested designation can be a ref-returning call named var.
        if (nestedVar) reset(start);
        const local = bindingLocal();
        if (local) names.push(local);
        else {
          // A method call may return a writable reference. Determining its
          // actual return modifier requires binding, not syntax inspection.
          const name = '$target' + mark().i;
          const left = writableTarget();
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
    if (!['scoped','async','safe'].includes(peek())) return false;
    if (['ref','static','unsafe','delegate','('].includes(peek(1))) return true;
    if (!identifier(peek(1)) || [';', '=', ',', '(', 'in'].includes(peek(2))) return false;
    // In "async F<T>()" async is the return type. In "async Task<T> F()"
    // it modifies the function. Look only through the type parameter list.
    if (peek(2) === '<') {
      const start = mark();
      next();
      next();
      const generic = attempt(localTypeParameters);
      const functionName = generic && peek() === '(';
      reset(start);
      if (functionName) return false;
    }
    return true;
  }

  function localTypeParameters() {
    const signature = p.typeParameters();
    if (signature.genericParameters?.some(param => param.variance))
      fail('Unexpected variance on a local function');
    return signature;
  }

  function deconstruction() {
    if (followsTuple('=') || (peek() === 'var' && peek(1) === '(')) {
      const start = mark();
      const inferred = take('var'), steps = [];
      if (inferred && identifier(peek(1)) && peek(2)===')' && peek(3)==='=')
        fail('Expected at least two deconstruction variables');
      const target = attempt(() => binding(inferred,steps));
      if (target && take('=')) {
        const first = {kind:'var',type:'var',...target,init:expression()};
        return steps.length ? {kind:'declarations',deconstruction:true,items:[first,...steps]} : first;
      }
      reset(start);
    }
  }

  // A collection expression can begin an invocation or indexed assignment.
  // Inspect the token after all bracket groups before parsing attributes so
  // a nested lambda body in a collection is not speculatively parsed twice.
  function possibleAttributes() {
    let offset = 0;
    do {
      let level = 0;
      do {
        const token = peek(offset++);
        if (!token) return false;
        if (token === '[') level++;
        if (token === ']') level--;
      } while (level);
    } while (peek(offset) === '[');
    return identifier(peek(offset)) || ['static','unsafe','ref','delegate','('].includes(peek(offset));
  }

  function startsQuery() {
    const start = mark();
    next();
    const query = attempt(() => {
      if (identifier() && peek(1) === 'in') return true;
      type();
      return identifier() && peek(1) === 'in';
    });
    reset(start);
    return query;
  }

  // Skip speculative type parsing for calls, assignments and element access.
  // Stop at generics, nullable suffixes and array ranks: any can be a type.
  function expressionStart() {
    let offset = 1;
    while (peek(offset) === '.' && identifier(peek(offset + 1))) offset += 2;
    const token = peek(offset);
    if (token === '(') return offset > 1 || !['var','async','safe','scoped','extern'].includes(peek());
    if (token === '[') return peek(offset + 1) !== ']' && peek(offset + 1) !== ',';
    return token.endsWith('=') || expressionSuffixes.has(token);
  }

  // A qualified name or a generic invocation may look like a type.
  // Speculate only up to the declarator, never through an initializer/body.
  function declaration(allowFunction = false) {
    if (identifier()) {
      if (peek() === 'await' && p.isAsync() || expressionStart()) return null;
    } else if (!['(', '[', 'static', 'const', 'delegate','ref','unsafe'].includes(peek())) return null;
    if (peek() === '[' && !possibleAttributes() || peek() === 'from' && startsQuery()) return null;
    const start = mark();
    const tuple = deconstruction();
    if (tuple) return tuple;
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
    const head = attempt(() => {
      const result = type();
      if (!identifier()) return null;
      const name = id();
      return allowFunction && peek() === '<' ? {name,result,...localTypeParameters()} : {name,result,generic:[]};
    });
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
        withQueryParameters(p,signature.params,() =>
          p.withAsync(modifiers.includes('async'),()=>methodBody(result)));
      if (body && modifiers.includes('async')) body.async = true;
      return {kind:'function',...head,constraints,attributes,modifiers,...signature,body,modifier};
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

  function forInitializer() {
    if (peek() === ';') return null;
    // The initializer list permits deconstruction declarations between
    // ordinary expressions. The update list permits expressions only.
    const items = [declaration() ?? {kind:'expr',expr:expression()}];
    while (take(',')) items.push(deconstruction() ?? {kind:'expr',expr:expression()});
    if (items.every(item=>item.kind === 'expr'))
      return {kind:'expressions',items:items.map(item=>item.expr)};
    return items.length === 1 ? items[0] : {kind:'declarations',items};
  }

  function usingResource() {
    const start = mark();
    const resource = declaration();
    if (!resource) return {kind:'expr',expr:expression()};
    // "using (a * b)" is multiplication. A pointer declaration needs an
    // initializer here. This also covers a conditional with a dereference.
    if (resource.type?.endsWith('*') && !resource.init) {
      reset(start);
      return {kind:'expr',expr:expression()};
    }
    // A nullable declarator and a conditional can share the entire prefix
    // "flag ? stream". Only the declaration can end at this closing paren.
    if (peek() === ')' || !resource.type?.endsWith('?')) return resource;
    const assignment = resource.init && peek() === ':';
    const end = mark();
    reset(start);
    if (!assignment) return {kind:'expr',expr:expression()};
    // The true branch was itself an assignment. Reuse its parsed initializer
    // so nested lambdas containing other using statements are not reparsed.
    const test = expression(3);
    expect('?');
    const left = {kind:'name',name:resource.name};
    const yes = {kind:'assign',op:'=',left,right:resource.init};
    reset(end);
    expect(':');
    return {kind:'expr',expr:{kind:'conditional',test,yes,no:expression()}};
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
          labels.push({pattern:pattern(),guard:take('when') ? expression(1,1) : null});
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
      const init = forInitializer();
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
        const resource = usingResource();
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
