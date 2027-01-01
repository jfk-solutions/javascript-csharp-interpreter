import fixtureURL from '../test/fixtures/ManagedFixture.dll?url&no-inline';

const source = `class Controller {
    public void Update() {
        var scale = new Scale(2);
        Meter.Value = scale.Apply(Meter.Value);
    }
}`;

const providerSource = `using System.IO;
class Recorder {
    public void Save(int value) {
        File.WriteAllText("/meter.txt", value.ToString());
    }
}`;

function providerSnippet(value) {
  return `import { CSharpInterpreter } from './src/index.js';
import { MemoryFileSystemProvider } from './src/providers/memory.js';

const filesystem = new MemoryFileSystemProvider();
const engine = new CSharpInterpreter({ providers: { filesystem } });
const script = await engine.createAsync(\`
${providerSource}\`, 'Recorder');

try {
  await script.invoke('Save', ${value});
  const changes = await script.flush();
  const bytes = new Map(filesystem.load()).get('/meter.txt');
  console.log(changes, new TextDecoder().decode(bytes));
} finally {
  script.dispose();
}`;
}

function managedSnippet(value) {
  return `import { readFile } from 'node:fs/promises';
import { loadAssembly } from './src/managed/index.js';

const bytes = await readFile('test/fixtures/ManagedFixture.dll');
const assembly = loadAssembly(bytes);

try {
  const type = 'Samples.Calculator';
  const add = assembly.bind(type, 'Add', ['int', 'int']);
  console.log(add(${value}, 30)); // ${value+30}
} finally {
  assembly.dispose();
}`;
}

async function runManaged(value) {
  const [{loadAssembly},response]=await Promise.all([
    import('../src/managed/index.js'),
    fetch(fixtureURL)
  ]);
  if (!response.ok) throw new Error('Unable to load ManagedFixture.dll (HTTP '+response.status+').');
  const assembly=loadAssembly(new Uint8Array(await response.arrayBuffer()));
  try {
    const add=assembly.bind('Samples.Calculator','Add',['int','int']);
    return `Add(${value}, 30) → ${add(value,30)}`;
  } finally { assembly.dispose(); }
}

function snippet(value) {
  return `import { CSharpInterpreter } from './src/index.js';

const meter = { Value: ${value} };
const engine = new CSharpInterpreter({
  globals: { Meter: meter },
  classes: {
    Scale: factor => ({ Apply: n => n * factor })
  }
});

const script = engine.create(\`
${source}\`, 'Controller');

try {
  script.invoke('Update');
  console.log(meter.Value); // ${value*2}
} finally {
  script.dispose();
}`;
}

export function integration() {
  document.querySelector('#managed-download').href=fixtureURL;
  const meter = document.querySelector('#meter');
  const code = document.querySelector('#host');
  const result = document.querySelector('#result');
  const copy = document.querySelector('#copy-host');
  const run = document.querySelector('#execute');
  const buttons = document.querySelectorAll('.integration-switch button');
  const examples=[
    {label:'Meter.Value',intro:'#objects-intro',snippet,run:runObjects},
    {label:'Reading',intro:'#provider-intro',snippet:providerSnippet,run:runProvider},
    {label:'n',intro:'#managed-intro',snippet:managedSnippet,run:runManaged}
  ];
  let active=examples[0], filesystem;
  buttons.forEach((button,index)=>{
    button.onclick=()=>{
      active=examples[index];
      buttons.forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
      for (const example of examples) document.querySelector(example.intro).hidden=example!==active;
      document.querySelector('#meter-label').textContent=active.label;
      highlight();
      code.scrollLeft=0;
    };
  });
  function highlight() {
    const value = meter.valueAsNumber;
    result.textContent='';
    copy.disabled=run.disabled=!meter.value || !meter.validity.valid;
    result.toggleAttribute('data-error',run.disabled);
    if (run.disabled) {
      result.textContent='Enter an integer from −10000 to 10000.';
      return;
    }
    const text=active.snippet(value);
    const tokens=/(\/\/[^\n]*|'[^']*'|"[^"]*"|\b(?:new|import|from|const|try|finally|class|public|void|var|await|using|int)\b|\b\d+\b|\b[A-Z]\w*\b)/g;
    code.replaceChildren(...text.split(tokens).map((token,i)=>{
      if (!(i%2)) return document.createTextNode(token);
      const el=document.createElement('span');
      el.textContent=token;
      el.className=token.startsWith('//')?'comment':/^['"]/.test(token)?'str':/^[A-Z0-9]/.test(token)?'obj':'key';
      return el;
    }));
  }
  meter.oninput=highlight;
  highlight();
  async function runObjects(value) {
    const {CSharpInterpreter}=await import('../src/index.js');
    const data={Value:value};
    const engine=new CSharpInterpreter({
      globals:{Meter:data},
      classes:{Scale:factor=>({Apply:n=>n*factor})}
    });
    const instance=engine.create(source,'Controller');
    try {
      instance.invoke('Update');
      return 'Meter.Value → '+data.Value;
    } finally { instance.dispose(); }
  }
  async function runProvider(value) {
    const {CSharpInterpreter}=await import('../src/index.js');
    const {MemoryFileSystemProvider}=await import('../src/providers/memory.js');
    // Keep only the committed files between runs. Each script starts fresh.
    filesystem ??= new MemoryFileSystemProvider();
    const engine=new CSharpInterpreter({providers:{filesystem}});
    const script=await engine.createAsync(providerSource,'Recorder');
    try {
      await script.invoke('Save',value);
      const count=await script.flush();
      const bytes=new Map(filesystem.load()).get('/meter.txt');
      return `/meter.txt → ${new TextDecoder().decode(bytes)} · ${count} ${count===1?'write':'writes'}`;
    } finally { script.dispose(); }
  }
  run.onclick=async ()=>{
    if (run.disabled) return;
    const value=meter.valueAsNumber;
    for (const control of [meter,run,...buttons]) control.disabled=true;
    result.removeAttribute('data-error');
    result.textContent='Running…';
    try {
      result.textContent=await active.run(value);
    } catch (error) {
      result.setAttribute('data-error','');
      result.textContent=error.message;
    } finally {
      for (const control of [meter,run,...buttons]) control.disabled=false;
    }
  };
  copy.onclick=async ()=>{
    const label=copy.querySelector('span');
    try {
      await navigator.clipboard.writeText(code.textContent);
      label.textContent='Copied';
    } catch {
      const selection=window.getSelection();
      selection.selectAllChildren(code);
      label.textContent='Press Ctrl+C';
    }
    setTimeout(()=>label.textContent='Copy',1800);
  };
}
