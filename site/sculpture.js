// A projected lattice of light points. The front and the four cut edges
// share the same mask so the central hole stays open as the camera moves.
export function sculpture(canvas, toggle, icon) {
  const ctx = canvas.getContext('2d');
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  let paused = media.matches, visible = true, frame, time = 0, last = 0;
  let aimX = 0, aimY = 0, turn = 0, tilt = 0;
  let seed = 629;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const points = [], dust = [];
  const mask = (x,y) => Math.abs(x) <= 38 && Math.abs(y) <= 38 &&
    (Math.abs(Math.abs(x)-16) < 7 || Math.abs(Math.abs(y)-16) < 7);
  for (let z=14;z>=0;z--) for (let y=-38;y<=38;y++) for (let x=-38;x<=38;x++) {
    if (!mask(x,y)) continue;
    const edge = !mask(x+1,y) || !mask(x-1,y) || !mask(x,y+1) || !mask(x,y-1);
    if (!z || edge) points.push({x,y,z,edge,s:random()});
  }
  for (let i=0;i<1300;i++) dust.push({x:random(),y:random(),s:random(),f:random()});

  function draw() {
    const w=canvas.width, h=canvas.height;
    const scale=Math.min(w/144,h/114);
    ctx.setTransform(scale,0,0,scale,w/2,h/2);
    ctx.clearRect(-w/scale,-h/scale,2*w/scale,2*h/scale);
    turn += (aimX-turn)*.06;
    tilt += (aimY-tilt)*.06;
    const a=.43+Math.sin(time*.5)*.064+turn*.18;
    const b=.30+Math.cos(time*.44)*.04+tilt*.18;
    const ca=Math.cos(a), sa=Math.sin(a), cb=Math.cos(b), sb=Math.sin(b);
    const ox=2.8, oy=-2+Math.sin(time*.85)*1.1;
    ctx.fillStyle='#ff5a20';
    for (const d of dust) {
      const t=(d.x+time*(.008+d.s*.012))%1;
      const x=t*160-80, y=(d.y-.5)*100-x*.16;
      const alpha=(.15+d.s*.85)*Math.sin(t*Math.PI)*(.6+.4*Math.sin(time*1.6+d.f*90));
      ctx.globalAlpha=alpha;
      const len=d.f>.965 ? d.s*8+.4 : d.s*.55+.08;
      ctx.fillRect(x,y,len,d.s*.45+.05);
    }
    ctx.globalAlpha=1;
    const glow=ctx.createRadialGradient(0,0,4,0,0,57);
    glow.addColorStop(0,'#ff44001c'); glow.addColorStop(.7,'#ff490012'); glow.addColorStop(1,'#ff440000');
    ctx.fillStyle=glow; ctx.fillRect(-57,-57,114,114);
    for (const {x,y,z,edge,s} of points) {
      const u=x-y*.205;
      const dz=z-7;
      const px=ca*u+sa*dz;
      const py=cb*y+sb*(ca*dz-sa*u);
      const highlight=Math.cos(.085*x+.062*y-time*1.25);
      const intensity=z ? .08+.42*(1-z/16)+s*.18 : .58+.25*s+.15*highlight;
      const r=z ? .59 : .77+.07*s;
      ctx.globalAlpha=intensity;
      ctx.fillStyle=z ? (s>.88?'#ff8b38':'#ff4500') :
        edge || s+highlight*.16>1 ? '#ffb563' : highlight+s*.6>.94 ? '#ff852c':'#ff5312';
      ctx.fillRect(px+ox-r/2,py+oy-r/2,r,r);
    }
    ctx.globalAlpha=1;
  }
  function animate(now) {
    if (paused || !visible) return;
    if (now-last>30) {
      time+=Math.min(.06,(now-last)/1000);
      last=now; draw();
    }
    frame=requestAnimationFrame(animate);
  }
  function refresh() {
    cancelAnimationFrame(frame);
    draw();
    if (!paused && visible) frame=requestAnimationFrame(animate);
    toggle.innerHTML=icon(paused?'play':'pause');
    toggle.title=paused?'Play animation':'Pause animation';
    toggle.setAttribute('aria-label',toggle.title);
  }
  new ResizeObserver(()=>{
    const dpr=Math.min(devicePixelRatio,2);
    canvas.width=canvas.clientWidth*dpr;
    canvas.height=canvas.clientHeight*dpr;
    refresh();
  }).observe(canvas);
  new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;refresh();}).observe(canvas);
  canvas.onpointermove=e=>{aimX=e.offsetX/canvas.clientWidth-.5; aimY=e.offsetY/canvas.clientHeight-.5;};
  canvas.onpointerleave=()=>{aimX=aimY=0;};
  toggle.onclick=()=>{paused=!paused;refresh();};
  media.onchange=()=>{paused=media.matches;refresh();};
}
