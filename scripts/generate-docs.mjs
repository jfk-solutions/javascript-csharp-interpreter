import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {marked,Renderer} from 'marked';
import hljs from 'highlight.js';
import {catalog} from '../site/catalog.js';

const repository = 'https://github.com/jfk-solutions/javascript-csharp-interpreter';
const pages = [
  ['getting-started','Getting started','Essentials'],
  ['execution','How execution works','Essentials'],
  ['clr','CLR support','Essentials'],
  ['api','JavaScript API','Integration'],
  ['host','Host objects','Integration'],
  ['projects','Projects and sessions','Integration'],
  ['providers','Files and networking','Integration'],
  ['custom-providers','Build your own providers','Integration'],
  ['managed','Managed DLLs','Integration'],
  ['limits','Limits and diagnostics','Operations'],
  ['performance','Performance','Operations']
];
const escape = s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const plain = html=>html.replace(/<[^>]*>/g,'').trim();

function render([slug,title,group]) {
  const shared = ['providers','custom-providers','managed'].includes(slug);
  const input = (shared ? 'docs/' : 'site/guides/')+slug+'.md';
  let text = readFileSync(input,'utf8').replace(/^# [^\n]*\n/,'').trim();
  if (shared) text=text.replaceAll('](../',']('+repository+'/blob/main/')
    .replace(/\]\((custom-providers|providers)\.md(?=[#)])/g,'](../$1/');
  if (slug==='clr') {
    text+='\n\n## Namespace inventory\n\nThese counts come from the [runtime catalog](../../#runtime). Each entry represents a type with selected members. Counts do not indicate full compatibility.\n\n| Namespace | Types |\n|---|---:|\n';
    for (const ns of catalog.filter(n=>!n.unavailable).sort((a,b)=>a.name.localeCompare(b.name,'en')))
      text+='| [`'+ns.name+'`](../../?namespace='+encodeURIComponent(ns.name)+'#runtime) | '+ns.types.length+' |\n';
  }
  const renderer = new Renderer(), headings = [], ids = new Set();
  renderer.heading = function({tokens,depth}) {
    const html=this.parser.parseInline(tokens);
    const name=plain(html);
    const root=name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
    let id=root, n=2;
    while (ids.has(id)) id=root+'-'+n++;
    ids.add(id);
    if (depth===2) headings.push({id,name});
    return '<h'+depth+' id="'+id+'">'+html+'</h'+depth+'>';
  };
  renderer.code = function({text,lang}) {
    const language=lang || 'text';
    const code=hljs.getLanguage(language) ? hljs.highlight(text,{language}).value : escape(text);
    return '<div class="code-block"><div class="code-bar"><span>'+escape(language)+'</span><button class="copy" type="button">Copy</button></div><pre><code class="hljs">'+code+'</code></pre></div>';
  };
  const article = marked.parse(text,{renderer}).replaceAll('<table>','<div class="table-wrap"><table>').replaceAll('</table>','</table></div>');
  const lead=plain(article.split('</p>')[0]);
  const description=lead.length<=200 ? lead : lead.slice(0,197).replace(/\s+\S*$/,'')+'…';
  return {slug,title,group,headings,article,description};
}

function pageHtml(all,page,index) {
  const {slug,title,group,headings,article,description}=page;
  const sidebar = all.map((p,i)=>
    (all[i-1]?.group===p.group ? '' : '<h3>'+p.group+'</h3>')+
    '<a href="../'+p.slug+'/" data-topics="'+p.headings.map(h=>h.name).join(' ')+'"'+
    (p.slug===slug?' aria-current="page"':'')+'>'+p.title+'</a>'
  ).join('');
  const toc = headings.map(h=>'<a href="#'+h.id+'">'+h.name+'</a>').join('');
  function jump(p,dir,label) {
    return p ? '<a class="'+dir+'" href="../'+p.slug+'/"><span>'+label+'</span><strong>'+p.title+'</strong></a>' : '';
  }
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#0c0c0d">
  <meta name="description" content="${description}">
  <link rel="icon" href="../../mark.svg">
  <title>${title} — C# Interpreter Docs</title>
  <script type="module" src="../../docs.js"></script>
</head>
<body>
<header class="doc-header">
  <a class="brand" href="../../"><img src="../../mark.svg" alt="" width="30" height="30">C# Interpreter</a>
  <a class="docs-home" href="../getting-started/">Documentation</a>
  <nav aria-label="Project"><a href="../../#playground">Playground</a><a href="${repository}">GitHub ↗</a></nav>
  <button class="menu" aria-expanded="false" aria-controls="sidebar">Menu</button>
</header>
<div class="layout">
  <aside class="sidebar" id="sidebar">
    <input type="search" id="search" placeholder="Find a guide…" aria-label="Filter guides by topic">
    <nav aria-label="Guides">${sidebar}</nav>
    <p id="empty" hidden>No matching guides.</p>
  </aside>
  <main id="content">
    <div class="eyebrow">${group}</div><h1>${title}</h1>
    <article>${article}</article>
    <nav class="pager" aria-label="Other guides">${jump(all[index-1],'prev','← Previous')}${jump(all[index+1],'next','Next →')}</nav>
  </main>
  <aside class="toc"><h3>On this page</h3>${toc}</aside>
</div>
</body></html>`;
}

export function generateDocs() {
  const guides=pages.map(render);
  const inputs = [];
  function write(route,html) {
    const dir=resolve('site/docs',route), path=resolve(dir,'index.html');
    mkdirSync(dir,{recursive:true});
    writeFileSync(path,html);
    inputs.push(path);
  }
  write('','<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Documentation</title><meta http-equiv="refresh" content="0;url=./getting-started/"></head><body><a href="./getting-started/">Getting started</a></body></html>');
  guides.forEach((g,i)=>write(g.slug,pageHtml(guides,g,i)));
  return inputs;
}
