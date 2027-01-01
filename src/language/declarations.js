const modifiers = new Set(('public private protected internal file abstract sealed static virtual override ' +
  'extern unsafe safe partial async new readonly volatile const required ref closed fixed scoped').split(' '));
const kinds = new Set(['class', 'struct', 'record', 'interface', 'enum', 'delegate', 'union']);
const overloadable = new Set(('! ~ ++ -- true false + - * / % & | ^ << >> >>> == != > < >= <= ' +
  '+= -= *= /= %= &= |= ^= <<= >>= >>>=').split(' '));

export function declarations(p) {
  const {peek, take, next, expect, fail, enter, leave, id, type, mark, reset} = p;
  const classes = [], usings = [], topLevel = [], externAliases = [], assemblyAttributes = [];
  const attributeScopes = new Map();
  let visibleUsings = [];

  function startsType() {
    return kinds.has(peek()) && !(peek() === 'delegate' && peek(1) === '*');
  }

  // Keep the argument AST for inspection, never instantiate attribute types.
  function attributes(assembly = false) {
    const result = [];
    while (peek() === '[') {
      if (assembly && (!['assembly','module'].includes(peek(1)) || peek(2) !== ':')) break;
      next();
      const target = peek(1) === ':' ? next() : null;
      if (target) expect(':');
      do {
        const absolute = peek() === 'global' && peek(1) === '::';
        const verbatim = peek().startsWith('@');
        const name = type({array:false,nullable:false,pointer:false});
        const args = peek() === '(' ? p.args() : [];
        const attr = {name,target,args};
        result.push(attr);
        if (!absolute) {
          if (!attributeScopes.has(visibleUsings)) attributeScopes.set(visibleUsings,[]);
          attributeScopes.get(visibleUsings).push({attr,verbatim});
        }
      } while (take(',') && peek() !== ']');
      expect(']');
    }
    return result;
  }

  function prefix(owner) {
    const flags = new Set();
    flags.attributes = attributes();
    flags.modifiers = [];
    while (modifiers.has(peek())) {
      if (['async','partial','scoped','safe'].includes(peek()) &&
          constructorName(owner) && isParameterList(1)) break;
      if (['async','scoped','safe','partial','file','closed','required'].includes(peek()) &&
          isContextualType(owner)) break;
      const modifier = next();
      flags.modifiers.push(modifier);
      flags.add(modifier);
    }
    return flags;
  }

  function constructorName(owner, offset = 0) {
    if (!owner || peek(offset + 1) !== '(') return false;
    const token = peek(offset);
    return (token === owner || (token[0] === '@' && token.slice(1) === owner)) && p.identifier(token);
  }

  // Distinguish parameter lists from tuple types after contextual keywords.
  // Nested attributes and default values may themselves contain parentheses.
  function isParameterList(open) {
    let offset = open + 1, depth = 1;
    while (depth) {
      const token = peek(offset++);
      if (!token) fail('Unterminated parameter list');
      if (token === '(') depth++;
      if (token === ')') depth--;
    }
    return ['{',':','=>',';'].includes(peek(offset));
  }

  function isContextualType(owner) {
    if (peek() === 'partial' && constructorName(owner,1)) return false;
    // A contextual type keyword can also be the member name in
    // "async record()" when async denotes a type. A nested declaration
    // such as "partial record Item" instead has a type name after record.
    if (['.', '::', '<', '[', '?', '*', 'this', 'operator'].includes(peek(1))) return true;
    if (!p.identifier(peek(1))) return false;
    // "required partial (int X, int Y) P" has two modifiers, whereas
    // "async partial(int x, int y) => x" may use an alias as its return type.
    if (modifiers.has(peek(1)) && peek(2) === '(') return isParameterList(2);
    if (!['<','.','::'].includes(peek(2))) return [';', '=', ',', '(', '=>', '{'].includes(peek(2));

    // Distinguish "async Read<T>()" (alias return type) from "async Task<T> Read()".
    // A qualified name can likewise be either a return type or an interface member.
    const start = mark();
    try {
      next();
      type();
      return !p.identifier() && !['this','operator'].includes(peek());
    } catch (error) {
      if (!(error instanceof SyntaxError) || /limit/i.test(error.message)) throw error;
      return true;
    } finally { reset(start); }
  }

  function metadata(flags) {
    return {attributes:flags.attributes,modifiers:flags.modifiers};
  }

  function typeParameters() {
    const generic = [];
    let genericParameters;
    if (take('<')) {
      do {
        const attrs = attributes();
        const variance = peek() === 'in' || peek() === 'out' ? next() : null;
        const name = id();
        // Keep the compact name array used by binding. Only declarations
        // with additional metadata need the parallel parameter descriptors.
        if (variance || attrs.length) genericParameters ??= generic.map(plainParameter);
        genericParameters?.push({name,attributes:attrs,variance});
        generic.push(name);
      } while (take(','));
      expect('>');
    }
    return genericParameters ? {generic,genericParameters} : {generic};
  }

  function constraints() {
    const clauses = [];
    while (take('where')) {
      const parameter = id(), types = [];
      expect(':');
      do {
        if (take('new')) { expect('('); expect(')'); types.push('new()'); }
        else if (take('class')) types.push(take('?') ? 'class?' : 'class');
        else if (peek() === 'allows' && peek(1) === 'ref') {
          next(); next(); expect('struct');
          types.push('allows ref struct');
        } else if (peek() === 'struct' || peek() === 'default') types.push(next());
        else types.push(type());
      } while (take(','));
      clauses.push({parameter,types});
    }
    return clauses;
  }

  function parameterModifiers(close) {
    let extension = false, scoped = false, modifier = null, readonly = false;
    // Both "this ref" and "ref this" occur in extension signatures. A scoped
    // modifier can also follow params, while "scoped[]" can be a type name.
    while (true) {
      if (!extension && take('this')) extension = true;
      else if (!scoped && peek() === 'scoped' &&
          (['this','ref','in','out','params','delegate','('].includes(peek(1)) ||
           (p.identifier(peek(1)) && ![close,',','='].includes(peek(2))))) scoped = take('scoped');
      else if (!modifier && ['in','out','ref','params'].includes(peek())) {
        modifier = next();
        readonly = modifier === 'ref' && take('readonly');
      } else break;
    }
    return {extension,scoped,modifier,readonly};
  }

  function parameters(open = '(', close = ')') {
    expect(open);
    const params = [], parameters = [], seen = new Set();
    if (!take(close)) {
      do {
        const attrs = attributes();
        if (take('__arglist')) {
          params.push('__arglist');
          parameters.push({name:'__arglist',type:'object[]',modifier:'params',attributes:attrs});
          break;
        }
        const flags = parameterModifiers(close);
        const paramType = type(), name = id();
        if (seen.has(name)) fail('Duplicate parameter');
        seen.add(name);
        params.push(name);
        parameters.push({name,type:paramType,...flags,attributes:attrs,
          init:take('=') ? p.expression() : null});
      } while (take(','));
      expect(close);
    }
    return {params, parameters};
  }

  function methodBody(resultType) {
    if (take('=>')) {
      const expr = p.expression();
      expect(';');
      return {kind:resultType === 'void' ? 'expr' : 'return', expr};
    }
    if (peek() !== '{') fail('Expected method body');
    return p.statement();
  }

  function property(field) {
    field.property = true;
    if (peek() === '=>') {
      field.get = methodBody(field.type);
      field.init = field.get.expr; // Legacy parser AST. Only evaluate through the getter.
      field.readonly = true;
      return;
    }
    expect('{');
    const seen = new Set();
    while (!take('}')) {
      const flags = prefix();
      const accessor = peek() === 'init' ? 'set' : peek();
      if (!(field.event ? ['add','remove'] : ['get','set']).includes(accessor) || seen.has(accessor))
        fail('Invalid accessor');
      seen.add(accessor);
      (field.accessors ??= {})[accessor] = metadata(flags);
      if (next() === 'init') field.initOnly = true;
      if (take(';')) field.auto = true;
      else field[accessor] = methodBody(accessor === 'get' ? field.type : 'void');
    }
    if (!seen.size) fail('Expected accessor');
    if (!field.event) field.readonly = !seen.has('set');
    if (take('=')) {
      // Unlike the legacy init slot for expression-bodied properties,
      // this expression initializes the backing field before construction.
      field.hasInitializer = true;
      field.init = p.initializerValue();
      expect(';');
    }
  }

  function enumBody(cls) {
    expect('{');
    while (!take('}')) {
      const attrs = attributes();
      const name = id(), previous = cls.fields.at(-1);
      const init = take('=') ? p.expression() : previous
        ? {kind:'binary',op:'+',left:{kind:'name',name:previous.name},right:{kind:'literal',value:1}}
        : {kind:'literal',value:0};
      cls.fields.push({name,type:cls.name,init,static:true,readonly:true,public:true,attributes:attrs});
      if (!take(',')) { expect('}'); break; }
    }
  }

  function primaryConstructor(cls, signature, initializer) {
    const items = [];
    for (const {name,type,attributes} of signature.parameters) {
      cls.fields.push({name,type,init:null,property:cls.kind === 'record',public:cls.kind === 'record',auto:true,primary:true,
        initOnly:cls.kind==='record' && (!cls.recordStruct || cls.modifiers.includes('readonly')),
        attributes:attributes.filter(a => a.target === 'property' || a.target === 'field'),static:false});
      items.push({kind:'expr',expr:{kind:'assign',op:'=',
        left:{kind:'member',target:{kind:'name',name:'this',receiver:true},name},right:{kind:'name',name}}});
    }
    // Field/property-targeted attributes belong to the synthesized record
    // member. Only parameter targets participate in constructor binding.
    for (const parameter of signature.parameters)
      parameter.attributes = parameter.attributes.filter(a=>a.target == null || a.target === 'param');
    cls.methods.push({name:cls.name,result:'void',...signature,initializer,primary:true,static:false,
      attributes:cls.attributes.filter(a=>a.target === 'method'),body:{kind:'block',items}});
  }

  function unionCases(cls) {
    expect('(');
    cls.caseTypes = [];
    // The synthesized property can be null even for non-nullable cases:
    // a default-initialized union has no payload.
    cls.fields.push({name:'Value',type:'object?',init:null,property:true,public:true,auto:true,
      readonly:true,static:false,modifiers:['public'],accessors:{get:{attributes:[],modifiers:[]}}});
    do {
      const caseType = type();
      cls.caseTypes.push(caseType);
      cls.methods.push({
        name:cls.name,result:'void',static:false,modifiers:['public'],
        params:['value'],parameters:[{name:'value',type:caseType}],
        body:{kind:'expr',expr:{kind:'assign',op:'=',left:{kind:'name',name:'Value'},right:{kind:'name',name:'value'}}}
      });
    } while (take(','));
    expect(')');
  }

  // Use the ordinary static extension method calling convention for C# 14
  // extension blocks. Keep the receiver even for static-only (unnamed) blocks.
  function extensionBlock(cls) {
    enter();
    expect('extension');
    const typeParams = typeParameters(), {generic} = typeParams;
    expect('(');
    const attrs = attributes(), flags = parameterModifiers(')');
    const receiver = {type:type(),name:peek() === ')' ? null : id(),...flags,attributes:attrs,extension:true};
    expect(')');
    const clauses = constraints();
    const block = {namespace:cls.namespace, name:cls.name, ...typeParams, constraints:clauses, receiver, fields:[], methods:[]};
    if (!take(';')) {
      expect('{');
      while (!take('}')) member(block);
      take(';');
    }
    (cls.extensions ??= []).push(block);
    function addMethod(method) {
      if (!method.static && !receiver.name) fail('Instance extension requires a receiver name');
      const signature = method.static ? method.parameters : [receiver,...method.parameters];
      const lowered = {...method,static:true,extensionType:receiver.type,
        extensionStatic:!!method.static,extensionGeneric:[...generic],
        constraints:[...clauses,...(method.constraints ?? [])],
        generic:[...generic,...method.generic],parameters:signature,params:signature.map(x => x.name)};
      if (block.genericParameters || method.genericParameters)
        lowered.genericParameters = [...parameterDetails(block),...parameterDetails(method)];
      cls.methods.push(lowered);
    }
    for (const method of block.methods) addMethod(method);
    for (const field of block.fields) {
      // Extern accessors carry a signature only. A null body uses the same
      // missing-implementation handling as an ordinary extern method.
      const external = field.modifiers?.includes('extern');
      const hasGet = field.get || (external && field.accessors?.get);
      const hasSet = field.set || (external && field.accessors?.set);
      if (!hasGet && !hasSet) {
        if (!field.static) fail('Expected extension property');
        cls.fields.push({...field,extensionType:receiver.type});
        continue;
      }
      // Properties are declared on the extended type. Registering them as
      // fields on the helper class would conflate same-named static properties.
      const indices = field.parameters ?? [];
      const accessor = key => ({static:field.static,generic:[],modifiers:field.modifiers,
        attributes:[...field.attributes,...(field.accessors?.[key]?.attributes ?? [])]});
      if (hasGet) addMethod({...accessor('get'),name:'get_' + field.name,result:field.type,body:field.get ?? null,
        refReturn:field.refReturn,readonlyReturn:field.readonlyReturn,parameters:indices});
      if (hasSet) {
        const attrs = field.accessors?.set?.attributes.filter(a=>a.target === 'param') ?? [];
        addMethod({...accessor('set'),name:'set_' + field.name,result:'void',body:field.set ?? null,
          parameters:[...indices,{name:'value',type:field.type,attributes:attrs}]});
      }
    }
    leave();
  }

  function operatorSymbol() {
    let symbol = next();
    if (['<','>'].includes(symbol) && take(symbol)) {
      symbol += symbol;
      if (symbol === '>>' && take('>')) symbol += '>';
    }
    if (!overloadable.has(symbol)) fail('Invalid operator');
    return symbol;
  }

  // Match the type parser's spelling for a global-qualified base interface.
  // A verbatim @global identifier or a different extern alias is significant.
  function interfaceQualifier() {
    if (peek() !== 'global' || peek(1) !== '::') return '';
    next(); next();
    return p.retainTupleNames ? 'global::' : '';
  }

  // The final type parameter list is a declaration. Earlier ones are type
  // arguments on an explicitly implemented interface or a containing type.
  function memberName() {
    const root = interfaceQualifier(), qualifier = [];
    while (true) {
      const explicitInterface = qualifier.length ? root + qualifier.join('.') : undefined;
      if (take('operator')) {
        const checked = take('checked');
        return {name:'operator ' + operatorSymbol(),checked,generic:[],explicitInterface};
      }
      if (take('this')) return {name:'this',generic:[],explicitInterface};
      const name = id();
      if (peek() === '<') {
        const start = mark();
        // Any type parameter can have an attribute, not just the first one.
        // A constructed interface qualifier instead accepts type arguments.
        let args;
        try { args = p.typeArgs(); }
        catch (error) {
          if (!(error instanceof SyntaxError) || /limit/i.test(error.message)) throw error;
        }
        if (args && take('.')) {
          qualifier.push(name + '<' + args.join(',') + '>');
          continue;
        }
        reset(start);
        return {name,...typeParameters(),explicitInterface};
      }
      if (!take('.') && !take('::')) return {name,generic:[],explicitInterface};
      qualifier.push(name);
    }
  }

  function member(cls) {
    const flags = prefix(cls.name);
    const ctor = constructorName(cls.name);
    // In "readonly ref readonly T", the first readonly restricts rebinding
    // the field and the second restricts writes through its reference.
    const refIndex = flags.modifiers.indexOf('ref');
    const refReturn = refIndex >= 0;
    const readonlyReturn = refReturn && flags.modifiers[refIndex + 1] === 'readonly';
    const readonlyBinding = flags.has('readonly') && (!refReturn || flags.modifiers.indexOf('readonly') < refIndex);
    // After "ref readonly", record and union can start a type name.
    // Likewise "ref extension<T>" starts a reference to a generic type.
    const contextualName = readonlyReturn && (peek() === 'record' || peek() === 'union');
    if (!ctor && !contextualName && startsType()) return declaration(cls.namespace, flags, cls);
    if (!refReturn && peek() === 'extension' && ['(', '<'].includes(peek(1))) return extensionBlock(cls);
    const event = take('event');
    const isStatic = flags.has('static') || flags.has('const');
    const destructor = take('~');
    let result, name, generic = [], genericParameters, checked = false, explicitInterface;
    if (ctor || destructor) {
      result = 'void';
      name = (ctor ? '' : '~') + id();
      if (destructor && (peek() !== '(' || peek(1) !== ')')) fail('Expected empty destructor parameter list');
    } else if (peek() === 'implicit' || peek() === 'explicit') {
      name = next() + ' operator ';
      if (peek() !== 'operator') {
        const root = interfaceQualifier(), parts = [];
        do {
          let part = id();
          if (peek() === '<') part += '<' + p.typeArgs().join(',') + '>';
          parts.push(part);
          if (!take('::')) expect('.');
        } while (peek() !== 'operator');
        explicitInterface = root + parts.join('.');
      }
      expect('operator');
      checked = take('checked');
      result = type();
      name += result;
    } else {
      result = type();
      ({name,generic,genericParameters,checked = false,explicitInterface} = memberName());
    }
    if (peek() === '(') {
      const method = {name,result,static:isStatic,generic,checked,explicitInterface,refReturn,readonlyReturn,...metadata(flags),
        partial:flags.has('partial'),...parameters()};
      if (genericParameters) method.genericParameters = genericParameters;
      if (ctor && take(':')) {
        if (!['this','base'].includes(peek())) fail('Expected constructor initializer');
        const location = p.callerLocation?.();
        method.initializer = {target:next(),args:p.args()};
        if (location) method.initializer.callerLocation = location;
      }
      method.constraints = ctor || destructor ? [] : constraints();
      if ((cls.kind === 'interface' || flags.has('abstract') || flags.has('extern') || flags.has('partial')) && take(';'))
        method.body = null;
      else method.body = p.withAsync(flags.has('async'),()=>methodBody(result));
      if (method.body && flags.has('async')) method.body.async = true;
      cls.methods.push(method);
      return;
    }
    const indexer = name === 'this' && peek() === '[' ? parameters('[',']') : null;
    do {
      const field = {name,type:result,static:isStatic,init:null,event,public:flags.has('public'),explicitInterface,...metadata(flags),
        refReturn,readonlyReturn,required:flags.has('required'),partial:flags.has('partial'),
        readonly:readonlyBinding || flags.has('const')};
      cls.fields.push(field);
      if (flags.has('fixed')) {
        expect('[');
        field.bufferSize = p.expression();
        expect(']');
      }
      if (indexer) Object.assign(field,indexer);
      if (peek() === '{' || peek() === '=>') return property(field);
      if (take('=')) field.init = p.initializerValue();
      if (!take(',')) break;
      name = id();
    } while (true);
    expect(';');
  }

  function declaration(namespace, flags, parent) {
    enter();
    const kind = next();
    const recordStruct = kind === 'record' && take('struct');
    if (kind === 'record' && !recordStruct) take('class');
    const refReturn = kind === 'delegate' && take('ref');
    const readonlyReturn = refReturn && take('readonly');
    const result = kind === 'delegate' ? type() : null;
    const name = id(), typeParams = typeParameters(), bases = [];
    const declaringType = parent && [parent.declaringType,parent.name].filter(Boolean).join('.');
    const declaringArities = parent ? [...(parent.declaringArities ?? []),parent.arity] : [];
    const cls = {kind,name,namespace,declaringType,declaringArities,...typeParams,arity:typeParams.generic.length,usings:visibleUsings,...metadata(flags),
      bases,base:null,fields:[],methods:[],
      static:flags.has('static'),partial:flags.has('partial'),closed:flags.has('closed'),recordStruct};
    classes.push(cls);
    if (kind === 'union' && (peek() === '(' || !cls.partial)) unionCases(cls);
    const signature = kind !== 'union' && peek() === '(' ? parameters() : null;
    let initializer;
    if (take(':')) {
      do {
        const location = p.callerLocation?.();
        bases.push(type());
        if (peek() === '(') {
          initializer = {target:'base',args:p.args()};
          if (location) initializer.callerLocation = location;
        }
      } while (take(','));
      cls.base = bases[0];
    }
    cls.constraints = constraints();
    if (kind === 'delegate') {
      if (!signature) fail('Expected delegate signature');
      cls.methods.push({name:'Invoke',result,...signature,refReturn,readonlyReturn,
        attributes:cls.attributes.filter(a=>a.target === 'return'),body:null});
      expect(';');
    } else if (kind === 'enum') {
      if (!take(';')) { enumBody(cls); take(';'); }
    } else {
      if (signature) primaryConstructor(cls,signature,initializer);
      if (!take(';')) {
        expect('{');
        while (!take('}')) member(cls);
        take(';');
      }
    }
    leave();
  }

  function contents(namespace, root) {
    enter();
    // Namespace blocks import names lexically, even when two separate blocks
    // declare the same namespace. Keep the shared list for all types in a block.
    const inherited = visibleUsings;
    visibleUsings = [...inherited];
    while (peek() && peek() !== '}') {
      const global = peek() === 'global' && peek(1) === 'using';
      if (global) next();
      if (peek() === 'extern' && peek(1) === 'alias') {
        next(); next();
        externAliases.push({namespace,name:id()});
        expect(';');
        continue;
      }
      if (peek() === 'using' && peek(1) !== '(') {
        const start = mark();
        next();
        const isStatic = take('static');
        const unsafe = take('unsafe');
        let alias;
        if (peek(1) === '=') { alias = id(); expect('='); }
        const globalQualified = peek() === 'global' && peek(1) === '::';
        const directive = {name:type().replace(/^global::/,''),alias,static:isStatic,unsafe,namespace,global};
        if (globalQualified) directive.globalQualified = true;
        // A top-level using declaration has a declarator after its complete
        // type, including type arguments and qualification.
        if (root && !namespace && !classes.length && !alias && !isStatic && !global &&
            p.identifier() && peek(1) === '=') {
          reset(start);
          topLevel.push(p.statement());
          continue;
        }
        usings.push(directive);
        visibleUsings.push(directive);
        expect(';');
      } else if (take('namespace')) {
        const child = (namespace ? namespace + '.' : '') + type();
        if (take(';')) namespace = child;
        else { expect('{'); contents(child,false); expect('}'); take(';'); }
      } else if (peek() === '[' && ['assembly','module'].includes(peek(1)) && peek(2) === ':') {
        assemblyAttributes.push(...attributes(true));
      } else {
        const start = mark(), flags = prefix();
        if (startsType()) p.withAsync(false,()=>declaration(namespace,flags));
        else if (root && !namespace && !classes.length) {
          reset(start);
          topLevel.push(p.statement());
        } else fail('Expected type declaration');
      }
    }
    if (!root) visibleUsings = inherited;
    leave();
  }

  function unit(merge = true) {
    contents('',true);
    if (topLevel.length) classes.push({
      name:'Program',kind:'class',topLevel:true,namespace:'',usings:visibleUsings,fields:[],base:null,bases:[],
      partial:true,generic:[],constraints:[],arity:0,declaringArities:[],
      methods:[{name:'Main',result:'object',static:true,params:[],parameters:[],
        body:{kind:'block',items:topLevel,async:containsAwait(topLevel)}}],
    });
    // A compilation unit can consist solely of imports, module attributes or
    // disabled conditional code. Class selection belongs to instantiation.
    if (peek()) fail('Expected type declaration');
    // A project merges after file-local scopes and global imports are known.
    if (!merge) return {classes,usings,externAliases,assemblyAttributes,attributeScopes};
    bindAttributeAliases(attributeScopes);
    return {classes:mergePartials(classes),usings,externAliases,assemblyAttributes};
  }

  return {unit,parameters,methodBody,constraints,attributes,typeParameters};
}

