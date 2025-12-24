/* app.js - main logic (Gesture detection, UI state, snow/fireworks, audio & SFX)
   - Designed to be loaded after the DOM
   - Requires MediaPipe hands scripts to be loaded in the HTML
*/

/* ===========================
   1) UI STATE
   =========================== */
const UI = {
  mode: 'scene', // 'scene' or 'fireworks'
  cameraOn: false,
  musicOn: false,
  lightsOn: true, // lights on by default for warm welcome
  sfxOn: true,
  fireworksAutoFire: false,
  setMode(m) {
    this.mode = m;
    document.getElementById('modeLabel').textContent = m === 'scene' ? 'Scene' : 'Fireworks';
    document.getElementById('status').textContent = `Trạng thái: ${m === 'scene' ? 'Scene' : 'Fireworks'}`;
    const sceneEl = document.getElementById('scene');
    if (m === 'scene') { sceneEl.classList.remove('hidden'); } else { sceneEl.classList.add('hidden'); }
  }
};

/* ===========================
   2) AUDIO: music & SFX
   - music: looped arpeggio (WebAudio)
   - sfx: short chime for gifts, per-burst for fireworks
   =========================== */
const AudioMgr = (function(){
  let ctx = null;
  return {
    ensure() { if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)(); return ctx; },
    music: {
      element: null, ctx:null, running:false, oscs:[], master:null,
      start() {
        if (this.running) return;
        // Prefer using a bundled audio file if available (jingle.mp3)
        const audioEl = document.getElementById('bgMusic');
        if (audioEl){
          try{ audioEl.volume = 0.66; const p = audioEl.play(); if (p && typeof p.catch === 'function') p.catch(()=>{}); }catch(e){}
          this.element = audioEl; this.running = true; return;
        }
        // Fallback: oscillator-based ambient music
        this.ctx = AudioMgr.ensure(); this.master = this.ctx.createGain(); this.master.gain.value = 0.12; this.master.connect(this.ctx.destination);
        const now = this.ctx.currentTime; const notes = [262, 330, 392, 523];
        this.oscs = notes.map((f,i)=>{
          const o=this.ctx.createOscillator(); const g=this.ctx.createGain();
          o.type = i%2===0? 'triangle':'sine'; o.frequency.value = f; g.gain.value = 0;
          o.connect(g); g.connect(this.master); o.start();
          const loop=(t)=>{ g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(0,t); g.gain.linearRampToValueAtTime(0.12,t+0.01); g.gain.exponentialRampToValueAtTime(0.0001,t+0.6); };
          loop(now + i*0.1); o._iv = setInterval(()=>loop(this.ctx.currentTime), 800);
          return o;
        }); this.running = true;
      }, stop(){ if(!this.running) return; if (this.element){ try{ this.element.pause(); this.element.currentTime = 0; }catch(e){} this.element=null; this.running=false; return; } this.oscs.forEach(o=>{ clearInterval(o._iv); o.stop(); }); this.running=false; }
    },
    sfx: {
      playGift() {
        if (!UI.sfxOn) return; const ctx = AudioMgr.ensure(); const o = ctx.createOscillator(); const g = ctx.createGain(); o.type='sine'; o.frequency.setValueAtTime(880,ctx.currentTime); g.gain.setValueAtTime(0.001,ctx.currentTime);
        o.connect(g); g.connect(ctx.destination);
        g.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime+0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime+0.6);
        o.start(); setTimeout(()=>{ o.stop(); }, 700);
      },
      playFirework() {
        if (!UI.sfxOn) return; const ctx = AudioMgr.ensure(); const t = ctx.currentTime;
        // create 3 quick oscillators with different pitches
        for (let i=0;i<3;i++){ const o = ctx.createOscillator(); const g=ctx.createGain(); o.type = i===1?'sawtooth':'triangle'; const f = 200 + Math.random()*1200; o.frequency.value = f; g.gain.value = 0.0001; o.connect(g); g.connect(ctx.destination); g.gain.exponentialRampToValueAtTime(0.15, t+0.01); g.gain.exponentialRampToValueAtTime(0.0001, t+0.5 + Math.random()*0.2); o.start(); setTimeout(()=>o.stop(), 700 + Math.random()*200); }
      }
    }
  };
})();

/* ===========================
   3) SNOW ENGINE (optimized)
   - pre-rendered flake sprite (drawImage), fewer flakes based on area
   - uses devicePixelRatio scaling for crispness
   =========================== */
