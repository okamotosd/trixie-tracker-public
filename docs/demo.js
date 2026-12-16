// Demo only (GitHub Pages). There is no market data helper there, so answer the page's requests
// with sample moves and made-up price histories. Nothing here comes from a market.
(()=>{
const MOVE={VOO:.004,VXUS:-.002,AGG:.001,QQQM:.007,VTI:.003,BND:-.001};
// A steady rise with some wobble, ending at 100 to match the sample quote
const YEARLY={QQQM:.14,VTI:.09};
function made(sym,start,end){
 const dates=[],day=864e5,last=Date.parse(end);
 for(let t=Date.parse(start);t<=last;t+=day){const d=new Date(t);if(d.getUTCDay()%6)dates.push(d.toISOString().slice(0,10))}
 const close=dates.map((d,i)=>{const back=(dates.length-1-i)/252;return Math.round(100*Math.pow(1+(YEARLY[sym]||.1),-back)*(1+.04*Math.sin(back*9))*100)/100});
 return{dates,close};
}
window.fetch=async url=>{
 const asked=new URL(String(url),"https://demo.invalid"),p=asked.searchParams;
 const reply=body=>new Response(JSON.stringify(body),{headers:{"content-type":"application/json"}});
 const list=(p.get("symbols")||"").split(",").filter(s=>s in MOVE);
 if(asked.pathname==="/api/quotes")return reply({quotes:list.map(sym=>({sym,prev:100,price:100*(1+MOVE[sym])}))});
 if(asked.pathname==="/api/prices")return reply({series:Object.fromEntries(list.map(s=>[s,made(s,p.get("start"),p.get("end"))]))});
 if(asked.pathname==="/api/dividends")return reply({divs:Object.fromEntries(list.map(s=>[s,{dates:[],amt:[]}]))});
 return new Response("{}",{status:404});
};
})();
