import {it,expect} from 'vitest';
import {liftedOpenings} from '../src/tracking/apertures';
import {bridgePose} from './fixtures/bridge-pose.mjs';
import {evaluateFace} from '../src/core/geometry';

it('fits current dark openings per side and ignores a dark lip',()=>{
  const size=640,{faces:[face],matrix}=bridgePose(0,-25);
  const f=evaluateFace([face],[matrix],size,size,'filter').frame;
  const marks=[[238,59],[458,289]].map(([a,b])=>({x:(face[a].x+face[b].x)*size/2+2,
    y:(face[a].y+face[b].y)*size/2-3}));
  let right=true;
  const ctx={canvas:{width:size,height:size},getImageData(left,top,width,height){
    const data=new Uint8ClampedArray(width*height*4);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const px=left+x+.5,py=top+y+.5;
      const dark=marks.some((p,i)=>(right||i===0)&&((px-p.x)/6)**2+((py-p.y)/4)**2<1);
      const shade=dark||Math.abs(py-face[0].y*size)<2?25:178;
      data.set([shade,shade,shade,255],4*(y*width+x));
    }
    return {data,width,height};
  }};
  const local = p=>({x:(p.x-f.center.x)/f.width,y:(p.y-f.center.y)/f.height});
  const both=liftedOpenings(ctx,face,matrix);
  both.forEach((r,i)=>{
    expect(r.visibility).toBeGreaterThan(.9);
    expect(Math.abs(r.center.x-local(marks[i]).x)*f.width).toBeLessThan(1);
    expect(Math.abs(r.center.y-local(marks[i]).y)*f.height).toBeLessThan(1);
    expect(r.center.y+r.radius.y).toBeLessThan(f.regions.lipY);
  });
  right=false;
  const one=liftedOpenings(ctx,face,matrix);
  expect(one[0]).toEqual(both[0]);
  expect(one[1].visibility).toBe(0);
  expect(liftedOpenings(ctx,face,bridgePose().matrix)).toBeUndefined();
});
