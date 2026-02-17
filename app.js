// Sloth Comic Studio — static, offline-first.

const $ = (sel) => document.querySelector(sel);
const el = (tag, attrs = {}, children = []) => {
  const n = document.createElement(tag);
  for (const [k,v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'html') n.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of children) n.append(c);
  return n;
};

const canvas = $('#comic');
const ctx = canvas.getContext('2d');

const state = {
  v: 1,
  layout: 2,
  paper: 'jungle',
  title: '',
  captions: ['',''],
  stickers: [], // {id, kind, x,y, s, r}
  selectedStickerId: null
};

const PAPERS = {
  jungle: {
    bg: '#0f1713',
    paper: '#f2f0e7',
    tint: 'rgba(110,231,183,0.10)',
    fiber: true
  },
  cream: {
    bg: '#0f1713',
    paper: '#f7f4ea',
    tint: 'rgba(147,197,253,0.08)',
    fiber: false
  },
  night: {
    bg: '#0f1713',
    paper: '#101a15',
    tint: 'rgba(110,231,183,0.14)',
    fiber: false
  }
};

// Simple vector sticker set (drawn with canvas commands)
const STICKERS = [
  { kind: 'hang', name: 'Hammock', draw: drawSlothHang },
  { kind: 'wave', name: 'Wave', draw: drawSlothWave },
  { kind: 'sip', name: 'Sip', draw: drawSlothSip },
  { kind: 'leaf', name: 'Leaf', draw: drawLeaf }
];

function uid(){
  return Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function base64urlEncode(str){
  const b64 = btoa(unescape(encodeURIComponent(str)));
  return b64.replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function base64urlDecode(b64url){
  const b64 = b64url.replace(/-/g,'+').replace(/_/g,'/');
  const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
  const str = atob(b64 + pad);
  return decodeURIComponent(escape(str));
}

// --- Share-link codec ---
// v1: base64url(JSON.stringify(snapshot))
// v2: "v2." + LZString.compressToEncodedURIComponent(JSON.stringify(snapshot))
//
// LZString is vendored below (small, no CDN) to keep share links shorter.
const SHARE_V2_PREFIX = 'v2.';

function shareEncodeSnapshot(snap){
  const json = JSON.stringify(snap);
  // Prefer v2; fall back to v1 if compression fails.
  try {
    const c = lzwCompressToB64url(json);
    if (c && typeof c === 'string' && c.length < base64urlEncode(json).length) {
      return SHARE_V2_PREFIX + c;
    }
  } catch {}
  return base64urlEncode(json);
}

function shareDecodeSnapshot(payload){
  if (!payload) throw new Error('Empty share payload');
  // v2
  if (payload.startsWith(SHARE_V2_PREFIX)){
    const c = payload.slice(SHARE_V2_PREFIX.length);
    const json = lzwDecompressFromB64url(c);
    if (!json) throw new Error('Could not decompress v2 payload');
    return JSON.parse(json);
  }
  // v1
  const json = base64urlDecode(payload);
  return JSON.parse(json);
}

function shouldWarnShareURLLength(url){
  // Conservative: many browsers/clients start getting flaky around ~2k.
  return url.length > 1800;
}

function runShareCodecSelfTest(){
  const sample = {
    v: 1,
    layout: 2,
    paper: 'jungle',
    title: 'Test',
    captions: ['hello','world'],
    stickers: Array.from({length: 25}, (_,i) => ({ kind: (i%2?'hang':'wave'), x: 100+i*3.2, y: 200-i*1.1, s: 1+(i%3)*0.2, r: (i%5)*0.1 }))
  };
  const v1 = base64urlEncode(JSON.stringify(sample));
  const v2 = shareEncodeSnapshot(sample);
  const dec1 = shareDecodeSnapshot(v1);
  const dec2 = shareDecodeSnapshot(v2);
  console.assert(JSON.stringify(dec1) === JSON.stringify(sample), 'share v1 decode mismatch');
  console.assert(JSON.stringify(dec2) === JSON.stringify(sample), 'share v2 decode mismatch');
  console.log('[selftest] share payload lengths', { v1: v1.length, v2: String(v2).length });
}

// Tiny LZW-based compressor for share links (sync, no dependencies).
// Produces a base64url string representing Uint16 codes.
// NOTE: This is not meant for cryptography—only size reduction.
function bytesToBase64url(bytes){
  let bin = '';
  const chunk = 0x8000;
  for (let i=0;i<bytes.length;i+=chunk){
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i+chunk));
  }
  const b64 = btoa(bin);
  return b64.replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

function base64urlToBytes(b64url){
  const b64 = b64url.replace(/-/g,'+').replace(/_/g,'/');
  const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i=0;i<bin.length;i++) out[i] = bin.charCodeAt(i);
  return out;
}

