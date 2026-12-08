import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import {join} from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { executeJsx } from '../dist/executor/jsx-runner.js';
import { ensureTmpDir, cleanupTmpDirSync } from '../dist/executor/file-transport.js';

const vectorTexture = process.argv.includes('--vector-texture');
const closeWhenDone = vectorTexture || process.argv.includes('--close');
const outputDir = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? join(homedir(), 'Desktop');
const started = performance.now();
const texture = [];
const W=1020,H=1270, paper='#eeede7', ink='#161719', cobalt='#2224e8';
const layers=[]; let items;
const layer=name=>{items=[];layers.push({name,items});};
const p=(pts,fill=null,stroke=null,width=1,opacity=100,closed=false)=>items.push({pts,fill,stroke,width,opacity,closed});
const box=(x,y,w,h,c,o=100)=>p([[x,y],[x+w,y],[x+w,y+h],[x,y+h]],c,null,1,o,true);
const ring=(x,y,r,fill=null,stroke=null,width=1,o=100)=>items.push({ellipse:[x,y,r,r],fill,stroke,width,opacity:o});
const oval=(x,y,rx,ry,stroke,o=100)=>items.push({ellipse:[x,y,rx,ry],fill:null,stroke,width:.8,opacity:o});
let seed=221;const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const noise=(a,b)=>a+(b-a)*rnd();
const tone=['#262729','#48494b','#6c6d6b','#979894','#c6c6bf','#deded6'];
function ridgeline(x,y,w,h,n){
  const peaks=Array.from({length:n+1},(_,i)=>[x+w*i/n,y-h*noise(.12,1)*Math.sin(Math.PI*i/n)**.27]);
  p([[x,y],...peaks,[x+w,y]],tone[2],null,1,100,true);
  for(let i=0;i<n;i++){
    const [a,b]=peaks[i], [c,d]=peaks[i+1];
    const z=noise(-20,25);
    p([[a,b],[c,d],[c+z,y],[a+noise(-10,35),y]],tone[Math.floor(noise(0,6))],null,1,95,true);
    for(let j=0;j<4;j++){
      const t=noise(.05,.95);
      const xx=a+(c-a)*t, yy=b+(d-b)*t;
      p([[xx,yy+3],[xx+noise(-6,12),yy+(y-yy)*.5],[xx+noise(-15,20),y]],ink, null,1,noise(7,23),true);
    }
  }
}
function wave(x,y,w,amp,phase,color,width,o){
  p(Array.from({length:65},(_,i)=>[x+w*i/64,y+amp*Math.sin(i*.21+phase)+amp*.22*Math.sin(i*.48)]),null,color,width,o);
}
function lattice(x,y,w,h,step){
  for(let a=x;a<=x+w;a+=step)p([[a,y],[a,y+h]],null,ink,.55,26);
  for(let a=y;a<=y+h;a+=step)p([[x,a],[x+w,a]],null,ink,.55,26);
}
function scatter(x,y,w,h,n){
  for (let i = 0; i < n; i++) {
    const a = noise(x, x + w), b = noise(y, y + h);
    const points = [[a, b], [a + noise(1, 5), b + noise(-2, 2)]];
    const opacity = noise(10, 34);
    if (vectorTexture) p(points, null, ink, .6, opacity);
    else texture.push({ points, opacity });
  }
}
layer('01 · Paper and panels');box(0,0,W,H,'#faf9f5');
for(const y of [35,446,857])box(35,y,950,378,paper);
layer('02 · Overlap');
ridgeline(52,225,901,172,26);ridgeline(620,199,335,112,21);
for(let j=0;j<17;j++){
  let x=noise(67,901),y=noise(133,266),w=noise(21,115);
  p([[x,y],[Math.min(961,x+w),y+noise(-27,11)],[Math.min(961,x+w),y+noise(14,32)],[x+noise(-5,15),y+noise(23,43)]],j%4===0?paper:ink,null,1,noise(58,97),true);
}
for(let i=0;i<26;i++){
  let y=216+i*6, x=74+i*7;
  p([[x,y],[x+155+i*3,y-21],[x+279+i*4,y-20]],null,ink,i%5===0?2:.65,37);
}
for(let j=0;j<11;j++)wave(53,180+j*11,905,26+j*.8,j*.53,j%3===0?paper:ink,j%3===0?6:1,65);
oval(703,259,235,84,ink,55);oval(721,276,212,86,ink,45);
for(const [x,y,r] of [[82,175,6],[158,236,12],[340,156,7],[534,212,26],[649,101,14],[801,169,8],[902,231,13],[928,108,6],[426,289,9]])ring(x,y,r,cobalt);
scatter(47,52,915,346,575);
layer('03 · Repetition');
ridgeline(557,621,416,145,25);ridgeline(54,769,415,84,23);
lattice(349,466,320,330,17);
for(let i=0;i<11;i++)wave(46,635+i*2.1,923,14+i*.7,i*.31,ink,.7,35);
for(const [x,y,w] of [[129,614,127],[282,581,100],[401,544,201],[634,582,104],[765,615,128]]) {
  box(x,y,w,w*.58,ink);oval(x+w*.5,y+w*.29,w*.36,w*.17,paper,61);
  if(w===201)box(x,y,w,w,ink);
  else {ring(x+w*.5,y+w*.29,w*.12,paper);ring(x+w*.5,y+w*.29,w*.075,ink);}
}
for(let row=0;row<3;row++) for(let col=0;col<3;col++){
  const x=437+64*col,y=579+64*row;
  ring(x,y,20,paper);if(row!==1||col!==1)ring(x+((col-1)*3+row-1)*3,y-3,17,ink);
  ring(x,y,24,null,paper,.65,55);
}
for(let j=0;j<6;j++){ring(417+j*33,511,13,null,ink,.8,60);ring(417+j*33,772,13,null,ink,.8,60);}
for(const [x,y,r] of [[75,630,7],[195,575,5],[307,690,9],[386,499,5],[554,481,6],[673,699,7],[798,558,9],[919,584,5],[579,790,8],[234,775,5]])ring(x,y,r,cobalt);
scatter(48,461,922,344,460);
layer('04 · Direction');
for(let j=0;j<25;j++){
  let x=noise(73,810),y=1213-(x-70)*.39+noise(-35,35),w=noise(29,152);
  p([[x,y],[Math.min(965,x+w),Math.max(876,y-w*.31)],[Math.min(961,x+w*.85),Math.max(877,y-w*.15)],[x+noise(7,29),y+noise(3,18)]],j%6===0?tone[2]:ink,null,1,noise(47,97),true);
}
for(let j=0;j<24;j++){
  const pts=Array.from({length:70},(_,i)=>{
    const x=56+12.9*i;
    return [x,1208-(x-56)*.33+(j-12)*3.5+22*Math.sin(i*.20+j*.47)+6*Math.sin(i*.67+j)];
  });
  p(pts,null,j%4===0?paper:ink,j%4===0?3.8:.57,63);
}
for(let i=0;i<13;i++){const x=137+i*51,y=1178-i*16;oval(x,y,73+i*3,23+i*1.5,ink,40);}
for(const [x,y,r] of [[83,1200,6],[164,1166,7],[290,1110,29],[403,1083,7],[478,1052,15],[604,1008,8],[697,959,10],[846,928,6]]){
  ring(x,y,r,cobalt);if(r>12)ring(x,y,r*.51,paper);
}
for(const [x,y,r] of [[196,1142,11],[224,1131,8],[327,1087,9],[353,1074,8],[514,1021,8]]){
  p([[x-r,y],[x-2,y-2],[x,y-r],[x+2,y-2],[x+r,y],[x+2,y+2],[x,y+r],[x-2,y+2]],cobalt,null,1,100,true);
}
scatter(48,870,922,346,660);
const geometryMs = Math.round(performance.now() - started);
const stem = vectorTexture ? '平面构成 · 回声地形（矢量颗粒基准）' : '平面构成 · 回声地形（优化版）';
const ai = join(outputDir, stem + '.ai');
const svg = join(outputDir, stem + '.svg');

