// Rigid rotation of the checked-in fictional face, with a deliberately asymmetric sidewall.
import { projectedFace } from './continuous-pose.mjs';
export function bridgePose(yaw = 0, pitch = 0, roll = 0) {
  const { faces: [face], matrix } = projectedFace(yaw);
  const [tilt, twist] = [pitch, roll].map(a => a * Math.PI / 180);
  const c = Math.cos(tilt), s = Math.sin(tilt), cr = Math.cos(twist), sr = Math.sin(twist);
  const points = face.map(({ x, y, z }, i) => {
    const dx = x - .5 - ([196, 3].includes(i) ? .002 : 0);
    const dy = (y - .5) * c - z * s;
    return { x: .5 + dx * cr - dy * sr, y: .5 + dx * sr + dy * cr, z: (y - .5) * s + z * c };
  });
  // MediaPipe pose is column-major. Compose camera X tilt after the yaw.
  for (let i = 0; i < 12; i += 4) {
    const y = matrix[i+1], z = matrix[i+2];
    matrix[i+1] = y*c - z*s; matrix[i+2] = y*s + z*c;
  }
  return { faces: [points], matrix };
}
export const eyeSkin = [33, 133, 173, 155, 159, 145, 112, 243, 244, 233, 128, 121, 230,
  263, 362, 398, 382, 386, 374, 341, 463, 464, 453, 357, 350, 450,
  70, 105, 300, 334, 123, 352, 64, 294, 0, 1];
export const wallProbes = face => [[196,3],[419,248]].map(([a,b]) => ({
  x:(face[a].x+face[b].x)/2, y:(face[a].y+face[b].y)/2
}));

// Independent enclosing orbital contours, from brow crest to infraorbital skin.
// Include the projected interior between landmarks as well as the canthal margin.
export function orbitalHulls(face) {
  return [[70,63,105,66,107,55,133,243,244,128,121,120,119,118,117,111,33],
    [300,293,334,296,336,285,362,463,464,357,350,349,348,347,346,340,263]].map(ids=>{
    const sorted=ids.map(i=>face[i]).sort((a,b)=>a.x-b.x||a.y-b.y);
    const half=points=>{
      const hull=[];
      for(const p of points){
        while(hull.length>=2){
          const a=hull.at(-2),b=hull.at(-1);
          if((b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x)>0)break;
          hull.pop();
        }
        hull.push(p);
      }
      hull.pop();return hull;
    };
    return [...half(sorted),...half([...sorted].reverse())];
  });
}
