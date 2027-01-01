export function fail(code,owner,message,node) {
  const error = new SyntaxError(code+': '+message);
  error.code = code;
  if (owner.sourcePath) error.sourcePath = owner.sourcePath;
  if (node?.location) error.location = Object.freeze({...node.location});
  throw error;
}