// Resolve aliases before combining partial signatures: each attribute has
// the imports of its own declaration, even when the body is in another file.
export function bindAttributeAliases(scopes,globals = []) {
  const global = new Map();
  for (const u of globals) if (u.alias) global.set(u.alias,u.name);
  for (const [usings,sites] of scopes) {
    const local = new Map();
    for (const u of usings) if (u.alias) local.set(u.alias,u.name);
    if (!local.size && !global.size) continue;
    const alias = key=>local.get(key) ?? global.get(key);
    for (const {attr,verbatim} of sites) {
      const root = attr.name.split(/[.<]/,1)[0];
      const path = alias(root) ?? (!verbatim && root === attr.name ? alias(root+'Attribute') : undefined);
      if (path) attr.aliasTarget = path + attr.name.slice(root.length);
    }
  }
}

function containsAwait(items) {
  const pending = [...items];
  while (pending.length) {
    const node = pending.pop();
    if (node.kind === 'lambda' || node.kind === 'function') continue;
    if (node.op === 'await' || node.awaited) return true;
    for (const child of Object.values(node)) if (child && typeof child === 'object') pending.push(child);
  }
  return false;
}

const plainParameter = name => ({name,attributes:[],variance:null});
const parameterDetails = declaration => declaration.genericParameters ?? declaration.generic.map(plainParameter);

