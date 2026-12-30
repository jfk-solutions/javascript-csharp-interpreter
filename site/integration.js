const source = `class Controller {
    public void Update() {
        var scale = new Scale(2);
        Meter.Value = scale.Apply(Meter.Value);
    }
}`;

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
  const meter = document.querySelector('#meter');
  const code = document.querySelector('#host');
  const result = document.querySelector('#result');
  const copy = document.querySelector('#copy-host');
  const run = document.querySelector('#execute');
  function highlight() {
    const value = meter.valueAsNumber;
    result.textContent='';
    copy.disabled=run.disabled=!meter.value || !meter.validity.valid;
    if (run.disabled) {
      result.textContent='Enter an integer from −10000 to 10000.';
      return;
    }
    const text=snippet(value);
    const tokens=/(\/\/[^\n]*|'[^']*'|\b(?:new|import|from|const|try|finally|class|public|void|var)\b|\b\d+\b|\b[A-Z]\w*\b)/g;
    code.replaceChildren(...text.split(tokens).map((token,i)=>{
      if (!(i%2)) return document.createTextNode(token);
      const el=document.createElement('span');
      el.textContent=token;
      el.className=token.startsWith('//')?'comment':token.startsWith("'")?'str':/^[A-Z0-9]/.test(token)?'obj':'key';
      return el;
    }));
  }
  meter.oninput=highlight;
  highlight();
  run.onclick=async ()=>{
    if (run.disabled) return;
    const {CSharpInterpreter}=await import('../src/index.js');
    const data={Value:meter.valueAsNumber};
    const engine=new CSharpInterpreter({
      globals:{Meter:data},
      classes:{Scale:factor=>({Apply:n=>n*factor})}
    });
    const instance=engine.create(source,'Controller');
    try {
      instance.invoke('Update');
      result.textContent='Meter.Value → '+data.Value;
    } finally { instance.dispose(); }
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
