// cards/<n>.png → normalised (per-channel mean → 0.25 linear) or natural, WebP with exact RGB under alpha 0
const sharp=require('./gt/node_modules/sharp'),fs=require('fs');const out=process.argv[2];fs.mkdirSync(out,{recursive:true});
const L=Float32Array.from({length:256},(_,i)=>{const c=i/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4}),E=c=>{c=Math.min(1,Math.max(0,c));return Math.round(255*(c<=.0031308?c*12.92:1.055*c**(1/2.4)-.055))};
(async()=>{for(const [n,norm,cols,rows,W] of [['grass',1,4,1,2048],['sprig',1,2,2,1024],['bush',0,4,2,2048],['flower',0,4,1,1024]]){const {data:d,info}=await sharp(`cards/${n}.png`).raw().toBuffer({resolveWithObject:true});const cw=info.width/cols,ch=info.height/rows;
for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){const m=[0,0,0];let k=0;const each=f=>{for(let y=r*ch;y<(r+1)*ch;y++)for(let x=c*cw;x<(c+1)*cw;x++)f((y*info.width+x)*4,x-c*cw,y-r*ch)};
each(i=>{if(d[i+3]>127){k++;for(let j=0;j<3;j++)m[j]+=L[d[i+j]]}});const g=m.map(v=>v/k);
let edge=0;each((i,x,y)=>{if((x<4||x>=cw-4||y<4)){if(d[i+3]>60)edge++;d[i+3]=0}if(norm)for(let j=0;j<3;j++)d[i+j]=E(L[d[i+j]]*.25/g[j])});
console.log(n,r,c,'lin mean',g.map(v=>v.toFixed(3)).join(),'edge px',edge)}
await sharp(d,{raw:{width:info.width,height:info.height,channels:4}}).webp({quality:82,alphaQuality:90,exact:true,effort:6}).toFile(`${out}/${n}.webp`);console.log(n,fs.statSync(`${out}/${n}.webp`).size)}})()