const snow = (function(){
  const cvs = document.getElementById('snowCanvas'); const ctx = cvs.getContext('2d'); let flakes=[]; let w=0,h=0, raf=0; let flakeImg=null; let dpr = Math.max(1, window.devicePixelRatio || 1);
  function makeFlakeSprite(){ flakeImg = document.createElement('canvas'); const s = 16; /* smaller sprite for subtle snow */ flakeImg.width = flakeImg.height = s; const fctx = flakeImg.getContext('2d'); fctx.clearRect(0,0,s,s); fctx.fillStyle = 'rgba(255,255,255,0.95)'; fctx.beginPath(); fctx.arc(s/2,s/2,s*0.38,0,Math.PI*2); fctx.fill(); fctx.globalCompositeOperation = 'lighter'; fctx.fillStyle='rgba(255,255,255,0.14)'; fctx.beginPath(); fctx.arc(s/2,s/2,s*0.58,0,Math.PI*2); fctx.fill(); }
  function resize(){ const r = { width: window.innerWidth, height: window.innerHeight, left:0, top:0 }; w = Math.floor(r.width); h = Math.floor(r.height); cvs.width = Math.floor(r.width * dpr); cvs.height = Math.floor(r.height * dpr); cvs.style.width = r.width + 'px'; cvs.style.height = r.height + 'px'; ctx.setTransform(dpr,0,0,dpr,0,0);
    // update avoidance rects on resize
    const avoidEls = Array.from(document.querySelectorAll('header.controls, .scene'));
    avoidRects = avoidEls.map(el=> el.getBoundingClientRect()); }
  function init(){ resize(); makeFlakeSprite();
    const isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints && navigator.maxTouchPoints>0);
    const divisor = isTouch ? 47000 : 39000; // lighter on touch devices
    const count = Math.max(14, Math.min(140, Math.round(w*h/divisor)));

    // Compute avoidance rectangles (header.controls and .scene) in viewport coordinates
    const avoidEls = Array.from(document.querySelectorAll('header.controls, .scene'));
    avoidRects = avoidEls.map(el=> el.getBoundingClientRect());

    flakes = Array.from({length: count}, ()=>({ x:Math.random()*w, y:Math.random()*h, r:0.5+Math.random()*1.2, s:0.2+Math.random()*0.55, dx:(Math.random()-0.5)*0.3 })); }
  function pointInRect(x,y,rect){ return x >= rect.left && x <= rect.left+rect.width && y >= rect.top && y <= rect.top+rect.height; }
  function update(){ ctx.clearRect(0,0,w,h);
    for (let f of flakes){ f.y += f.s; f.x += f.dx;
      if (f.y > h+10){ f.y = -10; f.x = Math.random()*w; }
      const size = Math.max(1, f.r*1.9);
      const alpha = Math.min(1, 0.32 + (f.r/5));

      // Avoid drawing where the tree or header are (do not occlude important UI)
      let blocked = false;
      for (let r of (avoidRects||[])){
        if (pointInRect(f.x, f.y, r)) { blocked = true; break; }
      }
      if (blocked) continue; // skip drawing this flake over UI/tree

      ctx.globalAlpha = alpha;
      ctx.drawImage(flakeImg, f.x - size/2, f.y - size/2, size, size);
    }
    raf = requestAnimationFrame(update);
  }
  window.addEventListener('resize', () => { resize(); init(); });
  return { start(){ init(); cancelAnimationFrame(raf); update(); }, stop(){ cancelAnimationFrame(raf); ctx.clearRect(0,0,w,h); } };
})();

/* ===========================
   4) FIREWORKS ENGINE (optimized)
   - particle pooling to avoid allocations
   - cap max particles, lower spawn sizes, throttle updates to ~30fps
   - devicePixelRatio aware
   =========================== */
