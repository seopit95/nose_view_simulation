import { it, expect } from 'vitest';
import { evaluateFace, inverseWarp } from '../src/core/geometry';
import { bridgePose, eyeSkin, wallProbes } from './fixtures/bridge-pose.mjs';

for (const [yaw,pitch,roll] of [[0,0,0],[0,15,-12],[26,-8,10],[-26,8,-10],[45,0,0],[-45,0,0]]) {
  it('preserves the eye sockets while moving the visible bridge wall ' + [yaw,pitch,roll], () => {
    const {faces,matrix} = bridgePose(yaw,pitch,roll), p = faces[0], size=960;
    const f = evaluateFace(faces,[matrix],size,size,'filter').frame;
    expect(f).toBeTruthy();
    const local = (pt, x=0, y=0) => {
      const dx = pt.x*size - f.center.x + x, dy=pt.y*size - f.center.y + y;
      return {x:(dx*f.axis.x+dy*f.axis.y)/f.width,y:(dy*f.axis.x-dx*f.axis.y)/f.height};
    };
    for (const base of [{},{tipSize:80,projection:-60,width:85,tip:72,nostrilWidth:-90}]) {
      for (const bridge of [-100,100]) {
        const delta = pos => {
          const a=inverseWarp(pos,base,f.profile,f.regions), b=inverseWarp(pos,{...base,bridge},f.profile,f.regions);
          return [(b.x-a.x)*f.width,(b.y-a.y)*f.height];
        };
        let maxLeak=0;
        for (const i of eyeSkin) for(let x=-3;x<=3;x++) for(let y=-3;y<=3;y++) {
          maxLeak=Math.max(maxLeak,...delta(local(p[i],x,y)).map(Math.abs));
        }
        const moves=wallProbes(p).map(pt=>delta(local(pt))[0]);
        console.log(JSON.stringify({yaw,pitch,roll,bridge,mixed:!!base.tip,maxLeak,moves}));
        expect(maxLeak).toBeLessThan(1e-8);
        for (const side of yaw>20?[0]:yaw< -20?[1]:[0,1]) {
          expect(moves[side]*(side ? -1:1)*Math.sign(bridge)).toBeGreaterThan(.5);
        }
      }
    }
  });
}
it('removes an unmeasurable wall independently and disables bilateral width in full side view', () => {
  const size=960;
  for(const yaw of [0,65]){
    const {faces,matrix}=bridgePose(yaw),face=faces[0];
    if(yaw===0){
      // Collapse the left wall to its ridge without disturbing the right wall.
      face[196]={...face[197]}; face[3]={...face[195]};
    }
    const f=evaluateFace(faces,[matrix],size,size,'filter').frame;
    expect(f.regions.bridgeWalls[0].visibility).toBe(0);
    if(yaw===0)expect(f.regions.bridgeWalls[1].visibility).toBeGreaterThan(.9);
    else expect(f.regions.bridgeWalls[1].visibility).toBe(0);
  }
});

it('keeps the projected area between the orbital landmarks fixed throughout a turn',async()=>{
  const {orbitalHulls}=await import('./fixtures/bridge-pose.mjs');
  const size=960;
  for(const yaw of [-45,-39,-30,-18,0,18,30,39,45]){
    const {faces,matrix}=bridgePose(yaw),p=faces[0],f=evaluateFace(faces,[matrix],size,size,'filter').frame;
    for(const h of orbitalHulls(p)){
      // Convex combinations sample the actual protected surface independently of the warp.
      const origin=h[0];
      for(let j=2;j<h.length;j++)for(let a=0;a<=32;a++)for(let b=0;b<=32-a;b++){
        const sample=k=>origin[k]+(h[j-1][k]-origin[k])*a/32+(h[j][k]-origin[k])*b/32;
        const dx=sample('x')*size-f.center.x,dy=sample('y')*size-f.center.y;
        const pt={x:(dx*f.axis.x+dy*f.axis.y)/f.width,y:(dy*f.axis.x-dx*f.axis.y)/f.height};
        const q=inverseWarp(pt,{bridge:100},f.profile,f.regions);
        if(Math.abs(q.x-pt.x)*f.width>1e-8)throw Error('orbital leak at yaw '+yaw+' / '+JSON.stringify({pt,dx:q.x-pt.x}));
      }
    }
  }
});
it('fades a narrow measured sidewall before it becomes subpixel',()=>{
  const visibility=[];
  for(const pixels of [.5,2,5]){
    const {faces,matrix}=bridgePose(),p=faces[0],size=960;
    p[196]={...p[196],x:p[197].x-pixels/size};
    p[3]={...p[3],x:p[195].x-pixels/size};
    const walls=evaluateFace(faces,[matrix],size,size,'filter').frame.regions.bridgeWalls;
    expect(walls[1].visibility).toBe(1);
    visibility.push(walls[0].visibility);
  }
  expect(visibility[0]).toBe(0);
  expect(visibility[1]).toBeGreaterThan(0);expect(visibility[1]).toBeLessThan(1);
  expect(visibility[2]).toBe(1);
});
