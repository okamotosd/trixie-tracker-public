// Theme picker shared by all pages. Loaded in <head> so the page does not flash the wrong colors.
// With a Sheet connected, a fresh visit to the home address opens My investments.
// Only the first page of a browser tab does this, so the Markets link still works.
(()=>{try{
 const first=!sessionStorage.getItem("seen");sessionStorage.setItem("seen","1");
 if(first&&/^\/(index(\.html)?)?$/.test(location.pathname)&&!location.search&&!location.hash&&
  localStorage.getItem("cmp_url")&&localStorage.getItem("cmp_token"))location.replace("portfolio.html");
}catch(e){}})();
(()=>{
const LIST=[["default","Default"],["dark","Dark"],["colorful","Colorful"]],root=document.documentElement;
const read=()=>{try{return localStorage.getItem("theme")}catch(e){return null}};
const apply=t=>{root.dataset.theme=LIST.some(x=>x[0]===t)?t:"default"};
apply(read());
// Chart colors that follow the theme: Chart.js calls the function again on each update.
window.tv=name=>()=>getComputedStyle(root).getPropertyValue(name).trim();
const redraw=()=>{if(window.Chart)Object.values(Chart.instances).forEach(c=>c.update("none"))};
// Palette button in the header that opens the list of themes
const PALETTE='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 0 0 0 18c1.400 0 2-.9 2-1.8 0-1.3-1-1.5-1-2.7 0-.9.8-1.5 1.800-1.5H17a4 4 0 0 0 4-4c0-4.400-4-8-9-8z"/><circle cx="7.5" cy="11" r="1.3" fill="currentColor" stroke="none"/><circle cx="10" cy="7.3" r="1.3" fill="currentColor" stroke="none"/><circle cx="14.6" cy="7.3" r="1.3" fill="currentColor" stroke="none"/></svg>';
let mark=()=>{};
document.addEventListener("DOMContentLoaded",()=>{
 // Header height, so anything else that sticks can sit below it
 const top=document.querySelector(".top");
 // and the page width without the scrollbar, for the header background
 if(top&&window.ResizeObserver){const o=new ResizeObserver(()=>{root.style.setProperty("--toph",top.offsetHeight+"px");root.style.setProperty("--pagew",root.clientWidth+"px")});o.observe(top);o.observe(root)}
 const acts=document.querySelector(".top .acts");if(!acts)return;
 const wrap=document.createElement("div"),b=document.createElement("button"),menu=document.createElement("div");
 wrap.className="themer";b.type="button";b.className="ibtn";b.innerHTML=PALETTE;b.title="Color theme";
 b.setAttribute("aria-label","Color theme");b.setAttribute("aria-expanded","false");
 menu.className="tmenu";menu.hidden=true;
 const open=on=>{menu.hidden=!on;b.setAttribute("aria-expanded",on)};
 mark=()=>menu.querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed",x.dataset.t===root.dataset.theme));
 LIST.forEach(([v,l])=>{const x=document.createElement("button");x.type="button";x.dataset.t=v;x.textContent=l;
  x.onclick=()=>{apply(v);try{localStorage.setItem("theme",v)}catch(e){}mark();redraw();open(false);b.focus()};menu.appendChild(x)});
 b.onclick=()=>open(menu.hidden);
 addEventListener("click",e=>{if(!wrap.contains(e.target))open(false)});
 wrap.addEventListener("keydown",e=>{if(e.key==="Escape"){open(false);b.focus()}});
 wrap.append(b,menu);acts.appendChild(wrap);mark()});
// Follow a change made in another tab
addEventListener("storage",e=>{if(e.key!=="theme")return;apply(e.newValue);mark();redraw()});
})();
// Release number. Keep it equal to the VERSION file (tests/version.test.mjs checks).
const VERSION="1.0.0";
// Footer line with the time of the last deploy, in Pacific time. Stays out of sight if the time is not available.
// stamp() is kept apart so tests/footer.test.mjs can run it.
function stamp(iso){const d=new Date(iso);if(isNaN(d))return "";
 return "Site updated "+new Intl.DateTimeFormat("en-US",{timeZone:"America/Los_Angeles",month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"}).format(d).replace(",  "," ").replace(/, (\d{1,2}:)/," at $1")}
if(typeof document!=="undefined")document.addEventListener("DOMContentLoaded",()=>{
 const f=document.createElement("footer");f.className="sitefoot";
 const cur=/guide\.html$/.test(location.pathname);
 const c=document.createElement("p");c.textContent="\u00a9 "+new Date().getFullYear()+" Trixie Tracker \u00b7 v"+VERSION;
 f.innerHTML='<a href="guide.html"'+(cur?' aria-current="page"':'')+'>Guide</a>';f.appendChild(c);
 (document.querySelector(".wrap")||document.body).appendChild(f);
 // The copyright and version line stays last, so the update time goes above it
 fetch("/api/version").then(r=>r.json()).then(j=>{const t=j&&j.deployed?stamp(j.deployed):"";if(!t)return;
  const p=document.createElement("p");p.textContent=t;f.insertBefore(p,c)}).catch(()=>{})});
