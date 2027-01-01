import './sizes.css';

const metrics = [['min','Minified'],['gzip','gzip'],['brotli','Brotli'],['zstd','Zstd']];
const kib = bytes=>bytes>0 && bytes<102.4 ? '<0.1' : (bytes/1024).toFixed(1);
const exact = bytes=>bytes.toLocaleString('en-US')+' bytes';

function node(tag,text,className) {
  const el = document.createElement(tag);
  if (text!==undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function sizeTable(rows,title) {
  const table = node('table');
  table.setAttribute('aria-label',title+' sizes in KiB');
  const heading = table.createTHead().insertRow();
  for (const label of [title,...metrics.map(([,label])=>label)]) {
    const th = node('th',label);
    th.scope = 'col';
    heading.append(th);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    if (row.group==='total') tr.className = 'bundle-total';
    const th = node('th',row.name);
    th.scope = 'row';
    tr.append(th);
    for (const [key,label] of metrics) {
      const td = tr.insertCell();
      td.dataset.label = label;
      td.title = exact(row[key]);
      td.textContent = kib(row[key]);
    }
  }
  return table;
}

export function renderSizes(element,report) {
  const entries = report.rows.filter(row=>row.group==='entry');
  const core = entries.find(row=>row.name==='Interpreter') ?? entries[0];
  const optional = report.rows.filter(row=>row.group==='optional');
  const totals = report.rows.filter(row=>row.group==='total');
  element.classList.add('bundle-sizes');
  if (!core) {
    element.textContent = 'Build sizes are unavailable.';
    return;
  }

  const chart = node('div',undefined,'bundle-chart');
  const highlight = node('div',undefined,'bundle-highlight');
  highlight.setAttribute('aria-live','polite');
  highlight.setAttribute('aria-atomic','true');
  const controls = node('div',undefined,'bundle-bars');
  controls.setAttribute('role','group');
  controls.setAttribute('aria-label','Highlight a compression format');
  chart.append(highlight,controls);
  const table = sizeTable([...entries,...totals],'Entry point');
  const note = node('p','Sizes in KiB. Each entry includes its dependencies. The full build counts shared files once.');
  element.replaceChildren(chart,table,note);

  const list = sizeTable(optional,'Module');
  if (optional.length) {
    const details = node('details');
    const summary = node('summary','Optional modules');
    summary.append(node('small',String(optional.length)));
    details.append(summary,node('p','Each row shows the extra download after the interpreter loads. Modules can share files, so adding rows can overestimate the download.'),list);
    element.append(details);
  }
  const modules = optional.map((row,i)=>({row,tr:list.rows[i+1]}));
  function select(key,label) {
    const amount = core[key];
    const difference = core.min ? Math.round((1-amount/core.min)*100) : 0;
    const value = node('strong',kib(amount));
    value.title = exact(amount);
    value.append(node('small',' KiB'));
    highlight.replaceChildren(node('h3',core.name+' · '+label),value,node('p',
      key==='min' ? 'Before compression' : Math.abs(difference)+'% '+(difference<0 ? 'larger' : 'smaller')+' than minified'));
    for (const button of controls.children)
      button.setAttribute('aria-pressed',String(button.dataset.key===key));
    const column = metrics.findIndex(([metric])=>metric===key)+1;
    for (const target of [table,list]) {
      for (const row of target.rows) {
        row.querySelector('.bundle-current')?.classList.remove('bundle-current');
        row.cells[column].classList.add('bundle-current');
      }
    }
    list.querySelector('[aria-sort]')?.removeAttribute('aria-sort');
    list.rows[0].cells[column].setAttribute('aria-sort','descending');
    modules.sort((a,b)=>b.row[key]-a.row[key] || a.row.name.localeCompare(b.row.name));
    for (const {tr} of modules) list.tBodies[0].append(tr);
  }
  const max = Math.max(1,...metrics.map(([key])=>core[key]));
  for (const [key,label] of metrics) {
    const button = node('button');
    button.type = 'button';
    button.dataset.key = key;
    button.title = exact(core[key]);
    const track = node('span',undefined,'bundle-track');
    const bar = node('span');
    bar.style.width = core[key]/max*100+'%';
    track.append(bar);
    button.append(node('span',label),track,node('span',kib(core[key])+' KiB'));
    button.addEventListener('click',()=>select(key,label));
    controls.append(button);
  }
  select('brotli','Brotli');
}