function lzwCompressToB64url(str){
  if (str == null) return '';
  // Classic LZW over JS UTF-16 code units.
  const dict = new Map();
  for (let i=0;i<256;i++) dict.set(String.fromCharCode(i), i);
  let nextCode = 256;
  let w = '';
  const codes = [];
  for (let i=0;i<str.length;i++){
    const c = str.charAt(i);
    const wc = w + c;
    if (dict.has(wc)) w = wc;
    else {
      codes.push(dict.get(w));
      dict.set(wc, nextCode++);
      w = c;
    }
  }
  if (w) codes.push(dict.get(w));

  const u16 = new Uint16Array(codes.length);
  for (let i=0;i<codes.length;i++) u16[i] = codes[i] & 0xFFFF;
  const bytes = new Uint8Array(u16.buffer);
  return bytesToBase64url(bytes);
}

function lzwDecompressFromB64url(b64url){
  if (!b64url) return '';
  const bytes = base64urlToBytes(b64url);
  if (bytes.byteLength % 2 !== 0) throw new Error('Bad LZW payload (odd byte length)');
  const u16 = new Uint16Array(bytes.buffer);
  const dict = [];
  for (let i=0;i<256;i++) dict[i] = String.fromCharCode(i);
  let nextCode = 256;

  let w = dict[u16[0]];
  if (w == null) throw new Error('Bad LZW payload (missing first code)');
  let out = w;

  for (let i=1;i<u16.length;i++){
    const k = u16[i];
    let entry;
    if (dict[k] != null) entry = dict[k];
    else if (k === nextCode) entry = w + w.charAt(0);
    else throw new Error('Bad LZW payload (unknown code)');

    out += entry;
    dict[nextCode++] = w + entry.charAt(0);
    w = entry;
  }
  return out;
}

function panelsForLayout(n){
  const W = canvas.width, H = canvas.height;
  const margin = 70;
  const gutter = 22;
  const titleH = 76;
  const x0 = margin, y0 = margin + titleH;
  const w = W - margin*2;
  const h = H - margin*2 - titleH;

  if (n === 1) return [{x:x0,y:y0,w,h}];
  if (n === 2) {
    const pw = (w - gutter)/2;
    return [
      {x:x0,y:y0,w:pw,h},
      {x:x0+pw+gutter,y:y0,w:pw,h}
    ];
  }
  if (n === 3) {
    const pw = (w - gutter*2)/3;
    return [
      {x:x0,y:y0,w:pw,h},
      {x:x0+pw+gutter,y:y0,w:pw,h},
      {x:x0+2*(pw+gutter),y:y0,w:pw,h}
    ];
  }
  // 4
  const ph = (h - gutter)/2;
  const pw = (w - gutter)/2;
  return [
    {x:x0,y:y0,w:pw,h:ph},
    {x:x0+pw+gutter,y:y0,w:pw,h:ph},
    {x:x0,y:y0+ph+gutter,w:pw,h:ph},
    {x:x0+pw+gutter,y:y0+ph+gutter,w:pw,h:ph}
  ];
}

function paperTexture(paperDef){
  // Draw a subtle, deterministic-ish fiber noise using a few strokes.
  if (!paperDef.fiber) return;
  ctx.save();
  ctx.globalAlpha = 0.08;
  ctx.strokeStyle = 'rgba(0,0,0,0.55)';
  for (let i=0;i<120;i++){
    const x = (i*97) % canvas.width;
    const y = (i*53) % canvas.height;
    const len = 20 + (i%8)*8;
    ctx.beginPath();
    ctx.moveTo(x,y);
    ctx.lineTo(x + len, y + (i%3===0? 2: -2));
    ctx.stroke();
  }
  ctx.restore();
}

