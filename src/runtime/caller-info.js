const siteTag = Symbol.for('csharp.caller');
const hintsTag = Symbol.for('csharp.hints');

// Keep the declaration seen by the caller. An interface implementation or
// virtual override can have different parameter names and attributes.
export function callerInfo(args,parameters) {
  const site = args[siteTag];
  if (site) return {site,parameters,hints:args[hintsTag]};
}

function argumentText(caller,conversions,name) {
  if (typeof name !== 'string' || !caller.hints) return;
  if (!caller.texts) {
    caller.texts = new Map();
    for (let i=0;i<conversions.length;i++) {
      const parameter = caller.parameters[conversions[i].index];
      const key = parameter.definitionName ?? parameter.name;
      if (!caller.texts.has(key)) caller.texts.set(key,caller.hints[i]?.callerText);
    }
  }
  return caller.texts.get(name);
}

// Caller information substitutes an omitted optional default after overload
// resolution. A host invocation has no C# call site and uses normal defaults.
export function callerDefault(selection,index) {
  const {caller,conversions} = selection;
  const attrs = caller?.parameters[index]?.attributes;
  if (!attrs?.length) return;
  let member = false, file = false, expression;
  for (const attr of attrs) {
    const name = (attr.aliasTarget ?? attr.name).replace(/^global::/,'')
      .replace(/^System\.Runtime\.CompilerServices\./,'').replace(/Attribute$/,'');
    switch (name) {
      case 'CallerLineNumber': return caller.site.line;
      case 'CallerFilePath': file = true; break;
      case 'CallerMemberName': member = true; break;
      case 'CallerArgumentExpression':
        if (attr.args?.[0]?.kind === 'literal') expression = attr.args[0].value;
        break;
    }
  }
  if (file) return caller.site.sourcePath;
  if (member) return caller.site.memberName;
  return argumentText(caller,conversions,expression);
}