// Match by position: partial methods may rename their type parameters.
function mergeParameterDetails(target,part,prepend = false) {
  if (!part.genericParameters) return;
  target.genericParameters = parameterDetails(target).map((parameter,i)=>{
    const other = part.genericParameters[i];
    const attrs = prepend ? [...other.attributes,...parameter.attributes] : [...parameter.attributes,...other.attributes];
    return {...parameter,variance:parameter.variance ?? other.variance,attributes:attrs};
  });
}

// A compact lexical owner keeps lookup independent of the order in which
// partial declarations merge, without introducing cycles in the syntax tree.
function lexicalOwner(cls) {
  const {sourcePath,usings,namespace,declaringType,declaringArities,name,generic} = cls;
  return {sourcePath,usings,namespace,declaringType,declaringArities,name,generic};
}

export function assignMemberScope(cls) {
  const lexical = lexicalOwner(cls);
  for (const member of [...cls.methods,...cls.fields]) {
    if (cls.sourcePath !== undefined) member.sourcePath = cls.sourcePath;
    member.lexical = lexical;
  }
}

// An explicit member can replace a positional property or hide a class
// primary parameter. Keep its initializer and the original constructor
// signature, but suppress the generated storage and assignment together.
function reconcilePrimaryMembers(cls) {
  const ctor = cls.methods.find(m=>m.primary);
  if (!ctor || cls.fields.length <= ctor.params.length) return;
  const supplied = new Set();
  for (const field of cls.fields) {
    if (!field.primary && !field.static && !field.explicitInterface && !field.parameters)
      supplied.add(field.name);
  }
  if (!ctor.params.some(name=>supplied.has(name))) return;
  cls.fields = cls.fields.filter(f=>!f.primary || !supplied.has(f.name));
  ctor.body.items = ctor.body.items.filter((_,index)=>!supplied.has(ctor.params[index]));
}

