// Trace the native dark-to-skin transitions on the same central columns of
// each opening in the checked-in synthetic portrait (1254px, unmirrored).
export function nativeRimEdges({ zero, value }) {
  return [[596,600], [664,668]].map(([first, last]) => {
    const edges = im => {
      const top = [], bottom = [];
      for (let x = first; x <= last; x++) {
        const rows = [];
        for (let y = 660; y <= 700; y++) {
          if (im.data[4*(y*im.width+x)+1] < 80) rows.push(y);
        }
        if (!rows.length) throw Error('Missing native edge at x=' + x);
        top.push(rows[0]); bottom.push(rows.at(-1));
      }
      return [top, bottom];
    };
    const neutral = edges(zero);
    return edges(value).map((edge, i) => edge.map((y, j) => y-neutral[i][j]));
  });
}

// Two-channel coordinate ramp. Read the isolated or incremental displacement
// directly from rendered source coordinates and check cell orientation on-image.
export function measureUpperRim({ rims, floor, wings, lip, isolated }) {
  const { rimOff, rimOn } = window.__pixels, w = rimOn.width;
  const read = (im,x,y,c) => im.data[(y*w+x)*4+c];
  const mean = (im,p,c,radius) => {
    let sum=0;
    for (let y=-radius;y<=radius;y++) for (let x=-radius;x<=radius;x++) {
      sum += read(im, Math.floor(p.x*w)+x, Math.floor(p.y*w)+y,c);
    }
    return sum/(2*radius+1)**2;
  };
  const shifts = rims.map(p => [0,1].map(c => mean(rimOn,p,c,3)-mean(rimOff,p,c,3)));
  let protectedPixels=0, minArea=Infinity;
  if (isolated) {
    for (const p of [...floor,...wings,lip]) {
      const x=Math.floor(p.x*w), y=Math.floor(p.y*w);
      for (let i=-1;i<=1;i++) {
        if ([0,1,2].some(c => read(rimOff,x+i,y,c)!==read(rimOn,x+i,y,c))) protectedPixels++;
      }
    }
  }
  for (const rim of rims) for (let dy=-16;dy<=12;dy+=4) for (let dx=-20;dx<=16;dx+=4) {
    const x=Math.floor(rim.x*w)+dx, y=Math.floor(rim.y*w)+dy;
    const channel=(i,j,c)=>mean(rimOn,{x:(x+i+.5)/w,y:(y+j+.5)/w},c,1);
    const red=channel(0,0,0), green=channel(0,0,1);
    const area=(channel(8,0,0)-red)*(channel(0,8,1)-green)-(channel(0,8,0)-red)*(channel(8,0,1)-green);
    minArea=Math.min(minArea,area/64);
  }
  return { shifts, protectedPixels, minArea };
}
