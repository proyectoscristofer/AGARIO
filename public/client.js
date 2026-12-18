// Cliente: renderizado, red, partículas, HUD y minimapa

const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d');
const minimapCanvas = document.getElementById('minimap');
const minimapCtx = minimapCanvas.getContext('2d');

// Detección de dispositivo táctil (móvil/tablet)
const isTouchDevice = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
// Detección de Safari (WebKit): es notoriamente lento con shadowBlur y canvas 2D,
// tanto en iPhone/iPad como en Mac. Se aplican las mismas optimizaciones que en móvil.
const isSafari = /^((?!chrome|android|crios|fxios|edg|opr|samsung|ucbrowser).)*safari/i.test(navigator.userAgent) ||
                 (navigator.vendor && navigator.vendor.indexOf('Apple') > -1 && !window.chrome);
// Modo móvil automático: en iPhone/iPad/Android se reduce la carga gráfica
// (DPR limitado, menos sombras, menos puntos por célula) para mantener 60 FPS
const isMobile = isTouchDevice;
// Detección de iOS (iPhone/iPad): no soporta requestFullscreen en el documento,
// se usa un fallback con visualViewport y un botón manual de pantalla completa.
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
              (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// Modo de bajo rendimiento: Safari (móvil o escritorio) o cualquier táctil
const isLowPerf = isMobile || isSafari;

// Modo bajos recursos: reduce efectos visuales para celulares de gama baja
let lowResMode = false;

// Contador de FPS
let fpsLastTime = 0;
let fpsFrames = 0;

// ---------- Monitor de rendimiento: toasts de FPS y latencia ----------
// Detecta bajones de FPS y respuesta deficiente del servidor mientras se juega,
// y muestra un toast sobre el canvas. Con anti-spam: cada aviso se muestra
// como máximo una vez por intervalo.
const perfMonitor = {
  enabled: false,
  fps: 0,
  fpsHistory: [], // últimas muestras de FPS (cada 500ms)
  lastFpsToast: 0, // timestamp del último toast de FPS
  lastLatencyToast: 0, // timestamp del último toast de latencia
  lastLatency: 0,
  latencyHistory: [],
  lastPingSent: 0,
  pendingPong: false,
  pingTimeout: null,
  // Contador de frames propio (independiente del HUD)
  lastFrameTime: 0,
  frameAccum: 0,
  frameCount: 0,
  lastFpsSample: 0,
  // Resolución adaptativa: si el FPS cae sostenidamente, baja el DPR
  adaptiveDpr: null, // DPR actual usado por resize()
  lowPerfStreak: 0, // muestras consecutivas con FPS bajo
  highPerfStreak: 0 // muestras consecutivas con FPS bueno
};

// ---------- Orientación: en móvil el juego se juega en horizontal ----------
const rotateOverlay = document.getElementById('rotate-overlay');
function updateOrientation() {
  if (!isTouchDevice) return; // solo móvil
  if (typeof game === 'undefined') return; // game aún no está definido
  const isPortrait = window.innerHeight > window.innerWidth;
  // Mostrar el aviso SOLO durante el juego (cuando el menú está oculto), no en el menú
  const menuEl = document.getElementById('menu');
  const inGame = menuEl && menuEl.classList.contains('hidden');
  if (rotateOverlay) rotateOverlay.classList.toggle('hidden', !(isPortrait && inGame));
}
window.addEventListener('resize', updateOrientation);
window.addEventListener('orientationchange', () => setTimeout(updateOrientation, 300));

// Intentar forzar la orientación horizontal en móvil (donde el navegador lo permite)
function lockLandscape() {
  if (!isTouchDevice) return;
  try {
    if (screen.orientation && screen.orientation.lock) {
      screen.orientation.lock('landscape').catch(() => {});
    }
  } catch (e) { /* noop */ }
}

// Desbloquear la orientación al volver al menú
function unlockOrientation() {
  if (!isTouchDevice) return;
  try {
    if (screen.orientation && screen.orientation.unlock) {
      screen.orientation.unlock();
    }
  } catch (e) { /* noop */ }
}

const SKINS = [
  { name: 'Clásico', color: '#ff6b6b' },
  { name: 'Azul', color: '#4dabf7' },
  { name: 'Verde', color: '#51cf66' },
  { name: 'Amarillo', color: '#ffd43b' },
  { name: 'Morado', color: '#b197fc' },
  { name: 'Rosa', color: '#f783ac' },
  { name: 'Naranja', color: '#ff922b' },
  { name: 'Cian', color: '#22b8cf' },
  { name: 'Lima', color: '#a9e34b' },
  { name: 'Gris', color: '#adb5bd' }
];

// ---------- Estado del juego (cliente) ----------
const game = {
  worldSize: 4000,
  // Zona segura (estilo Fortnite): el mapa se encoge en 10 minutos
  zone: {
    active: false,
    cx: 2000,
    cy: 2000,
    radius: 2828,
    startRadius: 2828,
    endRadius: 300,
    duration: 600000,
    startTime: 0,
    damagePerSec: 30
  },
    // Puertas de salida (aparecen cada 3 minutos)
    exits: [],
    food: [],
  pellets: [],
  viruses: [],
  powerups: [],
  projectiles: [],
  sentinels: [],
  cells: [],
  leaderboard: [],
  score: 0,
    moneyEarned: 0,
    playerCells: new Set(),
    myId: null,
    alive: false,
  turboActive: false,
  turboWasActive: false,
  turboCooldown: 0,
  hasSplitter: false,
  splitterCount: 0,
  splitterWasActive: false,
  guidedReady: false,
  guidedTarget: null,
  hasWeb: false,
  webCount: 0,
  webWasActive: false,
    mergeCooldown: 0,
    sentinelCooldown: 0,
    sentinelCooldownEnd: 0
  };

// game ya está definido: aplicar orientación inicial
updateOrientation();

// Cámara
const camera = {
  x: 0,
  y: 0,
  zoom: 1,
  autoZoom: 1, // zoom automático según la masa del jugador
  manualZoom: 1 // factor de zoom manual (rueda del mouse)
};

// Partículas
const particles = [];

// Proyectiles interpolados (suavizan el movimiento entre estados del servidor)
const renderProjectiles = new Map(); // id -> { x, y, vx, vy, color, tx, ty }

// Efectos visuales por célula (deformación por paredes, pulso de crecimiento)
const cellFx = new Map(); // id -> { squashX, squashY, grow, prevR }

// Deformación máxima localizada por pared (fracción del radio que se aplana)
const maxDeformLocal = 0.55;

// Power-ups y proyectiles (constantes del cliente)
const CONFIG_POWERUP_RADIUS = 16;
const CONFIG_PROJECTILE_RADIUS = 10;
const CONFIG_WEB_RADIUS = 12;

// Células renderizadas con interpolación suave hacia el estado del servidor
const renderCells = new Map(); // id -> { x, y, r, color, name, isPlayer }

// ---------- Utilidades ----------
function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

// Sombra difuminada: en modo bajos recursos se reduce (más rápido)
// En móvil/Safari también se reduce (shadowBlur es muy costoso en WebKit)
function blur(v) {
  if (lowResMode) return Math.min(4, v * 0.3);
  if (isLowPerf) return Math.min(8, v * 0.5);
  return v;
}

// Tamaño lógico del viewport (px CSS); el canvas físico usa DPR para nitidez
let viewW = window.innerWidth;
let viewH = window.innerHeight;

// En iPhone Safari, window.innerHeight incluye la barra del navegador.
// visualViewport da la altura REAL visible (sin barra).
function getViewportSize() {
  if (window.visualViewport && window.visualViewport.width > 0) {
    return {
      w: window.visualViewport.width,
      h: window.visualViewport.height
    };
  }
  return { w: window.innerWidth, h: window.innerHeight };
}

function resize() {
  // Resolución nítida en pantallas de alta densidad (móviles con DPR 2-3)
  const vp = getViewportSize();
  viewW = vp.w;
  viewH = vp.h;
  // En modo bajos recursos se reduce la resolución (menos píxeles = más rápido)
  // En móvil/Safari se limita el DPR a un ENTERO (1 o 2): Safari renderiza mal
  // los transforms fraccionarios (1.5) causando borrosidad y artefactos.
  // Con DPR 2 en iPhone (nativo 3x) se reduce el trabajo ~2.25x y se ve nítido.
  let dpr = window.devicePixelRatio || 1;
  if (lowResMode) dpr = 1;
  else if (isMobile || isSafari) dpr = Math.min(2, Math.max(1, Math.round(dpr)));
  // Resolución adaptativa: si el monitor bajó el DPR por FPS bajo, respetarlo
  if (perfMonitor.adaptiveDpr !== null && perfMonitor.adaptiveDpr < dpr) dpr = perfMonitor.adaptiveDpr;
  canvas.width = Math.round(viewW * dpr);
  canvas.height = Math.round(viewH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  minimapCanvas.width = Math.round(160 * dpr);
  minimapCanvas.height = Math.round(160 * dpr);
  minimapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resize);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', resize);
}
// Re-aplicar el layout del HUD al cambiar el tamaño (orientación portrait/landscape)
window.addEventListener('resize', () => {
  if (typeof applyHudLayout === 'function') applyHudLayout();
});
resize();

// ---------- Fondo animado del menú (células flotantes) ----------
// Un canvas ligero detrás del menú con células de colores que flotan y
// pulsan suavemente. Se detiene al entrar al juego (el canvas se oculta).
const menuBg = document.getElementById('menu-bg');
let menuBgAnim = null;
if (menuBg) {
  const mbCtx = menuBg.getContext('2d');
  const mbCells = [];
  const MB_COLORS = ['#ff6b6b', '#4dabf7', '#51cf66', '#ffd43b', '#b197fc', '#f783ac', '#ff922b', '#22b8cf'];
  function initMenuBg() {
    const w = (menuBg.width = window.innerWidth);
    const h = (menuBg.height = window.innerHeight);
    mbCells.length = 0;
    const count = Math.min(40, Math.floor((w * h) / 30000));
    for (let i = 0; i < count; i++) {
      mbCells.push({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 8 + Math.random() * 30,
        vx: (Math.random() - 0.5) * 0.4,
        vy: (Math.random() - 0.5) * 0.4,
        color: MB_COLORS[Math.floor(Math.random() * MB_COLORS.length)],
        phase: Math.random() * Math.PI * 2,
        alpha: 0.15 + Math.random() * 0.25
      });
    }
  }
  function drawMenuBg() {
    mbCtx.clearRect(0, 0, menuBg.width, menuBg.height);
    const now = performance.now();
    for (const c of mbCells) {
      c.x += c.vx;
      c.y += c.vy;
      // Rebotar en los bordes
      if (c.x < -c.r) c.x = menuBg.width + c.r;
      if (c.x > menuBg.width + c.r) c.x = -c.r;
      if (c.y < -c.r) c.y = menuBg.height + c.r;
      if (c.y > menuBg.height + c.r) c.y = -c.r;
      // Pulso suave
      const pulse = 1 + 0.15 * Math.sin(now / 800 + c.phase);
      mbCtx.globalAlpha = c.alpha;
      mbCtx.fillStyle = c.color;
      mbCtx.beginPath();
      mbCtx.arc(c.x, c.y, c.r * pulse, 0, Math.PI * 2);
      mbCtx.fill();
    }
    mbCtx.globalAlpha = 1;
    menuBgAnim = requestAnimationFrame(drawMenuBg);
  }
  window.addEventListener('resize', initMenuBg);
  initMenuBg();
  drawMenuBg();
}

// ---------- Menú / skins ----------
let selectedSkin = 0;
const skinRow = document.getElementById('skin-row');
SKINS.forEach((skin, i) => {
  const el = document.createElement('div');
  el.className = 'skin-option' + (i === 0 ? ' selected' : '');
  el.style.background = skin.color;
  el.title = skin.name;
  el.addEventListener('click', () => {
    selectedSkin = i;
    document.querySelectorAll('.skin-option').forEach((s, j) => {
      s.classList.toggle('selected', j === i);
    });
  });
  skinRow.appendChild(el);
});

  // ---------- Modo de juego ----------
    // Todos los jugadores juegan PVP en el mismo mapa (sin bots).
    const selectedMode = 'pvp';
    let currentUser = null; // usuario registrado (o null)

    // ---------- Socket ----------
        // transports: ['websocket'] evita el upgrade polling→ws que falla con
        // 400 en Cloud Run cuando el polling y el websocket caen en instancias distintas.
            const socket = io(window.SERVER_URL || undefined, {
              transports: ['websocket'],
              reconnection: true,
              reconnectionAttempts: Infinity,
              reconnectionDelay: 2000,
              reconnectionDelayMax: 5000,
              timeout: 20000
            });
        // Exponer el socket globalmente para el inspector y el monitor de rendimiento
        window.socket = socket;

// ---------- Firebase (leaderboard global, puntajes, analytics) ----------
// Se inicializa en segundo plano; no bloquea el juego.
let fbReady = false;
let fbSaveScoreFn = null;
let fbTrackFn = null;

// Cargar el módulo de Firebase (ES module) y suscribirse al leaderboard global.
import('./firebase.js').then((mod) => {
  fbSaveScoreFn = mod.saveScore;
  fbTrackFn = mod.trackEvent;
  // Manejar el resultado del login con Google vía redirect
  mod.onGoogleAuthRedirect && mod.onGoogleAuthRedirect((user) => {
    const email = user.email || '';
    const name = user.displayName || email.split('@')[0] || 'google_user';
    const username = name.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16) || 'google_user';
    if (window.socket && window.socket.connected) {
      window.socket.emit('googleLogin', {
        email: email.toLowerCase(),
        username: username,
        googleUid: user.uid
      });
    }
  });
  mod.initFirebase().then(() => {
    fbReady = true;
    if (fbTrackFn) fbTrackFn('game_start');
  });
}).catch((e) => {
  console.warn('[FB] No se pudo cargar Firebase:', e);
});

socket.on('joined', (data) => {
  game.myId = data.id;
  game.worldSize = data.worldSize;
  game.alive = true;
  // Detener la animación del fondo del menú
  if (menuBgAnim) { cancelAnimationFrame(menuBgAnim); menuBgAnim = null; }
  if (menuBg) menuBg.style.display = 'none';
  document.getElementById('menu').classList.add('hidden');
  document.getElementById('hud').classList.remove('hidden');
  document.getElementById('death-screen').classList.add('hidden');
    document.getElementById('victory-screen').classList.add('hidden');
    document.getElementById('disconnect-screen').classList.add('hidden');
    // El clic en "Jugar" es el gesto del usuario: activar audio y música
    ensureAudio();
  startMusic();
  // En iOS Safari con varias pestañas, el fullscreen puede fallar: avisar
  setTimeout(() => {
    if (isIosFullscreenBlocked()) {
      showToast('⚠️ Safari no oculta la barra con varias pestañas. Cierra otras pestañas o usa "Añadir a pantalla de inicio" para pantalla completa.', 6000, 'warn');
    }
  }, 1500);
  updateOrientation();
});

// Estado de las salas: temporizador en los botones si la ronda ya empezó
socket.on('roomStates', (states) => {
  if (!states) return;
  for (const [roomId, st] of Object.entries(states)) {
    const btn = document.getElementById('subroom-' + roomId);
    if (!btn) continue;
    // Quitar temporizador anterior
    let timer = btn.querySelector('.room-timer');
    if (timer) timer.remove();
    // Quitar indicador de lobby
    let lobby = btn.querySelector('.room-lobby');
    if (lobby) lobby.remove();
    // Quitar contador de jugadores
    let count = btn.querySelector('.room-count');
    if (count) count.remove();
    // Quitar indicador de reentrada
    let rejoin = btn.querySelector('.room-rejoin');
    if (rejoin) rejoin.remove();

    // Ventana de reentrada: si el jugador salió de esta sala, tiene 2 min
    // para volver a entrar. Mostrar el tiempo restante de la ventana.
    if (st.rejoinCooldown > 0) {
      rejoin = document.createElement('span');
      rejoin.className = 'room-rejoin';
      btn.appendChild(rejoin);
      const updateRejoin = () => {
        const rem = Math.max(0, st.rejoinCooldown - (Date.now() - st.receivedAt));
        const sec = Math.ceil(rem / 1000);
        rejoin.textContent = '↩️ Volver a entrar (' + sec + 's)';
        if (rem <= 0) {
          rejoin.remove();
          refreshRoomStates(); // actualizar para habilitar el botón
        }
      };
      st.receivedAt = Date.now();
      updateRejoin();
      rejoin._interval = setInterval(updateRejoin, 1000);
      const origRemoveR = rejoin.remove.bind(rejoin);
      rejoin.remove = () => { clearInterval(rejoin._interval); origRemoveR(); };
      // No bloquear: el jugador PUEDE volver a entrar durante la ventana
    }

    // Contador de jugadores: X/15
    count = document.createElement('span');
    count.className = 'room-count';
    count.textContent = '👥 ' + (st.players || 0) + '/' + (st.maxPlayers || 15);
    btn.appendChild(count);

    if (st.active && st.remaining > 0) {
      // Partida en curso: mostrar temporizador de la ronda
      timer = document.createElement('span');
      timer.className = 'room-timer';
      btn.appendChild(timer);
      // Actualizar cada segundo
      const update = () => {
        const rem = Math.max(0, st.remaining - (Date.now() - st.receivedAt));
        const min = Math.floor(rem / 60000);
        const sec = Math.floor((rem % 60000) / 1000);
        timer.textContent = '⏱ ' + min + ':' + (sec < 10 ? '0' : '') + sec;
        if (rem <= 0) timer.remove();
      };
      st.receivedAt = Date.now();
      update();
      timer._interval = setInterval(update, 1000);
      // Limpiar el intervalo si el botón se elimina
      const origRemove = timer.remove.bind(timer);
      timer.remove = () => { clearInterval(timer._interval); origRemove(); };
    } else if (st.lobbyOpen && st.lobbyRemaining > 0) {
      // Lobby abierto: mostrar tiempo para que se cierre la entrada
      lobby = document.createElement('span');
      lobby.className = 'room-lobby';
      btn.appendChild(lobby);
      const updateLobby = () => {
        const rem = Math.max(0, st.lobbyRemaining - (Date.now() - st.receivedAt));
        const min = Math.floor(rem / 60000);
        const sec = Math.floor((rem % 60000) / 1000);
        lobby.textContent = '🕐 Entrada cierra en ' + min + ':' + (sec < 10 ? '0' : '') + sec;
        if (rem <= 0) lobby.remove();
      };
      st.receivedAt = Date.now();
      updateLobby();
      lobby._interval = setInterval(updateLobby, 1000);
      const origRemoveL = lobby.remove.bind(lobby);
      lobby.remove = () => { clearInterval(lobby._interval); origRemoveL(); };
    }
  }
});

// Pedir el estado de las salas al abrir el menú
function refreshRoomStates() {
  socket.emit('getRoomStates');
}

// Actualizar el estado de las salas y el saldo periódicamente mientras el menú está visible
setInterval(() => {
  const menu = document.getElementById('menu');
  if (menu && !menu.classList.contains('hidden')) {
    refreshRoomStates();
    // Actualizar el saldo en tiempo real (por si cambió: recargas, ganancias, etc.)
    if (currentUser) socket.emit('getBalance', { username: currentUser });
  }
}, 5000);

// No se pudo entrar a la sala (saldo insuficiente)
socket.on('join_failed', (data) => {
  const reason = (data && data.reason) || 'No se pudo entrar a la sala';
  setAuthMsg(reason, true);
  // Actualizar el saldo mostrado (por si cambió)
  if (currentUser) socket.emit('getBalance', { username: currentUser });
  // Si no hay fondos suficientes, abrir automáticamente el área de recargas
  const r = (data && data.reason) || '';
  if (r.indexOf('Saldo insuficiente') !== -1 || r.indexOf('insuficiente') !== -1) {
    showToast('⚠️ Fondos insuficientes. Abriendo recarga...', 2500, 'warn');
    if (typeof openRechargeModal === 'function') openRechargeModal();
  }
});

// Si el servidor se cae o se reinicia, mostrar el botón de reanudar
socket.on('disconnect', () => {
  if (game.alive) {
    game.alive = false;
    game.playerCells = new Set();
    game.guidedTarget = null;
    renderCells.clear();
    renderProjectiles.clear();
    cellFx.clear();
    hideJoystick();
    stopLoop();
    document.getElementById('hud').classList.add('hidden');
    document.getElementById('death-screen').classList.add('hidden');
    // Mostrar overlay de desconexión con botón de reanudar
    document.getElementById('disconnect-screen').classList.remove('hidden');
    updateOrientation();
    console.warn('[socket] Desconectado del servidor -> esperando reanudar');
  }
});

// El servidor notifica que el jugador murió o salió por una puerta
socket.on('died', (data) => {
  game.alive = false;
  game.playerCells = new Set();
  game.score = data && data.score ? data.score : game.score;
  renderCells.clear();
  renderProjectiles.clear();
  cellFx.clear();
  hideJoystick();
  stopLoop();
  stopMusic();
  document.getElementById('hud').classList.add('hidden');
  document.getElementById('disconnect-screen').classList.add('hidden');

  // Si salió por una puerta (ganó con dinero), ir al menú normal
  if (data && data.exited) {
    document.getElementById('death-screen').classList.add('hidden');
    document.getElementById('menu').classList.remove('hidden');
    showToast('✅ ¡Saliste con el dinero recolectado!', 4000, 'warn');
  } else {
    // Murió: mostrar pantalla de muerte con botón "Reaparecer"
    // si puede volver a entrar a la misma sala
    const deathScreen = document.getElementById('death-screen');
    const scoreEl = document.getElementById('death-score');
    if (scoreEl) scoreEl.textContent = 'Puntaje: ' + Math.floor(game.score);
    const respawnBtn = document.getElementById('respawn-btn');
        const respawnCost = document.getElementById('respawn-cost');
        if (respawnBtn) {
          // Mostrar el botón si hay una sala a la que volver (jugador registrado)
                  // PERO nunca si la ronda ya terminó (el último jugador comió a todos):
                  // en ese caso el ganador ganó la ronda y no hay nada que reaparecer.
                  const matchOver = !!(data && data.matchOver);
                  const canRespawn = !matchOver && !!(currentUser && lastJoinData && lastJoinData.subroom);
                  respawnBtn.classList.toggle('hidden', !canRespawn);
                  if (canRespawn) respawnBtn.textContent = '⚔️ Reaparecer';
          // Mostrar el costo de reaparición (precio de entrada de la sala)
          if (respawnCost) {
                      if (canRespawn && data && data.respawnFee > 0 && !matchOver) {
              respawnCost.textContent = 'Costo: ' + formatMoney(data.respawnFee) + ' ' + (data.respawnCurrency || 'Bs');
              respawnCost.classList.remove('hidden');
            } else {
              respawnCost.classList.add('hidden');
            }
          }
        }
        deathScreen.classList.remove('hidden');
    updateOrientation();
    unlockOrientation();
    exitFullscreen();
  }

  // Actualizar el saldo (el dinero recolectado se acredita al morir/salir)
  if (currentUser) socket.emit('getBalance', { username: currentUser });

  // Guardar el puntaje en el leaderboard global de Firebase
  if (fbReady && fbSaveScoreFn && game.score > 0) {
    const name = document.getElementById('name-input').value || 'Anónimo';
    fbSaveScoreFn(name, game.score);
    if (fbTrackFn) fbTrackFn('player_died', { score: game.score });
  }
});

  // ---------- Pantalla de victoria ----------
    // El servidor notifica cuando un jugador comió a todos y la ronda terminó.
    socket.on('game_over', (data) => {
      game.alive = false;
      game.playerCells = new Set();
      renderCells.clear();
      renderProjectiles.clear();
      cellFx.clear();
      hideJoystick();
      stopLoop();
      stopMusic();
      document.getElementById('hud').classList.add('hidden');
      document.getElementById('death-screen').classList.add('hidden');
      document.getElementById('disconnect-screen').classList.add('hidden');

      // Dinero recaudado (el del ganador)
      const moneyEl = document.getElementById('victory-money');
      const prize = (data && data.prize) || 0;
      const currency = (data && data.currency) || 'Bs';
      if (moneyEl) moneyEl.textContent = 'Dinero recaudado: ' + formatMoney(prize) + ' ' + currency;

      // Clasificación de la partida
      const listEl = document.getElementById('victory-leaderboard');
      if (listEl) {
        listEl.innerHTML = '';
        const list = (data && data.leaderboard) || [];
        list.forEach((entry, idx) => {
          const row = document.createElement('div');
          row.className = 'victory-row' + (entry.isWinner ? ' victory-row-winner' : '');
          const isMe = currentUser && entry.username === currentUser;
          const name = entry.isBot ? '🤖 ' + entry.name : (isMe ? '👤 ' + entry.name : '👤 ' + entry.name);
          const money = formatMoney(entry.moneyEarned) + ' ' + currency;
          row.innerHTML =
            '<span class="victory-pos">' + (idx + 1) + '</span>' +
            '<span class="victory-name">' + name + (entry.isWinner ? ' 🏆' : '') + '</span>' +
            '<span class="victory-score">' + entry.score + '</span>' +
            '<span class="victory-money-col">' + money + '</span>';
          listEl.appendChild(row);
        });
        if (list.length === 0) listEl.innerHTML = '<div class="victory-row">Sin participantes</div>';
      }

      document.getElementById('victory-screen').classList.remove('hidden');
      updateOrientation();
      unlockOrientation();
      exitFullscreen();

      if (currentUser) socket.emit('getBalance', { username: currentUser });
    });

    // Botón "Menú principal" desde la pantalla de victoria
    const victoryMenuBtn = document.getElementById('victory-menu-btn');
    if (victoryMenuBtn) {
      victoryMenuBtn.addEventListener('click', () => {
        document.getElementById('victory-screen').classList.add('hidden');
        document.getElementById('menu').classList.remove('hidden');
        refreshRoomStates();
      });
    }

    // ---------- Confirmación de salida por puerta ----------
    // El servidor pide confirmación cuando el jugador toca una puerta de salida.
    socket.on('exit_prompt', (data) => {
    const money = (data && data.money) || 0;
    const currency = (data && data.currency) || 'Bs';
    const text = document.getElementById('exit-confirm-text');
    if (text) text.textContent = '¿Seguro que quieres salir con ' + formatMoney(money) + ' ' + currency + '?';
    document.getElementById('exit-confirm-screen').classList.remove('hidden');
  });

  const exitConfirmYes = document.getElementById('exit-confirm-yes');
  if (exitConfirmYes) {
    exitConfirmYes.addEventListener('click', () => {
      document.getElementById('exit-confirm-screen').classList.add('hidden');
      socket.emit('confirmExit');
    });
  }

  const exitConfirmNo = document.getElementById('exit-confirm-no');
  if (exitConfirmNo) {
    exitConfirmNo.addEventListener('click', () => {
      document.getElementById('exit-confirm-screen').classList.add('hidden');
      socket.emit('cancelExit');
        showToast('🚪 Puerta en enfriamiento: 20s para poder salir', 2000);
      });
    }