// Accessibility and type-wide modifiers may appear on only one part.
// An unsafe context belongs to the source part where it is written.
const sharedModifiers = new Set(['public','private','internal','protected','abstract','sealed',
  'static','readonly','ref','closed','new']);
function mergeTypeModifiers(first,part) {
  for (const modifier of part.modifiers ?? []) {
    if (!sharedModifiers.has(modifier)) continue;
    const modifiers = first.modifiers ??= [];
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  if (part.static) first.static = true;
  if (part.closed) first.closed = true;
}

// Each part may list interfaces. Only the leading entry of a part can
// name a base class. Prefer an explicit primary base initializer or a known
// class over an interface, without guessing from a naming convention.
function partialBaseSelector(classes) {
  let kinds;
  function kind(part) {
    if (!kinds) {
      kinds = new Map();
      for (const type of classes) {
        const path = [type.namespace,type.declaringType,type.name].filter(Boolean).join('.');
        for (const name of [path,type.name]) {
          const key = name+'~'+type.generic.length;
          kinds.set(key,kinds.has(key) && kinds.get(key)!==type.kind ? null : type.kind);
        }
      }
    }
    const owner = part.baseLexical ?? part;
    let name = part.base;
    const root = name.split(/[.<]/,1)[0];
    const alias = owner.usings.findLast(u=>u.alias===root);
    if (alias) name = alias.name+name.slice(root.length);
    // Look up the leaf, not the containing type in Outer<T>.Nested<U>.
    let path = '', arity = 0, depth = 0;
    for (let i=0;i<name.length;i++) {
      if (name[i]==='<') {
        if (!depth) arity = shortArity(name,i);
        depth++;
      } else if (name[i]==='>') depth--;
      else if (!depth) {
        if (name[i]==='.') arity = 0;
        path += name[i];
      }
    }
    return kinds.get(path.replace(/^global::/,'')+'~'+arity);
  }
  const initialized = cls=>cls.methods.some(m=>m.primary && m.initializer?.target==='base');
  return (first,part)=>{
    if (!part.base) return false;
    if (!first.base) return true;
    if (!['class','record'].includes(first.kind) || first.recordStruct) return false;
    if (initialized(part)) return true;
    return kind(first)==='interface' && ['class','record'].includes(kind(part)) && !initialized(first);
  };
}

export function mergePartials(classes) {
  const partials = new Map(), aliases = new WeakMap();
  const useBase = partialBaseSelector(classes);
  const merged = classes.filter(cls => {
    if (!cls.partial) return true;
    const key = JSON.stringify([cls.fileLocal && cls.sourcePath,cls.namespace,cls.declaringType,cls.declaringArities,cls.name,cls.generic.length]);
    const first = partials.get(key);
    if (!first) { partials.set(key,cls); return true; }
    if (first.kind !== cls.kind) throw new SyntaxError('Conflicting partial declarations of ' + cls.name);
    // A single source string may reopen a namespace with different aliases.
    if (cls.sourcePath === undefined && first.usings !== cls.usings) assignMemberScope(cls);
    if (useBase(first,cls)) {
      first.base = cls.base;
      if (first.usings !== cls.usings) first.baseLexical = lexicalOwner(cls);
      else delete first.baseLexical;
    }
    mergeTypeModifiers(first,cls);
    if (cls.topLevel) first.topLevel = true;
    if (cls.attributes?.length) (first.attributes ??= []).push(...cls.attributes);
    mergeParameterDetails(first,cls);
    first.constraints.push(...cls.constraints);
    if (cls.caseTypes) {
      if (first.caseTypes) throw new SyntaxError('Duplicate union case list for ' + cls.name);
      first.caseTypes = cls.caseTypes;
    }
    if (cls.methods.some(m=>m.primary) && first.methods.some(m=>m.primary))
      throw new SyntaxError('Duplicate primary constructor for ' + cls.name);
    first.bases.push(...cls.bases);
    first.fields.push(...cls.fields);
    first.methods.push(...cls.methods);
    if (cls.extensions) (first.extensions ??= []).push(...cls.extensions);
    return false;
  });
  const resolveShort = partialTypeNames(merged);
  for (const cls of partials.values()) {
    cls.constraints = uniqueConstraints(cls.constraints);
    const signature = member=>partialSignature(member,cls,aliases,resolveShort);
    cls.fields = combineMembers(cls.fields,signature,field => field.get || field.set || field.add || field.remove,cls);
    cls.methods = combineMembers(cls.methods,signature,method => method.body);
  }
  for (const cls of merged) if (cls.fields.length > 1) reconcilePrimaryMembers(cls);
  return merged;
}

// Partial declarations can repeat the same constraints or specify them on
// only one part. Preserve source order without checking semantic consistency.
function uniqueConstraints(clauses) {
  const grouped = new Map();
  for (const {parameter,types} of clauses) {
    if (!grouped.has(parameter)) grouped.set(parameter,new Set());
    for (const name of types) grouped.get(parameter).add(name);
  }
  return Array.from(grouped,([parameter,types])=>({parameter,types:[...types]}));
}

function mergeAttributes(target,source) {
  if (source.attributes?.length)
    target.attributes = [...source.attributes,...(target.attributes ?? [])];
}

// C# predefined type spellings for matching partial declarations. Keep
// unqualified names such as Int32 available to user-defined types.
const predefined = new Map([
  ['System.Boolean','bool'],['System.Char','char'],['System.String','string'],
  ['System.Byte','byte'],['System.SByte','sbyte'],['System.Int16','short'],['System.UInt16','ushort'],
  ['System.Int32','int'],['System.UInt32','uint'],['System.Int64','long'],['System.UInt64','ulong'],
  ['System.IntPtr','nint'],['System.UIntPtr','nuint'],['System.Single','float'],['System.Double','double'],
  ['System.Decimal','decimal'],['System.Object','object'],['dynamic','object']
]);

// Resolve only the CLR short names that can affect signature matching.
// Imports are lexical: an inner namespace's using System can take precedence
// over a type in an enclosing namespace, but not a type in its own scope.
const systemNames = new Set([...predefined.keys()].filter(n=>n.startsWith('System.')).map(n=>n.slice(7)));
const predefinedKeywords = new Set(predefined.values());
const collectionArities = new Map([
  ['List',1],['IList',1],['IReadOnlyList',1],['IEnumerable',1],['IEnumerator',1],
  ['ICollection',1],['IReadOnlyCollection',1],['HashSet',1],['ISet',1],['IReadOnlySet',1],
  ['Queue',1],['Stack',1],['Dictionary',2],['IDictionary',2],['IReadOnlyDictionary',2],['KeyValuePair',2]
]);
function importedNamespace(name,arity) {
  if (!arity) return systemNames.has(name) ? 'System' : undefined;
  if ((name==='Nullable' || name==='Span' || name==='ReadOnlySpan') && arity===1 ||
      name==='ValueTuple' && arity<=8 || name==='Func' && arity<=17 || name==='Action' && arity<=16)
    return 'System';
  if (collectionArities.get(name)===arity) return 'System.Collections.Generic';
}

// Only commas at the outermost level separate generic arguments.
function shortArity(source,start) {
  if (source[start]!=='<') return 0;
  let arity = 1, depth = 1;
  for (let i=start+1;i<source.length && depth;i++) {
    const c = source[i];
    if (c==='<' || c==='(' || c==='[') depth++;
    else if (c==='>' || c===')' || c===']') depth--;
    else if (c===',' && depth===1) arity++;
  }
  return arity;
}

function partialTypeNames(classes) {
  const cache = new WeakMap(), groups = new WeakMap();
  let declared;
  const segment = (name,arity)=>arity ? name+'~'+arity : name;
  const join = (prefix,name)=>prefix ? prefix+'.'+name : name;
  function container(cls) {
    const parent = cls.declaringType?.split('.').map((name,i)=>segment(name,cls.declaringArities[i]));
    return parent ? join(cls.namespace,parent.join('.')) : cls.namespace;
  }
  function index() {
    declared = new Map();
    function add(key,cls) {
      if (!declared.has(key)) declared.set(key,new Set());
      declared.get(key).add(cls.fileLocal ? cls.sourcePath : null);
    }
    for (const cls of classes) {
      if (importedNamespace(cls.name,cls.arity))
        add(join(container(cls),segment(cls.name,cls.arity)),cls);
      for (const param of cls.generic) if (systemNames.has(param))
        add(join(join(container(cls),segment(cls.name,cls.arity)),param),cls);
    }
  }
  function resolve(name,key,namespace,scope,imports) {
    if (!declared) index();
    const shadows = prefix=>{
      const paths = declared.get(join(prefix,key));
      return paths && (paths.has(null) || paths.has(scope.sourcePath));
    };
    let level = join(container(scope),segment(scope.name,scope.generic.length));
    while (level.length > scope.namespace.length) {
      if (shadows(level)) return name;
      level = level.slice(0,Math.max(0,level.lastIndexOf('.')));
    }
    for (;;) {
      if (shadows(level)) return name;
      const paths = imports.get(level);
      if (paths) {
        // A script type from another import either shadows an outer
        // import or makes a same-level short name ambiguous.
        for (const path of paths.keys()) if (shadows(path)) return name;
        if (paths.get(namespace)) return namespace+'.'+name;
      }
      if (!level) return name;
      level = level.slice(0,Math.max(0,level.lastIndexOf('.')));
    }
  }
  return (name,scope,source,start)=>{
    if (!systemNames.has(name) && !importedNamespace(name,1) && !collectionArities.has(name))
      return name;
    const arity = shortArity(source,start);
    const namespace = importedNamespace(name,arity);
    if (!namespace) return name;
    let imports = groups.get(scope.usings);
    if (!imports) {
      groups.set(scope.usings,imports = new Map());
      for (const u of scope.usings) if (!u.alias) {
        if (!imports.has(u.namespace)) imports.set(u.namespace,new Map());
        const paths = imports.get(u.namespace);
        // A static import can contribute nested types but cannot import a
        // CLR namespace. Keep its path only for the shadowing check.
        if (!u.static || !paths.has(u.name)) paths.set(u.name,!u.static);
      }
    }
    if (!imports.size) return name;
    let names = cache.get(scope);
    if (!names) cache.set(scope,names = new Map());
    const key = segment(name,arity);
    if (!names.has(key)) names.set(key,resolve(name,key,namespace,scope,imports));
    return names.get(key);
  };
}

const typeToken = /((?:global::)?[\p{L}\p{N}\p{M}\p{Pc}.]+|\[,*\])(\??)/gu;

// On an unconstrained T (and on a reference-constrained T) the '?' is
// only an annotation. A struct or unmanaged constraint instead makes T?
// a distinct System.Nullable<T> overload.
function valueConstrained(declaration,name) {
  return declaration.constraints?.some(c=>c.parameter===name &&
    (c.types.includes('struct') || c.types.includes('unmanaged')));
}

function nullableSignature(type) {
  if (!type.includes('System.Nullable<')) return type;
  const nested = [];
  return type.replace(/[\p{L}\p{N}\p{M}\p{Pc}.]+<?|[<>]/gu,token=>{
    if (token === '>') return nested.pop() ? '?' : token;
    if (!token.endsWith('<')) return token;
    const nullable = token === 'System.Nullable<';
    nested.push(nullable);
    return nullable ? '' : token;
  });
}

// Partial declarations can mix tuple syntax and System.ValueTuple. Insert
// the nested TRest argument after each group of seven elements. Commas in
// generic arguments or multidimensional array ranks belong to that type.
function tupleSignature(type) {
  if (!type.includes('(')) return type;
  const stack = [];
  return type.replace(/[()<>,]|\[,*\]/g,token=>{
    if (token === '(') { stack.push(1); return 'System.ValueTuple<'; }
    if (token === '<') stack.push(0);
    if (token === '>') stack.pop();
    if (token === ')') return '>'.repeat(Math.ceil(stack.pop()/7));
    if (token === ',' && stack.at(-1) && stack[stack.length-1]++ % 7 === 0)
      return ',System.ValueTuple<';
    return token;
  });
}

function partialSignature(member,owner,aliases,resolveShort) {
  const scope = member.lexical ?? owner;
  const usings = scope.usings;
  let imports = aliases.get(usings);
  if (!imports && usings) {
    aliases.set(usings,imports = new Map());
    for (const u of usings) if (u.alias) imports.set(u.alias,u.name);
  }
  // Remove annotations on known reference types, preserving nullable values.
  const token = (text,name,nullable,offset,source)=>{
    if (name[0] === '[') return name;
    const absolute = name.startsWith('global::');
    if (absolute) name = name.slice(8);
    if (!absolute) {
      // An alias or type parameter named List has arity zero and cannot
      // bind the generic name List<int>. A namespace alias still qualifies it.
      const constructed = source[offset+text.length] === '<';
      const position = constructed ? -1 : member.generic?.indexOf(name);
      if (position >= 0)
        return '$' + position + (nullable && valueConstrained(member,name) ? '?' : '');
      if (!constructed && owner.generic.includes(name))
        return name + (nullable && valueConstrained(owner,name) ? '?' : '');
      const root = imports?.size && name.split('.',1)[0];
      if (root && (!constructed || root!==name) && imports.has(root))
        name = imports.get(root) + name.slice(root.length);
      else name = resolveShort(name,scope,source,offset+text.length);
    }
    const normalized = predefined.get(name) ?? name;
    return normalized === 'string' || normalized === 'object' ? normalized : normalized + nullable;
  };
  const types = member.parameters?.map(p=>[tupleSignature(nullableSignature(p.type.replace(typeToken,token))),p.modifier]);
  return JSON.stringify([member.name,member.generic?.length,types]);
}

function partialConstraints(member,implementation) {
  const names = new Map(member.generic.map((name,i)=>[name,implementation.generic[i]]));
  return member.constraints.map(({parameter,types})=>({
    parameter:names.get(parameter) ?? parameter,
    types:types.map(type=>type.replace(typeToken,(_,name,nullable)=>(names.get(name) ?? name) + nullable))
  }));
}

function combineMembers(members,signature,hasBody,owner) {
  if (!members.some(m => m.partial)) return members;
  // An extern declaration is the implementing part even without a body.
  const implemented = m => hasBody(m) || m.modifiers?.includes('extern');
  const implementations = new Map(members.filter(m => m.partial && implemented(m)).map(m=>[signature(m),m]));
  const replacements = new Map();
  for (const member of members) {
    if (!member.partial || implemented(member)) continue;
    const implementation = implementations.get(signature(member));
    if (!implementation) continue;
    replacements.set(member,null);
    mergeAttributes(implementation,member);
    // Either part can supply a field-backed property's initializer. Its
    // imports are independent of the file that contains the accessors.
    if (member.hasInitializer && !implementation.hasInitializer) {
      implementation.hasInitializer = true;
      implementation.init = member.init;
      if (member.lexical !== implementation.lexical)
        implementation.initializerLexical = member.lexical ?? lexicalOwner(owner);
      // Initializers execute in source order at the part that supplies
      // them, even if an accessor body was written before that part.
      replacements.set(member,implementation);
      replacements.set(implementation,null);
    }
    for (const [key,accessor] of Object.entries(member.accessors ?? {})) {
      // An expression-bodied property has a getter without an accessor list.
      if (!accessor.attributes.length) continue;
      const accessors = implementation.accessors ??= {};
      mergeAttributes(accessors[key] ??= {modifiers:[]},accessor);
    }
    // The defining declaration controls optional arguments. Keep the
    // implementing parameter names for references inside its body.
    member.parameters?.forEach((parameter,i)=>{
      const target = implementation.parameters[i];
      if (target.name !== parameter.name) target.definitionName = parameter.name;
      // A matched keyword on the defining side is unambiguous. Retain it
      // for binding when the body used an imported short name or alias.
      if (predefinedKeywords.has(parameter.type) && systemNames.has(target.type))
        target.type = parameter.type;
      // The binder understands tuple syntax. Keep it when the implementing
      // part names the exact underlying type, respecting renamed parameters.
      if (parameter.type.includes('(') && target.type.includes('ValueTuple<')) {
        const tuple = parameter.type.replace(typeToken,(text,name,nullable)=>{
          const index = member.generic?.indexOf(name);
          return index >= 0 ? implementation.generic[index]+nullable : text;
        });
        const underlying = tupleSignature(tuple);
        if (underlying === target.type || underlying.replaceAll('System.ValueTuple<','ValueTuple<') === target.type)
          target.type = tuple;
      }
      target.init = parameter.init;
      mergeAttributes(target,parameter);
    });
    mergeParameterDetails(implementation,member,true);
    if (member.constraints?.length)
      implementation.constraints = uniqueConstraints([...partialConstraints(member,implementation),...implementation.constraints]);
  }
  return members.flatMap(member=>replacements.has(member) ? replacements.get(member) ?? [] : member);
}