const fireworks = (function(){
  const cvs = document.getElementById('fireworksCanvas'); const ctx = cvs.getContext('2d'); let w=0,h=0, raf=0; let particles=[]; let pool=[]; let autoInterval=null; const MAX_PARTICLES = 700; let lastTick = 0; const MIN_DT = 33; // ~30fps
  function resize(){ const r = cvs.getBoundingClientRect(); const dpr = Math.max(1, window.devicePixelRatio || 1); w = Math.floor(r.width); h = Math.floor(r.height); cvs.width = Math.floor(r.width * dpr); cvs.height = Math.floor(r.height * dpr); cvs.style.width = r.width + 'px'; cvs.style.height = r.height + 'px'; ctx.setTransform(dpr,0,0,dpr,0,0); }
  function createParticle(){ return { x:0,y:0,vx:0,vy:0,life:0,age:0,c:'#fff',size:2 }; }
  function spawn(x,y,force=1){ if (particles.length > MAX_PARTICLES) return; const hue = Math.random()*360; const count = 10 + Math.round(Math.random()*18*force); for (let i=0;i<count;i++){ const p = pool.pop() || createParticle(); p.x = x; p.y = y; p.vx = (Math.random()-0.5)*(4+3*force); p.vy = (Math.random()-0.5)*(4+3*force) - 1.6*force; p.life = 40 + Math.round(Math.random()*40); p.age = 0; p.c = `hsl(${hue + Math.random()*40 - 20} 80% 60%)`; p.size = 1.5 + Math.random()*2.5; particles.push(p); }
    AudioMgr.sfx.playFirework(); }
  function update(t=0){ if (!lastTick) lastTick = t; if (t - lastTick < MIN_DT){ raf = requestAnimationFrame(update); return; } lastTick = t; // throttle to ~30fps
    // fade background slightly for trails
    ctx.fillStyle = 'rgba(6,10,28,0.18)'; ctx.fillRect(0,0,w,h);
    for (let i = particles.length-1; i>=0; i--){ const p = particles[i]; p.age++; p.vy += 0.06; p.x += p.vx; p.y += p.vy; const alpha = Math.max(0, 1 - p.age/p.life); ctx.globalAlpha = alpha; ctx.fillStyle = p.c; ctx.beginPath(); ctx.arc(p.x,p.y, Math.max(0.5, p.size*alpha), 0, Math.PI*2); ctx.fill(); if (p.age > p.life){ particles.splice(i,1); pool.push(p); } }
    raf = requestAnimationFrame(update);
  }
  window.addEventListener('resize', resize);
  return {
    start(){ resize(); cancelAnimationFrame(raf); lastTick = 0; update(); }, stop(){ cancelAnimationFrame(raf); particles = []; pool = []; ctx.clearRect(0,0,w,h); if(autoInterval){ clearInterval(autoInterval); autoInterval = null;} },
    burstAt(x,y,force=1){ spawn(x,y,force); },
    startAuto(){ if(autoInterval) return; autoInterval = setInterval(()=>{ const rx = Math.random()*w; const ry = Math.random()*h*0.5 + h*0.05; spawn(rx,ry,0.8+Math.random()); }, 550); },
    stopAuto(){ if(autoInterval){ clearInterval(autoInterval); autoInterval=null; } }
  };
})();

/* ===========================
   5) GIFTS + SFX hookup
   =========================== */