// Partida reanudada tras una desconexión
socket.on('resumed', (data) => {
  game.myId = data.id;
  game.worldSize = data.worldSize;
  game.alive = true;
  game.score = data.score || 0;
  document.getElementById('disconnect-screen').classList.add('hidden');
  document.getElementById('menu').classList.add('hidden');
  document.getElementById('hud').classList.remove('hidden');
  document.getElementById('death-screen').classList.add('hidden');
  updateOrientation();
  console.log('[socket] Partida reanudada con', data.cells, 'células');
});

// No hay partida para reanudar -> volver al menú
socket.on('resume_failed', () => {
  document.getElementById('disconnect-screen').classList.add('hidden');
  document.getElementById('menu').classList.remove('hidden');
  updateOrientation();
  unlockOrientation();
  exitFullscreen();
  refreshRoomStates();
  if (currentUser) socket.emit('getBalance', { username: currentUser });
  console.warn('[socket] No hay partida para reanudar -> menú');
});

// Botón "Reanudar partida": reconectar y restaurar
const resumeBtn = document.getElementById('resume-btn');
if (resumeBtn) {
  resumeBtn.addEventListener('click', () => {
    resumeBtn.disabled = true;
    resumeBtn.textContent = 'Reconectando...';
    // Guardar el id original del socket (el nuevo id será distinto al reconectar)
    const oldId = game.myId;
    // Socket.io reconecta automáticamente; esperar a que esté conectado
    const tryResume = () => {
      if (socket.connected) {
        socket.emit('resume', { oldId });
        resumeBtn.disabled = false;
        resumeBtn.textContent = '▶ Reanudar partida';
      } else {
        setTimeout(tryResume, 500);
      }
    };
    tryResume();
  });
}

    // Botón "Reaparecer": volver a entrar a la misma sala tras morir
    const respawnBtn = document.getElementById('respawn-btn');
    if (respawnBtn) {
      respawnBtn.addEventListener('click', () => {
        if (!lastJoinData || !lastJoinData.subroom) {
          document.getElementById('death-screen').classList.add('hidden');
          document.getElementById('menu').classList.remove('hidden');
          return;
        }
        // Reutilizar el último join (misma sala, mismo usuario)
        const data = Object.assign({}, lastJoinData);
        data.skinIndex = selectedSkin; // usar la skin actual si cambió
        document.getElementById('death-screen').classList.add('hidden');
        doJoin(data);
      });
    }

    // Botón "Menú principal" desde la pantalla de muerte
const deathMenuBtn = document.getElementById('death-menu-btn');
if (deathMenuBtn) {
  deathMenuBtn.addEventListener('click', () => {
    document.getElementById('death-screen').classList.add('hidden');
    document.getElementById('menu').classList.remove('hidden');
    refreshRoomStates();
  });
}

// Botón "Salir al menú": limpia el estado local y vuelve al menú principal
const menuBtn = document.getElementById('menu-btn');
if (menuBtn) {
  const goToMenu = (e) => {
    if (e) e.preventDefault();
    if (!game.alive) return;
    // Notificar al servidor para eliminar al jugador
    socket.emit('leave');
    // Limpiar estado local
    game.alive = false;
    game.playerCells = new Set();
    game.guidedTarget = null;
    game.sentinelCooldown = 0;
    game.sentinelCooldownEnd = 0;
        game.moneyEarned = 0;
        updateMoneyHUD();
        renderCells.clear();
    renderProjectiles.clear();
    cellFx.clear();
    particles.length = 0;
    hideJoystick();
    stopLoop();
    stopMusic();
    document.getElementById('hud').classList.add('hidden');
    document.getElementById('death-screen').classList.add('hidden');
    document.getElementById('disconnect-screen').classList.add('hidden');
    document.getElementById('menu').classList.remove('hidden');
    // Reanudar la animación del fondo del menú
    if (menuBg) menuBg.style.display = 'block';
    if (menuBg && !menuBgAnim) drawMenuBg();
    updateOrientation();
        unlockOrientation();
        exitFullscreen();
  };
  menuBtn.addEventListener('click', goToMenu);
  menuBtn.addEventListener('touchstart', goToMenu, { passive: false });
}

// Botón de pantalla completa (iPhone): alterna entre pantalla completa y normal
const fullscreenBtn = document.getElementById('fullscreen-btn');
if (fullscreenBtn) {
  // Solo mostrar en iOS (iPhone/iPad): en otros dispositivos el fullscreen es automático
  if (!isIOS) {
    fullscreenBtn.classList.add('hidden');
  }
  const toggleFullscreen = (e) => {
    if (e) e.preventDefault();
    const isFs = document.fullscreenElement || document.webkitFullscreenElement ||
      document.body.style.position === 'fixed'; // fallback iOS
    if (isFs) {
      exitFullscreen();
      fullscreenBtn.classList.remove('active');
      fullscreenBtn.textContent = '⛶';
    } else {
      enterFullscreen();
      fullscreenBtn.classList.add('active');
      fullscreenBtn.textContent = '🗗';
    }
  };
  fullscreenBtn.addEventListener('click', toggleFullscreen);
  fullscreenBtn.addEventListener('touchstart', toggleFullscreen, { passive: false });
}

socket.on('state', (data) => {
  game.worldSize = data.worldSize;
  if (data.zone) game.zone = data.zone;
    if (data.exits) game.exits = data.exits;
    game.food = data.food;
  game.pellets = data.pellets;
  game.viruses = data.viruses;
  game.powerups = data.powerups || [];
  game.sentinels = data.sentinels || [];
  game.projectiles = data.projectiles || [];
  // Interpolar proyectiles: guardar objetivo y mover suavemente
  const seenProj = new Set();
  for (const [id, x, y, vx, vy, color, guided, kind] of game.projectiles) {
    seenProj.add(id);
    const existing = renderProjectiles.get(id);
    if (existing) {
      existing.tx = x;
      existing.ty = y;
      existing.vx = vx;
      existing.vy = vy;
      existing.guided = !!guided;
      existing.kind = kind || 'splitter';
    } else {
      renderProjectiles.set(id, { id, x, y, tx: x, ty: y, vx, vy, color, guided: !!guided, kind: kind || 'splitter' });
    }
  }
  // Eliminar proyectiles que ya no existen
  for (const id of renderProjectiles.keys()) {
    if (!seenProj.has(id)) renderProjectiles.delete(id);
  }
  game.leaderboard = data.leaderboard;
  game.score = data.score;
  game.playerCells = new Set(data.playerCells);
  game.alive = data.playerCells.length > 0;
  game.turboActive = !!data.turboActive;
  game.turboCooldown = data.turboCooldown || 0;
  // Sonido del turbo: loop mientras está activo, se detiene al terminar
  if (game.turboActive && !game.turboWasActive) {
    startLoop('turbo', 0.9);
  } else if (!game.turboActive && game.turboWasActive) {
    stopLoop();
  }
  game.turboWasActive = game.turboActive;
  game.splitterCount = data.splitterCount || 0;
  game.hasSplitter = game.splitterCount > 0;
  game.guidedReady = !!data.guidedReady;
  game.guidedTarget = data.guidedTarget || null;
  game.webCount = data.webCount || 0;
  game.hasWeb = game.webCount > 0;
  game.mergeCooldown = data.mergeCooldown || 0;
    // Dinero ganado en la partida (entradas de los jugadores comidos)
    game.moneyEarned = data.moneyEarned || 0;
    updateMoneyHUD();
    updateZoneHUD();
    // Enfriamiento del centinela (ms restantes). Actualizar el fin.
  const newCd = data.sentinelCooldown || 0;
  if (newCd > 0) {
    game.sentinelCooldown = newCd;
    game.sentinelCooldownEnd = performance.now() + newCd;
  } else {
    game.sentinelCooldown = 0;
    game.sentinelCooldownEnd = 0;
  }
    // Sonido al recoger un power-up del misil (el conteo aumenta)
    if (game.splitterCount > game.splitterWasActive) {
      playEffect('boost', 0.8, 1.2);
    }
    game.splitterWasActive = game.splitterCount;
    // Sonido al recoger una telaraña (el conteo aumenta)
    if (game.webCount > game.webWasActive) {
      playEffect('boost', 0.8, 1.2);
    }
    game.webWasActive = game.webCount;
    updateSplitterHUD();
    updateWebHUD();
    updateMergeHUD();

  // Actualizar células renderizadas: mover suavemente hacia el objetivo
  const seen = new Set();
  for (const cell of data.cells) {
    seen.add(cell.id);
    const existing = renderCells.get(cell.id);
    if (existing) {
      existing.tx = cell.x;
      existing.ty = cell.y;
      existing.tr = cell.r;
      existing.color = cell.color;
      existing.name = cell.name;
      existing.isPlayer = cell.isPlayer;
      existing.web = cell.web || null;
    } else {
      renderCells.set(cell.id, {
              id: cell.id,
              x: cell.x,
              y: cell.y,
              r: cell.r,
              tx: cell.x,
              ty: cell.y,
              tr: cell.r,
              color: cell.color,
              name: cell.name,
        isPlayer: cell.isPlayer,
        web: cell.web || null
      });
    }
  }
  // Eliminar células que ya no existen
    for (const id of renderCells.keys()) {
      if (!seen.has(id)) renderCells.delete(id);
    }
  });

// ---------- Entrada ----------
let mouseX = 0;
let mouseY = 0;
// Parpadeo de ojos (0 = abiertos, 1 = cerrado progresivamente)
let eyeBlink = 0;
let eyeBlinkTimer = 0;
let eyeBlinkPhase = 0; // 0=abierto, 1=cerrando, 2=abriendo
let mouseDown = false;

canvas.addEventListener('mousemove', (e) => {
  mouseX = e.clientX;
  mouseY = e.clientY;
});

canvas.addEventListener('mousedown', (e) => {
  mouseDown = true;
  sendInput();
  // Seleccionar objetivo del misil teledirigido con click sobre un enemigo
  trySelectTarget(e.clientX, e.clientY);
});
window.addEventListener('mouseup', () => {
  mouseDown = false;
  sendInput();
});

// Seleccionar el objetivo del misil teledirigido haciendo click/tap
// sobre una célula enemiga (requiere 5+ misiles)
function trySelectTarget(screenX, screenY) {
  if (!game.alive) return;
  if (!game.guidedReady) return; // solo con 5+ misiles
  const rect = canvas.getBoundingClientRect();
  const worldX = camera.x + (screenX - rect.left - viewW / 2) / camera.zoom;
  const worldY = camera.y + (screenY - rect.top - viewH / 2) / camera.zoom;
  // Buscar la célula enemiga más cercana al punto de click
  let best = null;
  let bestD2 = Infinity;
  for (const cell of renderCells.values()) {
    if (game.playerCells.has(cell.id)) continue; // no a los propios
    const d2 = (cell.x - worldX) * (cell.x - worldX) + (cell.y - worldY) * (cell.y - worldY);
    const hitR = cell.r + 10; // tolerancia de click
    if (d2 < hitR * hitR && d2 < bestD2) {
      bestD2 = d2;
      best = cell;
    }
  }
  // También permitir fijar como objetivo un centinela enemigo
  let bestS = null;
  let bestSD2 = Infinity;
  for (const s of game.sentinels) {
    if (s.isMine) continue; // no a los propios
    const d2 = (s.x - worldX) * (s.x - worldX) + (s.y - worldY) * (s.y - worldY);
    const hitR = 14 + 10; // tolerancia de click del centinela
    if (d2 < hitR * hitR && d2 < bestSD2) {
      bestSD2 = d2;
      bestS = s;
    }
  }
  // Priorizar la célula si está más cerca, si no el centinela
  if (best && (!bestS || bestD2 <= bestSD2)) {
    socket.emit('selectTarget', { cellId: best.id, type: 'cell' });
  } else if (bestS) {
    socket.emit('selectTarget', { sentinelId: bestS.id, type: 'sentinel' });
  }
}

// ---------- Soporte táctil (móvil) con joystick virtual ----------
// El joystick aparece donde el dedo presiona; el desplazamiento del dedo
// controla la dirección de movimiento.
const joystickBase = document.getElementById('joystick-base');
const joystickThumb = document.getElementById('joystick-thumb');
const JOYSTICK_RADIUS = 45; // radio de la base (px) - compacto para móvil
let joyEnabled = true; // joystick activado desde el menú
let joyActive = false;
let joyStartX = 0;
let joyStartY = 0;
let joyDX = 0; // desplazamiento normalizado (-1..1)
let joyDY = 0;

// Toggle del joystick en el menú principal
const joyToggle = document.getElementById('joy-toggle');
if (joyToggle) {
  joyToggle.addEventListener('change', () => {
    joyEnabled = joyToggle.checked;
    if (!joyEnabled) hideJoystick();
  });
}

function showJoystick(x, y) {
  if (!joystickBase) return;
  joystickBase.classList.remove('hidden');
  joystickBase.style.left = x + 'px';
  joystickBase.style.top = y + 'px';
  joystickThumb.style.transform = 'translate(-50%, -50%)';
}

function moveJoystick(x, y) {
  if (!joystickBase) return;
  let dx = x - joyStartX;
  let dy = y - joyStartY;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > JOYSTICK_RADIUS) {
    // Limitar el thumb al borde de la base
    dx = (dx / dist) * JOYSTICK_RADIUS;
    dy = (dy / dist) * JOYSTICK_RADIUS;
  }
  joyDX = dx / JOYSTICK_RADIUS;
  joyDY = dy / JOYSTICK_RADIUS;
  joystickThumb.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
}

function hideJoystick() {
  if (!joystickBase) return;
  joystickBase.classList.add('hidden');
  joyDX = 0;
  joyDY = 0;
}

canvas.addEventListener('touchstart', (e) => {
  e.preventDefault();
  const t = e.touches[0];
  mouseX = t.clientX;
  mouseY = t.clientY;
  mouseDown = true;
  if (joyEnabled) {
    // El joystick aparece donde presiona el dedo
    joyActive = true;
    joyStartX = t.clientX;
    joyStartY = t.clientY;
    showJoystick(joyStartX, joyStartY);
  }
  sendInput();
  // Seleccionar objetivo del misil teledirigido con tap sobre un enemigo
  trySelectTarget(t.clientX, t.clientY);
}, { passive: false });

canvas.addEventListener('touchmove', (e) => {
  e.preventDefault();
  const t = e.touches[0];
  mouseX = t.clientX;
  mouseY = t.clientY;
  if (joyEnabled && joyActive) {
    moveJoystick(t.clientX, t.clientY);
  }
}, { passive: false });

canvas.addEventListener('touchend', (e) => {
  e.preventDefault();
  joyActive = false;
  hideJoystick();
  mouseDown = false;
  sendInput();
}, { passive: false });

// Zoom manual con la rueda del mouse
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
  camera.manualZoom = Math.max(0.3, Math.min(3, camera.manualZoom * factor));
}, { passive: false });

// Zoom con botones en pantalla (móvil / táctil)
function zoomBy(factor) {
  camera.manualZoom = Math.max(0.3, Math.min(3, camera.manualZoom * factor));
}

const zoomInBtn = document.getElementById('zoom-in-btn');
const zoomOutBtn = document.getElementById('zoom-out-btn');
if (zoomInBtn) {
  zoomInBtn.addEventListener('click', () => zoomBy(1.2));
  zoomInBtn.addEventListener('touchstart', (e) => {
    e.preventDefault();
    zoomBy(1.2);
  }, { passive: false });
}
if (zoomOutBtn) {
  zoomOutBtn.addEventListener('click', () => zoomBy(1 / 1.2));
  zoomOutBtn.addEventListener('touchstart', (e) => {
    e.preventDefault();
    zoomBy(1 / 1.2);
  }, { passive: false });
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space') {
    e.preventDefault();
    sendInput({ space: true });
  }
  if (e.code === 'KeyW') {
    sendInput({ w: true });
  }
  if (e.code === 'KeyT') {
    sendInput({ turbo: true });
  }
  if (e.code === 'KeyF') {
    if (!game.hasSplitter) return; // sin misiles no hay sonido ni disparo
    playEffect('misil', 1);
    sendInput({ shoot: true });
  }
  if (e.code === 'KeyG') {
    if (!game.hasWeb) return; // sin telarañas no hay sonido ni disparo
    playEffect('misil', 1);
    sendInput({ shootWeb: true });
  }
});

function sendInput(extra) {
  if (!game.alive) return;
  const rect = canvas.getBoundingClientRect();
  let worldX, worldY;
  if (isTouchDevice && joyActive) {
    // Joystick: el objetivo es el centro del jugador + dirección * distancia
    let cx = 0, cy = 0, count = 0;
    for (const cell of renderCells.values()) {
      if (!game.playerCells.has(cell.id)) continue;
      cx += cell.x; cy += cell.y; count++;
    }
    if (count) { cx /= count; cy /= count; }
    const dist = 300; // distancia del objetivo desde el jugador
    worldX = cx + joyDX * dist;
    worldY = cy + joyDY * dist;
  } else {
    worldX = camera.x + (mouseX - rect.left - viewW / 2) / camera.zoom;
    worldY = camera.y + (mouseY - rect.top - viewH / 2) / camera.zoom;
  }
  socket.emit('input', {
    x: worldX,
    y: worldY,
    mouseDown,
    ...(extra || {})
  });
}

// Enviar input continuamente mientras se mueve el ratón
let lastInputSent = 0;
setInterval(() => {
  if (game.alive) sendInput();
}, 50);

// ---------- Partículas ----------
// Índice rotativo para reemplazar partículas viejas (más eficiente que buscar la más vieja)
let particleReplaceIdx = 0;

function spawnParticles(x, y, color, count) {
  // En modo bajos recursos se generan muchas menos partículas
  if (lowResMode) count = Math.min(2, Math.ceil(count / 3));
  // En móvil/Safari también se reducen (menos trabajo de dibujo por frame)
  else if (isLowPerf) count = Math.min(4, Math.ceil(count / 2));
  // Límite total de partículas: si se alcanza, se reemplazan las más viejas
  // (las partículas continúan, pero no se acumulan infinitas)
  const MAX_PARTICLES = lowResMode ? 60 : (isLowPerf ? 100 : 200);
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 1 + Math.random() * 3;
    const p = {
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 30 + Math.random() * 30,
      maxLife: 60,
      size: 2 + Math.random() * 3,
      color
    };
    // Si se alcanza el límite, reemplazar en orden rotativo (más rápido)
    if (particles.length >= MAX_PARTICLES) {
      particles[particleReplaceIdx] = p;
      particleReplaceIdx = (particleReplaceIdx + 1) % MAX_PARTICLES;
    } else {
      particles.push(p);
    }
  }
}

function updateParticles() {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x += p.vx;
    p.y += p.vy;
    p.vx *= 0.95;
    p.vy *= 0.95;
    p.life--;
    if (p.life <= 0) particles.splice(i, 1);
  }
}

// ---------- Efecto de velocidad (turbo) ----------
// Genera un efecto de fuego rápido detrás de las células del jugador
// cuando el turbo está activo: llamas que parpadean, suben y se desvanecen.
function updateTurboEffect() {
  if (!game.turboActive) return;

  // Límite de partículas de turbo: si se alcanza, se reemplazan las más viejas
  // (el fuego continúa, pero no se acumulan partículas infinitas)
  const MAX_TURBO_PARTICLES = lowResMode ? 30 : (isLowPerf ? 50 : 80);

  // Cuántas células del jugador hay (más células = menos partículas por célula)
  const myCellCount = game.playerCells.size;
  const perCell = myCellCount > 8 ? 1 : (myCellCount > 4 ? 2 : 3);

  for (const cell of renderCells.values()) {
    if (!game.playerCells.has(cell.id)) continue;

    // Dirección del movimiento de la célula (opuesta a la estela)
    const fx = cellFx.get(cell.id);
    const vx = fx ? cell.x - fx.prevX : 0;
    const vy = fx ? cell.y - fx.prevY : 0;
    const speed = Math.sqrt(vx * vx + vy * vy);
    const dirX = speed > 0.01 ? vx / speed : 0;
    const dirY = speed > 0.01 ? vy / speed : 0;

    // Fuego rápido: muchas partículas por frame
        // En modo bajos recursos se generan menos
        const count = lowResMode ? 1 : (isLowPerf ? 2 : perCell);
    for (let i = 0; i < count; i++) {
      // Origen en el borde trasero de la célula, con poca dispersión lateral
      const backX = -dirX;
      const backY = -dirY;
      const edgeX = cell.x + backX * cell.r * (0.5 + Math.random() * 0.5);
      const edgeY = cell.y + backY * cell.r * (0.5 + Math.random() * 0.5);
      const lateral = (Math.random() - 0.5) * cell.r * 0.4;
      const ox = edgeX + -dirY * lateral;
      const oy = edgeY + dirX * lateral;

      // Velocidad: solo hacia atrás (estela), sin deriva hacia arriba
      const backSpeed = 2 + Math.random() * 3;
            // Si se alcanza el límite, reemplazar la partícula más vieja (el fuego continúa)
            if (particles.length >= MAX_TURBO_PARTICLES) {
              // Buscar la partícula con menor vida (la más vieja)
              let oldestIdx = 0;
              let oldestLife = Infinity;
              for (let j = 0; j < particles.length; j++) {
                if (particles[j].life < oldestLife) {
                  oldestLife = particles[j].life;
                  oldestIdx = j;
                }
              }
              particles[oldestIdx] = {
                type: 'fire',
                x: ox,
                y: oy,
                vx: backX * backSpeed + (Math.random() - 0.5) * 0.5,
                vy: backY * backSpeed + (Math.random() - 0.5) * 0.5,
                life: 12 + Math.random() * 14,
                maxLife: 26,
                size: 3 + Math.random() * 4,
                seed: Math.random() * Math.PI * 2 // fase de parpadeo
              };
            } else {
              particles.push({
                type: 'fire',
                x: ox,
                y: oy,
                vx: backX * backSpeed + (Math.random() - 0.5) * 0.5,
                vy: backY * backSpeed + (Math.random() - 0.5) * 0.5,
                life: 12 + Math.random() * 14,
                maxLife: 26,
                size: 3 + Math.random() * 4,
                seed: Math.random() * Math.PI * 2 // fase de parpadeo
              });
            }
          }
        }
      }

// ---------- Interpolación de células ----------
// Mueve cada célula renderizada suavemente hacia su posición objetivo del servidor.
function updateRenderCells() {
  for (const cell of renderCells.values()) {
    // Interpolación exponencial suave (más rápida cuanto más lejos)
    const lerp = 0.25;
    cell.x += (cell.tx - cell.x) * lerp;
    cell.y += (cell.ty - cell.y) * lerp;
    cell.r += (cell.tr - cell.r) * lerp;
  }
}

// ---------- Interpolación de proyectiles ----------
// Los misiles se mueven rápido (14px/tick en el servidor) y el estado llega a
// ~20fps, así que sin interpolación se ven saltos. Se interpola con un factor
// alto para que sigan al objetivo sin quedarse atrás.
function updateRenderProjectiles() {
  for (const p of renderProjectiles.values()) {
    const lerp = 0.6;
    p.x += (p.tx - p.x) * lerp;
    p.y += (p.ty - p.y) * lerp;
  }
}

