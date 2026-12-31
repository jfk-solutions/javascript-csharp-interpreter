import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { parse } from '@jfk-solutions/javascript-csharp-interpreter/parser';

const directory = new URL('./syntax/',import.meta.url);
const files = (await readdir(directory)).filter(file=>/\.csx?$/.test(file)).sort();

test('contextual words in declarations, patterns and expressions', async ()=>{
  const {words,groups} = JSON.parse(await readFile(new URL('contextual.json',directory),'utf8'));
  for (const {contexts,escape} of groups) for (const context of contexts) for (const word of words.split(' ')) {
    const source = context.replaceAll('$',escape.includes(word) ? '@'+word : word);
    const {classes} = parse(source);
    const app = classes.find(c=>c.name === 'App');
    if (source.includes('(int number) {}'))
      assert.equal(classes.at(-1).methods[0]?.name,word,source);
    assert.ok(app?.methods.some(m=>m.name === 'Read'),source);
    if (source.startsWith('class App { int '+word+'('))
      assert.equal(app.methods[1].body.expr.kind,'call',source);
    if (source.includes('class App { System.Func<int>? Read(bool'))
      assert.equal(app.methods[0].body.expr.kind,'conditional',source);
  }
});

// Roslyn inventories the source grammar. The interpreter lowers some forms,
// e.g. queries and extension members, into ordinary calls and methods.
// Check the resulting declarations and representative nodes independently.
const fixtures = {
  'declarations-extensions.cs': ['Distance Helpers','record index assign'],
  'declarations-members.cs': ['ISlot Root Buffer','interface tuple call'],
  'declarations-namespaces.cs': ['NoteAttribute Catalog Page Entry Cell Migrate','delegate record typeof'],
  'declarations-operators.cs': ['INumber Count Bits','interface struct cast binary unary assign'],
  'declarations-parameters.cs': ['Packet Cursor Methods','struct unary assign'],
  'declarations-top-level.cs': ['Pair Program','function new call'],
  'declarations-types.cs': ['LocalTag Access Outcome Completed Failed Phase Starting Running Token Result Person MutablePoint RangePair Offset ConvertValue ReadAt ITransform Generator Node NodeGenerator','enum union record struct delegate interface'],
  'documentation.cs': ['Extensions','return member'],
  'expressions-collections.cs': ['Reading Samples','array tuple index range with typeof sizeof'],
  'expressions-functions.cs': ['Functions Pick Increment','delegate lambda out conditional'],
  'expressions-literals.cs': ['Literals','literal interpolate conditional'],
  'expressions-operators.cs': ['Operators Detail Measure SensorMeasure','assign throw unary cast switch relational discard'],
  'query-clauses.cs': ['QueryClauses','lambda call tuple'],
  'query-patterns.cs': ['Reading QueryPatterns','switch or and not property positional list slice'],
  'script.csx': ['Program','call member literal'],
  'statements-control.cs': ['StatementFlow','for foreach while do break continue label goto switch checked unchecked'],
  'statements-resources.cs': ['ResourceFlow Lease','using try lock throw function yield foreach'],
  'statements-top-level.cs': ['Session Program','using foreach function yield'],
  'trivia.cs': ['Sample Literals','interpolate throw if'],
  'unsafe-context.cs': ['ReferenceExpressions','sizeof typeof conditional'],
  'unsafe-functions.cs': ['DispatchTable','struct unary call'],
  'unsafe-memory.cs': ['Sample BufferExpressions','unsafe fixed stackalloc pointer'],
};

function checkFixture(file,unit) {
  const [names,required] = fixtures[file];
  assert.deepEqual(unit.classes.map(c=>c.name).sort(),names.split(' ').sort());
  const kinds = new Set(), calls = new Set(), seen = new WeakSet();
  const pending = [unit];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (node.kind) kinds.add(node.kind);
    if (node.kind === 'call' && node.callee.kind === 'member') calls.add(node.callee.name);
    for (const child of Object.values(node)) pending.push(child);
  }
  for (const kind of required.split(' ')) assert.ok(kinds.has(kind),'Missing AST kind ' + kind);

  const type = name=>unit.classes.find(c=>c.name === name);
  switch (file) {
    case 'declarations-types.cs':
      assert.deepEqual(type('Result').caseTypes,['T','Failed','(int,string)']);
      assert.ok(type('Outcome').closed && type('Phase').closed);
      break;
    case 'declarations-extensions.cs': {
      const methods = type('Helpers').methods;
      assert.deepEqual(methods.find(m=>m.name === 'set_this').params,['items','position','value']);
      assert.ok(methods.some(m=>m.name === 'get_this' && m.parameters[0].extension && m.params.length === 3));
      break;
    }
    case 'declarations-members.cs':
      assert.equal(type('Buffer').methods.find(m=>m.name === 'Map').explicitInterface,'ISlot<int>');
      assert.ok(type('Buffer').fields.find(f=>f.name === 'Published').remove);
      break;
    case 'declarations-namespaces.cs':
      assert.deepEqual(unit.assemblyAttributes.map(a=>a.target),['assembly','module']);
      assert.equal(type('Entry').declaringType,'Catalog.Page');
      assert.equal(type('Cell').namespace,'Syntax.Storage.Nested');
      break;
    case 'declarations-operators.cs':
      assert.ok(type('Bits').methods.some(m=>m.name === 'operator +' && m.checked));
      assert.ok(type('Bits').methods.some(m=>m.name === 'operator >>>=' && !m.static));
      break;
    case 'unsafe-functions.cs':
      assert.equal(type('DispatchTable').fields.find(f=>f.name === 'Forward').type,'delegate*<delegate*<int,int>,int,int>');
      break;
    case 'query-clauses.cs':
      for (const name of ['GroupJoin','SelectMany','GroupBy','ThenByDescending','Join','Where','Select'])
        assert.ok(calls.has(name),'Missing query call ' + name);
      break;
  }
}

test('malformed declarations and directives are rejected', async ()=>{
  const source = await readFile(new URL('recovery.invalid',directory),'utf8');
  assert.throws(()=>parse(source),SyntaxError);
  for (const line of source.split('\n').filter(line=>line.startsWith('    ')))
    assert.throws(()=>parse('class Broken {' + line + '}'),SyntaxError);
});
assert.deepEqual(files,Object.keys(fixtures).sort(),'Each syntax fixture needs its own AST expectations');
for (const file of files) {
  test('C# grammar: '+file,async ()=>{
    const source = await readFile(new URL(file,directory),'utf8');
    try {
      const unit = parse(source);
      checkFixture(file,unit);
    } catch (error) {
      const offset = error.message.match(/ at offset (\d+)/)?.[1];
      if (offset) {
        const lines=source.slice(0,Number(offset)).split(/\r?\n/);
        error.message = file+':'+lines.length+':'+(lines.at(-1).length+1)+' '+error.message;
      }
      throw error;
    }
  });
}