function wrapText(text, maxWidth, font){
  ctx.save();
  ctx.font = font;
  const words = (text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words){
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width <= maxWidth) line = test;
    else {
      if (line) lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  ctx.restore();
  return lines;
}

function draw(){
  const p = PAPERS[state.paper] || PAPERS.jungle;

  // background around paper
  ctx.clearRect(0,0,canvas.width, canvas.height);
  ctx.fillStyle = p.bg;
  ctx.fillRect(0,0,canvas.width, canvas.height);

  // paper
  const pad = 34;
  const paperX = pad, paperY = pad;
  const paperW = canvas.width - pad*2;
  const paperH = canvas.height - pad*2;
  roundRect(paperX, paperY, paperW, paperH, 26);
  ctx.fillStyle = p.paper;
  ctx.fill();

  // tint wash
  ctx.save();
  ctx.globalAlpha = 1;
  roundRect(paperX, paperY, paperW, paperH, 26);
  ctx.clip();
  ctx.fillStyle = p.tint;
  ctx.fillRect(paperX, paperY, paperW, paperH);
  paperTexture(p);
  ctx.restore();

  // title
  ctx.save();
  ctx.fillStyle = state.paper === 'night' ? 'rgba(234,244,238,0.92)' : 'rgba(12,19,15,0.88)';
  ctx.font = '700 44px ui-sans-serif, system-ui';
  const title = (state.title || '').trim();
  if (title){
    const tW = ctx.measureText(title).width;
    ctx.fillText(title, (canvas.width - tW)/2, 92);
  } else {
    ctx.globalAlpha = 0.35;
    ctx.font = '600 36px ui-sans-serif, system-ui';
    ctx.fillText('Your sloth comic', 70, 92);
  }
  ctx.restore();

  // panels
  const panels = panelsForLayout(state.layout);
  for (let i=0;i<panels.length;i++){
    const r = panels[i];
    ctx.save();
    // panel frame
    ctx.lineWidth = 6;
    ctx.strokeStyle = state.paper === 'night' ? 'rgba(234,244,238,0.55)' : 'rgba(12,19,15,0.55)';
    roundRect(r.x, r.y, r.w, r.h, 20);
    ctx.stroke();

    // panel background
    ctx.globalAlpha = state.paper === 'night' ? 0.35 : 0.18;
    ctx.fillStyle = '#000';
    roundRect(r.x+6, r.y+6, r.w-12, r.h-12, 16);
    ctx.fill();
    ctx.restore();

    // caption
    const cap = (state.captions[i] || '').trim();
    if (cap){
      ctx.save();
      const font = '600 28px ui-sans-serif, system-ui';
      const maxW = r.w - 34;
      const lines = wrapText(cap, maxW, font).slice(0,3);
      ctx.font = font;
      const textColor = state.paper === 'night' ? 'rgba(234,244,238,0.92)' : 'rgba(12,19,15,0.92)';
      // speech bubble
      const bubbleH = 18 + lines.length*34;
      const bx = r.x + 18;
      const by = r.y + 16;
      roundRect(bx, by, Math.min(maxW+22, r.w-36), bubbleH, 16);
      ctx.fillStyle = state.paper === 'night' ? 'rgba(16,26,21,0.92)' : 'rgba(247,244,234,0.92)';
      ctx.fill();
      ctx.strokeStyle = state.paper === 'night' ? 'rgba(234,244,238,0.35)' : 'rgba(12,19,15,0.25)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = textColor;
      for (let li=0; li<lines.length; li++){
        ctx.fillText(lines[li], bx + 14, by + 40 + li*34);
      }
      ctx.restore();
    }
  }

  // stickers (draw after panels so they sit on top)
  for (const s of state.stickers){
    drawStickerInstance(s);
  }

  // selection ring
  if (state.selectedStickerId){
    const s = state.stickers.find(x => x.id === state.selectedStickerId);
    if (s){
      ctx.save();
      const box = stickerAABB(s);
      ctx.strokeStyle = 'rgba(110,231,183,0.75)';
      ctx.lineWidth = 4;
      ctx.setLineDash([8,8]);
      roundRect(box.x, box.y, box.w, box.h, 16);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function roundRect(x,y,w,h,r){
  const rr = Math.min(r, w/2, h/2);
  ctx.beginPath();
  ctx.moveTo(x+rr, y);
  ctx.arcTo(x+w, y, x+w, y+h, rr);
  ctx.arcTo(x+w, y+h, x, y+h, rr);
  ctx.arcTo(x, y+h, x, y, rr);
  ctx.arcTo(x, y, x+w, y, rr);
  ctx.closePath();
}

function drawStickerInstance(s){
  const def = STICKERS.find(d => d.kind === s.kind) || STICKERS[0];
  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.rotate(s.r || 0);
  const scale = s.s || 1;
  ctx.scale(scale, scale);
  def.draw(ctx);
  ctx.restore();
}

function stickerAABB(s){
  // Approximate bounding box by sampling a fixed base box and transforming.
  const base = { x:-120, y:-120, w:240, h:240 };
  const pts = [
    {x:base.x, y:base.y},
    {x:base.x+base.w, y:base.y},
    {x:base.x+base.w, y:base.y+base.h},
    {x:base.x, y:base.y+base.h}
  ];
  const r = s.r || 0, sc = s.s || 1;
  const cos = Math.cos(r), sin = Math.sin(r);
  const t = pts.map(p => {
    const x = p.x * sc, y = p.y * sc;
    return { x: s.x + x*cos - y*sin, y: s.y + x*sin + y*cos };
  });
  const xs = t.map(p=>p.x), ys = t.map(p=>p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  return { x:minX, y:minY, w:maxX-minX, h:maxY-minY };
}

function hitSticker(mx,my){
  for (let i=state.stickers.length-1; i>=0; i--){
    const s = state.stickers[i];
    const box = stickerAABB(s);
    if (mx >= box.x && mx <= box.x+box.w && my >= box.y && my <= box.y+box.h){
      return s;
    }
  }
  return null;
}

// --- Sticker drawings ---
function drawLeaf(ctx){
  ctx.save();
  ctx.fillStyle = 'rgba(110,231,183,0.95)';
  ctx.strokeStyle = 'rgba(12,19,15,0.45)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(0,-90);
  ctx.quadraticCurveTo(90,-35, 35,40);
  ctx.quadraticCurveTo(0,90, -35,40);
  ctx.quadraticCurveTo(-90,-35, 0,-90);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(12,19,15,0.30)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0,-70);
  ctx.lineTo(0,70);
  ctx.stroke();
  ctx.restore();
}

function drawSlothBody(ctx, opts={}){
  const fur = opts.fur || 'rgba(180,162,140,0.95)';
  const face = opts.face || 'rgba(245,236,224,0.95)';
  const ink = opts.ink || 'rgba(12,19,15,0.70)';
  // body
  ctx.save();
  ctx.fillStyle = fur;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 6;
  roundPath(ctx, -85, -35, 170, 150, 70);
  ctx.fill();
  ctx.stroke();
  // face mask
  ctx.fillStyle = face;
  roundPath(ctx, -60, -22, 120, 95, 50);
  ctx.fill();
  ctx.stroke();
  // eye patches
  ctx.fillStyle = 'rgba(110,94,76,0.55)';
  oval(ctx, -28, 10, 34, 28);
  oval(ctx, 28, 10, 34, 28);
  // eyes
  ctx.fillStyle = 'rgba(12,19,15,0.85)';
  circle(ctx, -28, 14, 6);
  circle(ctx, 28, 14, 6);
  // nose
  ctx.fillStyle = 'rgba(12,19,15,0.70)';
  circle(ctx, 0, 30, 7);
  // smile
  ctx.strokeStyle = 'rgba(12,19,15,0.55)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(-8, 38, 12, 0.1, Math.PI*0.9);
  ctx.stroke();
  ctx.restore();
}

function drawSlothHang(ctx){
  ctx.save();
  // vine
  ctx.strokeStyle = 'rgba(12,19,15,0.55)';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-120,-95);
  ctx.quadraticCurveTo(0,-135, 120,-95);
  ctx.stroke();

  // arms holding vine
  ctx.strokeStyle = 'rgba(180,162,140,0.95)';
  ctx.lineWidth = 22;
  ctx.beginPath();
  ctx.moveTo(-65,-70);
  ctx.quadraticCurveTo(-90,-90,-95,-98);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(65,-70);
  ctx.quadraticCurveTo(90,-90,95,-98);
  ctx.stroke();

  // body
  ctx.translate(0,20);
  drawSlothBody(ctx);
  // little feet
  ctx.fillStyle = 'rgba(180,162,140,0.95)';
  ctx.strokeStyle = 'rgba(12,19,15,0.55)';
  ctx.lineWidth = 6;
  roundPath(ctx, -65, 80, 55, 40, 20); ctx.fill(); ctx.stroke();
  roundPath(ctx, 10, 80, 55, 40, 20); ctx.fill(); ctx.stroke();
  ctx.restore();
}

function drawSlothWave(ctx){
  ctx.save();
  drawSlothBody(ctx);
  // raised arm
  ctx.strokeStyle = 'rgba(180,162,140,0.95)';
  ctx.lineWidth = 20;
  ctx.lineCap='round';
  ctx.beginPath();
  ctx.moveTo(70,-10);
  ctx.quadraticCurveTo(115,-50, 80,-100);
  ctx.stroke();
  // fingers
  ctx.strokeStyle = 'rgba(12,19,15,0.55)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(78,-98); ctx.lineTo(100,-105);
  ctx.moveTo(78,-98); ctx.lineTo(92,-120);
  ctx.stroke();
  ctx.restore();
}

function drawSlothSip(ctx){
  ctx.save();
  drawSlothBody(ctx);
  // cup
  ctx.save();
  ctx.translate(92,50);
  ctx.fillStyle = 'rgba(147,197,253,0.92)';
  ctx.strokeStyle = 'rgba(12,19,15,0.55)';
  ctx.lineWidth = 6;
  roundPath(ctx, -40, -30, 80, 70, 18);
  ctx.fill(); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(18,-15);
  ctx.quadraticCurveTo(50,-10, 40,20);
  ctx.quadraticCurveTo(34,38, 14,34);
  ctx.stroke();
  // straw
  ctx.strokeStyle = 'rgba(12,19,15,0.55)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(-5,-35);
  ctx.lineTo(-5,-70);
  ctx.lineTo(20,-86);
  ctx.stroke();
  ctx.restore();
  ctx.restore();
}

function roundPath(ctx, x,y,w,h,r){
  const rr = Math.min(r, w/2, h/2);
  ctx.beginPath();
  ctx.moveTo(x+rr,y);
  ctx.arcTo(x+w,y,x+w,y+h,rr);
  ctx.arcTo(x+w,y+h,x,y+h,rr);
  ctx.arcTo(x,y+h,x,y,rr);
  ctx.arcTo(x,y,x+w,y,rr);
  ctx.closePath();
}
function circle(ctx,x,y,r){
  ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
}
function oval(ctx,x,y,rx,ry){
  ctx.beginPath(); ctx.ellipse(x,y,rx,ry,0,0,Math.PI*2); ctx.fill();
}

// --- UI wiring ---
const layoutSel = $('#layout');
const paperSel = $('#paper');
const titleInp = $('#title');
const captionsDiv = $('#captions');
const stickerBar = $('#stickerBar');
const helpDlg = $('#help');

function rebuildCaptions(){
  captionsDiv.innerHTML = '';
  state.captions = state.captions.slice(0, state.layout);
  while (state.captions.length < state.layout) state.captions.push('');

  for (let i=0;i<state.layout;i++){
    const inp = el('input', { type:'text', maxlength:'120', placeholder:`Panel ${i+1}: caption…`, value: state.captions[i] });
    inp.addEventListener('input', () => {
      state.captions[i] = inp.value;
      persistDraft();
      draw();
    });
    const row = el('div', { class:'row' }, [el('label', {}, [document.createTextNode(`#${i+1}`)]), inp]);
    captionsDiv.append(row);
  }
}

function rebuildStickerBar(){
  stickerBar.innerHTML = '';
  for (const s of STICKERS){
    const chip = el('button', { class:'stickerChip', type:'button', title:s.name });
    chip.append(svgThumb(s.kind));
    chip.append(document.createTextNode(s.name));
    chip.addEventListener('click', () => addSticker(s.kind));
    stickerBar.append(chip);
  }
}

function svgThumb(kind){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 64 64');
  const p=document.createElementNS(ns,'path');
  p.setAttribute('fill', kind==='leaf' ? 'rgba(110,231,183,0.95)' : 'rgba(245,236,224,0.95)');
  p.setAttribute('d', kind==='leaf'
    ? 'M32 6C46 14 58 26 50 40c-6 10-18 16-18 16S20 50 14 40C6 26 18 14 32 6Z'
    : 'M18 26c3-9 10-14 14-14s11 5 14 14c1 4-2 9-6 9H24c-4 0-7-5-6-9Z');
  svg.appendChild(p);
  return svg;
}

function addSticker(kind){
  const s = { id: uid(), kind, x: canvas.width/2, y: canvas.height/2 + 40, s: 1, r: 0 };
  state.stickers.push(s);
  state.selectedStickerId = s.id;
  persistDraft();
  draw();
}

$('#btnAddSticker').addEventListener('click', () => addSticker('hang'));
$('#btnClearStickers').addEventListener('click', () => {
  state.stickers = [];
  state.selectedStickerId = null;
  persistDraft();
  draw();
});

layoutSel.addEventListener('change', () => {
  state.layout = Number(layoutSel.value);
  rebuildCaptions();
  persistDraft();
  draw();
});

paperSel.addEventListener('change', () => {
  state.paper = paperSel.value;
  persistDraft();
  draw();
});

titleInp.addEventListener('input', () => {
  state.title = titleInp.value;
  persistDraft();
  draw();
});

$('#btnHelp').addEventListener('click', () => helpDlg.showModal());

// Canvas interactions (drag, scale, rotate)
let dragging = null;
let dragDX = 0, dragDY = 0;

function canvasToLocal(evt){
  const rect = canvas.getBoundingClientRect();
  const x = (evt.clientX - rect.left) * (canvas.width / rect.width);
  const y = (evt.clientY - rect.top) * (canvas.height / rect.height);
  return {x,y};
}

canvas.addEventListener('pointerdown', (evt) => {
  canvas.setPointerCapture(evt.pointerId);
  const {x,y} = canvasToLocal(evt);
  const hit = hitSticker(x,y);
  if (hit){
    state.selectedStickerId = hit.id;
    dragging = hit;
    dragDX = x - hit.x;
    dragDY = y - hit.y;
    // bring to front
    state.stickers = state.stickers.filter(s => s.id !== hit.id);
    state.stickers.push(hit);
    draw();
  } else {
    state.selectedStickerId = null;
    draw();
  }
});
canvas.addEventListener('pointermove', (evt) => {
  if (!dragging) return;
  const {x,y} = canvasToLocal(evt);
  dragging.x = x - dragDX;
  dragging.y = y - dragDY;
  draw();
});
canvas.addEventListener('pointerup', () => {
  if (dragging){
    persistDraft();
  }
  dragging = null;
});

canvas.addEventListener('wheel', (evt) => {
  const sel = state.stickers.find(s => s.id === state.selectedStickerId);
  if (!sel) return;
  evt.preventDefault();
  const dir = Math.sign(evt.deltaY);
  const amt = Math.min(0.18, Math.abs(evt.deltaY)/1200);
  if (evt.shiftKey){
    sel.r += dir * amt * 2.4;
  } else {
    sel.s = clamp((sel.s || 1) * (dir > 0 ? (1-amt) : (1+amt)), 0.35, 2.6);
  }
  persistDraft();
  draw();
}, { passive:false });

function isTypingTarget(target){
  const t = target || document.activeElement;
  if (!t) return false;
  const tag = (t.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button') return true;
  if (t.isContentEditable) return true;
  // If focus is inside a dialog, assume user is interacting with dialog controls.
  if (t.closest && t.closest('dialog')) return true;
  return false;
}

window.addEventListener('keydown', (evt) => {
  // Don't steal keys while typing in inputs/selects or interacting with dialogs.
  if (isTypingTarget(evt.target)) return;

  const sel = state.stickers.find(s => s.id === state.selectedStickerId);

  // Delete selected sticker
  if ((evt.key === 'Delete' || evt.key === 'Backspace') && sel){
    evt.preventDefault();
    state.stickers = state.stickers.filter(s => s.id !== sel.id);
    state.selectedStickerId = null;
    persistDraft();
    draw();
    return;
  }

  // Escape clears selection
  if (evt.key === 'Escape'){
    if (state.selectedStickerId){
      evt.preventDefault();
      state.selectedStickerId = null;
      draw();
    }
    return;
  }

  if (!sel) return;

  const step = evt.shiftKey ? 22 : 8;
  const rotStep = evt.shiftKey ? 0.14 : 0.07;

  // Move with arrows
  if (evt.key === 'ArrowLeft'){ evt.preventDefault(); sel.x -= step; }
  else if (evt.key === 'ArrowRight'){ evt.preventDefault(); sel.x += step; }
  else if (evt.key === 'ArrowUp'){ evt.preventDefault(); sel.y -= step; }
  else if (evt.key === 'ArrowDown'){ evt.preventDefault(); sel.y += step; }
  // Rotate with [ and ]
  else if (evt.key === '['){ evt.preventDefault(); sel.r = (sel.r || 0) - rotStep; }
  else if (evt.key === ']'){ evt.preventDefault(); sel.r = (sel.r || 0) + rotStep; }
  // Scale with +/-
  else if (evt.key === '+' || evt.key === '='){
    evt.preventDefault();
    sel.s = clamp((sel.s || 1) * 1.06, 0.35, 2.6);
  }
  else if (evt.key === '-' || evt.key === '_'){
    evt.preventDefault();
    sel.s = clamp((sel.s || 1) * 0.94, 0.35, 2.6);
  }
  else {
    return;
  }

  // Keep it inside the canvas-ish area (soft clamp)
  sel.x = clamp(sel.x, 40, canvas.width - 40);
  sel.y = clamp(sel.y, 40, canvas.height - 40);

  persistDraft();
  draw();
});

function clamp(x,a,b){return Math.max(a, Math.min(b,x));}

// Export / Share
$('#btnExport').addEventListener('click', exportPNG);
async function exportPNG(){
  // Ensure fresh render
  state.selectedStickerId = null;
  draw();
  const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0,10);
  a.href = URL.createObjectURL(blob);
  a.download = `sloth-comic-${stamp}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

$('#btnShare').addEventListener('click', async () => {
  const url = shareURL();

  if (shouldWarnShareURLLength(url)){
    const ok = confirm(
      `This share link is quite long (${url.length} characters).\n\n`+
      `Some apps/browsers may fail to open very long URLs.\n\n`+
      `Suggestions to shorten:\n`+
      `• Remove a few stickers\n`+
      `• Use shorter captions/title\n\n`+
      `Copy anyway?`
    );
    if (!ok) {
      toast('Share copy cancelled.');
      return;
    }
  }

  await navigator.clipboard.writeText(url);
  toast('Share link copied.');
});

function shareURL(){
  const snap = snapshotState();
  const payload = shareEncodeSnapshot(snap);
  const u = new URL(window.location.href);
  u.hash = `s=${payload}`;
  return u.toString();
}

function snapshotState(){
  return {
    v: state.v,
    layout: state.layout,
    paper: state.paper,
    title: state.title,
    captions: state.captions,
    stickers: state.stickers.map(s => ({ kind:s.kind, x:round(s.x), y:round(s.y), s:round(s.s||1,3), r:round(s.r||0,3) }))
  };
}
function round(n, p=0){
  const m = Math.pow(10,p);
  return Math.round(n*m)/m;
}

function applySnapshot(snap){
  if (!snap || typeof snap !== 'object') return;
  state.layout = clamp(Number(snap.layout||2), 1, 4);
  state.paper = String(snap.paper || 'jungle');
  state.title = String(snap.title || '');
  state.captions = Array.isArray(snap.captions) ? snap.captions.map(x => String(x||'')) : ['',''];
  state.captions = state.captions.slice(0, state.layout);
  while (state.captions.length < state.layout) state.captions.push('');
  state.stickers = Array.isArray(snap.stickers) ? snap.stickers.map((x) => ({
    id: uid(),
    kind: String(x.kind || 'hang'),
    x: Number(x.x || canvas.width/2),
    y: Number(x.y || canvas.height/2),
    s: Number(x.s || 1),
    r: Number(x.r || 0)
  })) : [];
  state.selectedStickerId = null;

  // update UI
  layoutSel.value = String(state.layout);
  paperSel.value = state.paper;
  titleInp.value = state.title;
  rebuildCaptions();
  draw();
}

// Saves
const LS_DRAFT = 'slothComicStudio.draft.v1';
const LS_SAVES = 'slothComicStudio.saves.v1';

function persistDraft(){
  localStorage.setItem(LS_DRAFT, JSON.stringify(snapshotState()));
  refreshSavedSelect();
}

function loadDraft(){
  try{
    const s = localStorage.getItem(LS_DRAFT);
    if (s) applySnapshot(JSON.parse(s));
  } catch{}
}

function getSaves(){
  try{
    return JSON.parse(localStorage.getItem(LS_SAVES) || '[]');
  } catch { return []; }
}
function setSaves(list){
  localStorage.setItem(LS_SAVES, JSON.stringify(list));
}

function refreshSavedSelect(){
  const sel = $('#saved');
  const saves = getSaves();
  sel.innerHTML = '';
  sel.append(el('option', { value:'', }, [document.createTextNode('—')]))
  for (const s of saves){
    sel.append(el('option', { value: s.id }, [document.createTextNode(s.name)]));
  }
}

$('#btnSave').addEventListener('click', () => {
  const name = prompt('Name this strip (saved locally on this device):', state.title || 'My sloth comic');
  if (!name) return;
  const saves = getSaves();
  const item = { id: uid(), name, createdAt: Date.now(), snap: snapshotState() };
  saves.unshift(item);
  setSaves(saves.slice(0, 40));
  refreshSavedSelect();
  toast('Saved locally.');
});

$('#btnLoad').addEventListener('click', () => {
  const id = $('#saved').value;
  if (!id) return;
  const saves = getSaves();
  const item = saves.find(s => s.id === id);
  if (item) {
    applySnapshot(item.snap);
    persistDraft();
    toast('Loaded.');
  }
});

$('#btnDelete').addEventListener('click', () => {
  const id = $('#saved').value;
  if (!id) return;
  const saves = getSaves();
  const item = saves.find(s => s.id === id);
  if (!confirm(`Delete "${item?.name || 'this'}" from local saves?`)) return;
  setSaves(saves.filter(s => s.id !== id));
  refreshSavedSelect();
  toast('Deleted.');
});

$('#btnNew').addEventListener('click', () => {
  if (!confirm('Start a new strip? Your current strip remains in the Draft (and you can Save it too).')) return;
  applySnapshot({ layout:2, paper:'jungle', title:'', captions:['',''], stickers:[] });
  persistDraft();
});

// Tiny toast
let toastT = null;
function toast(msg){
  clearTimeout(toastT);
  let n = $('#toast');
  if (!n){
    n = el('div', { id:'toast' });
    Object.assign(n.style, {
      position:'fixed', left:'50%', bottom:'18px', transform:'translateX(-50%)',
      padding:'10px 12px', borderRadius:'999px',
      background:'rgba(18,31,25,0.92)', border:'1px solid rgba(255,255,255,0.14)',
      color:'rgba(234,244,238,0.92)', zIndex:20, fontSize:'12px'
    });
    document.body.appendChild(n);
  }
  n.textContent = msg;
  n.style.opacity = '1';
  toastT = setTimeout(() => { n.style.opacity='0'; }, 1800);
}

// Install prompt
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  $('#btnInstall').style.display = 'inline';
});
$('#btnInstall').addEventListener('click', async (e) => {
  e.preventDefault();
  if (!deferredPrompt) {
    toast('Install is available in your browser menu.');
    return;
  }
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
});

// Share-link import on load
function tryLoadFromHash(){
  const h = (location.hash || '').replace(/^#/, '');
  const m = h.match(/(?:^|&)s=([^&]+)/);
  if (!m) return false;
  try{
    const snap = shareDecodeSnapshot(m[1]);
    applySnapshot(snap);
    toast('Loaded from share link.');
    return true;
  } catch (e) {
    console.warn('Bad share hash', e);
    return false;
  }
}

// Service worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// boot
if (new URLSearchParams(location.search).get('selftest') === '1'){
  try{ runShareCodecSelfTest(); } catch (e){ console.warn('[selftest] failed', e); }
}

rebuildStickerBar();
refreshSavedSelect();
rebuildCaptions();

const loadedFromHash = tryLoadFromHash();
if (!loadedFromHash) loadDraft();

layoutSel.value = String(state.layout);
paperSel.value = state.paper;
titleInp.value = state.title;
rebuildCaptions();
draw();
persistDraft();