// ---------- Efectos de célula (deformación y crecimiento) ----------
// Física ligera: muelle amortiguado para el rebote contra paredes,
// estiramiento según la velocidad y rotación en la dirección del movimiento.
function updateCellFx() {
  // Limpiar efectos de células que ya no existen
  for (const id of cellFx.keys()) {
    if (!renderCells.has(id)) cellFx.delete(id);
  }

  for (const cell of renderCells.values()) {
    let fx = cellFx.get(cell.id);
    if (!fx) {
      fx = {
        squashX: 1,
        squashY: 1,
        squashVX: 0,
        squashVY: 0,
        stretch: 0,
        stretchV: 0,
        angle: 0,
        grow: 0,
                      wallDeformX: 0, // presión de deformación en X (0..1)
                      wallDeformY: 0, // presión de deformación en Y (0..1)
                      wallVX: 0, // velocidad del muelle de pared en X
                      wallVY: 0, // velocidad del muelle de pared en Y
                      wallNormalX: 0, // dirección de la pared que deforma en X (-1 o 1)
                      wallNormalY: 0, // dirección de la pared que deforma en Y (-1 o 1)
                      cellDeformX: 0, // presión de deformación por otra célula en X
                      cellDeformY: 0, // presión de deformación por otra célula en Y
                      cellVX: 0, // velocidad del muelle de célula en X
                      cellVY: 0, // velocidad del muelle de célula en Y
                      cellNormalX: 0, // dirección de la célula que deforma en X
                      cellNormalY: 0, // dirección de la célula que deforma en Y
                      prevR: cell.r,
                      prevX: cell.x,
                      prevY: cell.y
                    };
      cellFx.set(cell.id, fx);
    }

    // --- Velocidad de la célula (estimada por el cambio de posición) ---
    const vx = cell.x - fx.prevX;
    const vy = cell.y - fx.prevY;
    fx.prevX = cell.x;
    fx.prevY = cell.y;
    const speed = Math.sqrt(vx * vx + vy * vy);

    // --- Deformación por velocidad (estiramiento en la dirección del movimiento) ---
            // A mayor velocidad, más se estira la célula
            // Interpolación exponencial suave (sin oscilación tipo gelatina)
            const targetStretch = clamp(speed * 0.06, 0, 0.35);
            fx.stretch += (targetStretch - fx.stretch) * 0.2;

        // --- Deformación realista al chocar con las paredes ---
                        // DESACTIVADA en móvil/Safari (isLowPerf): la deformación por
                        // pared es costosa y en iPhone causa bajones de FPS.
                        if (!isLowPerf) {
                        // La deformación SOLO se activa cuando el borde de la célula toca la
                        // pared (contacto real). Se calcula la presión en X y en Y por
                        // separado, de modo que en las esquinas se deforman ambos ejes.
                                        // OPTIMIZACIÓN: la física de pared se desactiva por completo
                                        // si la célula está lejos de todas las paredes.
                                        const maxDeform = 0.55; // deformación máxima (fracción del radio)

                                        // Distancia a la pared más cercana
                                        const distLeft = cell.x;
                                        const distRight = game.worldSize - cell.x;
                                        const distTop = cell.y;
                                        const distBottom = game.worldSize - cell.y;
                                        const nearWall = cell.r * 1.5; // umbral de activación

                                        // Presión en X (paredes izquierda/derecha)
                                        let pressureX = 0;
                                        let normalX = 0;
                                        if (distLeft <= nearWall) {
                                          pressureX = clamp((cell.r - cell.x) / (cell.r * 0.5), 0, 1);
                                          normalX = -1;
                                        } else if (distRight <= nearWall) {
                                          pressureX = clamp((cell.x - (game.worldSize - cell.r)) / (cell.r * 0.5), 0, 1);
                                          normalX = 1;
                                        }

                                        // Presión en Y (paredes superior/inferior)
                                        let pressureY = 0;
                                        let normalY = 0;
                                        if (distTop <= nearWall) {
                                          pressureY = clamp((cell.r - cell.y) / (cell.r * 0.5), 0, 1);
                                          normalY = -1;
                                        } else if (distBottom <= nearWall) {
                                          pressureY = clamp((cell.y - (game.worldSize - cell.r)) / (cell.r * 0.5), 0, 1);
                                          normalY = 1;
                                        }

                                // Muelle amortiguado para la deformación de pared (por eje)
                                        // Solo se actualiza si hay presión de pared o si aún hay deformación residual
                                        if (pressureX > 0 || fx.wallDeformX > 0.001) {
                                          const wallK = 0.35; // rigidez (más rígido = rebote más rápido)
                                          const wallDamping = 0.18; // amortiguación (evita oscilación infinita)
                                          fx.wallVX += (pressureX - fx.wallDeformX) * wallK - fx.wallVX * wallDamping;
                                          fx.wallDeformX += fx.wallVX;
                                          fx.wallDeformX = clamp(fx.wallDeformX, 0, 1);
                                          if (pressureX > 0.05) fx.wallNormalX = normalX;
                                }
                                        if (pressureY > 0 || fx.wallDeformY > 0.001) {
                                          const wallK = 0.35;
                                          const wallDamping = 0.18;
                                          fx.wallVY += (pressureY - fx.wallDeformY) * wallK - fx.wallVY * wallDamping;
                                          fx.wallDeformY += fx.wallVY;
                                          fx.wallDeformY = clamp(fx.wallDeformY, 0, 1);
                                          if (pressureY > 0.05) fx.wallNormalY = normalY;
                                        }
                        } // fin: deformación de pared desactivada en móvil

        // --- Deformación por contacto con otras células del mismo jugador ---
        // DESACTIVADA en móvil/Safari (isLowPerf): el bucle O(n²) es el principal
        // costo en iPhone cuando el jugador está dividido.
        if (!isLowPerf) {
        // Cuando dos divisiones se tocan, se aplanan mutuamente en la cara
        // que apunta hacia la otra (como gotas de agua que se presionan).
                // OPTIMIZACIÓN: solo se calcula si el jugador tiene más de una célula.
                // Con muchas células propias (dividido) se limita el par de contacto
                // más cercano: el bucle O(n²) es el principal costo en iPhone.
                let cellPressureX = 0;
                let cellPressureY = 0;
                let cellNX = 0;
                let cellNY = 0;
                const myCellCount = game.playerCells.size;
                if (myCellCount > 1) {
                  // En móvil/Safari con muchas células, solo revisar las 4 más cercanas
                  const maxChecks = (isLowPerf && myCellCount > 4) ? 4 : Infinity;
                  let checked = 0;
                  let bestDist = Infinity;
                  let bestOther = null;
                  for (const other of renderCells.values()) {
                    if (other.id === cell.id) continue;
                    if (!game.playerCells.has(other.id)) continue; // solo mis células
                    if (maxChecks !== Infinity) {
                      // Buscar la más cercana (la que más deforma)
                      const ddx = other.x - cell.x;
                      const ddy = other.y - cell.y;
                      const dd = ddx * ddx + ddy * ddy;
                      if (dd < bestDist) { bestDist = dd; bestOther = other; }
                      continue;
                    }
                    checked++;

                    const dx = other.x - cell.x;
                    const dy = other.y - cell.y;
                    const dist = Math.sqrt(dx * dx + dy * dy) || 0.001;
                    const contactDist = (cell.r + other.r) * 0.75; // distancia de contacto

                    if (dist < contactDist) {
                      // Presión: 0 en el borde del contacto, 1 en superposición total
                      const pressure = clamp((contactDist - dist) / (contactDist * 0.5), 0, 1);
                      const nx = dx / dist;
                      const ny = dy / dist;
                      // Acumular presión en el eje dominante (X o Y según la normal)
                      if (Math.abs(nx) > Math.abs(ny)) {
                        cellPressureX = Math.max(cellPressureX, pressure * Math.abs(nx));
                        cellNX = nx;
                      } else {
                        cellPressureY = Math.max(cellPressureY, pressure * Math.abs(ny));
                        cellNY = ny;
                      }
                    }
                  }
                  // Modo limitado: procesar el contacto con la célula más cercana
                  if (maxChecks !== Infinity && bestOther) {
                    const dx = bestOther.x - cell.x;
                    const dy = bestOther.y - cell.y;
                    const dist = Math.sqrt(dx * dx + dy * dy) || 0.001;
                    const contactDist = (cell.r + bestOther.r) * 0.75;
                    if (dist < contactDist) {
                      const pressure = clamp((contactDist - dist) / (contactDist * 0.5), 0, 1);
                      const nx = dx / dist;
                      const ny = dy / dist;
                      if (Math.abs(nx) > Math.abs(ny)) {
                        cellPressureX = Math.max(cellPressureX, pressure * Math.abs(nx));
                        cellNX = nx;
                      } else {
                        cellPressureY = Math.max(cellPressureY, pressure * Math.abs(ny));
                        cellNY = ny;
                      }
                    }
                  }
                }

                // Muelle amortiguado para la deformación entre células
                // Solo se actualiza si hay presión o deformación residual
                if (cellPressureX > 0 || fx.cellDeformX > 0.001) {
                  const cellK = 0.3;
                  const cellDamping = 0.15;
                  fx.cellVX += (cellPressureX - fx.cellDeformX) * cellK - fx.cellVX * cellDamping;
                  fx.cellDeformX += fx.cellVX;
                  fx.cellDeformX = clamp(fx.cellDeformX, 0, 1);
                  if (cellPressureX > 0.05) fx.cellNormalX = cellNX;
                }
                if (cellPressureY > 0 || fx.cellDeformY > 0.001) {
                  const cellK = 0.3;
                  const cellDamping = 0.15;
                  fx.cellVY += (cellPressureY - fx.cellDeformY) * cellK - fx.cellVY * cellDamping;
                  fx.cellDeformY += fx.cellVY;
                  fx.cellDeformY = clamp(fx.cellDeformY, 0, 1);
                  if (cellPressureY > 0.05) fx.cellNormalY = cellNY;
                }
        } // fin: deformación entre células desactivada en móvil

        // --- Rotación en la dirección del movimiento ---
    if (speed > 0.5) {
      const targetAngle = Math.atan2(vy, vx);
      // Interpolar el ángulo evitando saltos de 2π
      let diff = targetAngle - fx.angle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      fx.angle += diff * 0.15;
    }

    // --- Pulso de crecimiento al comer ---
        // Cuando la célula crece, se dispara un pulso que la hincha y rebota.
        // El pulso es proporcional a la masa ganada y decae con un rebote elástico.
        if (cell.r > fx.prevR) {
          const gained = cell.r - fx.prevR;
          // Pulso proporcional a la ganancia (más visible al comer algo grande)
          fx.grow = Math.min(1, fx.grow + gained * 0.25);
                  // Partículas de crecimiento limitadas (evita acumulación al comer mucho)
                  // Solo se generan si hay pocas partículas activas
                  const MAX_EAT_PARTICLES = lowResMode ? 40 : (isLowPerf ? 60 : 100);
                  if (particles.length < MAX_EAT_PARTICLES) {
                    const count = Math.min(6, 2 + Math.floor(gained * 1.5));
                    spawnParticles(cell.x, cell.y, cell.color, count);
                  }
                }
                fx.prevR = cell.r;
                // Decaer el pulso con rebote elástico (overshoot)
                fx.grow *= 0.88;
  }
}

// ---------- Cámara ----------
function updateCamera() {
  // Centro de las células del jugador
  let cx = 0;
  let cy = 0;
  let count = 0;
  for (const cell of renderCells.values()) {
    if (game.playerCells.has(cell.id)) {
      cx += cell.x;
      cy += cell.y;
      count++;
    }
  }
  if (count > 0) {
    cx /= count;
    cy /= count;
  }

  // Zoom según la masa total (automático) × zoom manual (rueda del mouse)
    camera.autoZoom = Math.max(0.2, Math.min(1.5, 100 / Math.sqrt(game.score + 100)));
    const targetZoom = Math.max(0.15, Math.min(4, camera.autoZoom * camera.manualZoom));

  camera.x += (cx - camera.x) * 0.1;
  camera.y += (cy - camera.y) * 0.1;
  camera.zoom += (targetZoom - camera.zoom) * 0.05;

  // En móvil/Safari: si el jugador es muy grande (zoom bajo → mucha comida y
  // células visibles), bajar el DPR proactivamente para evitar bajones de FPS.
  // Se restaura cuando el zoom vuelve a subir.
  if (isLowPerf && perfMonitor.adaptiveDpr !== null) {
    const targetDpr = camera.zoom < 0.45 ? 1 : (camera.zoom < 0.7 ? 1.5 : 2);
    // En Safari solo enteros (1.5 causa artefactos)
    const safeDpr = isSafari ? (targetDpr > 1 ? 2 : 1) : targetDpr;
    if (safeDpr !== perfMonitor.adaptiveDpr) {
      perfMonitor.adaptiveDpr = safeDpr;
      resize();
    }
  }
}

// ---------- Dibujo ----------
function drawGrid() {
  // En móvil/Safari la cuadrícula es más espaciada (menos líneas = más rápido)
    const size = isLowPerf ? 100 : 80;
  const startX = Math.floor((camera.x - viewW / 2 / camera.zoom) / size) * size;
    const startY = Math.floor((camera.y - viewH / 2 / camera.zoom) / size) * size;
    const endX = camera.x + viewW / 2 / camera.zoom;
    const endY = camera.y + viewH / 2 / camera.zoom;

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1 ;

  ctx.beginPath();
  for (let x = startX; x <= endX; x += size) {
    ctx.moveTo(x, startY);
    ctx.lineTo(x, endY);
  }
  for (let y = startY; y <= endY; y += size) {
    ctx.moveTo(startX, y);
    ctx.lineTo(endX, y);
  }
  ctx.stroke();

  // Borde del mundo
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
  ctx.lineWidth = 4 ;
  ctx.strokeRect(0, 0, game.worldSize, game.worldSize);
}