const GREETINGS = [
  "🎄 Giáng Sinh an lành, mong bạn luôn bình yên trong lòng",
  "❄️ Noel ấm áp, niềm vui ở lại thật lâu",
  "✨ Chúc bạn một mùa Giáng Sinh nhẹ nhàng và nhiều nụ cười",
  "🎁 Quà nhỏ thôi, nhưng mong niềm vui thật lớn",
  "⭐ Noel đến rồi, mong mọi điều tốt đẹp tìm đến bạn",
  "🔔 Chúc bạn Giáng Sinh vui vẻ và năm mới đầy hy vọng",
  "🕯️ Bình an trong tim, ấm áp trong từng khoảnh khắc",
  "🎅 Mong Giáng Sinh mang đến cho bạn thật nhiều năng lượng tích cực",
  "🌟 Chúc bạn luôn mỉm cười, không chỉ trong mùa Noel",
  "🎄 Noel này, hãy yêu thương bản thân nhiều hơn một chút",
  "❄️ Chúc bạn an yên giữa những ngày cuối năm",
  "🎁 Giáng Sinh vui vẻ – mọi điều rồi sẽ ổn thôi",
  "✨ Một mùa Noel dịu dàng và đầy ắp yêu thương",
  "🔔 Chúc bạn đón Giáng Sinh bằng một trái tim thật nhẹ",
  "⭐ Noel đến, mong bạn luôn tin vào những điều tốt đẹp",
  "🎄Quà nhỏ - Niềm vui lớn, chúc bạn sẽ có một ngày giáng sinh vui vẻ, không tiêu cực mà luôn tích cực với cuộc sống !",
  "🎄Chúc bạn một mùa Giáng Sinh an lành, trái tim luôn ấm áp, tâm trí nhẹ nhàng và mỗi ngày trôi qua đều có ít nhất một lý do để mỉm cười",
  "🎄Mong rằng Giáng Sinh này sẽ mang đến cho bạn sự bình yên trong tâm hồn, niềm vui trong những điều giản dị và động lực để tiếp tục tin vào những điều tốt đẹp phía trước",
  "🎄Chúc bạn một mùa Noel tràn đầy yêu thương, nơi những lo toan tạm lùi lại phía sau, chỉ còn lại sự ấm áp của gia đình, bạn bè và những khoảnh khắc đáng nhớ",
  "🎄Hy vọng ánh đèn Giáng Sinh sẽ soi sáng những ước mơ còn dang dở, mang đến cho bạn niềm tin hy vọng và thật nhiều năng lượng tích cực cho chặng đường sắp tới",
  "🎄Chúc bạn có một Giáng Sinh thật yên bình, lòng không vướng bận muộn phiền, tim không thiếu yêu thương và mỗi ngày đều sống trọn vẹn với điều mình trân quý",
  "🎄Mùa Giáng Sinh này, mong bạn luôn giữ được sự lạc quan, học cách yêu thương bản thân nhiều hơn và tin rằng mọi cố gắng của bạn rồi sẽ được đền đáp xứng đáng",
  "🎄Chúc bạn đón một mùa Noel ấm áp bên những người quan trọng, để từng khoảnh khắc đều trở thành kỷ niệm đẹp và là động lực cho một năm mới nhiều hy vọng"
];
function showGreetingModal(text){
  const overlay = document.getElementById('modalOverlay');
  const modalContent = document.getElementById('greetingContent');
  const closeBtn = document.getElementById('modalClose');
  if (!overlay || !modalContent || !closeBtn) return; // safety
  modalContent.textContent = text;
  overlay.classList.add('open'); overlay.setAttribute('aria-hidden','false');
  document.body.classList.add('modal-open');
  // focus close button for accessibility
  closeBtn.focus();
  if (UI.sfxOn) AudioMgr.sfx.playGift();
}

function closeGreetingModal(){
  const overlay = document.getElementById('modalOverlay');
  if (!overlay) return; overlay.classList.remove('open'); overlay.setAttribute('aria-hidden','true');
  document.body.classList.remove('modal-open');
}

// Biến để lưu chỉ số của lời chúc cuối cùng, giúp tránh lặp lại
let lastGreetingIndex = -1;

function setupGifts(){
  document.querySelectorAll('.gift').forEach(g=>{
    g.addEventListener('click', ()=>{
      let randomIndex;
      // Logic chống lặp: Lấy ngẫu nhiên cho đến khi khác với lần trước
      // Chỉ thực hiện nếu có nhiều hơn 1 lời chúc
      if (GREETINGS.length > 1) {
        do {
          randomIndex = Math.floor(Math.random() * GREETINGS.length);
        } while (randomIndex === lastGreetingIndex);
      } else {
        randomIndex = 0; // Nếu chỉ có 1 lời chúc thì luôn lấy nó
      }
      
      lastGreetingIndex = randomIndex; // Cập nhật chỉ số của lời chúc vừa được chọn
      const randomGreeting = GREETINGS[randomIndex];

      // Hiệu ứng nhấp nháy trên hộp quà
      g.classList.add('open');
      setTimeout(()=> g.classList.remove('open'), 420);

      // Hiển thị lời chúc ngẫu nhiên trong modal
      showGreetingModal(randomGreeting);
    });
  });

  // Các trình xử lý sự kiện cho việc đóng modal (giữ nguyên)
  const overlay = document.getElementById('modalOverlay');
  const modal = document.getElementById('greetingModal');
  const closeBtn = document.getElementById('modalClose');
  if (overlay){
    overlay.addEventListener('click', (e)=>{ if (e.target === overlay) closeGreetingModal(); });
  }
  if (closeBtn){ closeBtn.addEventListener('click', closeGreetingModal); }
  // Đóng bằng phím Escape
  document.addEventListener('keydown', (e)=>{ if (e.key === 'Escape') closeGreetingModal(); });
}


/* ===========================
   6) GESTURE DETECTION - configurable thresholds
   =========================== */
