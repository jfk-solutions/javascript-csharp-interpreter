import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './docs.css';

const menu = document.querySelector('.menu');
const search = document.querySelector('#search');
const links = [...document.querySelectorAll('.sidebar nav a')];
function toggle(open) {
  document.body.classList.toggle('menu-open',open);
  menu.setAttribute('aria-expanded',String(open));
  menu.textContent=open?'Close':'Menu';
}
menu.onclick=()=>toggle(!document.body.classList.contains('menu-open'));
search.oninput=()=>{
  const text=search.value.toLowerCase().trim();
  for (const link of links)
    link.hidden=!(link.textContent+' '+link.dataset.topics).toLowerCase().includes(text);
  let empty=true;
  for (const node of [...document.querySelector('.sidebar nav').children].reverse()) {
    if (node.tagName==='H3') { node.hidden=empty; empty=true; }
    else if (!node.hidden) empty=false;
  }
  document.querySelector('#empty').hidden=links.some(link=>!link.hidden);
};
document.addEventListener('keydown',event=>{
  if (event.key==='Escape' && document.body.classList.contains('menu-open')) {
    toggle(false);
    menu.focus();
  } else if (event.key==='Enter' && document.activeElement===search) {
    links.find(link=>!link.hidden)?.click();
  }
});
for (const button of document.querySelectorAll('.copy')) {
  button.onclick=async()=>{
    const code=button.closest('.code-block').querySelector('code');
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent='Copied';
    } catch {
      const selection=getSelection();
      selection.selectAllChildren(code);
      button.textContent='Select & copy';
    }
    setTimeout(()=>button.textContent='Copy',1800);
  };
}
const toc=[...document.querySelectorAll('.toc a')];
const headings=toc.map(link=>document.getElementById(link.hash.slice(1)));
let active;
function updateToc() {
  const end=scrollY+innerHeight>=document.documentElement.scrollHeight-2;
  const index=end ? toc.length-1 : Math.max(0,headings.findLastIndex(h=>h.getBoundingClientRect().top<=112));
  if (active===toc[index]) return;
  active?.removeAttribute('aria-current');
  active=toc[index];
  active?.setAttribute('aria-current','location');
}
window.addEventListener('scroll',updateToc,{passive:true});
updateToc();