// Zona segura (estilo Fortnite): círculo que se encoge. El área fuera de la
// zona se oscurece y el borde se marca en rojo/azul.
function drawZone() {
  const z = game.zone;
  if (!z || !z.active) return;

  // Área fuera de la zona: oscurecer todo el mundo y recortar el círculo
  ctx.save();
  ctx.beginPath();
  ctx.rect(-10000, -10000, 20000, 20000); // cubrir todo
  ctx.arc(z.cx, z.cy, z.radius, 0, Math.PI * 2, true); // agujero (sentido antihorario)
  ctx.fillStyle = 'rgba(120, 20, 30, 0.35)';
  ctx.fill();
  ctx.restore();

  // Borde de la zona (rojo cuando se encoge, azul al inicio)
  const shrinking = z.radius < z.startRadius * 0.99;
  ctx.save();
  ctx.strokeStyle = shrinking ? 'rgba(255, 80, 80, 0.9)' : 'rgba(80, 160, 255, 0.7)';
  ctx.lineWidth = 4;
  ctx.setLineDash([12, 8]);
  ctx.beginPath();
  ctx.arc(z.cx, z.cy, z.radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

// Puertas de salida: círculos brillantes que permiten salir de la partida
// con el dinero recolectado. Aparecen cada 3 minutos.
function drawExits() {
  const exits = game.exits || [];
  if (exits.length === 0) return;
  const now = Date.now();
  for (const door of exits) {
    // Parpadeo suave
    const pulse = 0.7 + 0.3 * Math.sin(now / 300 + door.x);
    // Halo exterior
    ctx.save();
    ctx.fillStyle = 'rgba(81, 207, 102, 0.25)';
    ctx.beginPath();
    ctx.arc(door.x, door.y, door.r * 1.6, 0, Math.PI * 2);
    ctx.fill();
    // Círculo principal (verde brillante)
    ctx.fillStyle = 'rgba(81, 207, 102, ' + (0.5 + 0.3 * pulse) + ')';
    ctx.beginPath();
    ctx.arc(door.x, door.y, door.r, 0, Math.PI * 2);
    ctx.fill();
    // Borde
    ctx.strokeStyle = '#51cf66';
    ctx.lineWidth = 3;
    ctx.stroke();
    // Icono de salida (flecha hacia afuera)
    ctx.fillStyle = '#fff';
    ctx.font = 'bold ' + Math.max(14, door.r * 0.7) + 'px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('➡', door.x, door.y);
    ctx.restore();
  }
}

function drawFood() {
  // Agrupar por color para reducir cambios de estado del canvas (más rápido)
  const byColor = {};
  // Con jugador grande (zoom bajo) hay mucha comida visible:
  // se dibuja solo una fracción (la más cercana) para mantener los FPS.
    const foodLimit = camera.zoom < 0.6 ? 500 : Infinity;
  let drawn = 0;
  for (const [x, y, color] of game.food) {
    if (drawn >= foodLimit) break;
    if (!byColor[color]) byColor[color] = [];
    byColor[color].push(x, y);
    drawn++;
  }
  for (const color in byColor) {
    const pts = byColor[color];
    ctx.fillStyle = color;
    ctx.beginPath();
    if (isLowPerf) {
      // En móvil/Safari: cuadrados (más rápidos de rasterizar que círculos)
      for (let i = 0; i < pts.length; i += 2) {
        ctx.rect(pts[i] - 3, pts[i + 1] - 3, 6, 6);
      }
    } else {
      for (let i = 0; i < pts.length; i += 2) {
        ctx.moveTo(pts[i] + 4, pts[i + 1]);
        ctx.arc(pts[i], pts[i + 1], 4, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  }
}

function drawPellets() {
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  for (const [x, y] of game.pellets) {
    ctx.moveTo(x + 8, y);
    ctx.arc(x, y, 8 , 0, Math.PI * 2);
  }
  ctx.fill();
}

function drawViruses() {
  for (const [x, y, r] of game.viruses) {
    ctx.fillStyle = '#2f9e44';
    ctx.beginPath();
    ctx.arc(x, y, r , 0, Math.PI * 2);
    ctx.fill();
    // Púas
    ctx.strokeStyle = '#1b5e20';
    ctx.lineWidth = 2 ;
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(angle) * (r ) * 0.7, y + Math.sin(angle) * (r ) * 0.7);
      ctx.lineTo(x + Math.cos(angle) * (r ) * 1.2, y + Math.sin(angle) * (r ) * 1.2);
      ctx.stroke();
    }
  }
}

// Power-ups: objetos que otorgan habilidades de un solo uso
function drawPowerUps() {
  const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 300);
  for (const [x, y, kind] of game.powerups) {
    const r = CONFIG_POWERUP_RADIUS;
    const isWeb = kind === 'web';
    const color = isWeb ? '#c0c0c0' : '#ff6b6b';
    // Halo pulsante
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = blur(12 + pulse * 10);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r * (1 + pulse * 0.15), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (isWeb) {
      // Icono: telaraña (poder de atracción)
      ctx.save();
      ctx.translate(x, y);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      // Radios de la telaraña
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * r * 0.75, Math.sin(a) * r * 0.75);
        ctx.stroke();
      }
      // Anillos concéntricos
      for (let ring = 1; ring <= 2; ring++) {
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.3 * ring, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    } else {
      // Icono: misil (poder divisor)
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-Math.PI / 4);
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 0.7, r * 0.32, 0, 0, Math.PI * 2);
      ctx.fill();
      // Punta
      ctx.beginPath();
      ctx.moveTo(r * 0.7, 0);
      ctx.lineTo(r * 0.3, -r * 0.25);
      ctx.lineTo(r * 0.3, r * 0.25);
      ctx.closePath();
      ctx.fill();
      // Aletas
      ctx.beginPath();
      ctx.moveTo(-r * 0.5, 0);
      ctx.lineTo(-r * 0.85, -r * 0.5);
      ctx.lineTo(-r * 0.3, -r * 0.2);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-r * 0.5, 0);
      ctx.lineTo(-r * 0.85, r * 0.5);
      ctx.lineTo(-r * 0.3, r * 0.2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
}

// Centinelas: entidades que buscan power-ups y los llevan al jugador
function drawSentinels() {
  for (const s of game.sentinels) {
    const now = performance.now();
    const pulse = 0.5 + 0.5 * Math.sin(now / 250 + s.id.length);
    const r = 14;
    // Colores: azul si es propio, rojo si es enemigo
    const isMine = s.isMine;
    const bodyColor = isMine ? '#339af0' : '#e8590c';
    const bodyColor2 = isMine ? '#4dabf7' : '#f76707';
    const headColor = isMine ? '#74c0fc' : '#ff922b';
    const legColor = isMine ? '#1971c2' : '#c92a2a';
    const glowColor = isMine ? '#4dabf7' : '#ff6b6b';
    // Ángulo de movimiento (hacia dónde va el centinela)
    // Se estima por el estado: collect -> hacia el power-up, deliver -> al jugador
    const moveAngle = s.state === 'deliver' ? Math.atan2(0, 1) : (s.state === 'collect' ? Math.atan2(0, 1) : now / 2000 + s.id.length);

    // --- Patas de la araña (8 patas, animación de caminata realista) ---
    ctx.save();
    ctx.strokeStyle = legColor;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
        const legPhase = now / 110; // velocidad de la caminata (más lenta y fluida)
    for (let i = 0; i < 8; i++) {
      const baseAngle = (i / 8) * Math.PI * 2 + moveAngle;
      // Fase alternada: patas opuestas se mueven en contra-fase (caminata real)
      const phase = legPhase + (i % 2 === 0 ? 0 : Math.PI);
          // Movimiento de la pata: avanza y retrocede (swing) + se levanta (lift)
          const swing = Math.sin(phase) * 0.45; // -0.45..0.45 (barrido horizontal)
          const lift = Math.max(0, Math.sin(phase)) * 0.7; // 0..0.7 (levantar al avanzar)
          const reach = r * (1.7 + swing * 0.5); // largo variable con el barrido
          // Punto de anclaje en el cuerpo
          const ax = s.x + Math.cos(baseAngle) * r * 0.55;
          const ay = s.y + Math.sin(baseAngle) * r * 0.55;
          // Rodilla (articulación con elevación y desplazamiento)
          const kx = s.x + Math.cos(baseAngle) * r * 1.05 + Math.cos(baseAngle + Math.PI / 2) * swing * r * 0.4;
          const ky = s.y + Math.sin(baseAngle) * r * 1.05 + Math.sin(baseAngle + Math.PI / 2) * swing * r * 0.4 - lift * r * 0.7;
          // Pie (extremo de la pata, toca el suelo cuando no está levantada)
          const px = s.x + Math.cos(baseAngle) * reach + Math.cos(baseAngle + Math.PI / 2) * swing * r * 0.6;
          const py = s.y + Math.sin(baseAngle) * reach + Math.sin(baseAngle + Math.PI / 2) * swing * r * 0.6 - lift * r * 0.5;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.quadraticCurveTo(kx, ky, px, py);
          ctx.stroke();
        }
        ctx.restore();

    // --- Cuerpo (abdomen con dos segmentos: cefalotórax + abdomen) ---
    ctx.save();
        ctx.shadowColor = glowColor;
    ctx.shadowBlur = blur(10 + pulse * 8);
        // Abdomen (parte trasera, más grande)
        ctx.fillStyle = bodyColor;
        ctx.beginPath();
        ctx.ellipse(s.x - Math.cos(moveAngle) * r * 0.2, s.y - Math.sin(moveAngle) * r * 0.2, r * 0.75, r * 0.6, 0, 0, Math.PI * 2);
        ctx.fill();
        // Cefalotórax (parte delantera, más pequeño)
        ctx.fillStyle = bodyColor2;
        ctx.beginPath();
        ctx.ellipse(s.x + Math.cos(moveAngle) * r * 0.45, s.y + Math.sin(moveAngle) * r * 0.45, r * 0.5, r * 0.42, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();

        // --- Cabeza (parte delantera) ---
        ctx.save();
        ctx.fillStyle = headColor;
        ctx.beginPath();
        ctx.arc(s.x + Math.cos(moveAngle) * r * 0.95, s.y + Math.sin(moveAngle) * r * 0.95, r * 0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();

        // --- Ojos (2 puntos blancos en la cabeza) ---
        ctx.save();
        ctx.fillStyle = '#fff';
        const eyeOff = r * 0.16;
        const headX = s.x + Math.cos(moveAngle) * r * 0.95;
        const headY = s.y + Math.sin(moveAngle) * r * 0.95;
        const perpX = -Math.sin(moveAngle);
        const perpY = Math.cos(moveAngle);
        ctx.beginPath();
        ctx.arc(headX + perpX * eyeOff, headY + perpY * eyeOff, 2.5, 0, Math.PI * 2);
        ctx.arc(headX - perpX * eyeOff, headY - perpY * eyeOff, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

    // --- Si lleva un power-up, mostrarlo en la espalda ---
    if (s.carrying) {
      ctx.save();
      ctx.fillStyle = '#ffd43b';
      ctx.shadowColor = '#ffd43b';
      ctx.shadowBlur = blur(8);
      ctx.beginPath();
      ctx.arc(s.x, s.y - r * 1.4, 5 + pulse * 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}

// Misiles disparados por el poder divisor
function drawProjectiles() {
  for (const p of renderProjectiles.values()) {
    const x = p.x;
    const y = p.y;
    const vx = p.vx;
    const vy = p.vy;
    const color = p.color;
    const r = CONFIG_PROJECTILE_RADIUS;
    const angle = Math.atan2(vy, vx);
    const len = r * 4.2;   // largo del misil
    const wid = r * 1.6;   // ancho del cuerpo

    // Telaraña: bola de telaraña plateada (no misil)
    if (p.kind === 'web') {
      const wr = CONFIG_WEB_RADIUS;
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 200);
      ctx.save();
      ctx.translate(x, y);
      ctx.shadowColor = '#c0c0c0';
      ctx.shadowBlur = blur(10 + pulse * 6);
      // Cuerpo: bola plateada
      ctx.fillStyle = '#d0d0d8';
      ctx.beginPath();
      ctx.arc(0, 0, wr * (1 + pulse * 0.1), 0, Math.PI * 2);
      ctx.fill();
      // Telaraña: radios y anillos
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1.4;
      ctx.lineCap = 'round';
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + angle;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * wr * 0.8, Math.sin(a) * wr * 0.8);
        ctx.stroke();
      }
      for (let ring = 1; ring <= 2; ring++) {
        ctx.beginPath();
        ctx.arc(0, 0, wr * 0.35 * ring, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
      continue;
    }

    // Estela de fuego (detrás del misil)
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    const flameLen = r * (2.2 + Math.random() * 1.2);
    const flame = ctx.createLinearGradient(-r * 1.2, 0, -r * 1.2 - flameLen, 0);
    flame.addColorStop(0, 'rgba(255, 200, 60, 0.9)');
    flame.addColorStop(0.5, 'rgba(255, 120, 30, 0.6)');
    flame.addColorStop(1, 'rgba(255, 60, 0, 0)');
    ctx.fillStyle = flame;
    ctx.beginPath();
    ctx.moveTo(-r * 1.2, -wid * 0.35);
    ctx.lineTo(-r * 1.2 - flameLen, 0);
    ctx.lineTo(-r * 1.2, wid * 0.35);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Cuerpo del misil
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.shadowColor = color;
    ctx.shadowBlur = blur(8);

    // Halo dorado pulsante si es teledirigido
    if (p.guided) {
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 150);
      ctx.shadowBlur = blur(16 + pulse * 10);
      ctx.strokeStyle = 'rgba(255, 212, 59, ' + (0.5 + pulse * 0.4) + ')';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(0, 0, len * 0.55, wid * 0.65, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Aletas traseras
    ctx.fillStyle = p.guided ? '#e8590c' : '#c0392b';
    ctx.beginPath();
    ctx.moveTo(-r * 1.6, 0);
    ctx.lineTo(-r * 2.6, -wid * 0.9);
    ctx.lineTo(-r * 1.2, -wid * 0.45);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-r * 1.6, 0);
    ctx.lineTo(-r * 2.6, wid * 0.9);
    ctx.lineTo(-r * 1.2, wid * 0.45);
    ctx.closePath();
    ctx.fill();

    // Cuerpo principal (cápsula)
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(0, 0, len * 0.5, wid * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Punta cónica
    ctx.fillStyle = '#ff9f43';
    ctx.beginPath();
    ctx.moveTo(len * 0.5, 0);
    ctx.lineTo(len * 0.18, -wid * 0.42);
    ctx.lineTo(len * 0.18, wid * 0.42);
    ctx.closePath();
    ctx.fill();

    // Banda central
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(-r * 0.5, -wid * 0.5, r * 0.9, wid);

    // Ventana / ojiva
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(len * 0.12, 0, r * 0.28, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

// Cuerdas de telaraña: línea entre el jugador y la célula enganchada
function drawWebs() {
  const now = performance.now();
  for (const cell of renderCells.values()) {
    if (!cell.web) continue;
    // Solo dibujar las cuerdas del jugador local (las de otros jugadores
    // se ven como un efecto en la célula enganchada)
    if (cell.web.ownerId !== game.myId) continue;

    // Centro del jugador local (dueño de la telaraña)
    let ownerX = 0;
    let ownerY = 0;
    let found = false;
    for (const c of renderCells.values()) {
      if (game.playerCells.has(c.id)) {
        ownerX += c.x;
        ownerY += c.y;
        found = true;
      }
    }
    if (!found) continue;
    ownerX /= game.playerCells.size;
    ownerY /= game.playerCells.size;

    // Tiempo restante del enganche (para el parpadeo final)
    const remaining = cell.web.until - now;
    if (remaining <= 0) continue;

    // Parpadeo en los últimos 500ms
    const blink = remaining < 500 ? (Math.floor(now / 100) % 2 === 0) : true;
    if (!blink) continue;

    // Dibujar la cuerda
    ctx.save();
    ctx.strokeStyle = 'rgba(200, 200, 210, 0.85)';
    ctx.lineWidth = 3;
    ctx.shadowColor = 'rgba(200, 200, 210, 0.6)';
    ctx.shadowBlur = blur(6);
    ctx.beginPath();
    ctx.moveTo(ownerX, ownerY);
    // Curva suave hacia la célula (la cuerda se tensa)
    const mx = (ownerX + cell.x) / 2;
    const my = (ownerY + cell.y) / 2;
    ctx.quadraticCurveTo(mx, my, cell.x, cell.y);
    ctx.stroke();

    // Punto de anclaje en la célula enganchada
    ctx.fillStyle = 'rgba(220, 220, 230, 0.9)';
    ctx.beginPath();
    ctx.arc(cell.x, cell.y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

// Dibujar 2 ojos animados y una boca en una célula.
// x,y: centro de la célula; r: radio; dirX,dirY: dirección hacia donde miran;
// blink: si parpadea en este frame (0-1); grow: intensidad de masticar (0-1);
// bodyColor: color de la célula (para los párpados y la boca).
function drawEyes(x, y, r, dirX, dirY, blink, grow, bodyColor) {
  if (r < 12) return; // células demasiado pequeñas
  const eyeDist = r * 0.28;                 // separación entre ojos
  const eyeR = Math.max(2, r * 0.15);       // radio del ojo
  const pupR = Math.max(1, eyeR * 0.45);    // radio de la pupila

  // Normalizar dirección (apunta hacia el cursor / movimiento)
  const len = Math.sqrt(dirX * dirX + dirY * dirY) || 1;
  const dx = dirX / len;
  const dy = dirY / len;
  // Dirección perpendicular
  const px = -dy;
  const py = dx;

  // Centros de los ojos (desplazados en la dirección de la mirada)
  const e1x = x + px * eyeDist + dx * r * 0.08;
  const e1y = y + py * eyeDist + dy * r * 0.08;
  const e2x = x - px * eyeDist + dx * r * 0.08;
  const e2y = y - py * eyeDist + dy * r * 0.08;

  // Pupilas desplazadas hacia la dirección
  const shift = eyeR * 0.35;
  const pup1x = e1x + dx * shift;
  const pup1y = e1y + dy * shift;
  const pup2x = e2x + dx * shift;
  const pup2y = e2y + dy * shift;

  // --- Ojos (cada uno con su propio path para no conectar líneas) ---
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = 'rgba(0,0,0,0.25)';
  ctx.lineWidth = 1.5;
  // Ojo 1
  ctx.beginPath();
  ctx.arc(e1x, e1y, eyeR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // Ojo 2
  ctx.beginPath();
  ctx.arc(e2x, e2y, eyeR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Pupilas: se mueven hacia la dirección
  ctx.fillStyle = '#111827';
  ctx.strokeStyle = 'transparent';
  ctx.beginPath();
  ctx.arc(pup1x, pup1y, pupR, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(pup2x, pup2y, pupR, 0, Math.PI * 2);
  ctx.fill();
  // Brillo (puntito blanco)
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(pup1x - pupR * 0.3, pup1y - pupR * 0.3, pupR * 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(pup2x - pupR * 0.3, pup2y - pupR * 0.3, pupR * 0.3, 0, Math.PI * 2);
  ctx.fill();

  // --- Parpadeo: un párpado del color del cuerpo baja sobre cada ojo ---
    if (blink > 0) {
      const lidH = eyeR * 2 * blink; // altura del párpado (0 = abierto, 2*eyeR = cerrado)
      ctx.fillStyle = bodyColor || '#2b3e66';
      // Párpado ojo 1: baja desde el borde superior del ojo
      ctx.fillRect(e1x - eyeR, e1y - eyeR, eyeR * 2, lidH);
      // Párpado ojo 2
      ctx.fillRect(e2x - eyeR, e2y - eyeR, eyeR * 2, lidH);
    }

  // --- Boca: se orienta en la dirección de los ojos y mastica cuando come ---
  // La boca se coloca frente a los ojos (en la dirección de la mirada)
  const mouthX = x + dx * r * 0.15;
  const mouthY = y + dy * r * 0.15;
  // Masticar: se abre/cierra rápido cuando crece (come)
  const chew = (grow > 0.02) ? (0.5 + 0.5 * Math.sin(performance.now() / 90)) : 0.15;
  const mouthOpen = r * 0.12 * (0.4 + chew);
  const mouthW = r * 0.2;
  // Ángulo de la boca = ángulo de la dirección
  const mouthAngle = Math.atan2(dy, dx);
  ctx.save();
  ctx.translate(mouthX, mouthY);
  ctx.rotate(mouthAngle);
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.beginPath();
  ctx.ellipse(0, 0, mouthW, mouthOpen, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawCells() {
  // En móvil/Safari con muchas células propias (dividido), solo se dibuja el
  // nombre en la célula más grande (strokeText+fillText es costoso en iPhone)
  let biggestMineId = null;
  let biggestMineR = 0;
  if (isLowPerf && game.playerCells.size > 4) {
    for (const c of renderCells.values()) {
      if (game.playerCells.has(c.id) && c.r > biggestMineR) {
        biggestMineR = c.r;
        biggestMineId = c.id;
      }
    }
  }
  // Dirección del mouse en coordenadas de mundo (para que los ojos de mis
    // células miren hacia donde apunto)
    let mouseWorldX = 0, mouseWorldY = 0;
    const rect = canvas.getBoundingClientRect();
    mouseWorldX = camera.x + (mouseX - rect.left - viewW / 2) / camera.zoom;
    mouseWorldY = camera.y + (mouseY - rect.top - viewH / 2) / camera.zoom;

    for (const cell of renderCells.values()) {
      const r = cell.r ;
      const x = cell.x;
      const y = cell.y;
      const isMine = game.playerCells.has(cell.id);
      // Dirección de los ojos de esta célula (hacia el mouse si es mía)
      const mdx = mouseWorldX - x;
      const mdy = mouseWorldY - y;

      // Efectos de deformación y crecimiento
        const fx = cellFx.get(cell.id) || { stretch: 0, angle: 0, grow: 0, wallDeformX: 0, wallDeformY: 0, wallNormalX: 0, wallNormalY: 0, cellDeformX: 0, cellDeformY: 0, cellNormalX: 0, cellNormalY: 0 };
        // Pulso de crecimiento: la célula se hincha (overshoot) y rebota.
        // El pulso añade un brillo extra que se desvanece con el rebote.
        const growScale = 1 + fx.grow * 0.18;
        const growGlow = fx.grow * 0.35; // brillo extra al crecer

    // Estiramiento por velocidad (alarga a lo largo del eje de movimiento)
    const stretch = fx.stretch;
    const angle = fx.angle;

    // En móvil/Safari (isLowPerf) se dibuja con elipse simple (ctx.ellipse):
    // sin deformaciones de pared/contacto ni contorno de N puntos. Mucho más
    // rápido en iPhone, donde las deformaciones causan bajones de FPS.
    if (isLowPerf) {
      const rr = r * growScale;
      // Cuerpo (elipse rotada con estiramiento por velocidad)
      ctx.fillStyle = cell.color;
      ctx.beginPath();
      ctx.ellipse(x, y, rr * (1 + stretch), rr * (1 - stretch * 0.5), angle, 0, Math.PI * 2);
      ctx.fill();
      // Borde
      ctx.strokeStyle = 'rgba(0,0,0,0.3)';
      ctx.lineWidth = 2;
      ctx.stroke();
      // Nombre: solo en la célula más grande si hay muchas propias
      const drawName = biggestMineId === null || cell.id === biggestMineId;
      if (r > 12 && drawName) {
        ctx.fillStyle = '#fff';
        ctx.font = `bold ${Math.max(10, r * 0.4)}px Arial`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.strokeStyle = 'rgba(0,0,0,0.6)';
        ctx.lineWidth = 3;
              ctx.strokeText(cell.name, x, y + rr * 0.3);
              ctx.fillText(cell.name, x, y + rr * 0.3);
      }
      // Resaltar mis células
      if (isMine) {
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(x, y, rr * (1 + stretch), rr * (1 - stretch * 0.5), angle, 0, Math.PI * 2);
        ctx.stroke();
      }
            // Ojos animados (apuntan al mouse si es mía, o hacia el movimiento)
            if (isMine) {
                          drawEyes(x, y - rr * 0.1, rr, mdx, mdy, eyeBlink, fx.grow, cell.color);
            } else {
                          drawEyes(x, y - rr * 0.1, rr, Math.cos(angle), Math.sin(angle), eyeBlink, fx.grow, cell.color);
            }
            continue;
          }

    // Deformación localizada por pared: los puntos del contorno que apuntan
    // hacia la pared se desplazan hacia el centro, aplanando solo esa cara.
        // Con conservación de volumen: los lados perpendiculares se abultan.
        // Se aplica por separado en X e Y, de modo que en las esquinas se
        // deforman ambos ejes simultáneamente.
        const wallDeformX = fx.wallDeformX;
        const wallDeformY = fx.wallDeformY;
        const wallNX = fx.wallNormalX;
        const wallNY = fx.wallNormalY;

        // Desplazar el centro de la célula hacia las paredes para que las caras
        // aplanadas queden pegadas a las líneas (sin hueco entre célula y pared).
        const centerShiftX = wallDeformX * maxDeformLocal * r * 0.5;
        const centerShiftY = wallDeformY * maxDeformLocal * r * 0.5;
        const cx = x + wallNX * centerShiftX;
        const cy = y + wallNY * centerShiftY;

        // Construir el contorno deformado con N puntos (más puntos = más suave)
                // En modo bajos recursos se usan menos puntos (más rápido)
                        // Con células muy grandes se reducen los puntos (evita cierre del juego)
                                        // En móvil/Safari también se reducen (menos trigonometría por frame)
                                        // Con muchas células propias (jugador dividido) se reducen
                                        // los puntos por célula: en iPhone/Safari evita el bajón a 24 FPS
                                        const myCellCount = game.playerCells.size;
                                        const N = lowResMode ? 24 : (isLowPerf ? (myCellCount > 4 ? 24 : (myCellCount > 1 ? 32 : 40)) : (r > 300 ? 28 : (r > 150 ? 40 : 48)));
        const points = [];
        for (let i = 0; i < N; i++) {
          const a = (i / N) * Math.PI * 2;
          // Punto base del círculo
          let px = Math.cos(a);
          let py = Math.sin(a);

          // Estiramiento por velocidad en el eje local (rotado)
          const cosA = Math.cos(angle);
          const sinA = Math.sin(angle);
          const localX = px * cosA - py * sinA;
          const localY = px * sinA + py * cosA;
          const sx = localX * (1 + stretch);
          const sy = localY * (1 - stretch * 0.5);
          // Volver a coordenadas del mundo
          px = sx * cosA + sy * sinA;
          py = -sx * sinA + sy * cosA;

          // Deformación por pared en X (si hay presión en X)
          if (wallDeformX > 0) {
            const dotX = px * wallNX;
            if (dotX > 0) {
              const profile = Math.pow(dotX, 1.5);
              const push = profile * wallDeformX * maxDeformLocal;
              px -= wallNX * push;
            }
          }

          // Deformación por pared en Y (si hay presión en Y)
          if (wallDeformY > 0) {
            const dotY = py * wallNY;
            if (dotY > 0) {
              const profile = Math.pow(dotY, 1.5);
              const push = profile * wallDeformY * maxDeformLocal;
              py -= wallNY * push;
            }
          }

          // Deformación por contacto con otra célula del mismo jugador
          // (se aplana la cara que apunta hacia la otra célula)
          const cellDeformX = fx.cellDeformX || 0;
          const cellDeformY = fx.cellDeformY || 0;
          const cellNX = fx.cellNormalX || 0;
          const cellNY = fx.cellNormalY || 0;
          if (cellDeformX > 0) {
            const dotCX = px * cellNX;
            if (dotCX > 0) {
              const profile = Math.pow(dotCX, 1.5);
              const push = profile * cellDeformX * maxDeformLocal * 0.8;
              px -= cellNX * push;
            }
          }
          if (cellDeformY > 0) {
            const dotCY = py * cellNY;
            if (dotCY > 0) {
              const profile = Math.pow(dotCY, 1.5);
              const push = profile * cellDeformY * maxDeformLocal * 0.8;
              py -= cellNY * push;
            }
          }

          // Conservación de volumen: los lados perpendiculares a las paredes se
          // abultan hacia afuera para compensar el área aplanada.
          const totalDeform = Math.max(wallDeformX, wallDeformY);
          if (totalDeform > 0) {
            const perpX = Math.abs(px * wallNY - py * wallNX); // |sin| del ángulo
            if (perpX > 0.3) {
              const bulge = perpX * totalDeform * maxDeformLocal * 0.35;
              px += px * bulge;
              py += py * bulge;
            }
          }

          points.push({
            x: cx + px * r * growScale,
            y: cy + py * r * growScale
          });
        }

    // Sombra (desactivada en Safari: duplica el trabajo de rasterización)
    if (!isSafari) {
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.beginPath();
      ctx.moveTo(points[0].x + 2 , points[0].y + 2 );
      for (let i = 1; i < N; i++) ctx.lineTo(points[i].x + 2 , points[i].y + 2 );
      ctx.closePath();
      ctx.fill();
    }

    // Cuerpo (contorno deformado)
    ctx.fillStyle = cell.color;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < N; i++) ctx.lineTo(points[i].x, points[i].y);
    ctx.closePath();
    ctx.fill();

        // Resplandor de crecimiento (halo que se desvanece)
        // Desactivado en Safari: shadowBlur es muy costoso en WebKit
        if (growGlow > 0.02 && !isSafari) {
          ctx.save();
          ctx.shadowColor = cell.color;
          ctx.shadowBlur = blur(growGlow * 30) ;
          ctx.fillStyle = cell.color;
          ctx.beginPath();
          ctx.moveTo(points[0].x, points[0].y);
          for (let i = 1; i < N; i++) ctx.lineTo(points[i].x, points[i].y);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }

        // Borde
        ctx.strokeStyle = 'rgba(0,0,0,0.3)';
        ctx.lineWidth = 2 ;
        ctx.stroke();

    // Nombre: en móvil/Safari con muchas células propias (dividido) solo se
    // dibuja en la célula más grande (strokeText+fillText es costoso en iPhone)
        // El nombre se desplaza hacia abajo para dejar espacio a los ojos.
        const drawName = biggestMineId === null || cell.id === biggestMineId;
        if (r > 12 && drawName) {
          ctx.fillStyle = '#fff';
          ctx.font = `bold ${Math.max(10, r * 0.4)}px Arial`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.strokeStyle = 'rgba(0,0,0,0.6)';
          ctx.lineWidth = 3 ;
          ctx.strokeText(cell.name, cx, cy + r * 0.3);
                ctx.fillText(cell.name, cx, cy + r * 0.3);
        }

        // Ojos animados (apuntan al mouse si es mía, o hacia el movimiento)
        if (isMine) {
                  drawEyes(cx, cy - r * 0.1, r, mdx, mdy, eyeBlink, fx.grow, cell.color);
        } else {
                  drawEyes(cx, cy - r * 0.1, r, Math.cos(angle), Math.sin(angle), eyeBlink, fx.grow, cell.color);
        }

        // Resaltar mis células
    if (isMine) {
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 3 ;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < N; i++) ctx.lineTo(points[i].x, points[i].y);
      ctx.closePath();
      ctx.stroke();
    }
  }
}

// Flecha direccional: solo en móvil y cuando el misil está disponible.
// Apunta desde el centro del jugador hacia el dedo (dirección del disparo).
function drawDirectionArrow() {
  if (!isTouchDevice) return;          // solo móvil
  if (!game.hasSplitter) return;       // solo cuando el misil está disponible
  if (!game.alive) return;

  // Centro del jugador (promedio de sus células)
  let cx = 0, cy = 0, count = 0, maxR = 0;
  for (const cell of renderCells.values()) {
    if (!game.playerCells.has(cell.id)) continue;
    cx += cell.x; cy += cell.y; count++;
    if (cell.r > maxR) maxR = cell.r;
  }
  if (count === 0) return;
  cx /= count; cy /= count;

  // Dirección del disparo: joystick si está activo, si no hacia el dedo
  let nx, ny;
  if (joyActive && (joyDX !== 0 || joyDY !== 0)) {
    const jd = Math.sqrt(joyDX * joyDX + joyDY * joyDY) || 1;
    nx = joyDX / jd;
    ny = joyDY / jd;
  } else {
    const rect = canvas.getBoundingClientRect();
    const worldX = camera.x + (mouseX - rect.left - viewW / 2) / camera.zoom;
    const worldY = camera.y + (mouseY - rect.top - viewH / 2) / camera.zoom;
    const dx = worldX - cx;
    const dy = worldY - cy;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    nx = dx / dist;
    ny = dy / dist;
  }

  // Posición de la flecha: a una distancia del borde de la célula más grande
  const arrowDist = maxR + 40;
  const ax = cx + nx * arrowDist;
  const ay = cy + ny * arrowDist;
  const angle = Math.atan2(ny, nx);

  // Flecha pulsante
  const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 250);
  const size = 16 + pulse * 4;

  ctx.save();
  ctx.translate(ax, ay);
  ctx.rotate(angle);
  ctx.globalAlpha = 0.85;
  ctx.shadowColor = '#ff6b6b';
  ctx.shadowBlur = blur(12);
  ctx.fillStyle = '#ff6b6b';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2.5;
  // Cuerpo de la flecha
  ctx.beginPath();
  ctx.moveTo(size, 0);
  ctx.lineTo(-size * 0.6, -size * 0.55);
  ctx.lineTo(-size * 0.25, 0);
  ctx.lineTo(-size * 0.6, size * 0.55);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

// Marca de precisión: objetivo del misil teledirigido.
// Aparece sobre el enemigo tocado cuando se tienen 5+ misiles.
// También puede fijarse sobre un centinela enemigo.
function drawGuidedTarget() {
  if (!game.guidedReady) return;       // solo con 5+ misiles
  if (!game.guidedTarget) return;      // solo si hay objetivo fijado
  if (!game.alive) return;

  const t = game.guidedTarget;
  // Buscar la célula objetivo en las células renderizadas
  let tx = t.x, ty = t.y, tr = 30;
  // Si el objetivo es un centinela, usar su posición y radio
  if (t.isSentinel) {
    for (const s of game.sentinels) {
      if (s.id === t.id) {
        tx = s.x; ty = s.y; tr = 14;
        break;
      }
    }
  } else {
    for (const cell of renderCells.values()) {
      if (cell.id === t.id) {
        tx = cell.x; ty = cell.y; tr = cell.r;
        break;
      }
    }
  }

  const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 200);
  const R = tr + 18 + pulse * 6;

  ctx.save();
  // Círculo exterior pulsante
  ctx.strokeStyle = 'rgba(255, 212, 59, ' + (0.7 + pulse * 0.3) + ')';
  ctx.lineWidth = 3;
  ctx.shadowColor = '#ffd43b';
  ctx.shadowBlur = blur(15);
  ctx.beginPath();
  ctx.arc(tx, ty, R, 0, Math.PI * 2);
  ctx.stroke();

  // Líneas de mira (esquinas)
  ctx.lineWidth = 2.5;
  const L = 14;
  const corners = [
    [-1, -1], [1, -1], [-1, 1], [1, 1]
  ];
  for (const [sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(tx + sx * R, ty + sy * R);
    ctx.lineTo(tx + sx * (R + L), ty + sy * (R + L));
    ctx.stroke();
  }

  // Punto central
  ctx.fillStyle = '#ffd43b';
  ctx.beginPath();
  ctx.arc(tx, ty, 4 + pulse * 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawParticles() {
  // En modo bajos recursos o Safari se dibujan las partículas de forma simple
  // (sin globalCompositeOperation 'lighter', que es muy costoso en WebKit)
  if (lowResMode || isSafari) {
    for (const p of particles) {
      ctx.globalAlpha = p.life / p.maxLife;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    return;
  }

  for (const p of particles) {
    const alpha = p.life / p.maxLife;
    ctx.globalAlpha = alpha;
    if (p.type === 'fire') {
      // Fuego: sprite pre-renderizado (rápido, sin shadowBlur por partícula)
      const flicker = 0.6 + 0.4 * Math.sin(p.seed + performance.now() / 40);
      const t = 1 - alpha; // 0 = recién nacido, 1 = a punto de morir
      const size = p.size * (0.5 + alpha * 0.8) * flicker;
      // Gradiente de color del fuego: blanco → amarillo → naranja → rojo
      let r, g, b;
      if (t < 0.3) {
        // Núcleo blanco-amarillo
        r = 255; g = 255; b = 200 + (t / 0.3) * 55;
      } else if (t < 0.6) {
        // Amarillo → naranja
        const k = (t - 0.3) / 0.3;
        r = 255; g = 255 - k * 120; b = 80 - k * 40;
      } else {
        // Naranja → rojo
        const k = (t - 0.6) / 0.4;
        r = 255; g = 135 - k * 100; b = 40 - k * 30;
      }
      // Dibujar con sprite y modo aditivo (sin shadowBlur costoso)
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      // Halo suave (círculo grande con alpha bajo)
      ctx.fillStyle = `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, 0.25)`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, (size * 2.2) , 0, Math.PI * 2);
      ctx.fill();
      // Núcleo brillante
      ctx.fillStyle = `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, size , 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (p.type === 'line') {
      // Línea de velocidad: se desvanece y se encoge con la vida
      const shrink = p.life / p.maxLife;
      const endX = p.x + p.dx * p.len * shrink;
      const endY = p.y + p.dy * p.len * shrink;
      // Gradiente de grosor: gruesa en la base, fina en la punta
      ctx.strokeStyle = p.color;
      ctx.lineCap = 'round';
      ctx.lineWidth = (p.size * shrink) ;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(endX, endY);
      ctx.stroke();
      // Punto brillante en la base de la línea
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, (p.size * shrink * 0.8) , 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size , 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

function drawMinimap() {
  minimapCtx.clearRect(0, 0, 160, 160);
  const scale = 160 / game.worldSize;

  // Fondo
  minimapCtx.fillStyle = 'rgba(255,255,255,0.05)';
  minimapCtx.fillRect(0, 0, 160, 160);

  // Power-ups (puntos rojos pulsantes)
  const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 300);
  for (const [x, y] of game.powerups) {
    minimapCtx.fillStyle = '#ff6b6b';
    minimapCtx.beginPath();
    minimapCtx.arc(x * scale, y * scale, 2.5 + pulse * 1.5, 0, Math.PI * 2);
    minimapCtx.fill();
  }

  // Células
    for (const cell of renderCells.values()) {
    const isMine = game.playerCells.has(cell.id);
    minimapCtx.fillStyle = isMine ? '#ffd43b' : cell.color;
    minimapCtx.beginPath();
    minimapCtx.arc(cell.x * scale, cell.y * scale, Math.max(1.5, cell.r * scale * 0.5), 0, Math.PI * 2);
    minimapCtx.fill();
  }
}

// ---------- HUD del turbo ----------
function updateTurboHUD() {
  const btn = document.getElementById('turbo-btn');
  const cooldownEl = document.getElementById('turbo-cooldown');

  if (game.turboActive) {
    btn.classList.add('active');
    btn.classList.remove('cooldown');
    cooldownEl.textContent = '⚡ x2';
  } else if (game.turboCooldown > 0) {
    btn.classList.remove('active');
    btn.classList.add('cooldown');
    cooldownEl.textContent = Math.ceil(game.turboCooldown / 1000) + 's';
  } else {
    btn.classList.remove('active');
    btn.classList.remove('cooldown');
    cooldownEl.textContent = 'Listo';
  }
}

// Clic en el botón de turbo
const turboBtn = document.getElementById('turbo-btn');
turboBtn.addEventListener('click', () => {
  sendInput({ turbo: true });
});
// Soporte táctil: responder al toque (evita el retraso de 300ms del click)
turboBtn.addEventListener('touchstart', (e) => {
  e.preventDefault();
  sendInput({ turbo: true });
}, { passive: false });

// Botón de división (móvil)
const splitBtn = document.getElementById('split-btn');
if (splitBtn) {
  splitBtn.addEventListener('click', () => {
    sendInput({ space: true });
  });
  splitBtn.addEventListener('touchstart', (e) => {
    e.preventDefault();
    sendInput({ space: true });
  }, { passive: false });
}

// ---------- HUD del poder divisor ----------
function updateSplitterHUD() {
  const btn = document.getElementById('splitter-btn');
  if (!btn) return;
  const status = document.getElementById('splitter-status');
  if (status) status.textContent = game.splitterCount > 0 ? game.splitterCount : '';
  // Pasiva: con 5+ misiles se muestra el icono del teledirigido
  const guidedIcon = document.getElementById('guided-icon');
  if (guidedIcon) guidedIcon.classList.toggle('hidden', !game.guidedReady);
  if (game.hasSplitter) {
    btn.classList.add('active');
    btn.classList.remove('cooldown');
  } else {
    btn.classList.remove('active');
    btn.classList.add('cooldown');
  }
}

// Clic en el botón del poder divisor
const splitterBtn = document.getElementById('splitter-btn');
if (splitterBtn) {
  splitterBtn.addEventListener('click', () => {
    if (!game.hasSplitter) return; // sin misiles no hay sonido ni disparo
    playEffect('misil', 1);
    sendInput({ shoot: true });
  });
  // Soporte táctil
  splitterBtn.addEventListener('touchstart', (e) => {
    e.preventDefault();
    if (!game.hasSplitter) return; // sin misiles no hay sonido ni disparo
    playEffect('misil', 1);
    sendInput({ shoot: true });
  }, { passive: false });
}

// ---------- HUD del poder de telaraña ----------
function updateWebHUD() {
  const btn = document.getElementById('web-btn');
  if (!btn) return;
  const status = document.getElementById('web-status');
  if (status) status.textContent = game.webCount > 0 ? game.webCount : '';
  if (game.hasWeb) {
    btn.classList.add('active');
    btn.classList.remove('cooldown');
  } else {
    btn.classList.remove('active');
    btn.classList.add('cooldown');
  }
}

// Clic en el botón de la telaraña
const webBtn = document.getElementById('web-btn');
if (webBtn) {
  webBtn.addEventListener('click', () => {
    if (!game.hasWeb) return; // sin telarañas no hay disparo
    playEffect('misil', 1);
    sendInput({ shootWeb: true });
  });
  // Soporte táctil
  webBtn.addEventListener('touchstart', (e) => {
    e.preventDefault();
    if (!game.hasWeb) return; // sin telarañas no hay disparo
    playEffect('misil', 1);
    sendInput({ shootWeb: true });
  }, { passive: false });
}

// Botón del centinela: crea un centinela que busca power-ups y los trae
const sentinelBtn = document.getElementById('sentinel-btn');
const sentinelCdEl = document.getElementById('sentinel-cooldown');
if (sentinelBtn) {
  const spawnSentinel = (e) => {
    if (e) e.preventDefault();
    if (!game.alive) return;
    if (game.sentinelCooldown > 0) return; // en enfriamiento
    socket.emit('spawnSentinel');
    // Feedback visual
    sentinelBtn.classList.add('active');
    setTimeout(() => sentinelBtn.classList.remove('active'), 400);
  };
  sentinelBtn.addEventListener('click', spawnSentinel);
  sentinelBtn.addEventListener('touchstart', spawnSentinel, { passive: false });
}

// Estado del centinela del servidor (enfriamiento activo / no se pudo crear)
socket.on('sentinel_status', (data) => {
  if (data && data.cooldown) {
    game.sentinelCooldown = data.cooldown;
    game.sentinelCooldownEnd = performance.now() + data.cooldown;
  }
});

// Actualizar el HUD del centinela: muestra la cuenta regresiva del enfriamiento
// sobre el botón. Si hay cooldown o ya hay un centinela activo, se deshabilita.
function updateSentinelHUD() {
  if (!sentinelBtn) return;
  const remaining = game.sentinelCooldown > 0
    ? Math.max(0, game.sentinelCooldownEnd - performance.now())
    : 0;
  game.sentinelCooldown = remaining;
  // ¿Ya hay un centinela propio activo?
  const hasActive = game.sentinels.some((s) => s.isMine);
  if (remaining > 0 || hasActive) {
    sentinelBtn.classList.add('disabled');
    if (sentinelCdEl) {
      if (remaining > 0) {
        sentinelCdEl.classList.remove('hidden');
        sentinelCdEl.textContent = Math.ceil(remaining / 1000) + 's';
      } else {
        sentinelCdEl.classList.add('hidden');
      }
    }
  } else {
    sentinelBtn.classList.remove('disabled');
    if (sentinelCdEl) sentinelCdEl.classList.add('hidden');
  }
}

// ---------- HUD del enfriamiento de fusión ----------
function updateMergeHUD() {
  const el = document.getElementById('merge-cooldown');
  if (!el) return;
  if (game.mergeCooldown > 0) {
    el.classList.remove('hidden');
    el.textContent = 'Fusión en ' + Math.ceil(game.mergeCooldown / 1000) + 's';
  } else {
    el.classList.add('hidden');
  }
}

// Actualizar el HUD de la zona segura (tiempo restante y aviso de daño)
function updateZoneHUD() {
  const hud = document.getElementById('zone-hud');
  const timer = document.getElementById('zone-timer');
  const warning = document.getElementById('zone-warning');
  if (!hud || !timer || !warning) return;
  const z = game.zone;
  if (!z || !z.active) { hud.classList.add('hidden'); return; }
  hud.classList.remove('hidden');

  // Tiempo restante (el servidor envía `remaining` para evitar desincronización)
    const remaining = Math.max(0, typeof z.remaining === 'number' ? z.remaining : (z.duration - (Date.now() - z.startTime)));
  const mins = Math.floor(remaining / 60000);
  const secs = Math.floor((remaining % 60000) / 1000);
  timer.textContent = mins + ':' + String(secs).padStart(2, '0');

  // ¿El jugador está fuera de la zona?
  let outside = false;
  if (game.alive) {
    for (const cell of renderCells.values()) {
      if (!game.playerCells.has(cell.id)) continue;
      const dx = cell.x - z.cx;
      const dy = cell.y - z.cy;
      if (Math.sqrt(dx * dx + dy * dy) > z.radius) { outside = true; break; }
    }
  }
  warning.classList.toggle('hidden', !outside);
  // El timer se pone rojo cuando queda poco tiempo
  timer.style.color = remaining < 60000 ? '#ff6b6b' : (remaining < 180000 ? '#ffd43b' : '#fff');
}

// Actualizar el dinero ganado en el HUD (al lado del puntaje)
function updateMoneyHUD() {
  const el = document.getElementById('money');
  if (!el) return;
  if (game.moneyEarned > 0) {
    el.classList.remove('hidden');
    el.textContent = '💰 ' + formatMoney(game.moneyEarned);
  } else {
    el.classList.add('hidden');
  }
}

// ---------- Bucle de renderizado ----------
function render() {
  try {
  ctx.clearRect(0, 0, viewW, viewH);

  // Fondo
  ctx.fillStyle = '#0f1720';
    ctx.fillRect(0, 0, viewW, viewH);

  updateCamera();
    updateRenderCells();
    updateRenderProjectiles();
    updateParticles();
    updateTurboEffect();
    updateCellFx();
      updateSentinelHUD();

  ctx.save();
  ctx.translate(viewW / 2, viewH / 2);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);

  drawGrid();
  drawZone();
    drawExits();
    drawFood();
    drawPellets();
  drawViruses();
  drawPowerUps();
  drawSentinels();
  drawProjectiles();
  drawWebs();
    // Parpadeo de ojos: los párpados se cierran y abren suavemente cada ~3-6s
    eyeBlinkTimer--;
    if (eyeBlinkTimer <= 0) {
          eyeBlinkTimer = 170 + Math.random() * 220; // 170-390 frames (~3-6.5s a 60fps)
          eyeBlinkPhase = 1; // fase de cerrar
          eyeBlink = 0;
        }
        // Fase de cierre: blink sube 0 -> 1 (los párpados bajan)
        if (eyeBlinkPhase === 1) {
          eyeBlink += 0.2;
          if (eyeBlink >= 1) { eyeBlink = 1; eyeBlinkPhase = 2; } // pasar a abrir
        }
        // Fase de apertura: blink baja 1 -> 0 (los párpados suben)
        else if (eyeBlinkPhase === 2) {
          eyeBlink -= 0.2;
          if (eyeBlink <= 0) { eyeBlink = 0; eyeBlinkPhase = 0; }
        }
        drawCells();
    drawDirectionArrow();
  drawGuidedTarget();
  drawParticles();

  ctx.restore();

  drawMinimap();
    updateTurboHUD();

    // Puntuación
    document.getElementById('score').textContent = Math.floor(game.score);

        // Contador de FPS (actualizado cada ~500ms)
        const now = performance.now();
        if (!fpsLastTime) fpsLastTime = now;
        fpsFrames++;
        if (now - fpsLastTime >= 500) {
          const fps = Math.round(fpsFrames * 1000 / (now - fpsLastTime));
          const el = document.getElementById('fps-counter');
          if (el) {
            el.textContent = fps + ' FPS';
            el.style.color = fps >= 50 ? '#51cf66' : (fps >= 30 ? '#ffd43b' : '#ff6b6b');
          }
          // Contador de latencia (ms) al lado del FPS
          const msEl = document.getElementById('ms-counter');
          if (msEl) {
            const ms = perfMonitor.lastLatency || 0;
            msEl.textContent = ms >= 3000 ? '∞ ms' : ms + ' ms';
            msEl.style.color = ms < 100 ? '#51cf66' : (ms < 250 ? '#ffd43b' : '#ff6b6b');
          }
          fpsFrames = 0;
          fpsLastTime = now;
        }

        // Monitor de rendimiento: toasts de FPS y latencia
        perfMonitorFrame();

          // Inspector en tiempo real
          if (typeof inspectorFrame === 'function') inspectorFrame();
          if (typeof inspectorCheckBigPlayer === 'function') inspectorCheckBigPlayer();
          if (typeof renderInspector === 'function') renderInspector();

  // Leaderboard (estilo HUD: icono turquesa + panel)
  const lb = document.getElementById('leaderboard');
  let html = '<h3>🏆 Clasificación</h3>';
  game.leaderboard.forEach((entry, i) => {
    const isMe = entry.name === (document.getElementById('name-input').value || 'Anónimo');
      html += `<div class="lb-row${isMe ? ' me' : ''}"><span class="lb-rank">${i + 1}</span><div class="lb-panel"><span class="lb-name">${entry.name}</span><span class="lb-score">${Math.floor(entry.score)}</span></div></div>`;
  });
  lb.innerHTML = html;
  } catch (err) {
    // Nunca detener el bucle de render: si algo falla, se loguea y se continúa
    console.error('[render] error:', err);
  }

      requestAnimationFrame(render);
  }

// Salir de pantalla completa (al morir o desconectarse)
function exitFullscreen() {
  // Restaurar el body en iPhone (fallback de fullscreen)
  document.body.style.position = '';
  document.body.style.inset = '';
  document.body.style.overflow = '';
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  }
}

// ---------- Inicio ----------
// Pantalla completa: se activa con el gesto del usuario (requisito del navegador)
function enterFullscreen() {
  const el = document.documentElement;
  // iPhone Safari no soporta requestFullscreen en el documento (solo video).
  // Fallback: usar visualViewport (ya implementado en resize) y ocultar la
  // barra del navegador desplazando el body.
  if (isIOS) {
    try {
      // Ocultar la barra del navegador: scroll al tope y bloquear el scroll
      window.scrollTo(0, 0);
      document.body.style.position = 'fixed';
      document.body.style.inset = '0';
      document.body.style.overflow = 'hidden';
      resize(); // re-calcular con visualViewport
    } catch (e) { /* noop */ }
    return;
  }
  if (el.requestFullscreen) {
    el.requestFullscreen().catch(() => {});
  } else if (el.webkitRequestFullscreen) {
    el.webkitRequestFullscreen();
  } else if (el.msRequestFullscreen) {
    el.msRequestFullscreen();
  }
}

// Intentar pantalla completa automáticamente en el primer gesto del usuario.
// Los navegadores solo permiten fullscreen tras un gesto (click/touch).
let fullscreenAutoAttempted = false;
function tryAutoFullscreen() {
  if (fullscreenAutoAttempted) return;
  fullscreenAutoAttempted = true;
  // Solo en móvil: en desktop el fullscreen automático puede ser molesto
  if (!isTouchDevice) return;
  enterFullscreen();
  lockLandscape();
}
// Primer toque/click en cualquier parte de la página
document.addEventListener('touchstart', tryAutoFullscreen, { once: true, passive: true });
document.addEventListener('click', tryAutoFullscreen, { once: true, passive: true });

// En iOS Safari con varias pestañas abiertas, la barra de pestañas no se puede
// ocultar. Detectar si el fullscreen falló y avisar al usuario.
function isIosFullscreenBlocked() {
  if (!isIOS) return false;
  // Si el body no quedó fijo (fallback iOS), el fullscreen no se aplicó
  return document.body.style.position !== 'fixed' &&
         !document.fullscreenElement &&
         !document.webkitFullscreenElement;
}

// ---------- Consejos antes de entrar a la partida ----------
const TIPS = [
  {
    icon: '🎨',
    title: 'Personaliza tu HUD',
    text: 'Si los botones no te gustan, puedes ordenarlos a tu manera. Ve a Configuración → "Editar HUD" y arrastra cada botón donde quieras.'
  },
  {
    icon: '🚀',
    title: 'Misil teledirigido',
    text: 'El poder del misil al tener 5 acumulaciones desbloquea la función de misil dirigido: haz clic/tap sobre un enemigo y el misil lo perseguirá.'
  },
  {
    icon: '🕸️',
    title: 'Telaraña',
    text: 'La telaraña engancha a la célula impactada por 3 segundos. Si eres más grande, el enemigo viene hacia ti. Si es más grande, tú vas hacia él.'
  },
  {
    icon: '⏱️',
    title: 'La zona se encoge',
    text: 'Cada partida dura 10 minutos y la zona segura se reduce como en Fortnite. Mantente dentro del círculo o recibirás daño.'
  },
  {
    icon: '🚪',
    title: 'Puertas de salida',
    text: 'Cada 3 minutos aparecen puertas de salida en el mapa. Tócalas para salir de la partida con el dinero recolectado sin esperar al final.'
  },
  {
    icon: '💰',
    title: 'Gana dinero real',
    text: 'Al comer a otros jugadores acumulas su entrada. Si ganas la partida o sales por una puerta, el dinero se acredita a tu saldo.'
  },
  {
    icon: '🛡️',
    title: 'Centinela',
    text: 'El centinela busca power-ups por el mapa y te los trae. Úsalo para recolectar misiles y telarañas sin distraerte.'
  },
  {
    icon: '⚡',
    title: 'Turbo',
    text: 'El turbo duplica tu velocidad por 3 segundos. Úsalo para escapar de enemigos grandes o para alcanzar presas rápidas.'
  }
];

let tipsIndex = 0;
let tipsPendingJoin = null; // datos del join pendiente

function showTipsOverlay() {
  tipsIndex = 0;
  const overlay = document.getElementById('tips-overlay');
  overlay.classList.remove('hidden');
  renderTip();
}

function renderTip() {
  const tip = TIPS[tipsIndex];
  document.getElementById('tips-icon').textContent = tip.icon;
  document.getElementById('tips-title').textContent = tip.title;
  document.getElementById('tips-text').textContent = tip.text;
  // Dots
  const dots = document.getElementById('tips-dots');
  dots.innerHTML = '';
  TIPS.forEach((_, i) => {
    const dot = document.createElement('span');
    dot.className = 'tips-dot' + (i === tipsIndex ? ' active' : '');
    dots.appendChild(dot);
  });
  // Botón siguiente/empezar
  const nextBtn = document.getElementById('tips-next');
  nextBtn.textContent = tipsIndex < TIPS.length - 1 ? 'Siguiente ▶' : '🚀 ¡A jugar!';
}

function closeTipsAndJoin() {
  document.getElementById('tips-overlay').classList.add('hidden');
  if (tipsPendingJoin) {
    const joinData = tipsPendingJoin;
    tipsPendingJoin = null;
    doJoin(joinData);
  }
}

// Saltar consejos
const tipsSkipBtn = document.getElementById('tips-skip');
if (tipsSkipBtn) {
  tipsSkipBtn.addEventListener('click', closeTipsAndJoin);
  tipsSkipBtn.addEventListener('touchstart', (e) => {
    e.preventDefault();
    closeTipsAndJoin();
  }, { passive: false });
}

// Siguiente consejo
const tipsNextBtn = document.getElementById('tips-next');
if (tipsNextBtn) {
  tipsNextBtn.addEventListener('click', () => {
    if (tipsIndex < TIPS.length - 1) {
      tipsIndex++;
      renderTip();
    } else {
      closeTipsAndJoin();
    }
  });
  tipsNextBtn.addEventListener('touchstart', (e) => {
    e.preventDefault();
    if (tipsIndex < TIPS.length - 1) {
      tipsIndex++;
      renderTip();
    } else {
      closeTipsAndJoin();
    }
  }, { passive: false });
}

// La función real de unirse a la partida
let lastJoinData = null; // guardar el último join para poder reaparecer
function doJoin(joinData) {
  ensureAudio(); // desbloquear audio con el gesto del usuario
  enterFullscreen(); // iniciar en pantalla completa
  lockLandscape(); // forzar orientación horizontal (donde el navegador lo permite)
  initPerfMonitor(); // activar toasts de FPS/latencia durante la partida
  lastJoinData = joinData; // guardar para el botón "Reaparecer"
  socket.emit('join', joinData);
}

document.getElementById('play-btn').addEventListener('click', () => {
  const name = document.getElementById('name-input').value || 'Anónimo';
  // Si está logueado, requiere elegir sala y sub-sala
  if (currentUser && !selectedRoom) {
    setAuthMsg('Elige una sala: BOLÍVARES o USDT', true);
    return;
  }
  if (currentUser && !selectedSubroom) {
    setAuthMsg('Elige la sub-sala (10/50/500 BS o 1$/5$)', true);
    return;
  }
  // Guardar los datos del join y mostrar los consejos primero
  tipsPendingJoin = { name, skinIndex: selectedSkin, mode: selectedMode, username: currentUser, room: selectedRoom, subroom: selectedSubroom };
  showTipsOverlay();
});

// Control de música en el menú
const musicToggle = document.getElementById('music-toggle');
if (musicToggle) {
  musicToggle.addEventListener('change', () => {
    toggleMusic(musicToggle.checked);
  });
}

// Modo bajos recursos: reduce efectos visuales para celulares de gama baja
const lowresToggle = document.getElementById('lowres-toggle');
if (lowresToggle) {
  lowresToggle.addEventListener('change', () => {
    lowResMode = lowresToggle.checked;
    if (lowResMode) particles.length = 0; // limpiar partículas existentes
    resize(); // re-aplicar resolución reducida
  });
}

// Permitir Enter en el input
document.getElementById('name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('play-btn').click();
});

// ---------- Registro / inicio de sesión ----------
const authMsg = document.getElementById('auth-msg');
const authLoading = document.getElementById('auth-loading');
function setAuthMsg(text, isError) {
  if (!authMsg) return;
  authMsg.textContent = text || '';
  authMsg.style.color = isError ? '#ff6b6b' : '#51cf66';
}
function setAuthLoading(show) {
  if (!authLoading) return;
  authLoading.classList.toggle('hidden', !show);
}

// Resultado del registro
socket.on('register_result', (res) => {
  setAuthLoading(false);
  if (res && res.ok) {
    currentUser = res.user.username;
    isAdmin = !!(res.user && res.user.isAdmin);
    window.isAdminUser = isAdmin;
    setAuthMsg('¡Registrado! Bienvenido ' + currentUser, false);
    showLoggedIn();
  } else {
    setAuthMsg((res && res.error) || 'Error al registrarse', true);
  }
});

// Resultado del inicio de sesión
socket.on('login_result', (res) => {
  setAuthLoading(false);
  if (res && res.ok) {
    currentUser = res.user.username;
    isAdmin = !!(res.user && res.user.isAdmin);
    window.isAdminUser = isAdmin;
    setAuthMsg('Sesión iniciada: ' + currentUser, false);
    showLoggedIn();
  } else {
    setAuthMsg((res && res.error) || 'Error al iniciar sesión', true);
  }
});

function showLoggedIn() {
  document.getElementById('auth-logged-out').classList.add('hidden');
  document.getElementById('auth-logged-in').classList.remove('hidden');
  // Mostrar la barra inferior de botones solo tras iniciar sesión
  const topbarRight = document.querySelector('.topbar-right');
  if (topbarRight) topbarRight.classList.remove('hidden');
  const topUsername = document.getElementById('top-username');
  if (topUsername) topUsername.textContent = '👋 ' + currentUser;
  // Usar el nombre de usuario como nombre de jugador
  document.getElementById('name-input').value = currentUser;
  // Obtener el saldo (se muestra en el modal de recarga)
  socket.emit('getBalance', { username: currentUser });
  // Al iniciar sesión, mostrar la selección de sala (BOLÍVARES / USDT)
  document.getElementById('room-select').classList.remove('hidden');
    document.getElementById('pvp-section').classList.remove('hidden');
    const pvpEnterBtn = document.getElementById('pvp-enter-btn');
    if (pvpEnterBtn) pvpEnterBtn.classList.add('hidden');
  // El botón de jugar solo aparece al elegir sub-sala
  document.getElementById('play-btn').classList.add('hidden');
  // Pedir el estado de las salas (temporizadores y jugadores)
  refreshRoomStates();
  // Cargar la configuración del HUD guardada en la cuenta
  socket.emit('getHudLayout');
  // Panel de administrador (solo para admins) - se muestra al pulsar "Recargas"
    if (isAdmin && adminPanel) {
      adminPanel.classList.add('hidden');
    }
    // Ocultar la sección de recargas al iniciar sesión
    const rechargeSection = document.getElementById('recharge-section');
    if (rechargeSection) rechargeSection.classList.add('hidden');
    // Botón de recargas admin (solo para admin)
        const topRechargeAdminBtn = document.getElementById('top-recharge-admin-btn');
        if (topRechargeAdminBtn) topRechargeAdminBtn.classList.toggle('hidden', !isAdmin);
  // Mostrar los botones superiores (usuario, saldo, configuración y recarga) tras iniciar sesión
  if (gearBtn) gearBtn.classList.remove('hidden');
  if (rechargeTopBtn) rechargeTopBtn.classList.remove('hidden');
    const topLogoutBtn = document.getElementById('top-logout-btn');
    if (topLogoutBtn) topLogoutBtn.classList.remove('hidden');
    const topBalance = document.getElementById('top-balance');
    if (topBalance) topBalance.classList.remove('hidden');
    const topUser = document.getElementById('top-user');
    if (topUser) topUser.classList.remove('hidden');
  // El inspector solo se habilita para la cuenta admin
  updateInspectorVisibility();
    updateBtnEditorVisibility();
  }

// Mostrar/ocultar el botón del inspector según el rol (solo admin)
function updateInspectorVisibility() {
  const btn = document.getElementById('inspector-btn');
  if (!btn) return;
  if (isAdmin) {
    btn.classList.remove('hidden');
  } else {
    btn.classList.add('hidden');
    // Si un no-admin tenía el inspector abierto, cerrarlo
    if (typeof Inspector !== 'undefined' && Inspector.enabled) toggleInspector();
  }
}

// ---------- Configuración (modal del engranaje) ----------
const gearBtn = document.getElementById('gear-btn');
const settingsModal = document.getElementById('settings-modal');
const rechargeModal = document.getElementById('recharge-modal');
const rechargeAmountInput = document.getElementById('recharge-amount');
const rechargeRefInput = document.getElementById('recharge-ref');
const rechargeMsg = document.getElementById('recharge-msg');
const rechargeHistory = document.getElementById('recharge-history');

function setRechargeMsg(text, isError) {
  if (!rechargeMsg) return;
  rechargeMsg.textContent = text || '';
  rechargeMsg.style.color = isError ? '#ff6b6b' : '#51cf66';
}

// Abrir el modal de configuración desde el engranaje
if (gearBtn) {
  gearBtn.addEventListener('click', () => {
    settingsModal.classList.remove('hidden');
  });
}

  // Abrir el modal de recarga (reutilizable: botón superior y saldo insuficiente)
  function openRechargeModal() {
    rechargeModal.classList.remove('hidden');
    setRechargeMsg('');
    socket.emit('getBalance', { username: currentUser });
    socket.emit('getRecharges', { username: currentUser });
    loadCryptoRecharges();
    requestPaymentMethods();
  }

  // Abrir el modal de recarga desde el botón de recarga superior
  const rechargeTopBtn = document.getElementById('recharge-top-btn');
  if (rechargeTopBtn) {
    rechargeTopBtn.addEventListener('click', () => {
      openRechargeModal();
        });
  }

    // Abrir la sección de recargas admin desde el botón del top bar
    const topRechargeAdminBtn = document.getElementById('top-recharge-admin-btn');
    if (topRechargeAdminBtn) {
      topRechargeAdminBtn.addEventListener('click', () => {
                // Solo admin: mostrar la sección de recargas
            if (!isAdmin) return;
            document.getElementById('pvp-section').classList.add('hidden');
                  document.getElementById('pvp-enter-btn').classList.add('hidden');
                document.getElementById('recharge-section').classList.remove('hidden');
                if (adminPanel) {
                  adminPanel.classList.remove('hidden');
                  socket.emit('adminGetPendingRecharges');
                }
                                requestPaymentMethods();
              });
            }

    // Botón para volver de la sección de recargas
    const rechargeSectionBack = document.getElementById('recharge-section-back');
    if (rechargeSectionBack) {
      rechargeSectionBack.addEventListener('click', () => {
        document.getElementById('recharge-section').classList.add('hidden');
        document.getElementById('pvp-section').classList.remove('hidden');
        document.getElementById('room-select').classList.remove('hidden');
        document.getElementById('pvp-enter-btn').classList.add('hidden');
      });
    }

// Selección del tipo de recarga: Bs o USDT
const rechargeTypeBs = document.getElementById('recharge-type-bs');
const rechargeTypeUsdt = document.getElementById('recharge-type-usdt');
const rechargeBsSection = document.getElementById('recharge-bs-section');
const rechargeUsdtSection = document.getElementById('recharge-usdt-section');

function setRechargeType(type) {
  const isBs = type === 'bs';
  if (rechargeTypeBs) rechargeTypeBs.classList.toggle('selected', isBs);
  if (rechargeTypeUsdt) rechargeTypeUsdt.classList.toggle('selected', !isBs);
  if (rechargeBsSection) rechargeBsSection.classList.toggle('hidden', !isBs);
  if (rechargeUsdtSection) rechargeUsdtSection.classList.toggle('hidden', isBs);
}

if (rechargeTypeBs) {
  rechargeTypeBs.addEventListener('click', () => setRechargeType('bs'));
}
if (rechargeTypeUsdt) {
  rechargeTypeUsdt.addEventListener('click', () => setRechargeType('usdt'));
}

// Cerrar el modal de configuración
const settingsClose = document.getElementById('settings-close');
if (settingsClose) {
  settingsClose.addEventListener('click', () => {
    settingsModal.classList.add('hidden');
  });
}

// Navegación por subcategorías de configuración
function setupSettingsSubcats() {
  const subcatBtns = document.querySelectorAll('.subcat-btn');
  const panels = document.querySelectorAll('.subcat-panel');
  subcatBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const subcat = btn.dataset.subcat;
      // Activar el botón
      subcatBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      // Mostrar el panel correspondiente
      panels.forEach((p) => {
        p.classList.toggle('hidden', p.dataset.panel !== subcat);
      });
    });
  });
}
setupSettingsSubcats();

// ---------- Editor de HUD (mover y redimensionar botones) ----------
// Los elementos del HUD se pueden arrastrar y redimensionar. La configuración
// se guarda en localStorage y se aplica al entrar al juego.
const HUD_EDITABLE = [
  'score-wrap', 'leaderboard', 'minimap-wrap', 'zone-hud', 'menu-btn',
  'fullscreen-btn', 'zoom-btns', 'split-btn', 'turbo-btn', 'splitter-btn',
  'web-btn', 'sentinel-btn', 'merge-cooldown', 'top-left'
];
const HUD_STORAGE_KEY = 'agario_hud_layout';

// Cargar la configuración guardada del HUD
function loadHudLayout() {
  try {
    const raw = localStorage.getItem(HUD_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

// Guardar la configuración del HUD
function saveHudLayout(layout) {
  try {
    localStorage.setItem(HUD_STORAGE_KEY, JSON.stringify(layout));
  } catch (e) { /* noop */ }
}

// Aplicar la configuración guardada a los elementos del HUD
function applyHudLayout() {
  const layout = loadHudLayout();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  for (const id of HUD_EDITABLE) {
    const el = document.getElementById(id);
    if (!el || !layout[id]) continue;
    const cfg = layout[id];
    // Formato nuevo: % del viewport (coincide entre orientaciones)
    // Formato viejo: píxeles absolutos (compatibilidad)
    // IMPORTANTE: nunca aplicar top+bottom ni left+right juntos (estira el elemento).
    // Siempre usar top/left + width/height.
    if (cfg.leftPct !== undefined) el.style.left = (cfg.leftPct / 100 * vw) + 'px';
    else if (cfg.left !== undefined) el.style.left = cfg.left + 'px';
    else el.style.left = '';

    if (cfg.topPct !== undefined) el.style.top = (cfg.topPct / 100 * vh) + 'px';
    else if (cfg.top !== undefined) el.style.top = cfg.top + 'px';
    else el.style.top = '';

    // Limpiar right/bottom para evitar estiramiento
    el.style.right = '';
    el.style.bottom = '';

    if (cfg.widthPct !== undefined) el.style.width = (cfg.widthPct / 100 * vw) + 'px';
    else if (cfg.width !== undefined) el.style.width = cfg.width + 'px';
    else el.style.width = '';

    if (cfg.heightPct !== undefined) el.style.height = (cfg.heightPct / 100 * vh) + 'px';
    else if (cfg.height !== undefined) el.style.height = cfg.height + 'px';
    else el.style.height = '';

    el.style.fontSize = cfg.fontSize !== undefined ? cfg.fontSize + 'px' : '';
    el.style.transform = cfg.transform !== undefined ? cfg.transform : '';
  }
}

// Restablecer el HUD a la configuración por defecto
function resetHudLayout() {
  localStorage.removeItem(HUD_STORAGE_KEY);
  for (const id of HUD_EDITABLE) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.style.left = '';
    el.style.top = '';
    el.style.right = '';
    el.style.bottom = '';
    el.style.width = '';
    el.style.height = '';
    el.style.fontSize = '';
    el.style.transform = '';
  }
  showToast('↺ HUD restablecido', 2000);
}

// Activar el modo edición del HUD: los elementos se vuelven arrastrables
let hudEditActive = false;
let hudDragEl = null;
let hudDragOffsetX = 0;
let hudDragOffsetY = 0;
let hudResizeDir = null;

function startHudEdit() {
  hudEditActive = true;
  document.body.classList.add('hud-editing');
  // Mostrar el HUD y el botón de guardar
  document.getElementById('hud').classList.remove('hidden');
  const saveBtn = document.getElementById('hud-save-btn');
  if (saveBtn) saveBtn.classList.remove('hidden');
  // Ocultar el menú
  document.getElementById('menu').classList.add('hidden');
  // Entrar en pantalla completa para editar (el clic en "Editar HUD" es el gesto)
  enterFullscreen();
  lockLandscape();
  // Hacer que los elementos del HUD sean arrastrables
  for (const id of HUD_EDITABLE) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.classList.add('hud-editable');
    el.setAttribute('data-hud-id', id);
  }
  showToast('🎨 Entrando a modo configuración. Arrastra los elementos para moverlos, usa las esquinas para redimensionar. Pulsa 💾 para guardar.', 5000);
}

function stopHudEdit() {
  hudEditActive = false;
  document.body.classList.remove('hud-editing');
  for (const id of HUD_EDITABLE) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.classList.remove('hud-editable');
  }
  // Ocultar el botón de guardar
  const saveBtn = document.getElementById('hud-save-btn');
  if (saveBtn) saveBtn.classList.add('hidden');
  // Si el juego no está activo, volver al menú y salir de pantalla completa
  if (!game.alive) {
    document.getElementById('hud').classList.add('hidden');
    document.getElementById('menu').classList.remove('hidden');
    exitFullscreen();
  }
}

// Recopilar la configuración actual del HUD (guardada como % del viewport)
function collectHudLayout() {
  const layout = {};
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  for (const id of HUD_EDITABLE) {
    const el = document.getElementById(id);
    if (!el) continue;
    const cfg = {};
    // Guardar como % del viewport para que coincida entre orientaciones.
    // Solo left/top + width/height (nunca right/bottom, para no estirar).
    if (el.style.left) cfg.leftPct = parseFloat(el.style.left) / vw * 100;
    if (el.style.top) cfg.topPct = parseFloat(el.style.top) / vh * 100;
    if (el.style.width) cfg.widthPct = parseFloat(el.style.width) / vw * 100;
    if (el.style.height) cfg.heightPct = parseFloat(el.style.height) / vh * 100;
    if (el.style.fontSize) cfg.fontSize = parseFloat(el.style.fontSize);
    if (el.style.transform && el.style.transform !== 'none') cfg.transform = el.style.transform;
    if (Object.keys(cfg).length > 0) layout[id] = cfg;
  }
  return layout;
}

// Guardar la configuración del HUD (local + cuenta)
function saveHudLayoutToAccount() {
  const layout = collectHudLayout();
  // Guardar localmente (funciona sin sesión)
  saveHudLayout(layout);
  // Guardar en la cuenta si está logueado
  if (currentUser) {
    socket.emit('saveHudLayout', { layout });
    showToast('💾 Guardando configuración en tu cuenta...', 2000);
  } else {
    showToast('💾 Configuración guardada localmente', 2000);
  }
  stopHudEdit();
}

// Respuesta del servidor al guardar
socket.on('hudLayoutSaved', (res) => {
  if (res && res.ok) {
    showToast('✅ Configuración del HUD guardada en tu cuenta', 2500);
  } else {
    showToast('⚠️ ' + ((res && res.error) || 'Error al guardar'), 2500, 'warn');
  }
});

// Cargar la configuración del HUD desde la cuenta al iniciar sesión
socket.on('hudLayout', (layout) => {
  if (layout && typeof layout === 'object') {
    saveHudLayout(layout); // guardar en localStorage
    applyHudLayout();      // aplicar
  }
});

// Manejar el inicio del arrastre (mouse y touch)
function hudDragStart(clientX, clientY) {
  if (!hudEditActive) return;
  const target = document.elementFromPoint(clientX, clientY);
  const editable = target ? target.closest('.hud-editable') : null;
  if (!editable) return;
  hudDragEl = editable;
  const rect = editable.getBoundingClientRect();
  hudDragOffsetX = clientX - rect.left;
  hudDragOffsetY = clientY - rect.top;
  // Detectar si el toque fue en una esquina (redimensionar)
  const cornerSize = 20;
  const nearLeft = clientX - rect.left < cornerSize;
  const nearRight = rect.right - clientX < cornerSize;
  const nearTop = clientY - rect.top < cornerSize;
  const nearBottom = rect.bottom - clientY < cornerSize;
  if (nearRight && nearBottom) hudResizeDir = 'se';
  else if (nearLeft && nearBottom) hudResizeDir = 'sw';
  else if (nearRight && nearTop) hudResizeDir = 'ne';
  else if (nearLeft && nearTop) hudResizeDir = 'nw';
  else hudResizeDir = null;
}

function hudDragMove(clientX, clientY) {
  if (!hudEditActive || !hudDragEl) return;
  const el = hudDragEl;
  if (hudResizeDir) {
    // Redimensionar
    const rect = el.getBoundingClientRect();
    let w = rect.width;
    let h = rect.height;
    if (hudResizeDir.includes('e')) w = clientX - rect.left;
    if (hudResizeDir.includes('s')) h = clientY - rect.top;
    if (hudResizeDir.includes('w')) {
      w = rect.right - clientX;
      el.style.left = clientX + 'px';
    }
    if (hudResizeDir.includes('n')) {
      h = rect.bottom - clientY;
      el.style.top = clientY + 'px';
    }
    el.style.width = Math.max(30, w) + 'px';
    el.style.height = Math.max(30, h) + 'px';
  } else {
    // Mover: usar left/top (posición absoluta)
    const parentRect = el.parentElement.getBoundingClientRect();
    const x = clientX - parentRect.left - hudDragOffsetX;
    const y = clientY - parentRect.top - hudDragOffsetY;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.style.transform = 'none'; // quitar translateX(-50%) al arrastrar
  }
}

function hudDragEnd() {
  hudDragEl = null;
  hudResizeDir = null;
}

// Mouse
document.addEventListener('mousedown', (e) => {
  if (!hudEditActive) return;
  e.preventDefault();
  hudDragStart(e.clientX, e.clientY);
});
document.addEventListener('mousemove', (e) => {
  if (!hudEditActive || !hudDragEl) return;
  e.preventDefault();
  hudDragMove(e.clientX, e.clientY);
});
document.addEventListener('mouseup', () => {
  hudDragEnd();
});

// Touch (móvil)
document.addEventListener('touchstart', (e) => {
  if (!hudEditActive) return;
  const touch = e.touches[0];
  if (!touch) return;
  e.preventDefault();
  // Usar el target del evento directamente (más fiable que elementFromPoint)
  const editable = e.target.closest('.hud-editable');
  if (!editable) return;
  hudDragEl = editable;
  const rect = editable.getBoundingClientRect();
  hudDragOffsetX = touch.clientX - rect.left;
  hudDragOffsetY = touch.clientY - rect.top;
  // Detectar esquina (redimensionar)
  const cornerSize = 20;
  const nearLeft = touch.clientX - rect.left < cornerSize;
  const nearRight = rect.right - touch.clientX < cornerSize;
  const nearTop = touch.clientY - rect.top < cornerSize;
  const nearBottom = rect.bottom - touch.clientY < cornerSize;
  if (nearRight && nearBottom) hudResizeDir = 'se';
  else if (nearLeft && nearBottom) hudResizeDir = 'sw';
  else if (nearRight && nearTop) hudResizeDir = 'ne';
  else if (nearLeft && nearTop) hudResizeDir = 'nw';
  else hudResizeDir = null;
}, { passive: false });
document.addEventListener('touchmove', (e) => {
  if (!hudEditActive || !hudDragEl) return;
  const touch = e.touches[0];
  if (!touch) return;
  e.preventDefault();
  hudDragMove(touch.clientX, touch.clientY);
}, { passive: false });
document.addEventListener('touchend', () => {
  hudDragEnd();
});

// ESC para terminar el modo edición (sin guardar)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && hudEditActive) {
    stopHudEdit();
    showToast('Modo configuración cancelado', 2000);
  }
});

// Botón "Editar HUD" en configuración
const hudEditBtn = document.getElementById('hud-edit-btn');
if (hudEditBtn) {
  hudEditBtn.addEventListener('click', () => {
    settingsModal.classList.add('hidden');
    startHudEdit();
  });
}

// Botón "Guardar configuración del HUD" (💾)
const hudSaveBtn = document.getElementById('hud-save-btn');
if (hudSaveBtn) {
  hudSaveBtn.addEventListener('click', () => {
    saveHudLayoutToAccount();
  });
  hudSaveBtn.addEventListener('touchstart', (e) => {
    e.preventDefault();
    saveHudLayoutToAccount();
  }, { passive: false });
}

// Botón "Restablecer HUD"
const hudResetBtn = document.getElementById('hud-reset-btn');
if (hudResetBtn) {
  hudResetBtn.addEventListener('click', () => {
    resetHudLayout();
  });
}

// Aplicar el layout guardado al cargar
applyHudLayout();

// Cerrar el modal de recarga
const rechargeClose = document.getElementById('recharge-close');
if (rechargeClose) {
  rechargeClose.addEventListener('click', () => {
    rechargeModal.classList.add('hidden');
  });
}

// Cerrar los modales al hacer clic fuera de la caja
if (settingsModal) {
  settingsModal.addEventListener('click', (e) => {
    if (e.target === settingsModal) settingsModal.classList.add('hidden');
  });
}
if (rechargeModal) {
  rechargeModal.addEventListener('click', (e) => {
    if (e.target === rechargeModal) rechargeModal.classList.add('hidden');
  });
}

// Botones de monto rápido
document.querySelectorAll('.recharge-amount').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.recharge-amount').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
    rechargeAmountInput.value = btn.dataset.amount;
  });
});

// Enviar solicitud de recarga
const rechargeSubmit = document.getElementById('recharge-submit');
if (rechargeSubmit) {
  rechargeSubmit.addEventListener('click', () => {
    const amount = parseFloat(rechargeAmountInput.value);
    const ref = rechargeRefInput.value.trim();
    if (!amount || amount < 1) { setRechargeMsg('Ingresa un monto válido (mínimo 1 Bs.)', true); return; }
    if (!ref) { setRechargeMsg('Ingresa el número de referencia / comprobante', true); return; }
    socket.emit('requestRecharge', { username: currentUser, amount: Math.round(amount * 100) / 100, ref });
  });
}

// Resultado de la solicitud de recarga
socket.on('recharge_result', (res) => {
  if (res && res.ok) {
    setRechargeMsg('✅ Solicitud enviada. Espera la confirmación del administrador.', false);
    rechargeAmountInput.value = '';
    rechargeRefInput.value = '';
    document.querySelectorAll('.recharge-amount').forEach((b) => b.classList.remove('selected'));
    socket.emit('getRecharges', { username: currentUser });
  } else {
    setRechargeMsg((res && res.error) || 'Error al enviar la solicitud', true);
  }
});

// Historial de recargas
socket.on('recharges', (data) => {
  if (!rechargeHistory) return;
  const list = (data && data.list) || [];
  if (!list.length) {
    rechargeHistory.innerHTML = '<div class="recharge-item" style="justify-content:center;color:rgba(255,255,255,0.5)">Sin recargas aún</div>';
    return;
  }
  rechargeHistory.innerHTML = list.map((r) => {
    const st = r.status === 'approved' ? 'approved' : (r.status === 'rejected' ? 'rejected' : 'pending');
    const stText = r.status === 'approved' ? '✅ Aprobada' : (r.status === 'rejected' ? '❌ Rechazada' : '⏳ Pendiente');
    return '<div class="recharge-item"><span class="amt">' + formatMoney(r.amount) + ' Bs</span><span class="st ' + st + '">' + stText + '</span></div>';
  }).join('');
});

  // ---------- Métodos de pago (mostrar al usuario en el modal de recarga) ----------
  const paymentMethodsBox = document.getElementById('payment-methods-box');
  function renderPaymentMethods(data) {
    if (!paymentMethodsBox) return;
    const list = (data && data.list) || [];
    if (!list.length) {
      paymentMethodsBox.innerHTML = '<p style="color:rgba(255,255,255,0.5);font-size:12px">Sin métodos de pago configurados.</p>';
      return;
    }
    paymentMethodsBox.innerHTML = list.map((m) => {
      const d = m.details || {};
      let html = '<div class="payment-method">';
      html += '<div class="payment-method-name">' + (m.name || 'Método de pago') + '</div>';
      for (const key of Object.keys(d)) {
        const label = key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' ');
        html += '<p>' + label + ': <b>' + d[key] + '</b></p>';
      }
      html += '</div>';
      return html;
    }).join('');
  }

  // Recibir métodos de pago
  socket.on('paymentMethods', (data) => {
    renderPaymentMethods(data);
    renderAdminPaymentMethods(data);
  });

  // Pedir métodos de pago al abrir el modal de recarga y tras login
  function requestPaymentMethods() {
    if (window.socket && window.socket.connected) {
      window.socket.emit('getPaymentMethods');
    }
  }

// ---------- Recarga cripto (Paykassa) ----------
const cryptoAmountInput = document.getElementById('crypto-amount');
const cryptoRechargeMsg = document.getElementById('crypto-recharge-msg');
const cryptoPayment = document.getElementById('crypto-payment');
const cryptoPaymentInfo = document.getElementById('crypto-payment-info');
const cryptoPaymentLink = document.getElementById('crypto-payment-link');
const cryptoRechargeHistory = document.getElementById('crypto-recharge-history');
let selectedCryptoMethod = 'usdt-trc20';

function setCryptoMsg(text, isError) {
  if (!cryptoRechargeMsg) return;
  cryptoRechargeMsg.textContent = text || '';
  cryptoRechargeMsg.style.color = isError ? '#ff6b6b' : '#51cf66';
}

// Toast flotante de aviso
let toastTimer = null;
function showToast(text, duration, variant) {
  const toast = document.getElementById('toast');
  const toastText = document.getElementById('toast-text');
  if (!toast || !toastText) return;
  toastText.textContent = text || '';
  toast.classList.remove('hidden');
  toast.classList.remove('toast-warn', 'toast-bad');
  if (variant === 'bad') toast.classList.add('toast-bad');
  else if (variant === 'warn') toast.classList.add('toast-warn');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), duration || 3000);
}

// Inicializar el monitor cuando el socket esté listo
function initPerfMonitor() {
  if (perfMonitor.enabled) return;
  perfMonitor.enabled = true;
  perfMonitor.adaptiveDpr = window.devicePixelRatio || 1;
  const socket = window.socket;
  if (socket) {
    socket.on('pong', (t) => {
      const now = performance.now();
      const ms = Math.round(now - t);
      perfMonitor.lastLatency = ms;
      perfMonitor.pendingPong = false;
      perfMonitor.latencyHistory.push(ms);
      if (perfMonitor.latencyHistory.length > 30) perfMonitor.latencyHistory.shift();
    });
  }
}

// Llamado desde el loop de render (una vez por frame)
function perfMonitorFrame() {
  if (!perfMonitor.enabled) return;
  const now = performance.now();

  // Contador de frames propio (independiente del HUD)
  if (perfMonitor.lastFrameTime) {
    perfMonitor.frameAccum += now - perfMonitor.lastFrameTime;
    perfMonitor.frameCount++;
  }
  perfMonitor.lastFrameTime = now;

  // Muestrear FPS cada 500ms
  if (now - perfMonitor.lastFpsSample >= 500) {
    const fps = perfMonitor.frameAccum > 0 ? Math.round(perfMonitor.frameCount * 1000 / perfMonitor.frameAccum) : 0;
    perfMonitor.fps = fps;
    perfMonitor.fpsHistory.push(fps);
    if (perfMonitor.fpsHistory.length > 30) perfMonitor.fpsHistory.shift();
    perfMonitor.frameAccum = 0;
    perfMonitor.frameCount = 0;
    perfMonitor.lastFpsSample = now;

    // --- Bajón de FPS: caída > 40% respecto al promedio reciente ---
    const recent = perfMonitor.fpsHistory.slice(-10);
    if (recent.length >= 5) {
      const avg = recent.slice(0, -1).reduce((s, x) => s + x, 0) / (recent.length - 1);
      if (avg > 30 && fps < avg * 0.6) {
        // Toast con anti-spam: máximo 1 cada 10s
        if (now - perfMonitor.lastFpsToast > 10000) {
          perfMonitor.lastFpsToast = now;
          showToast('⚠️ Bajón de FPS: ' + fps + ' FPS (antes ~' + Math.round(avg) + '). Reduce la carga del dispositivo.', 3500, 'warn');
        }
      }
    }

    // --- Resolución adaptativa: si el FPS se mantiene bajo, baja el DPR ---
    if (isLowPerf && perfMonitor.adaptiveDpr > 1) {
      if (fps < 30) {
        perfMonitor.lowPerfStreak++;
        perfMonitor.highPerfStreak = 0;
        if (perfMonitor.lowPerfStreak >= 4) {
          // Bajar DPR un nivel. En Safari solo enteros (1.5 causa artefactos)
          const levels = isSafari ? [2, 1] : [2, 1.5, 1];
          const cur = perfMonitor.adaptiveDpr;
          const next = levels.find((l) => l < cur) || 1;
          if (next < cur) {
            perfMonitor.adaptiveDpr = next;
            perfMonitor.lowPerfStreak = 0;
            resize();
          }
        }
      } else if (fps >= 50) {
        perfMonitor.highPerfStreak++;
        perfMonitor.lowPerfStreak = 0;
        if (perfMonitor.highPerfStreak >= 20) {
          // Subir DPR un nivel
          const levels = isSafari ? [1, 2] : [1, 1.5, 2];
          const cur = perfMonitor.adaptiveDpr;
          const next = levels.find((l) => l > cur) || 2;
          if (next > cur) {
            perfMonitor.adaptiveDpr = next;
            perfMonitor.highPerfStreak = 0;
            resize();
          }
        }
      } else {
        perfMonitor.lowPerfStreak = 0;
        perfMonitor.highPerfStreak = 0;
      }
    }
  }

  // --- Latencia del servidor: ping cada 2s ---
  const socket = window.socket;
  if (now - perfMonitor.lastPingSent >= 2000 && socket && socket.connected) {
    perfMonitor.lastPingSent = now;
    perfMonitor.pendingPong = true;
    socket.emit('ping', now);
    if (perfMonitor.pingTimeout) clearTimeout(perfMonitor.pingTimeout);
    perfMonitor.pingTimeout = setTimeout(() => {
      // No llegó el pong: latencia muy alta o servidor colgado
      perfMonitor.pendingPong = false;
      perfMonitor.lastLatency = 3000;
      perfMonitor.latencyHistory.push(3000);
      if (perfMonitor.latencyHistory.length > 30) perfMonitor.latencyHistory.shift();
    }, 3000);
  }

  // Toast de latencia alta (anti-spam: máximo 1 cada 15s)
  if (perfMonitor.lastLatency > 400 && now - perfMonitor.lastLatencyToast > 15000) {
    perfMonitor.lastLatencyToast = now;
    const ms = perfMonitor.lastLatency >= 3000 ? 'sin respuesta' : perfMonitor.lastLatency + ' ms';
    showToast('⚠️ Respuesta del servidor deficiente (' + ms + '). Revisa tu conexión.', 3500, 'bad');
  }
}

// Selección de método cripto
document.querySelectorAll('.crypto-method').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.crypto-method').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
    selectedCryptoMethod = btn.dataset.method;
    if (cryptoPayment) cryptoPayment.classList.add('hidden');
    setCryptoMsg('');
  });
});

// Generar pago cripto
const cryptoRechargeSubmit = document.getElementById('crypto-recharge-submit');
if (cryptoRechargeSubmit) {
  cryptoRechargeSubmit.addEventListener('click', async () => {
    const amount = parseFloat(cryptoAmountInput.value);
    if (!amount || amount < 1) { setCryptoMsg('Ingresa un monto válido (mínimo 1)', true); return; }
    // Mostrar aviso flotante antes de generar el pago
    showToast('⚠️ Recuerda seleccionar la red correctamente, de lo contrario el pago podría no ser realizado correctamente.');
    await new Promise((r) => setTimeout(r, 2500));
    setCryptoMsg('Generando pago...', false);
    try {
      const res = await fetch((window.SERVER_URL || '') + '/api/crypto-recharge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: currentUser, amount: Math.round(amount * 100) / 100, method: selectedCryptoMethod })
      });
      const data = await res.json();
      if (data.ok) {
        setCryptoMsg('✅ Pago generado. Escanea el QR o copia la dirección para pagar.', false);
        if (cryptoPayment) cryptoPayment.classList.remove('hidden');
        if (cryptoPaymentInfo) cryptoPaymentInfo.textContent = 'Orden: ' + data.orderId + ' · Monto: ' + formatMoney(data.amount || amount) + ' ' + (selectedCryptoMethod === 'btc' ? 'BTC' : 'USDT');
        // Cargar el QR con la dirección de pago
        const qrWrap = document.getElementById('crypto-qr-wrap');
        const qrImg = document.getElementById('crypto-qr');
        const walletEl = document.getElementById('crypto-wallet');
        if (qrWrap && qrImg && walletEl) {
          try {
            const qrRes = await fetch((window.SERVER_URL || '') + '/api/crypto-recharge/qr?orderId=' + encodeURIComponent(data.orderId));
            const qrData = await qrRes.json();
            if (qrData.ok && qrData.qr) {
              qrImg.src = qrData.qr;
              walletEl.textContent = qrData.wallet;
              qrWrap.classList.remove('hidden');
            } else {
              qrWrap.classList.add('hidden');
            }
          } catch (e) {
            qrWrap.classList.add('hidden');
          }
        }
        if (cryptoPaymentLink) {
          if (data.url) {
            cryptoPaymentLink.href = data.url;
            cryptoPaymentLink.classList.remove('hidden');
            cryptoPaymentLink.textContent = '🔗 Ir a pagar';
          } else {
            cryptoPaymentLink.classList.add('hidden');
          }
        }
        loadCryptoRecharges();
      } else {
        setCryptoMsg(data.error || 'Error al generar el pago', true);
      }
    } catch (e) {
      setCryptoMsg('Error de conexión', true);
    }
  });
}

// Cargar historial de recargas cripto
function loadCryptoRecharges() {
  if (!currentUser) return;
  fetch((window.SERVER_URL || '') + '/api/crypto-recharges?username=' + encodeURIComponent(currentUser))
    .then((r) => r.json())
    .then((data) => {
      if (!cryptoRechargeHistory) return;
      const list = (data && data.list) || [];
      if (!list.length) {
        cryptoRechargeHistory.innerHTML = '<div class="recharge-item" style="justify-content:center;color:rgba(255,255,255,0.5)">Sin recargas cripto aún</div>';
        return;
      }
      const methodLabels = { 'usdt-trc20': 'USDT TRC20', 'usdt-bep20': 'USDT BEP20', 'btc': 'BTC' };
      cryptoRechargeHistory.innerHTML = list.map((r) => {
        const st = r.status === 'confirmed' ? 'approved' : 'pending';
        const stText = r.status === 'confirmed' ? '✅ Confirmada' : '⏳ Pendiente';
        return '<div class="recharge-item"><span class="amt">' + formatMoney(r.amount) + ' ' + (methodLabels[r.method] || r.method) + '</span><span class="st ' + st + '">' + stText + '</span></div>';
      }).join('');
    })
    .catch(() => {});
}

// Cargar recargas cripto al abrir el modal
if (rechargeTopBtn) {
  rechargeTopBtn.addEventListener('click', () => {
    loadCryptoRecharges();
  });
}

// ---------- Panel de administrador (aprobar recargas) ----------
let isAdmin = false;
const adminPanel = document.getElementById('admin-panel');
const adminRecharges = document.getElementById('admin-recharges');

function renderAdminRecharges(data) {
  if (!adminRecharges) return;
  const list = (data && data.list) || [];
  if (!list.length) {
    adminRecharges.innerHTML = '<div class="recharge-item" style="justify-content:center;color:rgba(255,255,255,0.5)">Sin recargas pendientes</div>';
    return;
  }
  adminRecharges.innerHTML = list.map((r) => {
    const date = new Date(r.createdAt).toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    return '<div class="recharge-item" style="flex-direction:column;align-items:stretch;gap:6px">' +
      '<div style="display:flex;justify-content:space-between;gap:8px">' +
        '<span style="font-weight:800;color:#fff">' + r.username + '</span>' +
        '<span class="amt">' + formatMoney(r.amount) + ' Bs</span>' +
      '</div>' +
      '<div style="font-size:11px;color:rgba(255,255,255,0.6)">Ref: ' + r.ref + ' · ' + date + '</div>' +
      '<div style="display:flex;gap:8px">' +
        '<button class="room-btn admin-approve" data-id="' + r.id + '" style="padding:6px 10px;font-size:12px;border-color:rgba(81,207,102,0.5);background:rgba(81,207,102,0.15)">✅ Aprobar</button>' +
        '<button class="room-btn admin-reject" data-id="' + r.id + '" style="padding:6px 10px;font-size:12px;border-color:rgba(255,107,107,0.5);background:rgba(255,107,107,0.15)">❌ Rechazar</button>' +
      '</div>' +
    '</div>';
  }).join('');
  // Aprobar
  adminRecharges.querySelectorAll('.admin-approve').forEach((btn) => {
    btn.addEventListener('click', () => socket.emit('adminApproveRecharge', { id: btn.dataset.id }));
  });
  // Rechazar
  adminRecharges.querySelectorAll('.admin-reject').forEach((btn) => {
    btn.addEventListener('click', () => socket.emit('adminRejectRecharge', { id: btn.dataset.id }));
  });
}

// Recibir recargas pendientes (admin)
socket.on('adminPendingRecharges', (data) => renderAdminRecharges(data));

// Resultado de aprobar/rechazar (admin)
socket.on('adminRechargeResult', (res) => {
  if (res && res.ok) {
    socket.emit('adminGetPendingRecharges');
  }
});

// Botón actualizar del panel admin
const adminRefresh = document.getElementById('admin-refresh');
if (adminRefresh) {
  adminRefresh.addEventListener('click', () => socket.emit('adminGetPendingRecharges'));
}

// ---------- Gestión de métodos de pago (admin) ----------
let pmState = { list: [] };
const paymentMethodsAdmin = document.getElementById('payment-methods-admin');
const paymentMethodsList = document.getElementById('payment-methods-list');
const paymentMethodsMsg = document.getElementById('payment-methods-msg');
const paymentMethodsBtn = document.getElementById('admin-payment-methods-btn');

function setPaymentMethodsMsg(text, isError) {
  if (!paymentMethodsMsg) return;
  paymentMethodsMsg.textContent = text || '';
  paymentMethodsMsg.style.color = isError ? '#ff6b6b' : '#51cf66';
}

function renderAdminPaymentMethods(data) {
  if (!paymentMethodsList) return;
  const list = (data && data.list) || [];
  pmState.list = list.map((m) => JSON.parse(JSON.stringify(m)));
  const box = paymentMethodsList;
  if (!list.length) {
    box.innerHTML = '<div style="color:rgba(255,255,255,0.5);font-size:12px;text-align:center">Sin métodos de pago. Agrega uno.</div>';
    return;
  }
  box.innerHTML = list.map((m, i) => {
    const d = m.details || {};
    return '<div class="payment-method-edit" data-idx="' + i + '">' +
      '<input class="pm-name" value="' + escAttr(m.name || '') + '" placeholder="Nombre (ej: Pago móvil Banesco)" />' +
      '<div class="pm-fields"></div>' +
      '<div class="pm-actions">' +
        '<label class="pm-active"><input type="checkbox" class="pm-active-cb" ' + (m.active !== false ? 'checked' : '') + ' /> Activo</label>' +
        '<button class="room-btn pm-add-field" style="padding:6px 10px;font-size:12px">➕ Campo</button>' +
        '<button class="room-btn pm-del" style="padding:6px 10px;font-size:12px;border-color:rgba(255,107,107,0.5);background:rgba(255,107,107,0.15)">🗑 Eliminar</button>' +
      '</div>' +
    '</div>';
  }).join('');

  // Llenar los campos de cada método
  box.querySelectorAll('.payment-method-edit').forEach((el) => {
    const idx = parseInt(el.dataset.idx, 10);
    const m = pmState.list[idx];
    const d = m.details || {};
    m.details = d;
    const fieldsEl = el.querySelector('.pm-fields');
    fieldsEl.innerHTML = Object.keys(d).map((key) =>
      '<div class="pm-field-row"><input class="pm-key" value="' + escAttr(key) + '" placeholder="Campo (ej: banco)" /><input class="pm-val" value="' + escAttr(d[key]) + '" placeholder="Valor" /><button class="pm-remove-field">✕</button></div>'
    ).join('');

    // Nombre
    el.querySelector('.pm-name').addEventListener('input', (e) => { m.name = e.target.value; });
    // Activo
    el.querySelector('.pm-active-cb').addEventListener('change', (e) => { m.active = e.target.checked; });
    // Agregar campo
    el.querySelector('.pm-add-field').addEventListener('click', () => {
      const row = document.createElement('div');
      row.className = 'pm-field-row';
      row.innerHTML = '<input class="pm-key" placeholder="Campo (ej: banco)" /><input class="pm-val" placeholder="Valor" /><button class="pm-remove-field">✕</button>';
      fieldsEl.appendChild(row);
      bindPmRow(row, m);
    });
    // Eliminar método
    el.querySelector('.pm-del').addEventListener('click', () => {
      pmState.list.splice(idx, 1);
      renderAdminPaymentMethods({ list: pmState.list });
    });
    // Bindear campos existentes
    fieldsEl.querySelectorAll('.pm-field-row').forEach((row) => bindPmRow(row, m));
  });
}

function bindPmRow(row, m) {
  const keyInput = row.querySelector('.pm-key');
  const valInput = row.querySelector('.pm-val');
  const upd = () => {
    const key = (keyInput.value || '').trim();
    if (!key) return;
    m.details[key] = valInput.value;
  };
  keyInput.addEventListener('input', () => {
    // Reconstruir objeto para mantener solo las claves actuales
    const next = {};
    Object.keys(m.details).forEach((k) => { if (k !== keyInput.dataset.orig) next[k] = m.details[k]; });
    m.details = next;
    const nk = (keyInput.value || '').trim();
    if (nk) { m.details[nk] = valInput.value; keyInput.dataset.orig = nk; }
  });
  valInput.addEventListener('input', upd);
  keyInput.dataset.orig = keyInput.value;
  row.querySelector('.pm-remove-field').addEventListener('click', () => {
    delete m.details[keyInput.value];
    row.remove();
  });
  upd();
}

function escAttr(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Abrir gestión de métodos de pago (admin)
if (paymentMethodsBtn) {
  paymentMethodsBtn.addEventListener('click', () => {
    if (!isAdmin) return;
    document.getElementById('admin-panel').classList.add('hidden');
    paymentMethodsAdmin.classList.remove('hidden');
    setPaymentMethodsMsg('');
    requestPaymentMethods();
  });
}

// Volver desde la gestión de métodos de pago
const paymentMethodsBack = document.getElementById('payment-methods-back');
if (paymentMethodsBack) {
  paymentMethodsBack.addEventListener('click', () => {
    paymentMethodsAdmin.classList.add('hidden');
    document.getElementById('admin-panel').classList.remove('hidden');
  });
}

// Agregar método de pago
const paymentMethodsAdd = document.getElementById('payment-methods-add');
if (paymentMethodsAdd) {
  paymentMethodsAdd.addEventListener('click', () => {
    pmState.list.push({ id: 'pm_' + Date.now(), name: '', type: 'bs', details: { banco: '', telefono: '', cedula: '', titular: '' }, active: true, createdAt: Date.now() });
    renderAdminPaymentMethods({ list: pmState.list });
  });
}

// Guardar métodos de pago
const paymentMethodsSave = document.getElementById('payment-methods-save');
if (paymentMethodsSave) {
  paymentMethodsSave.addEventListener('click', () => {
    // Limpiar campos vacíos
    const clean = pmState.list.map((m) => {
      const details = {};
      Object.keys(m.details || {}).forEach((k) => {
        const v = String(m.details[k] || '').trim();
        if (k.trim() && v) details[k.trim()] = v;
      });
      return { id: m.id, name: (m.name || '').trim(), type: m.type || 'bs', details, active: m.active !== false, createdAt: m.createdAt || Date.now() };
    }).filter((m) => m.name);
    if (!clean.length) { setPaymentMethodsMsg('Agrega al menos un método con nombre.', true); return; }
    socket.emit('savePaymentMethods', { methods: clean }, (res) => {
      if (res && res.ok) {
        setPaymentMethodsMsg('✅ Métodos de pago guardados.', false);
        requestPaymentMethods();
      } else {
        setPaymentMethodsMsg((res && res.error) || 'Error al guardar', true);
      }
    });
  });
}

// Notificación al usuario cuando su recarga es aprobada
socket.on('recharge_approved', (data) => {
  if (data && data.amount) {
    setRechargeMsg('🎉 ¡Tu recarga de ' + formatMoney(data.amount) + ' Bs fue aprobada!', false);
    socket.emit('getRecharges', { username: currentUser });
  }
});

// ---------- Panel de estadísticas del servidor (admin) ----------
const adminStatsBtn = document.getElementById('admin-stats-btn');
const adminStatsPanel = document.getElementById('admin-stats-panel');
const adminStatsContent = document.getElementById('admin-stats-content');

function renderAdminStats(data) {
  if (!adminStatsContent) return;
  if (!data || !data.ok || !data.stats) {
    adminStatsContent.innerHTML = '<div style="color:#ff6b6b;text-align:center">Error al cargar estadísticas</div>';
    return;
  }
  const s = data.stats;
  const lastDate = s.lastRechargeAt ? new Date(s.lastRechargeAt).toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
  const cards = [
    { icon: '👥', label: 'Usuarios registrados', value: s.users },
    { icon: '💳', label: 'Recargas totales', value: s.recharges },
    { icon: '⏳', label: 'Recargas pendientes', value: s.pendingRecharges },
    { icon: '✅', label: 'Recargas aprobadas', value: s.approvedRecharges },
    { icon: '❌', label: 'Recargas rechazadas', value: s.rejectedRecharges },
    { icon: '🇻🇪', label: 'Bs. acreditados', value: formatMoney(s.totalBsPaid) + ' Bs' },
    { icon: '💵', label: 'USDT acreditados', value: formatMoney(s.totalUsdtPaid) + ' USDT' },
    { icon: '🕐', label: 'Última recarga', value: lastDate }
  ];
  // Estadísticas del servidor en tiempo real
  let serverHtml = '';
  if (s.server) {
    const sv = s.server;
    const roomsHtml = Object.entries(sv.rooms || {}).map(([id, r]) => {
      const status = r.active ? '🟢' : (r.lobbyOpen ? '🟡' : '⚪');
      const timeLeft = r.active ? ' · ' + r.remaining + 's' : (r.lobbyOpen ? ' · lobby' : '');
      return '<div class="stat-room"><span class="stat-room-name">' + status + ' ' + id.toUpperCase() + '</span><span class="stat-room-players">' + r.players + ' 👤' + (r.bots ? ' +' + r.bots + ' 🤖' : '') + timeLeft + '</span></div>';
    }).join('');
    serverHtml = '<div class="stats-server-title">🖥️ Servidor</div>' +
      '<div class="stats-grid">' +
      '<div class="stat-card"><div class="stat-icon">📡</div><div class="stat-value">' + (sv.latencyMs !== undefined ? sv.latencyMs + ' ms' : '—') + '</div><div class="stat-label">Latencia</div></div>' +
      '<div class="stat-card"><div class="stat-icon">🟢</div><div class="stat-value">' + sv.playersOnline + '</div><div class="stat-label">Jugadores en línea</div></div>' +
      '<div class="stat-card"><div class="stat-icon">🤖</div><div class="stat-value">' + sv.botsOnline + '</div><div class="stat-label">Bots activos</div></div>' +
      '<div class="stat-card"><div class="stat-icon">🔌</div><div class="stat-value">' + sv.sockets + '</div><div class="stat-label">Conexiones</div></div>' +
      '<div class="stat-card"><div class="stat-icon">⏱️</div><div class="stat-value">' + sv.uptime + '</div><div class="stat-label">Tiempo activo</div></div>' +
      '<div class="stat-card"><div class="stat-icon">🧠</div><div class="stat-value">' + sv.rssMB + ' MB</div><div class="stat-label">Memoria (RSS)</div></div>' +
      '<div class="stat-card"><div class="stat-icon">💾</div><div class="stat-value">' + sv.heapMB + ' MB</div><div class="stat-label">Heap usado</div></div>' +
      '<div class="stat-card"><div class="stat-icon">🟰</div><div class="stat-value">' + sv.cells + '</div><div class="stat-label">Células totales</div></div>' +
      '</div>' +
      '<div class="stats-server-title">🏟️ Salas</div>' +
      '<div class="stats-rooms">' + roomsHtml + '</div>';
  }
  adminStatsContent.innerHTML = '<div class="stats-grid">' + cards.map((c) =>
    '<div class="stat-card"><div class="stat-icon">' + c.icon + '</div><div class="stat-value">' + c.value + '</div><div class="stat-label">' + c.label + '</div></div>'
  ).join('') + '</div>' + serverHtml;
}

// Abrir panel de estadísticas (solo admin)
if (adminStatsBtn) {
  adminStatsBtn.addEventListener('click', () => {
    if (!isAdmin) return;
    document.getElementById('admin-panel').classList.add('hidden');
    adminStatsPanel.classList.remove('hidden');
    adminStatsContent.innerHTML = '<div style="color:rgba(255,255,255,0.5);text-align:center">Cargando estadísticas...</div>';
    socket.emit('adminGetStats', (res) => renderAdminStats(res));
  });
}

// Volver desde el panel de estadísticas
const adminStatsBack = document.getElementById('admin-stats-back');
if (adminStatsBack) {
  adminStatsBack.addEventListener('click', () => {
    adminStatsPanel.classList.add('hidden');
    document.getElementById('admin-panel').classList.remove('hidden');
  });
}

// ---------- Panel de rendimiento (admin) ----------
// Muestra el dinero que los bots y la zona roja le quitaron a jugadores reales.
const adminPerformanceBtn = document.getElementById('admin-performance-btn');
const adminPerformancePanel = document.getElementById('admin-performance-panel');
const adminPerformanceContent = document.getElementById('admin-performance-content');

function renderAdminPerformance(data) {
  if (!adminPerformanceContent) return;
  if (!data || !data.ok || !data.account) {
    adminPerformanceContent.innerHTML = '<div style="color:#ff6b6b;text-align:center">Error al cargar rendimiento</div>';
    return;
  }
  const a = data.account;
  const lastUpdate = a.updatedAt ? new Date(a.updatedAt).toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
  const cards = [
    { icon: '🇻🇪', label: 'Total Bs. acumulados', value: formatMoney(a.bs) + ' Bs' },
    { icon: '💵', label: 'Total USDT acumulados', value: formatMoney(a.usdt) + ' USDT' },
    { icon: '🤖', label: 'Bots: Bs. ganados', value: formatMoney(a.byBotsBs) + ' Bs' },
    { icon: '🤖', label: 'Bots: USDT ganados', value: formatMoney(a.byBotsUsdt) + ' USDT' },
    { icon: '🔴', label: 'Zona roja: Bs. ganados', value: formatMoney(a.byZoneBs) + ' Bs' },
    { icon: '🔴', label: 'Zona roja: USDT ganados', value: formatMoney(a.byZoneUsdt) + ' USDT' },
    { icon: '🤖', label: 'Jugadores comidos por bots', value: a.botKills },
    { icon: '🔴', label: 'Jugadores muertos por zona', value: a.zoneKills },
    { icon: '🕐', label: 'Última actualización', value: lastUpdate }
  ];
  adminPerformanceContent.innerHTML = '<div class="stats-grid">' + cards.map((c) =>
    '<div class="stat-card"><div class="stat-icon">' + c.icon + '</div><div class="stat-value">' + c.value + '</div><div class="stat-label">' + c.label + '</div></div>'
  ).join('') + '</div>';
}

// Abrir panel de rendimiento (solo admin)
if (adminPerformanceBtn) {
  adminPerformanceBtn.addEventListener('click', () => {
    if (!isAdmin) return;
    document.getElementById('admin-panel').classList.add('hidden');
    adminPerformancePanel.classList.remove('hidden');
    adminPerformanceContent.innerHTML = '<div style="color:rgba(255,255,255,0.5);text-align:center">Cargando rendimiento...</div>';
    socket.emit('adminGetPerformance', (res) => renderAdminPerformance(res));
  });
}

// Volver desde el panel de rendimiento
const adminPerformanceBack = document.getElementById('admin-performance-back');
if (adminPerformanceBack) {
  adminPerformanceBack.addEventListener('click', () => {
    adminPerformancePanel.classList.add('hidden');
    document.getElementById('admin-panel').classList.remove('hidden');
  });
}

// Recibir el saldo de la cuenta (BS y USDT) — se muestra en el modal de recarga y en la barra superior
socket.on('balance', (data) => {
  if (!data) return;
  const bsModal = document.getElementById('balance-bs-modal');
  const usdtModal = document.getElementById('balance-usdt-modal');
  if (bsModal) bsModal.textContent = formatMoney(data.bsBalance || 0);
  if (usdtModal) usdtModal.textContent = formatMoney(data.usdtBalance || 0);
  const bsTop = document.getElementById('top-balance-bs');
  const usdtTop = document.getElementById('top-balance-usdt');
  if (bsTop) bsTop.textContent = formatMoney(data.bsBalance || 0);
  if (usdtTop) usdtTop.textContent = formatMoney(data.usdtBalance || 0);
});

// Formatear un número como dinero (con separador de miles y 2 decimales)
function formatMoney(n) {
  return n.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Selección de sala: BOLÍVARES o USDT, y luego la sub-sala
let selectedRoom = null; // 'bs' | 'usd' | null
let selectedSubroom = null; // 'bs-500' | 'bs-1000' | 'bs-3000' | 'usd-1' | 'usd-5' | null
const roomBsBtn = document.getElementById('room-bs-btn');
const roomUsdBtn = document.getElementById('room-usd-btn');
const subroomBs = document.getElementById('subroom-bs');
const subroomUsd = document.getElementById('subroom-usd');

// Mostrar las sub-salas de BOLÍVARES (500/1000/3000 BS)
if (roomBsBtn) {
  roomBsBtn.addEventListener('click', () => {
    selectedRoom = 'bs';
    selectedSubroom = null;
    roomBsBtn.classList.add('selected');
    roomUsdBtn.classList.remove('selected');
    // Ocultar el selector principal y mostrar las sub-salas
    document.getElementById('room-select').classList.add('hidden');
    subroomBs.classList.remove('hidden');
    subroomUsd.classList.add('hidden');
    document.getElementById('play-btn').classList.add('hidden');
    refreshRoomStates();
  });
}
// Mostrar las sub-salas de USDT (1$/5$)
if (roomUsdBtn) {
  roomUsdBtn.addEventListener('click', () => {
    selectedRoom = 'usd';
    selectedSubroom = null;
    roomUsdBtn.classList.add('selected');
    roomBsBtn.classList.remove('selected');
    document.getElementById('room-select').classList.add('hidden');
    subroomUsd.classList.remove('hidden');
    subroomBs.classList.add('hidden');
    document.getElementById('play-btn').classList.add('hidden');
    refreshRoomStates();
  });
}

// Sub-salas de BOLÍVARES
const subroomBsBtns = {
  'subroom-bs-500': 'bs-500',
  'subroom-bs-1000': 'bs-1000',
  'subroom-bs-3000': 'bs-3000'
};
for (const [id, val] of Object.entries(subroomBsBtns)) {
  const btn = document.getElementById(id);
  if (btn) {
    btn.addEventListener('click', () => {
      // Si está en cooldown de reentrada, no permitir seleccionar
      const rejoin = btn.querySelector('.room-rejoin');
      if (rejoin) {
        setAuthMsg('Debes esperar para volver a entrar a esta sala', true);
        return;
      }
      selectedSubroom = val;
      document.querySelectorAll('#subroom-bs .subroom-btn').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      document.getElementById('play-btn').textContent = '🇻🇪 Entrar a sala ' + val.toUpperCase().replace('-', ' ');
      document.getElementById('play-btn').classList.remove('hidden');
      animateBalanceToRoom(btn, 'bs', val);
    });
  }
}

// Sub-salas de USDT
const subroomUsdBtns = {
  'subroom-usd-1': 'usd-1',
  'subroom-usd-5': 'usd-5'
};
for (const [id, val] of Object.entries(subroomUsdBtns)) {
  const btn = document.getElementById(id);
  if (btn) {
    btn.addEventListener('click', () => {
      // Si está en cooldown de reentrada, no permitir seleccionar
      const rejoin = btn.querySelector('.room-rejoin');
      if (rejoin) {
        setAuthMsg('Debes esperar para volver a entrar a esta sala', true);
        return;
      }
      selectedSubroom = val;
      document.querySelectorAll('#subroom-usd .subroom-btn').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      document.getElementById('play-btn').textContent = '💵 Entrar a sala ' + val.toUpperCase().replace('-', ' ');
      document.getElementById('play-btn').classList.remove('hidden');
      animateBalanceToRoom(btn, 'usd', val);
    });
  }
}

// Animación: el monto de la sala vuela desde la barra superior hasta la sala seleccionada
function animateBalanceToRoom(targetBtn, currency, subroomVal) {
  const topBalance = document.getElementById('top-balance');
  if (!topBalance || !targetBtn) return;
  // El número que vuela es el monto de la sala (ej. bs-500 → 500, usd-5 → 5)
  const amount = String(subroomVal || '').split('-')[1] || '';
  const text = amount ? formatMoney(parseFloat(amount)) : '';
  if (!text) return;
  const from = topBalance.getBoundingClientRect();
  const to = targetBtn.getBoundingClientRect();
  const fly = document.createElement('div');
  fly.className = 'balance-fly';
  fly.textContent = text;
  fly.style.left = (from.left + from.width / 2) + 'px';
  fly.style.top = (from.top + from.height / 2) + 'px';
  document.body.appendChild(fly);
  // Forzar reflow para que la transición se aplique
  requestAnimationFrame(() => {
    fly.style.transform = 'translate(-50%, -50%) translate(' + (to.left + to.width / 2 - (from.left + from.width / 2)) + 'px,' + (to.top + to.height / 2 - (from.top + from.height / 2)) + 'px) scale(0.6)';
    fly.style.opacity = '0.15';
  });
  setTimeout(() => fly.remove(), 900);
}

// Botones "Volver" de las sub-salas
const subroomBsBack = document.getElementById('subroom-bs-back');
if (subroomBsBack) {
  subroomBsBack.addEventListener('click', () => {
    subroomBs.classList.add('hidden');
    document.getElementById('room-select').classList.remove('hidden');
    selectedSubroom = null;
    document.getElementById('play-btn').classList.add('hidden');
  });
}
const subroomUsdBack = document.getElementById('subroom-usd-back');
if (subroomUsdBack) {
  subroomUsdBack.addEventListener('click', () => {
    subroomUsd.classList.add('hidden');
    document.getElementById('room-select').classList.remove('hidden');
    selectedSubroom = null;
    document.getElementById('play-btn').classList.add('hidden');
  });
}

// Botón de retroceder en la selección de sala: oculta la sección PVP
const roomSelectBack = document.getElementById('room-select-back');
if (roomSelectBack) {
  roomSelectBack.addEventListener('click', () => {
    document.getElementById('room-select').classList.add('hidden');
    document.getElementById('pvp-section').classList.add('hidden');
    document.getElementById('pvp-enter-btn').classList.remove('hidden');
    selectedRoom = null;
    selectedSubroom = null;
    document.getElementById('play-btn').classList.add('hidden');
  });
}

// Botón para volver a entrar a la sección PVP
const pvpEnterBtn = document.getElementById('pvp-enter-btn');
if (pvpEnterBtn) {
  pvpEnterBtn.addEventListener('click', () => {
    document.getElementById('pvp-enter-btn').classList.add('hidden');
    document.getElementById('pvp-section').classList.remove('hidden');
    document.getElementById('room-select').classList.remove('hidden');
      // Ocultar el panel de admin y la sección de recargas al volver a PVP
      if (adminPanel) adminPanel.classList.add('hidden');
      const rechargeSection = document.getElementById('recharge-section');
      if (rechargeSection) rechargeSection.classList.add('hidden');
    });
  }

// Alternar entre modo registro y modo inicio de sesión
const authEmail = document.getElementById('auth-email');
const authConfirmPassword = document.getElementById('auth-confirm-password');
let registerMode = false;

function setRegisterMode(active) {
  registerMode = active;
  setAuthLoading(false);
  if (authEmail) authEmail.classList.toggle('hidden', !active);
  if (authConfirmPassword) authConfirmPassword.classList.toggle('hidden', !active);
  const regBtn = document.getElementById('auth-register-btn');
  const loginBtn = document.getElementById('auth-login-btn');
  if (regBtn) regBtn.classList.toggle('active-mode', active);
  if (loginBtn) loginBtn.classList.toggle('active-mode', !active);
}

document.getElementById('auth-register-btn').addEventListener('click', () => {
  if (!registerMode) { setRegisterMode(true); setAuthMsg(''); return; }
  const u = document.getElementById('auth-username').value;
  const e = authEmail ? authEmail.value : '';
  const p = document.getElementById('auth-password').value;
  const cp = authConfirmPassword ? authConfirmPassword.value : '';
  if (!u || !p) { setAuthMsg('Completa usuario y contraseña', true); return; }
  if (!e || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { setAuthMsg('Ingresa un correo válido', true); return; }
  if (p !== cp) { setAuthMsg('Las contraseñas no coinciden', true); return; }
    if (!socket.connected) {
      setAuthMsg('Reconectando al servidor... espera un momento e intenta de nuevo', true);
      setAuthLoading(true);
      socket.once('connect', () => {
        setAuthLoading(false);
        setAuthMsg('');
        socket.emit('register', { username: u, email: e, password: p });
      });
      return;
    }
    setAuthMsg('');
    setAuthLoading(true);
    socket.emit('register', { username: u, email: e, password: p });
  });

document.getElementById('auth-login-btn').addEventListener('click', () => {
  if (registerMode) { setRegisterMode(false); setAuthMsg(''); return; }
  const u = document.getElementById('auth-username').value;
  const p = document.getElementById('auth-password').value;
  if (!u || !p) { setAuthMsg('Completa usuario y contraseña', true); return; }
  if (!socket.connected) {
    setAuthMsg('Reconectando al servidor... espera un momento e intenta de nuevo', true);
    setAuthLoading(true);
    // Intentar reconectar y reintentar el login
    socket.once('connect', () => {
      setAuthLoading(false);
      setAuthMsg('');
      socket.emit('login', { username: u, password: p });
    });
    return;
  }
  setAuthMsg('');
  setAuthLoading(true);
  socket.emit('login', { username: u, password: p });
});

  // ---------- Login con Google ----------
  const googleLoginBtn = document.getElementById('google-login-btn');
  if (googleLoginBtn) {
    googleLoginBtn.addEventListener('click', async () => {
      try {
        // Cargar Firebase Auth dinámicamente
          const { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect } = await import('firebase/auth');
        const auth = getAuth();
        const provider = new GoogleAuthProvider();
        setAuthMsg('Conectando con Google...', false);
        setAuthLoading(true);
          // Intentar con popup; si falla, usar redirect (mejor para móvil)
          let user = null;
          try {
            const result = await signInWithPopup(auth, provider);
            user = result.user;
          } catch (popupErr) {
            if (popupErr.code === 'auth/popup-blocked' || popupErr.code === 'auth/popup-closed-by-user') {
              // En móvil, el popup puede bloquearse: usar redirect
              await signInWithRedirect(auth, provider);
              return; // El redirect recarga la página
            }
            throw popupErr;
          }
          if (!user) throw new Error('No se pudo obtener el usuario de Google');
          // Enviar la información al servidor para login/vinculación
          const email = user.email || '';
          const name = user.displayName || email.split('@')[0] || 'google_user';
          const username = name.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16) || 'google_user';
          socket.emit('googleLogin', {
            email: email.toLowerCase(),
            username: username,
            googleUid: user.uid
          });
        } catch (e) {
          console.error('[GOOGLE] Error:', e);
          setAuthLoading(false);
        if (e.code === 'auth/popup-closed-by-user') {
          setAuthMsg('Inicio de sesión cancelado', true);
        } else if (e.code === 'auth/unauthorized-domain') {
          setAuthMsg('Error: dominio no autorizado. Agrega agariocash.com en Firebase Console > Authentication', true);
        } else {
          setAuthMsg('Error al conectar con Google: ' + (e.message || 'desconocido'), true);
        }
      }
    });
  }

  // Resultado del login con Google
  socket.on('googleLogin_result', (res) => {
    setAuthLoading(false);
    if (res && res.ok) {
      currentUser = res.user.username;
      isAdmin = !!(res.user && res.user.isAdmin);
      window.isAdminUser = isAdmin;
      setAuthMsg('Sesión iniciada con Google: ' + currentUser, false);
      showLoggedIn();
    } else {
      setAuthMsg((res && res.error) || 'Error al iniciar con Google', true);
    }
  });

  function logout() {
  currentUser = null;
  selectedRoom = null;
  selectedSubroom = null;
  setAuthLoading(false);
  document.getElementById('auth-logged-out').classList.remove('hidden');
  document.getElementById('auth-logged-in').classList.add('hidden');
    document.getElementById('room-select').classList.add('hidden');
    subroomBs.classList.add('hidden');
    subroomUsd.classList.add('hidden');
  // Ocultar los modales al cerrar sesión
  if (settingsModal) settingsModal.classList.add('hidden');
  if (rechargeModal) rechargeModal.classList.add('hidden');
  if (gearBtn) gearBtn.classList.add('hidden');
  if (rechargeTopBtn) rechargeTopBtn.classList.add('hidden');
    const topLogoutBtn = document.getElementById('top-logout-btn');
    if (topLogoutBtn) topLogoutBtn.classList.add('hidden');
    const topBalance = document.getElementById('top-balance');
    if (topBalance) topBalance.classList.add('hidden');
    const topUser = document.getElementById('top-user');
    if (topUser) topUser.classList.add('hidden');
    // Ocultar la barra inferior completa al cerrar sesión
    const topbarRight = document.querySelector('.topbar-right');
    if (topbarRight) topbarRight.classList.add('hidden');
    // Ocultar el panel de administrador al cerrar sesión
    if (adminPanel) adminPanel.classList.add('hidden');
    const topRechargeAdminBtn = document.getElementById('top-recharge-admin-btn');
    if (topRechargeAdminBtn) topRechargeAdminBtn.classList.add('hidden');
    const rechargeSection = document.getElementById('recharge-section');
    if (rechargeSection) rechargeSection.classList.add('hidden');
  isAdmin = false;
  window.isAdminUser = false;
  updateInspectorVisibility();
    updateBtnEditorVisibility();
    roomBsBtn.classList.remove('selected');
  roomUsdBtn.classList.remove('selected');
  setAuthMsg('');
  // Al cerrar sesión, el botón vuelve a "Jugar" (oculto hasta elegir sala)
  document.getElementById('play-btn').textContent = '▶ Jugar';
  document.getElementById('play-btn').classList.add('hidden');
}

const topLogoutBtn = document.getElementById('top-logout-btn');
if (topLogoutBtn) topLogoutBtn.addEventListener('click', logout);

// ---------- Herramienta de edición de botones (solo admin) ----------
const BTN_EDITOR_KEY = 'btnEditorConfig';
const BTN_EDITOR_ACTIVE_KEY = 'btnEditorActive';
const BTN_SELECTOR = '#menu .room-btn, #menu .auth-btns button, #menu #play-btn, #menu .back-btn, #menu #pvp-enter-btn';

function getBtnEditorConfig() {
  try {
    return JSON.parse(localStorage.getItem(BTN_EDITOR_KEY)) || {};
  } catch (e) {
    return {};
  }
}

function getBtnEditorActive() {
  return localStorage.getItem(BTN_EDITOR_ACTIVE_KEY) === '1';
}

function applyBtnEditorConfig() {
  const cfg = getBtnEditorConfig();
  const styleEl = document.getElementById('btn-editor-style');
  if (styleEl) styleEl.remove();
  const style = document.createElement('style');
  style.id = 'btn-editor-style';
  let css = '';
  for (const [selector, btnCfg] of Object.entries(cfg)) {
    if (!btnCfg) continue;
    if (btnCfg.width) css += `${selector} { width: ${btnCfg.width}px !important; min-width: ${btnCfg.width}px !important; max-width: 100% !important; flex: none !important; }`;
    if (btnCfg.height) css += `${selector} { height: ${btnCfg.height}px !important; }`;
    if (btnCfg.image) css += `${selector} { background-image: url('${btnCfg.image}') !important; background-size: 100% 100% !important; background-repeat: no-repeat !important; background-position: center !important; }`;
      if (btnCfg.left !== undefined || btnCfg.top !== undefined) {
        css += `${selector} { position: fixed !important; margin: 0 !important; z-index: 50 !important; `;
        if (btnCfg.left !== undefined) css += `left: ${btnCfg.left}px !important; `;
        if (btnCfg.top !== undefined) css += `top: ${btnCfg.top}px !important; `;
        css += `}`;
      }
    }
  style.textContent = css;
    document.head.appendChild(style);
  }

  // Añadir/eliminar iconos de lápiz en los botones
  function updateBtnEditorOverlays() {
  const active = getBtnEditorActive();
  document.querySelectorAll('.btn-edit-overlay').forEach((el) => el.remove());
  document.querySelectorAll('.btn-edit-drag').forEach((el) => el.remove());
  document.getElementById('btn-editor-grid')?.remove();
  if (!active) {
    // Limpiar estilos inline de arrastre de los botones
    document.querySelectorAll(BTN_SELECTOR).forEach((btn) => {
      btn.style.position = '';
      btn.style.left = '';
      btn.style.top = '';
      btn.style.margin = '';
      btn.style.zIndex = '';
    });
    return;
  }
  // Cuadrícula de fondo para arrastrar con precisión
  const grid = document.createElement('div');
  grid.id = 'btn-editor-grid';
  document.body.appendChild(grid);
  document.querySelectorAll(BTN_SELECTOR).forEach((btn) => {
    if (btn.closest('.btn-edit-overlay')) return;
    // Icono de arrastre (mover)
    const drag = document.createElement('div');
    drag.className = 'btn-edit-drag';
    drag.title = 'Arrastrar botón';
    drag.textContent = '✥';
    drag.addEventListener('mousedown', (e) => startBtnDrag(e, btn));
    drag.addEventListener('touchstart', (e) => startBtnDrag(e, btn), { passive: false });
    btn.style.position = 'relative';
    btn.appendChild(drag);
    // Icono de edición (lápiz)
    const overlay = document.createElement('div');
    overlay.className = 'btn-edit-overlay';
    overlay.title = 'Editar botón';
    overlay.textContent = '✏️';
    overlay.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openBtnEditModal(btn);
    });
    btn.appendChild(overlay);
  });
}

// Arrastrar un botón con cuadrícula de precisión
const BTN_GRID_SIZE = 10;
let dragState = null;

    function startBtnDrag(e, btn) {
      e.preventDefault();
      e.stopPropagation();
      const rect = btn.getBoundingClientRect();
      const startX = (e.touches ? e.touches[0].clientX : e.clientX);
      const startY = (e.touches ? e.touches[0].clientY : e.clientY);
      // Crear un "fantasma" que sigue al cursor (el botón real se queda en su lugar)
      const ghost = btn.cloneNode(true);
      ghost.classList.add('btn-drag-ghost');
      ghost.style.position = 'fixed';
      ghost.style.left = rect.left + 'px';
      ghost.style.top = rect.top + 'px';
      ghost.style.width = rect.width + 'px';
      ghost.style.height = rect.height + 'px';
      ghost.style.margin = '0';
      ghost.style.zIndex = '60';
      ghost.style.pointerEvents = 'none';
      ghost.style.opacity = '0.85';
      ghost.querySelectorAll('.btn-edit-drag, .btn-edit-overlay').forEach((el) => el.remove());
      document.body.appendChild(ghost);
      // Ocultar el botón original (mantiene su espacio para evitar saltos)
      btn.style.visibility = 'hidden';
      dragState = {
        btn,
        ghost,
        startX,
        startY,
        origLeft: rect.left,
        origTop: rect.top,
        origWidth: rect.width,
        origHeight: rect.height,
        moved: false,
        placeholder: null
      };
      document.body.classList.add('btn-dragging');
      document.addEventListener('mousemove', onBtnDragMove);
      document.addEventListener('mouseup', onBtnDragEnd);
      document.addEventListener('touchmove', onBtnDragMove, { passive: false });
      document.addEventListener('touchend', onBtnDragEnd);
    }

    function onBtnDragMove(e) {
      if (!dragState) return;
      e.preventDefault();
      const x = (e.touches ? e.touches[0].clientX : e.clientX);
      const y = (e.touches ? e.touches[0].clientY : e.clientY);
      const dx = x - dragState.startX;
      const dy = y - dragState.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragState.moved = true;
      // Mover el fantasma con el cursor
      const newLeft = Math.round((dragState.origLeft + dx) / BTN_GRID_SIZE) * BTN_GRID_SIZE;
      const newTop = Math.round((dragState.origTop + dy) / BTN_GRID_SIZE) * BTN_GRID_SIZE;
      dragState.ghost.style.left = newLeft + 'px';
      dragState.ghost.style.top = newTop + 'px';
      // Detectar sobre qué botón está el fantasma para insertar el placeholder
      updateDropPlaceholder(x, y);
    }

    function updateDropPlaceholder(x, y) {
          // Buscar el botón más cercano bajo el cursor (excluyendo el arrastrado)
          const dragged = dragState.btn;
          let target = null;
          let targetRect = null;
          document.querySelectorAll(BTN_SELECTOR).forEach((btn) => {
            if (btn === dragged) return;
            const r = btn.getBoundingClientRect();
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
              target = btn;
              targetRect = r;
            }
          });
      // Si no hay objetivo, eliminar el placeholder
      if (!target) {
        if (dragState.placeholder) {
          dragState.placeholder.remove();
          dragState.placeholder = null;
        }
        return;
      }
      // Determinar si insertar antes o después según la posición del cursor
      const insertBefore = y < targetRect.top + targetRect.height / 2;
      const refNode = insertBefore ? target : target.nextSibling;
      // Si el placeholder ya existe y está en la posición correcta, no hacer nada
      if (dragState.placeholder) {
        if (dragState.placeholder.nextSibling === refNode || dragState.placeholder.previousSibling === refNode) {
          return;
        }
        dragState.placeholder.remove();
      }
      // Crear placeholder e insertarlo
      const placeholder = document.createElement('div');
      placeholder.className = 'btn-drop-placeholder';
      placeholder.style.height = (dragState.origHeight + 8) + 'px';
      target.parentNode.insertBefore(placeholder, refNode);
      dragState.placeholder = placeholder;
    }

    function onBtnDragEnd() {
      if (!dragState) return;
      document.body.classList.remove('btn-dragging');
      document.removeEventListener('mousemove', onBtnDragMove);
      document.removeEventListener('mouseup', onBtnDragEnd);
      document.removeEventListener('touchmove', onBtnDragMove);
      document.removeEventListener('touchend', onBtnDragEnd);
      // Eliminar el fantasma
      if (dragState.ghost) dragState.ghost.remove();
      // Restaurar la visibilidad del botón original
      dragState.btn.style.visibility = '';
      if (dragState.moved && dragState.placeholder) {
        // Insertar el botón en la posición del placeholder
        const placeholder = dragState.placeholder;
        placeholder.parentNode.insertBefore(dragState.btn, placeholder);
        placeholder.remove();
      } else if (dragState.moved) {
        // Se movió pero no sobre ningún botón: no hacer nada (volver al flujo)
        // El botón ya está en su lugar original
      }
      dragState = null;
    }

    // Modal de edición de un botón individual
    let editingBtn = null;
const btnEditModal = document.getElementById('btn-edit-modal');
const btnEditWidth = document.getElementById('btn-edit-width');
const btnEditHeight = document.getElementById('btn-edit-height');
const btnEditImage = document.getElementById('btn-edit-image');
const btnEditSave = document.getElementById('btn-edit-save');
const btnEditCancel = document.getElementById('btn-edit-cancel');
const btnEditMsg = document.getElementById('btn-edit-msg');

function getBtnSelector(btn) {
  if (btn.id) return `#${btn.id}`;
  return '.' + btn.className.split(' ')[0];
}

function openBtnEditModal(btn) {
  editingBtn = btn;
  const cfg = getBtnEditorConfig();
  const selector = getBtnSelector(btn);
  const btnCfg = cfg[selector] || {};
  if (btnEditWidth) btnEditWidth.value = btnCfg.width || '';
  if (btnEditHeight) btnEditHeight.value = btnCfg.height || '';
  if (btnEditImage) btnEditImage.value = '';
  if (btnEditMsg) btnEditMsg.textContent = '';
  // Mostrar el ancho y alto actual del botón
  const btnEditCurrent = document.getElementById('btn-edit-current');
  if (btnEditCurrent) {
    const rect = btn.getBoundingClientRect();
    const currentWidth = btnCfg.width || Math.round(rect.width);
    const currentHeight = btnCfg.height || Math.round(rect.height);
    btnEditCurrent.textContent = `📏 Actual: ${currentWidth}px de ancho × ${currentHeight}px de alto`;
  }
  if (btnEditModal) btnEditModal.classList.remove('hidden');
}

if (btnEditSave) {
  btnEditSave.addEventListener('click', () => {
    if (!editingBtn) return;
    const cfg = getBtnEditorConfig();
    const selector = getBtnSelector(editingBtn);
    const btnCfg = cfg[selector] || {};
    const width = btnEditWidth ? parseInt(btnEditWidth.value, 10) : NaN;
    const height = btnEditHeight ? parseInt(btnEditHeight.value, 10) : NaN;
    if (!isNaN(width) && width > 0) btnCfg.width = width;
    if (!isNaN(height) && height > 0) btnCfg.height = height;
    const file = btnEditImage && btnEditImage.files && btnEditImage.files[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        btnCfg.image = e.target.result;
        cfg[selector] = btnCfg;
        localStorage.setItem(BTN_EDITOR_KEY, JSON.stringify(cfg));
        applyBtnEditorConfig();
        if (btnEditModal) btnEditModal.classList.add('hidden');
        if (btnEditMsg) btnEditMsg.textContent = '✅ Guardado';
      };
      reader.readAsDataURL(file);
    } else {
      cfg[selector] = btnCfg;
      localStorage.setItem(BTN_EDITOR_KEY, JSON.stringify(cfg));
      applyBtnEditorConfig();
      if (btnEditModal) btnEditModal.classList.add('hidden');
    }
  });
}

if (btnEditCancel) {
  btnEditCancel.addEventListener('click', () => {
    if (btnEditModal) btnEditModal.classList.add('hidden');
    editingBtn = null;
  });
}

// Switch del editor (solo admin)
const btnEditorToggle = document.getElementById('btn-editor-toggle');
const btnEditorSection = document.getElementById('btn-editor-section');

if (btnEditorToggle) {
  btnEditorToggle.checked = getBtnEditorActive();
  btnEditorToggle.addEventListener('change', () => {
    localStorage.setItem(BTN_EDITOR_ACTIVE_KEY, btnEditorToggle.checked ? '1' : '0');
    updateBtnEditorOverlays();
  });
}

// Mostrar la sección del editor solo para admin
function updateBtnEditorVisibility() {
  const subcatEditorBtn = document.getElementById('subcat-editor-btn');
  if (subcatEditorBtn) subcatEditorBtn.classList.toggle('hidden', !isAdmin);
}

// Aplicar configuración guardada al cargar
applyBtnEditorConfig();
updateBtnEditorOverlays();
updateBtnEditorVisibility();

render();