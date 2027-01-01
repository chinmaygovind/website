// Drivers for `tools/check_open.py`, over the game's own physics. `pro(o)` holds the
// line at `pace`, braking for corners, or flat out if `dumb`; from checkpoint
// `from`, stood still, if given one. `TR` is the track and `W0` its built world.
const Ln=TR.line,N=Ln.length,cu=[];for(let i=0;i<N;i++){const a=Ln[Math.max(0,i-2)].p,b=Ln[i].p,c=Ln[Math.min(N-1,i+2)].p;const h1=Math.atan2(b[2]-a[2],b[0]-a[0]),h2=Math.atan2(c[2]-b[2],c[0]-b[0]);let d=h2-h1;d=Math.atan2(Math.sin(d),Math.cos(d));cu.push(d/7.0);}
const gs=TR.gates.map(g=>g.si);
var TRE=0;function pro(o){
  const car=new Car(T,W0),run=new Run(new Course(W0),TR);car.placeAt(TR.spawn.p,TR.spawn.fwd);let now=1000,i=8,res=0,log=[],gi=[],pc;if(o.from){const g=TR.gates.find(q=>q.si===gs[o.from]);i=g.si;car.placeAt([g.p[0],g.p[1]+1,g.p[2]],g.f);}run.start(now);pc=run.nextCp;
  car.onRespawned=()=>{res++;let b=0,bd=1e9;for(let j=0;j<N;j++){const p=Ln[j].p,d=Math.hypot(p[0]-car.pos.x,p[1]-car.pos.y,p[2]-car.pos.z);if(d<bd){bd=d;b=j;}}log.push(['fell',+(run.time/1000).toFixed(1),'st',i,'back to',b]);i=b;};
  let slow=0;
  for(let f=0;f<60*(o.max||80)&&run.state!=='done'&&res<(o.lives||6);f++){now+=1000/60;let b=i,bd=1e9;for(let j=Math.max(0,i-4);j<Math.min(N,i+16);j++){const p=Ln[j].p,d=Math.hypot(p[0]-car.pos.x,p[1]-car.pos.y,p[2]-car.pos.z);if(d<bd){bd=d;b=j;}}i=b;
    if(!res)TRE=i;if(o.until&&i>=o.until)break;const v=car.speed,ti=Math.min(N-1,i+2+Math.round(v/(o.look||11))),q=Ln[ti];let tx=q.p[0],ty=q.p[1],tz=q.p[2];
    const dx=tx-car.pos.x,dy=ty-car.pos.y,dz=tz-car.pos.z,u=car.up,F=car.fwd,rx=F.y*u.z-F.z*u.y,ry=F.z*u.x-F.x*u.z,rz=F.x*u.y-F.y*u.x;
    const e=Math.atan2(dx*rx+dy*ry+dz*rz,dx*F.x+dy*F.y+dz*F.z);
    let lim=99;if(!o.dumb)for(let j=i;j<Math.min(N,i+26);j++){const c=Math.abs(cu[j]);if(c<.012)continue;const r=1/c;const vc=(o.pace||1)*Math.min(60,r*(3.05-1.75*Math.min(1,r*2.1/50))*.95);lim=Math.min(lim,Math.sqrt(vc*vc+2*55*(j-i)*3.5));}
    const inp={throttle:v<lim?1:0,brake:v>lim+2?1:0,steer:Math.max(-1,Math.min(1,e*2.6)),handbrake:false};
    for(let k=0;k<2;k++){car.step(1/120,inp);run.noteStep(car,inp,now);}run.update(car,now,inp);if(run.nextCp!==pc){pc=run.nextCp;gi.push(+(run.time/1000).toFixed(1));}
    if(v<5&&f>90){slow+=1/60;if(slow>3){log.push(['stuck','st',i,[car.pos.x,car.pos.y,car.pos.z].map(Math.round).join()]);break;}}else slow=0;
  }
  return {ok:run.state==='done',t:+(run.time/1000).toFixed(1),gates:gi,fell:res,log:log.slice(0,7)};
}

// Ground standing up out of the sea away from the lap, and ground lying more than a
// curb over or under the line it is meant to carry.
function ground() {
  const v = W0.collider.v, L = Ln.map((e) => e.p), sea = Math.min(...L.map((p) => p[1])) - 5;
  let stray = 0, lumps = 0;
  for (let i = 0; i < v.length; i += 21) if (v[i + 1] >= sea && !L.some((p) => Math.hypot(p[0] - v[i], p[2] - v[i + 2]) < 50)) stray++;
  for (let j = 8; j < N - 4; j++) {
    const e = Ln[j], [x, y, z] = e.p;
    if (e.air || Ln[j - 1].air || Ln[j + 1].air || e.n[1] < 0.97) continue;      // nor the lip of a jump
    let hi = -99;
    for (let i = 0; i < v.length; i += 9) {
      const ax = v[i], az = v[i + 2];
      if (Math.abs(ax - x) > 14 || Math.abs(az - z) > 14) continue;
      const bx = v[i + 3], bz = v[i + 5], cx = v[i + 6], cz = v[i + 8], d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-6) continue;
      const p = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d, q = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d, r = 1 - p - q;
      if (p < -0.001 || q < -0.001 || r < -0.001) continue;
      const h = p * v[i + 1] + q * v[i + 4] + r * v[i + 7] - y;
      if (h < 8 && h > hi) hi = h;
    }
    if (Math.abs(hi) > 1.75) lumps++;
  }
  return { stray, lumps };
}
