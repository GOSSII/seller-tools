// Generates the final logo SVGs: P2 parcel (header mark) + P8 orange badge.
// node design/logo/gen.mjs  → mark.svg, mark-dark.svg, badge.svg, mono.svg
import fs from 'fs'; import path from 'path'; import url from 'url';
const OUT = path.dirname(url.fileURLToPath(import.meta.url));
const H = 42, P = { T:[50,8], R:[90,29], F:[50,50], L:[10,29] };
const lerp=(p,q,t)=>[p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t];
const tp=(a,b)=>lerp(lerp(P.L,P.T,a),lerp(P.F,P.R,a),b);
const lf=(a,b)=>{const p=lerp(P.L,P.F,a);return [p[0],p[1]+H*b];};
const rf=(a,b)=>{const p=lerp(P.F,P.R,a);return [p[0],p[1]+H*b];};
const f1=n=>+n.toFixed(2);
const poly=(pts,fill)=>`<polygon points="${pts.map(p=>p.map(f1).join(",")).join(" ")}" fill="${fill}"/>`;
const quad=(f,a0,a1,b0,b1,fill)=>poly([f(a0,b0),f(a1,b0),f(a1,b1),f(a0,b1)],fill);
const mLeft=`matrix(${(P.F[0]-P.L[0])/100} ${(P.F[1]-P.L[1])/100} 0 ${H/100} ${P.L[0]} ${P.L[1]})`;
// ₹ as strokes in a 0-100 box (no font needed)
const RUPEE=c=>`<g fill="none" stroke="${c}" stroke-width="15" stroke-linejoin="round"><path d="M16 12H84M16 36H84"/><path d="M16 12H42a24 24 0 0 1 0 48H22"/><path d="M24 60 64 94" stroke-linecap="square"/></g>`;
const KR={t:"#DDB57E",l:"#C99A5C",r:"#A9793D",tape:"#EBDDBF",edge:"#8F6431"};
function parcel({stamp="#FF5B14", label=true, c=KR}={}){
  let s=quad(tp,0,1,0,1,c.t)+quad(lf,0,1,0,1,c.l)+quad(rf,0,1,0,1,c.r);
  s+=quad(tp,.43,.57,0,1,c.tape);                                   // tape on the lid seam
  s+=`<g transform="${mLeft}"><g transform="translate(20 8) scale(.6 .84)">${RUPEE(stamp)}</g></g>`;
  if(label){
    s+=quad(rf,.18,.84,.36,.86,"#FFFFFF")+quad(rf,.26,.66,.44,.49,"#C9CCD3")+quad(rf,.26,.54,.53,.57,"#C9CCD3");
    const w=[2,1,3,1,2,1,1,3,1,2,1,2,3];let a=.26;for(const k of w){s+=quad(rf,a,a+k*.012,.63,.8,"#16181D");a+=k*.012+.014;}
  }
  s+=`<line x1="50" y1="50" x2="50" y2="92" stroke="${c.edge}" stroke-width="1.2"/>`;
  return s;
}
const wrap=(inner,vb="0 0 100 100")=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${inner}</svg>\n`;
const files={
  "mark.svg": wrap(parcel()),
  "badge.svg": wrap(`<circle cx="50" cy="50" r="50" fill="#FF5B14"/><g transform="translate(13 12) scale(.74)">${parcel({stamp:"#16181D",label:false})}</g>`),
  "badge-square.svg": wrap(`<rect width="100" height="100" rx="22" fill="#FF5B14"/><g transform="translate(13 12) scale(.74)">${parcel({stamp:"#16181D",label:false})}</g>`),
  // header size: no label, so the parcel and its ₹ stay clear at 34-40 px
  "mark-simple.svg": wrap(parcel({label:false})),
  // profile picture with the name inside (fonts outlined by the browser that shows it; Archivo, falls back to Arial)
  "avatar.svg": wrap(`<circle cx="100" cy="100" r="100" fill="#F4F2EE"/><g transform="translate(16 58) scale(.84)">${parcel({label:false})}</g>`
    +`<text x="104" y="98" font-family="Archivo, Arial, sans-serif" font-weight="900" font-size="31" letter-spacing="-1" fill="#16181D">Seller</text>`
    +`<text x="104" y="128" font-family="Archivo, Arial, sans-serif" font-weight="900" font-size="31" letter-spacing="-1" fill="#FF5B14">Tools</text>`
    +`<text x="106" y="146" font-family="JetBrains Mono, Menlo, monospace" font-weight="700" font-size="10.5" letter-spacing="4.2" fill="#62656D">INDIA</text>`,"0 0 200 200"),
  // app / home-screen icon: the full parcel on an ink tile, as in the site header
  "app-icon.svg": wrap(`<rect width="100" height="100" rx="22" fill="#16181D"/><g transform="translate(11 9) scale(.78)">${parcel()}</g>`),
  "mono.svg": wrap(parcel({stamp:"#FFFFFF",label:false,c:{t:"#16181D",l:"#16181D",r:"#16181D",tape:"#3A3D45",edge:"#3A3D45"}})),
};
for(const [n,s] of Object.entries(files)) fs.writeFileSync(path.join(OUT,n),s);
console.log(Object.keys(files).join(", "));