async function requireNewFile(path) {
  try {
    await access(path);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`Output already exists: ${path}`);
}

// Rasterize only the same deterministic grain marks at 216 ppi.
function makeTexturePng(marks) {
  const scale = 3;
  const width = W * scale;
  const height = H * scale;
  const stride = 1 + width * 4;
  const pixels = Buffer.alloc(stride * height);
  for (const { points: [[x0, y0], [x1, y1]], opacity } of marks) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const lengthSquared = dx * dx + dy * dy;
    const left = Math.max(0, Math.floor((Math.min(x0, x1) - 1) * scale));
    const right = Math.min(width, Math.ceil((Math.max(x0, x1) + 1) * scale));
    const top = Math.max(0, Math.floor((Math.min(y0, y1) - 1) * scale));
    const bottom = Math.min(height, Math.ceil((Math.max(y0, y1) + 1) * scale));
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const u = (x + .5) / scale - x0;
        const v = (y + .5) / scale - y0;
        const t = Math.max(0, Math.min(1, (u * dx + v * dy) / lengthSquared));
        const distance = Math.hypot(u - t * dx, v - t * dy);
        const coverage = Math.max(0, Math.min(1, (.3 - distance) * scale + .5));
        if (!coverage) continue;
        const offset = y * stride + 1 + x * 4;
        pixels[offset] = 22;
        pixels[offset + 1] = 23;
        pixels[offset + 2] = 25;
        const existing = pixels[offset + 3];
        pixels[offset + 3] = Math.round(existing + (255 - existing) * coverage * opacity / 100);
      }
    }
  }

  const crcTable = Array.from({ length: 256 }, (_, index) => {
    let crc = index;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    return crc;
  });
  function chunk(type, body) {
    const name = Buffer.from(type);
    let crc = 0xffffffff;
    for (const bytes of [name, body]) {
      for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    }
    const size = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, name, body, checksum]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function element(i){
  const style=`fill="${i.fill||'none'}" stroke="${i.stroke||'none'}" stroke-width="${i.width}" opacity="${i.opacity/100}"`;
  if(i.ellipse){const [cx,cy,rx,ry]=i.ellipse;return `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" ${style}/>`;}
  const tag=i.closed?'polygon':'polyline';return `<${tag} points="${i.pts.map(q=>q.map(v=>v.toFixed(2)).join(',')).join(' ')}" ${style}/>`;
}
const jsx = `
var a = readParamsFile(PARAMS_PATH);
var doc = null;
var target = new File(a.path);
var saved = false;
try {
  if (target.exists) throw new Error("Output already exists");
  var drawStarted = new Date().getTime();
  doc = app.documents.add(DocumentColorSpace.RGB, a.width, a.height);
  var rect = doc.artboards[0].artboardRect;
  var left = rect[0], top = rect[1];
  function rgb(hex) {
    var c = new RGBColor();
    c.red = parseInt(hex.substr(1, 2), 16);
    c.green = parseInt(hex.substr(3, 2), 16);
    c.blue = parseInt(hex.substr(5, 2), 16);
    return c;
  }
  var count = 0;
  for (var i = 0; i < a.layers.length; i++) {
    var spec = a.layers[i];
    var layer = i === 0 ? doc.layers[0] : doc.layers.add();
    layer.name = spec.name;
    for (var j = 0; j < spec.items.length; j++) {
      var shape = spec.items[j], item;
      if (shape.ellipse) {
        var e = shape.ellipse;
        item = layer.pathItems.ellipse(top - e[1] + e[3], left + e[0] - e[2], e[2] * 2, e[3] * 2);
      } else {
        item = layer.pathItems.add();
        var points = [];
        for (var k = 0; k < shape.pts.length; k++) {
          points.push([left + shape.pts[k][0], top - shape.pts[k][1]]);
        }
        item.setEntirePath(points);
        item.closed = shape.closed;
      }
      item.filled = !!shape.fill;
      if (shape.fill) item.fillColor = rgb(shape.fill);
      item.stroked = !!shape.stroke;
      if (shape.stroke) {
        item.strokeColor = rgb(shape.stroke);
        item.strokeWidth = shape.width;
      }
      if (shape.opacity !== 100) item.opacity = shape.opacity;
      count++;
      if (i === 0 && j === 0) {
        var bounds = item.geometricBounds;
        for (var edge = 0; edge < 4; edge++) {
          if (Math.abs(bounds[edge] - rect[edge]) > 0.01) {
            throw new Error("Background does not match the artboard bounds");
          }
        }
      }
    }
  }

  if (a.texturePath) {
    var grainLayer = doc.layers.add();
    grainLayer.name = "05 · Grain texture";
    var grain = grainLayer.placedItems.add();
    grain.file = new File(a.texturePath);
    grain.width = a.width;
    grain.height = a.height;
    grain.position = [left, top];
    grain.embed();
    if (grainLayer.rasterItems.length !== 1 || !grainLayer.rasterItems[0].embedded) {
      throw new Error("Grain texture was not embedded");
    }
  }
  var drawMs = new Date().getTime() - drawStarted;
  var options = new IllustratorSaveOptions();
  options.pdfCompatible = true;
  var saveStarted = new Date().getTime();
  doc.saveAs(target, options);
  saved = true;
  var saveMs = new Date().getTime() - saveStarted;
  var result = {
    success: true, path: target.fsName, vectorObjects: count,
    rasterObjects: doc.rasterItems.length, layers: doc.layers.length,
    drawMs: drawMs, saveMs: saveMs
  };
  if (a.closeWhenDone) doc.close(SaveOptions.DONOTSAVECHANGES);
  writeResultFile(RESULT_PATH, result);
} catch (e) {
  if (doc && !saved) {
    try { doc.close(SaveOptions.DONOTSAVECHANGES); } catch (closeError) {}
  }
  writeResultFile(RESULT_PATH, { error: true, message: e.message, line: e.line });
}
`;