class GestureDetector {
  constructor(videoEl, callbacks = {}, opts = {}){
    this.video = videoEl; this.camera = null; this.hands = null; this.running = false;
    this.onTwoToggle = callbacks.onTwoToggle || function(){};
    this.onFourStart = callbacks.onFourStart || function(){};
    this.onFourEnd = callbacks.onFourEnd || function(){};
    // thresholds configurables
    this.twoThreshold = opts.twoThreshold ?? 6; // frames required
    this.fourThreshold = opts.fourThreshold ?? 5;
    this.twoCounter = 0; this.twoActive = false; this.fourCounter = 0; this.fourActive = false;
    this.initHands();
  }
  initHands(){ const hands = new Hands({locateFile:(f)=>`https://cdn.jsdelivr.net/npm/@mediapipe/hands/${f}`}); hands.setOptions({ maxNumHands:1, modelComplexity:1, minDetectionConfidence:0.6, minTrackingConfidence:0.5 }); hands.onResults(this.onResults.bind(this)); this.hands = hands; }
  async start(){ if (this.running) return; this.camera = new Camera(this.video, { onFrame: async ()=>{ await this.hands.send({image:this.video}); }, width:640, height:480 }); await this.camera.start(); this.running = true; }
  stop(){ if(!this.running) return; this.camera.stop(); this.running=false; }
  countFingers(landmarks){ if(!landmarks) return 0; const tips=[8,12,16,20]; const pips=[6,10,14,18]; let count=0; for(let i=0;i<4;i++){ if (landmarks[tips[i]].y < landmarks[pips[i]].y) count++; } return count; }
  onResults(results){ const lm = (results.multiHandLandmarks && results.multiHandLandmarks[0]) || null; if(!lm){ this.twoCounter = 0; this.fourCounter = 0; if(this.fourActive){ this.fourActive=false; this.onFourEnd(); } return; } const c = this.countFingers(lm);
    if (c === 2) { this.twoCounter++; } else { this.twoCounter = Math.max(0, this.twoCounter-1); }
    if (!this.twoActive && this.twoCounter > this.twoThreshold){ this.twoActive = true; this.onTwoToggle(); }
    else if (this.twoActive && this.twoCounter === 0){ this.twoActive = false; }

    if (c >= 4) { this.fourCounter++; } else { this.fourCounter = Math.max(0, this.fourCounter-1); }
    if (!this.fourActive && this.fourCounter > this.fourThreshold){ this.fourActive = true; this.onFourStart(); }
    if (this.fourActive && this.fourCounter === 0){ this.fourActive = false; this.onFourEnd(); }
  }
}

/* ===========================
   7) BOOTSTRAP + UI bindings
   =========================== */
let gesture = null;
function setupGesture() {
  const cam = document.getElementById('cam');
  gesture = new GestureDetector(cam, {
    onTwoToggle: ()=>{ const newMode = UI.mode === 'scene' ? 'fireworks' : 'scene'; UI.setMode(newMode); },
    onFourStart: ()=>{ UI.fireworksAutoFire = true; fireworks.startAuto(); },
    onFourEnd: ()=>{ UI.fireworksAutoFire = false; fireworks.stopAuto(); }
  }, { twoThreshold: parseInt(document.getElementById('twoFrames')?.value ?? 6,10), fourThreshold: parseInt(document.getElementById('fourFrames')?.value ?? 5,10) });
}

function initScene(){ snow.start(); fireworks.start(); UI.setMode('scene'); setupGifts(); }

// UI elements
const btnCamera = document.getElementById('btnCamera'); const btnMusic = document.getElementById('btnMusic'); const btnLights = document.getElementById('btnLights'); const btnMode = document.getElementById('btnMode'); const btnReset = document.getElementById('btnReset'); const btnSfx = document.getElementById('btnSfx'); const btnSettings = document.getElementById('btnSettings'); const settingsPanel = document.getElementById('settingsPanel');

btnCamera.addEventListener('click', async ()=>{
  const camVideo = document.getElementById('cam');
  if (!UI.cameraOn){ try{ await gesture.start(); camVideo.classList.add('on'); btnCamera.classList.add('toggled'); btnCamera.textContent='🚫 Tắt Camera'; UI.cameraOn=true; } catch(e){ alert('Không thể bật camera. Chạy trên localhost/HTTPS và cho phép quyền camera.'); } }
  else { gesture.stop(); camVideo.classList.remove('on'); btnCamera.classList.remove('toggled'); btnCamera.textContent='🔲 Bật Camera'; UI.cameraOn=false; }
});

