import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../dist/',import.meta.url));
const files = new Set(), pages = new Map(), problems = [];
let checked = 0;

// Use the actual directory entries for case-sensitive comparisons on Windows.
function collect(folder='') {
  for (const entry of readdirSync(join(root,folder),{withFileTypes:true})) {
    const path = folder+entry.name;
    if (entry.isDirectory()) collect(path+'/');
    else if (entry.isFile()) files.add(path);
  }
}

const entities = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
function unescape(value) {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#[xX][\da-fA-F]+);/g,(_,name)=>
    entities[name] ?? String.fromCodePoint(Number(name.slice(1).replace(/^x/i,'0x'))));
}

// Read generated markup only. Skip comments, raw script bodies and attribute
// contents such as inline SVG data URLs that can themselves contain quotes.
function scan(file) {
  const html = readFileSync(join(root,file),'utf8');
  const ids = new Set(), links = [];
  const tags = /<!--[\s\S]*?-->|<([a-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  const attributes = /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let tag;
  while ((tag = tags.exec(html))) {
    if (!tag[1]) continue;
    for (const [,name,dq,sq,bare] of tag[2].matchAll(attributes)) {
      const key = name.toLowerCase();
      if (!['id','href','src'].includes(key)) continue;
      const value = unescape(dq ?? sq ?? bare ?? '');
      if (key==='id') {
        if (ids.has(value)) problems.push(file+' duplicate id '+JSON.stringify(value));
        ids.add(value);
      } else links.push({key,value:value.trim()});
    }
    if (/^(script|style|textarea|title)$/i.test(tag[1])) {
      const close = new RegExp('</'+tag[1]+'\\s*>','ig');
      close.lastIndex = tags.lastIndex;
      if (close.test(html)) tags.lastIndex = close.lastIndex;
    }
  }
  return {ids,links};
}

function check(file,{key,value}) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) return;
  checked++;
  const problem = reason=>problems.push(file+' '+key+'='+JSON.stringify(value)+' '+reason);
  if (!value && key==='src') return problem('empty asset URL');
  let path, fragment;
  try {
    const base = 'https://site.invalid/'+file.split('/').map(encodeURIComponent).join('/');
    const url = new URL(value,base);
    path = decodeURIComponent(url.pathname.slice(1));
    fragment = decodeURIComponent(url.hash.slice(1));
  } catch {
    return problem('invalid URL or percent encoding');
  }
  if (path.endsWith('/') || !path) path += 'index.html';
  else if (!files.has(path) && files.has(path+'/index.html')) path += '/index.html';
  if (!files.has(path)) return problem('missing file '+path);
  if (fragment && pages.has(path) && !pages.get(path).ids.has(fragment))
    problem('missing id '+JSON.stringify(fragment)+' in '+path);
}

collect();
// The DLL link and fetch URL come from Vite's JavaScript asset import. There
// is no static href for the HTML scanner to follow. Require a separate binary
// matching the source fixture, even if a future sample fits the inline limit.
const dlls = [...files].filter(file=>/^assets\/ManagedFixture-[\w-]+\.dll$/.test(file));
if (dlls.length!==1) problems.push('Expected one emitted ManagedFixture.dll asset');
else {
  const expected = readFileSync(new URL('../test/fixtures/ManagedFixture.dll',import.meta.url));
  if (!expected.equals(readFileSync(join(root,dlls[0]))))
    problems.push('Built DLL differs from test/fixtures/ManagedFixture.dll');
}
for (const file of files) if (/\.html?$/i.test(file)) pages.set(file,scan(file));
const guides = [...pages.keys()].filter(file=>/^docs\/[^/]+\/index\.html$/.test(file));
if (!pages.has('index.html')) problems.push('Missing homepage index.html');
if (guides.length<11) problems.push('Expected at least 11 built guides, found '+guides.length);
for (const [file,{links}] of pages) for (const link of links) check(file,link);
if (problems.length) throw new Error('Site checks failed\n'+problems.join('\n'));
console.log('Verified '+checked+' local references in '+pages.size+' HTML pages including '+guides.length+' guides.');
