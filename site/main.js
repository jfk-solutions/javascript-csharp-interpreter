import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './style.css';
import { sculpture } from './sculpture.js';
import { initPlayground } from './playground.js';
import { catalog } from './catalog.js';
import { integration } from './integration.js';
import { renderSizes } from './sizes.js';

const $ = id=>document.getElementById(id);
const paths = {
  code:'M7 6l-6 6 6 6m10-12 6 6-6 6M14 3l-4 18',
  book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  terminal:'M4 5l7 7-7 7m9-1h8',
  reset:'M4 4v6h6M4 10a8 8 0 1 1 1 7',
  copy:'M8 8h13v13H8zM15 5V3H3v12h2',
  play:'M6 4l13 8-13 8z', stop:'M5 5h14v14H5z', pause:'M6 5h3v14H6zM15 5h3v14h-3z',
  external:'M5 19L19 5M6 5h13v13', down:'M6 9l6 6 6-6',
  search:'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0zm-2 6 6 6',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3',
  github:'M12 1a11 11 0 0 0-3.48 21.44c.55.1.75-.24.75-.53v-2.05c-3.06.66-3.7-1.3-3.7-1.3-.5-1.28-1.23-1.62-1.23-1.62-1-.68.08-.67.08-.67 1.1.08 1.68 1.14 1.68 1.14.99 1.68 2.58 1.2 3.2.91.1-.71.39-1.2.7-1.47-2.44-.28-5-1.22-5-5.44 0-1.2.43-2.18 1.13-2.95-.11-.28-.49-1.4.11-2.91 0 0 .92-.3 3.03 1.13a10.5 10.5 0 0 1 5.51 0c2.1-1.43 3.02-1.13 3.02-1.13.6 1.51.23 2.63.12 2.91a4.25 4.25 0 0 1 1.13 2.95c0 4.23-2.58 5.16-5.03 5.43.4.34.75 1.01.75 2.04v3.03c0 .29.2.64.76.53A11 11 0 0 0 12 1Z'
};
function icon(name) {
  const filled = ['play','pause','stop','github'].includes(name);
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="${filled?'currentColor':'none'}" stroke="currentColor" stroke-width="${name==='github'?0:1.75}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}
document.querySelectorAll('[data-icon]').forEach(el=>el.outerHTML=icon(el.dataset.icon));
sculpture(document.querySelector('canvas'),$('motion'),icon);
integration();
initPlayground().catch(error=>{ $('status').textContent='Editor unavailable'; $('output').textContent=error.message; });

const counts = Object.values(__CHECKS__);
const total = counts.reduce((sum,n)=>sum+n,0);
$('total').textContent = total;
const syntaxCount = __CHECKS__['Language syntax'];
for (const [key,n] of [['syntax',syntaxCount],['execution',total-syntaxCount]]) {
  $(key).textContent=n;
  $(key).parentElement.nextElementSibling.firstElementChild.style.width=n/total*100+'%';
}
for (const [name,n] of Object.entries(__CHECKS__)) {
  const row = document.createElement('div');
  row.innerHTML = `<span>${name}</span><div class="track"><div style="width:${n/Math.max(...counts)*100}%"></div></div><strong>${n}</strong>`;
  $('groups').append(row);
}
const observer = new IntersectionObserver(([entry])=>{
  if (entry.isIntersecting) {
    entry.target.classList.add('visible');
    observer.disconnect();
  }
});
observer.observe(document.querySelector('.charts'));

function element(tag,text) {
  const el=document.createElement(tag);
  el.textContent=text;
  return el;
}
function render() {
  const query=$('filter').value.trim().toLowerCase();
  const matches = text=>text.toLowerCase().includes(query);
  const items = [];
  let count=0;
  for (const ns of catalog) {
    if (namespace && query===namespace.toLowerCase() && ns.name!==namespace) continue;
    const types=ns.types.filter(type=>matches(ns.name)||matches(type.name)||type.members.some(matches));
    if (!types.length) continue;
    count+=types.length;
    const group=document.createElement('details');
    group.open=!!query;
    const heading=element('summary',ns.name);
    const tag=element('small',ns.unavailable?'Unavailable':ns.builtin||ns.name==='System'?'Built in':'On demand');
    if (!ns.unavailable) tag.className='available';
    heading.append(tag);
    group.append(heading,element('p',ns.description));
    for (const type of types) {
      const row=document.createElement('div');
      row.className='type';
      const list=element('div','');
      for (const member of type.members) {
        const label=element('code',member);
        if (query && matches(member)) label.className='hit';
        list.append(label);
      }
      if (type.note) list.append(element('p',type.note));
      row.append(element('strong',type.name),list);
      group.append(row);
    }
    items.push(group);
  }
  $('count').textContent = query ? count+(count===1?' match':' matches') : catalog.filter(n=>!n.unavailable).length+' namespaces available';
  $('catalog').replaceChildren(...(items.length?items:[element('p','No results. Try String, Where or DateTime.')]));
}
$('filter').oninput=render;
const requested=new URLSearchParams(location.search).get('namespace');
const namespace=catalog.find(ns=>ns.name===requested)?.name;
if (namespace) $('filter').value=namespace;
renderSizes($('sizes'),__SIZES__);
render();