btnMusic.addEventListener('click', ()=>{ if (AudioMgr.music.running){ AudioMgr.music.stop(); UI.musicOn=false; btnMusic.classList.remove('toggled'); btnMusic.textContent='🎵 Bật nhạc'; } else { AudioMgr.music.start(); UI.musicOn=true; btnMusic.classList.add('toggled'); btnMusic.textContent='⏸ Tắt nhạc'; } });

btnSfx.addEventListener('click', ()=>{ UI.sfxOn = !UI.sfxOn; btnSfx.classList.toggle('toggled', UI.sfxOn); btnSfx.textContent = UI.sfxOn ? '🔊 SFX: BẬT' : '🔇 SFX: TẮT'; });

btnLights.addEventListener('click', ()=>{ UI.lightsOn = !UI.lightsOn; const tree = document.getElementById('tree'); tree.classList.toggle('lights-on', UI.lightsOn); btnLights.classList.toggle('toggled', UI.lightsOn); btnLights.textContent = UI.lightsOn ? '💡 Đèn: BẬT' : '💡 Ánh sáng'; });

btnMode.addEventListener('click', ()=>{ const newMode = UI.mode === 'scene' ? 'fireworks' : 'scene'; UI.setMode(newMode); });

btnReset.addEventListener('click', ()=>{
  UI.setMode('scene');
  if (UI.cameraOn){ gesture.stop(); UI.cameraOn=false; document.getElementById('cam').classList.remove('on'); btnCamera.classList.remove('toggled'); btnCamera.textContent='🔲 Bật Camera'; }
  UI.musicOn = false; AudioMgr.music.stop(); btnMusic.classList.remove('toggled'); btnMusic.textContent='🎵 Bật nhạc';
  UI.lightsOn = false; document.getElementById('tree').classList.remove('lights-on'); btnLights.classList.remove('toggled');
  UI.sfxOn = true; btnSfx.classList.remove('toggled'); btnSfx.textContent='🔊 SFX: BẬT';
  fireworks.stopAuto(); UI.fireworksAutoFire=false; fireworks.stop(); fireworks.start();
  document.querySelectorAll('.greeting').forEach(g=>{ g.classList.remove('show'); });
});

btnSettings.addEventListener('click', ()=>{ settingsPanel.classList.toggle('open'); });
document.getElementById('applySettings')?.addEventListener('click', ()=>{
  // apply thresholds live
  const t = parseInt(document.getElementById('twoFrames').value,10); const f = parseInt(document.getElementById('fourFrames').value,10);
  if (gesture){ gesture.twoThreshold = t; gesture.fourThreshold = f; }
  settingsPanel.classList.remove('open');
});

// spawn manual fireworks on click
document.getElementById('fireworksCanvas').addEventListener('click', (ev)=>{ const r = ev.target.getBoundingClientRect(); fireworks.burstAt(ev.clientX - r.left, ev.clientY - r.top, 1.3); });

// initialization
initScene(); setupGesture();
// ensure warm lights & UI reflect default lights-on
UI.lightsOn = true; document.getElementById('tree').classList.add('lights-on'); try{ document.getElementById('btnLights').classList.add('toggled'); document.getElementById('btnLights').textContent='💡 Đèn: BẬT'; }catch(e){}
// small entry animation
document.getElementById('stage').style.transform = 'translateY(6px)'; document.getElementById('stage').style.transition = 'transform .6s ease'; setTimeout(()=>{ document.getElementById('stage').style.transform=''; },60);

// ensure fireworks engine is running/cleared
fireworks.stop(); fireworks.start();

// Guarantee snow auto-starts on site load (fallback if script timing varies)
function ensureSnow(){ try{ snow.start(); }catch(e){} }
if (document.readyState === 'complete' || document.readyState === 'interactive'){
  ensureSnow();
} else {
  window.addEventListener('load', ensureSnow);
}
// additional cases: back/forward cache and visibility changes
window.addEventListener('pageshow', (e)=>{ if (e.persisted) ensureSnow(); else ensureSnow(); });
document.addEventListener('DOMContentLoaded', ensureSnow);
document.addEventListener('visibilitychange', ()=>{ if (document.visibilityState === 'visible') ensureSnow(); });


/* End of app.js */