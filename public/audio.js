// Sistema de audio del juego
// Carga los efectos de sonido y la música de fondo, y los expone
// como funciones simples que el cliente llama en los momentos clave.

// Estado global
const Sound = {
  enabled: true,
  musicEnabled: true,
  _ctx: null,
  _master: null,
  _musicGain: null,
  _music: null,
  _musicStarted: false,
  _turboSrc: null, // fuente del sonido de turbo (loop)
  _turboGain: null,
  _loading: {},
  _buffers: {},
  _lastPlay: {} // anti-spam: id -> timestamp
};

// Crear el AudioContext al primer gesto del usuario (requisito de los navegadores)
function ensureAudio() {
  if (Sound._ctx) return Sound._ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  Sound._ctx = new AC();
  Sound._master = Sound._ctx.createGain();
  Sound._master.gain.value = 0.8;
  Sound._master.connect(Sound._ctx.destination);
  Sound._musicGain = Sound._ctx.createGain();
  Sound._musicGain.gain.value = 0.35; // música más baja que los efectos
  Sound._musicGain.connect(Sound._master);
  return Sound._ctx;
}

// Precargar (fetch como ArrayBuffer -> AudioBuffer)
function preload() {
  const files = {
    boost: 'sounds/boost.mp3',
    misil: 'sounds/misil.mp3',
    turbo: 'sounds/turbo.mp3',
    'musica-fondo': 'sounds/musica-fondo.mp3'
  };
  for (const [name, url] of Object.entries(files)) {
    Sound._loading[name] = fetch(url)
      .then((r) => r.arrayBuffer())
      .then((buf) => ensureAudio() ? ensureAudio().decodeAudioData(buf) : null)
      .then((audioBuf) => {
        Sound._buffers[name] = audioBuf;
        Sound._loading[name] = null;
      })
      .catch((e) => {
        console.warn('[audio] No se pudo cargar', name, e);
        Sound._loading[name] = null;
      });
  }
}

// Reproducir un efecto (con volumen y opcional estéreo)
function playEffect(name, volume = 1, rate = 1) {
  if (!Sound.enabled) return;
  if (!Sound._buffers[name]) return; // aún no cargado
  const ctx = ensureAudio();
  if (!ctx) return;
  // Anti-spam: mismo efecto mínimo cada 80ms
  const now = performance.now();
  if (Sound._lastPlay[name] && now - Sound._lastPlay[name] < 80) return;
  Sound._lastPlay[name] = now;

  const src = ctx.createBufferSource();
  src.buffer = Sound._buffers[name];
  const g = ctx.createGain();
  g.gain.value = volume;
  src.connect(g);
  g.connect(Sound._master);
  src.playbackRate.value = rate;
  src.start(0);
}

// Reproducir un sonido en loop (p. ej. el turbo mientras está activo)
function startLoop(name, volume = 1) {
  if (!Sound.enabled) return;
  if (!Sound._buffers[name]) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  // Si ya está sonando, no duplicar
  if (Sound._turboSrc && Sound._turboSrc.buffer === Sound._buffers[name]) return;

  stopLoop(); // detener cualquier loop anterior
  const src = ctx.createBufferSource();
  src.buffer = Sound._buffers[name];
  src.loop = true;
  const g = ctx.createGain();
  g.gain.value = volume;
  src.connect(g);
  g.connect(Sound._master);
  src.start(0);
  Sound._turboSrc = src;
  Sound._turboGain = g;
}

// Detener el sonido en loop (fin del turbo)
function stopLoop() {
  if (Sound._turboSrc) {
    try { Sound._turboSrc.stop(); } catch (e) {}
    Sound._turboSrc = null;
    Sound._turboGain = null;
  }
}

// Música de fondo (loop)
function startMusic() {
  if (!Sound.musicEnabled || Sound._musicStarted) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  if (!Sound._buffers['musica-fondo']) return;
  const src = ctx.createBufferSource();
  src.buffer = Sound._buffers['musica-fondo'];
  src.loop = true;
  src.connect(Sound._musicGain);
  src.start(0);
  Sound._music = src;
  Sound._musicStarted = true;
}

function stopMusic() {
  if (Sound._music) {
    try { Sound._music.stop(); } catch (e) {}
    Sound._music = null;
    Sound._musicStarted = false;
  }
}

function toggleMusic(on) {
  Sound.musicEnabled = on !== false;
  if (Sound.musicEnabled) startMusic();
  else stopMusic();
}

// Parsear nombre de archivo p. ej. "music/boom.mp3" -> "boom"
preload();