await requireNewFile(ai);
if (!vectorTexture) await requireNewFile(svg);
const workDir = await mkdtemp(join(tmpdir(), 'illustrator-grain-'));
try {
  const beforeTexture = performance.now();
  const png = vectorTexture ? null : makeTexturePng(texture);
  const texturePath = png ? join(workDir, 'texture.png') : null;
  if (png) await writeFile(texturePath, png);
  const textureMs = Math.round(performance.now() - beforeTexture);

  await ensureTmpDir();
  const beforeIllustrator = performance.now();
  const result = await executeJsx(jsx, {
    width: W, height: H, layers, path: ai, texturePath, closeWhenDone,
  }, { activate: true, timeout: 90000 });
  const illustratorMs = Math.round(performance.now() - beforeIllustrator);
  if (!result.success) throw new Error(result.message ?? 'Illustrator save failed');

  const beforePreview = performance.now();
  if (png) {
    const vectors = layers.map(layer => `<g>${layer.items.map(element).join('')}</g>`).join('');
    const grain = `<image width="${W}" height="${H}" href="data:image/png;base64,${png.toString('base64')}"/>`;
    await writeFile(svg, `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${vectors}${grain}</svg>`, { flag: 'wx' });
  }
  console.log(JSON.stringify({
    ...result, geometryMs, textureMs, illustratorMs,
    svgMs: Math.round(performance.now() - beforePreview),
    totalMs: Math.round(performance.now() - started),
  }, null, 2));
} finally {
  cleanupTmpDirSync();
  await rm(workDir, { recursive: true, force: true });
}
