"use strict";
const el = id => document.getElementById(id);
const map = L.map("map",{maxZoom:22,minZoom:2}).setView([35.6812,139.7671],16);
L.control.scale({imperial:false}).addTo(map);
const photos = [];
let layer, selected;
function changeLayer(){
  if(layer) layer.remove();
  const photo = el("layer").value === "photo";
  el("notice").hidden = true;
  layer = L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/" +
    (photo ? "seamlessphoto/{z}/{x}/{y}.jpg" : "std/{z}/{x}/{y}.png"), {
    maxNativeZoom:18,maxZoom:22,updateWhenIdle:true,
    attribution:'出典：<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院（地理院タイル）</a>'
  }).on("tileerror", e=>{
    if(e.target !== layer) return;
    el("notice").textContent="一部の地図を取得できません。縮小するか背景地図を切り替えてください。";
    el("notice").hidden=false;
  }).addTo(map);
}
el("layer").onchange=changeLayer;
changeLayer();
new ResizeObserver(()=>map.invalidateSize()).observe(el("map"));
function update(){
  const n = photos.filter(p=>p.marker).length;
  el("count").textContent="写真 "+photos.length+"枚　配置済み "+n+" / 未配置 "+(photos.length-n);
}
function fit(){
  const points = photos.filter(p=>p.marker).map(p=>p.marker.getLatLng());
  if(points.length) map.fitBounds(points,{padding:[55,75],maxZoom:19,animate:false});
  update();
}
el("fit").onclick=fit;
function makeImage(src){
  const img = new Image();
  img.src=src;
  img.alt="写真";
  return img;
}
function popup(p){
  const node=document.createElement("div");
  const {lat,lng}=p.marker.getLatLng();
  const img=makeImage(p.url || p.thumb);
  img.onerror=()=>{img.onerror=null;img.src=p.thumb};
  node.append(img,p.name,document.createElement("br"),lat.toFixed(7)+", "+lng.toFixed(7));
  return node;
}
function place(p,ll,corrected=true){
  if(p.marker) p.marker.remove();
  const icon=L.divIcon({html:makeImage(p.thumb),className:corrected?"pin fixed":"pin",iconSize:[52,61],iconAnchor:[26,61],popupAnchor:[0,-55]});
  p.marker=L.marker(ll,{icon,draggable:true,title:p.name}).addTo(map);
  p.marker.bindPopup(()=>popup(p),{minWidth:220,maxWidth:320});
  p.marker.on("dragend",()=>place(p,p.marker.getLatLng()));
  p.label.textContent=corrected?"位置修正済み":"GPS";
}
function add(p){
  const i=photos.push(p)-1;
  if(p.file) p.url=URL.createObjectURL(p.file);
  const row=document.createElement("button");
  row.draggable=true;
  row.ondragstart=e=>e.dataTransfer.setData("application/x-photo-index",String(i));
  const name=document.createElement("span");
  p.label=document.createElement("small");
  p.label.textContent="未配置";
  name.append(p.name,p.label);
  const img=makeImage(p.thumb);
  img.draggable=false;
  row.append(img,name);
  el("list").append(row);
  if(p.position) place(p,[p.position.lat,p.position.lon],p.corrected);
  row.onclick=()=>{
    selected=null;
    el("msg").textContent="";
    if(p.marker){
      map.setView(p.marker.getLatLng(),Math.max(map.getZoom(),18),{animate:false});
      p.marker.openPopup();
    } else {
      selected=p;
      el("msg").textContent="地図をクリックして配置　"+p.name;
    }
  };
}
map.on("click",e=>{
  if(!selected)return;
  place(selected,e.latlng);
  selected=null;
  el("msg").textContent="";
  update();
});
async function thumbnail(file){
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=112;
  const ctx=canvas.getContext("2d");
  try{
    const img=await createImageBitmap(file);
    const s=Math.min(img.width,img.height);
    ctx.drawImage(img,(img.width-s)/2,(img.height-s)/2,s,s,0,0,112,112);
    img.close();
  }catch{
    ctx.fillStyle="#165682";ctx.fillRect(0,0,112,112);
    ctx.fillStyle="white";ctx.font="24px sans-serif";ctx.fillText("PHOTO",12,65);
  }
  return canvas.toDataURL("image/jpeg",0.82);
}
async function load(files){
  const images=files.filter(f=>f.type.startsWith("image/") || /\.(jpe?g|heic|heif|png|webp|tiff?)$/i.test(f.name));
  let n=0;
  for(const file of images){
    el("msg").textContent="解析中 "+(++n)+" / "+images.length;
    let position=null;
    try{
      const {latitude:lat,longitude:lon}=await exifr.gps(file);
      if(Number.isFinite(lat)&&Number.isFinite(lon)&&Math.abs(lat)<=90&&Math.abs(lon)<=180)position={lat,lon};
    }catch{}
    add({file,name:file.name,position,corrected:false,thumb:await thumbnail(file)});
  }
  el("msg").textContent=n?n+"枚追加しました":"画像ファイルがありません";
  fit();
}
async function collect(entry,files){
  if(entry.isFile) files.push(await new Promise((ok,fail)=>entry.file(ok,fail)));
  else if(entry.isDirectory){
    const reader=entry.createReader();
    while(true){
      const batch=await new Promise((ok,fail)=>reader.readEntries(ok,fail));
      if(!batch.length) break;
      for(const child of batch) await collect(child,files);
    }
  }
}
for(const [button,input] of [["add","files"],["folder","dirs"]]){
  el(button).onclick=()=>el(input).click();
  el(input).onchange=e=>{load([...e.target.files]);e.target.value=""};
}
document.ondragover=e=>{e.preventDefault();el("map").classList.add("over")};
document.ondragend=document.ondragleave=()=>el("map").classList.remove("over");
document.ondrop=async e=>{
  e.preventDefault();
  el("map").classList.remove("over");
  const dt=e.dataTransfer;
  const id=dt.getData("application/x-photo-index");
  if(id && photos[id]){
    if(el("map").contains(e.target)){
      selected=null;
      place(photos[id],map.mouseEventToLatLng(e));
      update();
      el("msg").textContent="位置を修正しました";
    }
    return;
  }
  const entries=[...dt.items].map(item=>item.webkitGetAsEntry?.()).filter(Boolean);
  try{
    const files=[...dt.files];
    if(entries.some(entry=>entry.isDirectory)){
      files.length=0;
      for(const entry of entries) await collect(entry,files);
    }
    await load(files);
  }catch{el("msg").textContent="読み込めません。フォルダを追加ボタンをお試しください。"}
};
if(window.opener && location.protocol!=="file:"){
  window.addEventListener("message",function receive(e){
    if(e.source!==window.opener || e.origin!==location.origin || !Array.isArray(e.data?.photos))return;
    window.removeEventListener("message",receive);
    e.data.photos.forEach(add);
    fit();
  });
  window.opener.postMessage("gsi-ready",location.origin);
}
