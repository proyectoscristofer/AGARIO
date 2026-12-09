// Inspector en tiempo real: monitorea FPS, errores y problemas de rendimiento.
// Se activa con la tecla "I" o con un botón flotante.
// Detecta: bajones de FPS (cuándo y por qué), errores JS, y el cierre del
// juego cuando el jugador es muy grande.

const Inspector = {
  enabled: false,
  fps: 0,
  fpsHistory: [], // { t, fps }
  fpsDrops: [], // { t, from, to, reason }
  errors: [], // { t, msg, source, line }
  lastFrameTime: 0,
  frameCount: 0,
  fpsAccum: 0,
  fpsAccumTime: 0,
  lastFpsSample: 0,
  maxCells: 0,
  maxParticles: 0,
  maxFood: 0,
  lastScore: 0,
  scoreGrowth: 0,
  lastScoreTime: 0,
  bigPlayerWarning: false,
  latency: 0, // ms de respuesta del servidor (ping/pong)
  latencyHistory: [], // { t, ms }
  latencyPings: 0,
  latencyPongs: 0,
  lastLatencySample: 0,
  // Inspector de procesos: cuándo y por qué se cierra el juego
  processEvents: [], // { t, type, detail }
  disconnectCount: 0,
  lastDisconnect: null, // { t, reason }
  reconnectCount: 0,
  lastReconnect: null,
  socketState: 'desconectado',
  pageHidden: false,
  startTime: performance.now()
};

// Capturar errores JS globales
window.addEventListener('error', (e) => {
  Inspector.errors.push({
    t: performance.now() - Inspector.startTime,
    msg: e.message || String(e),
    source: e.filename || 'unknown',
    line: e.lineno || 0
  });
  if (Inspector.errors.length > 50) Inspector.errors.shift();
});

window.addEventListener('unhandledrejection', (e) => {
  Inspector.errors.push({
    t: performance.now() - Inspector.startTime,
    msg: 'Promise: ' + (e.reason && e.reason.message ? e.reason.message : String(e.reason)),
    source: 'promise',
    line: 0
  });
  if (Inspector.errors.length > 50) Inspector.errors.shift();
});

// Registrar un evento de proceso (cierre, desconexión, etc.)
function inspectorLogProcess(type, detail) {
  Inspector.processEvents.push({
    t: performance.now() - Inspector.startTime,
    type,
    detail
  });
  if (Inspector.processEvents.length > 50) Inspector.processEvents.shift();
}

// Monitorear el ciclo de vida de la página (cierre del juego)
window.addEventListener('beforeunload', () => {
  inspectorLogProcess('beforeunload', 'La página se está cerrando/recargando');
});
window.addEventListener('pagehide', () => {
  inspectorLogProcess('pagehide', 'La página se ocultó (navegación o cierre)');
});
window.addEventListener('visibilitychange', () => {
  const hidden = document.hidden;
  Inspector.pageHidden = hidden;
  inspectorLogProcess(hidden ? 'hidden' : 'visible', hidden ? 'Pestaña oculta' : 'Pestaña visible de nuevo');
});

// Escuchar el pong del servidor para medir la latencia
window.addEventListener('load', () => {
  // El socket se crea en client.js; esperar a que exista (expuesto en window.socket)
  const waitForSocket = setInterval(() => {
    if (window.socket) {
      clearInterval(waitForSocket);
      const socket = window.socket;
      socket.on('pong', (t) => {
        const now = performance.now();
        const ms = Math.round(now - t);
        Inspector.latency = ms;
        Inspector.latencyPongs++;
        Inspector.latencyHistory.push({ t: now - Inspector.startTime, ms });
        if (Inspector.latencyHistory.length > 120) Inspector.latencyHistory.shift();
      });
      // Estado de la conexión del socket
      socket.on('disconnect', (reason) => {
        Inspector.disconnectCount++;
        Inspector.lastDisconnect = { t: performance.now() - Inspector.startTime, reason };
        Inspector.socketState = 'desconectado';
        inspectorLogProcess('socket_disconnect', 'Razón: ' + (reason || 'desconocida'));
      });
      socket.on('connect', () => {
        Inspector.reconnectCount++;
        Inspector.lastReconnect = { t: performance.now() - Inspector.startTime };
        Inspector.socketState = 'conectado';
        inspectorLogProcess('socket_connect', 'Conexión establecida');
      });
      socket.on('connect_error', (err) => {
        Inspector.socketState = 'error';
        inspectorLogProcess('socket_error', 'Error de conexión: ' + (err && err.message ? err.message : String(err)));
      });
      // Actualizar el estado del socket periódicamente
      setInterval(() => {
        Inspector.socketState = socket.connected ? 'conectado' : 'desconectado';
      }, 1000);
    }
  }, 200);
});

// Medir la latencia del servidor con ping/pong (cada 2s)
function inspectorPing() {
  const socket = window.socket;
  if (!socket || !socket.connected) return;
  const t = performance.now();
  Inspector.latencyPings++;
  socket.emit('ping', t);
  // Timeout: si no llega el pong en 3s, marcar latencia alta
  setTimeout(() => {
    if (Inspector.latencyPings > Inspector.latencyPongs) {
      Inspector.latency = 3000;
    }
  }, 3000);
}

// Registrar un frame (llamado desde el loop de render)
function inspectorFrame() {
  const now = performance.now();
  Inspector.frameCount++;
  if (Inspector.lastFrameTime) {
    const dt = now - Inspector.lastFrameTime;
    Inspector.fpsAccum += dt;
    Inspector.fpsAccumTime++;
  }
  Inspector.lastFrameTime = now;

  // Muestrear FPS cada 500ms
  if (now - Inspector.lastFpsSample >= 500) {
    const fps = Math.round(Inspector.fpsAccumTime * 1000 / Inspector.fpsAccum);
    Inspector.fps = fps;
    Inspector.fpsHistory.push({ t: now - Inspector.startTime, fps });
    if (Inspector.fpsHistory.length > 120) Inspector.fpsHistory.shift();

    // Medir latencia del servidor cada 2s (4 muestras de 500ms)
    if (now - Inspector.lastLatencySample >= 2000) {
      Inspector.lastLatencySample = now;
      inspectorPing();
    }

    // Detectar bajón de FPS (caída > 40% respecto al promedio reciente)
    const recent = Inspector.fpsHistory.slice(-10);
    if (recent.length >= 5) {
      const avg = recent.slice(0, -1).reduce((s, x) => s + x.fps, 0) / (recent.length - 1);
      if (avg > 30 && fps < avg * 0.6) {
        Inspector.fpsDrops.push({
          t: now - Inspector.startTime,
          from: Math.round(avg),
          to: fps,
          reason: inspectorReason()
        });
        if (Inspector.fpsDrops.length > 30) Inspector.fpsDrops.shift();
      }
    }

    Inspector.fpsAccum = 0;
    Inspector.fpsAccumTime = 0;
    Inspector.lastFpsSample = now;
  }
}

// Determinar la causa probable de un bajón de FPS
function inspectorReason() {
  const reasons = [];
  if (typeof game !== 'undefined') {
    if (game.food && game.food.length > 300) reasons.push('mucha comida (' + game.food.length + ')');
    if (typeof renderCells !== 'undefined' && renderCells.size > 20) reasons.push('muchas células (' + renderCells.size + ')');
    if (typeof particles !== 'undefined' && particles.length > 150) reasons.push('muchas partículas (' + particles.length + ')');
    if (typeof renderProjectiles !== 'undefined' && renderProjectiles.size > 5) reasons.push('muchos misiles (' + renderProjectiles.size + ')');
    if (game.score > 5000) reasons.push('jugador muy grande (score ' + Math.round(game.score) + ')');
  }
  return reasons.length ? reasons.join(', ') : 'desconocido';
}

// Detectar el problema del jugador muy grande (el juego se cierra)
function inspectorCheckBigPlayer() {
  if (typeof game === 'undefined' || !game.alive) return;
  // Crecimiento rápido de masa
  if (game.score > Inspector.lastScore) {
    const growth = game.score - Inspector.lastScore;
    const dt = performance.now() - Inspector.lastScoreTime;
    if (dt > 0 && growth > 200 && dt < 2000) {
      Inspector.scoreGrowth = growth / dt * 1000; // masa por segundo
    }
    Inspector.lastScore = game.score;
    Inspector.lastScoreTime = performance.now();
  }
  // Advertencia: jugador muy grande (posible cierre del juego)
  if (game.score > 8000 && !Inspector.bigPlayerWarning) {
    Inspector.bigPlayerWarning = true;
    Inspector.errors.push({
      t: performance.now() - Inspector.startTime,
      msg: 'ADVERTENCIA: jugador muy grande (score ' + Math.round(game.score) + '). Riesgo de cierre del juego.',
      source: 'inspector',
      line: 0
    });
  }
}

// Alternar el inspector
function toggleInspector() {
  Inspector.enabled = !Inspector.enabled;
  const panel = document.getElementById('inspector-panel');
  if (panel) panel.classList.toggle('hidden', !Inspector.enabled);
  return Inspector.enabled;
}

// Renderizar el panel del inspector
function renderInspector() {
  if (!Inspector.enabled) return;
  const panel = document.getElementById('inspector-panel');
  if (!panel) return;

  const t = (performance.now() - Inspector.startTime) / 1000;
  const mins = Math.floor(t / 60);
  const secs = Math.floor(t % 60);

  let html = `<div class="insp-title">🔍 Inspector (I)</div>`;
  html += `<div class="insp-row"><span>FPS</span><b class="${Inspector.fps >= 50 ? 'ok' : Inspector.fps >= 30 ? 'warn' : 'bad'}">${Inspector.fps}</b></div>`;
  html += `<div class="insp-row"><span>Servidor</span><b class="${Inspector.latency < 100 ? 'ok' : Inspector.latency < 250 ? 'warn' : 'bad'}">${Inspector.latency} ms</b></div>`;
  html += `<div class="insp-row"><span>Tiempo</span><b>${mins}:${String(secs).padStart(2, '0')}</b></div>`;
  if (typeof game !== 'undefined') {
    html += `<div class="insp-row"><span>Score</span><b>${Math.round(game.score)}</b></div>`;
    html += `<div class="insp-row"><span>Células</span><b>${typeof renderCells !== 'undefined' ? renderCells.size : 0}</b></div>`;
    html += `<div class="insp-row"><span>Partículas</span><b>${typeof particles !== 'undefined' ? particles.length : 0}</b></div>`;
    html += `<div class="insp-row"><span>Comida</span><b>${game.food ? game.food.length : 0}</b></div>`;
    html += `<div class="insp-row"><span>Misiles</span><b>${typeof renderProjectiles !== 'undefined' ? renderProjectiles.size : 0}</b></div>`;
  }

  // Bajones de FPS
  html += `<div class="insp-section">Bajones de FPS (${Inspector.fpsDrops.length})</div>`;
  if (Inspector.fpsDrops.length === 0) {
    html += `<div class="insp-empty">Sin bajones detectados</div>`;
  } else {
    const drops = Inspector.fpsDrops.slice(-5).reverse();
    for (const d of drops) {
      const secs2 = Math.floor(d.t / 1000);
      html += `<div class="insp-drop"><span>${secs2}s: ${d.from}→${d.to} FPS</span><span class="insp-reason">${d.reason}</span></div>`;
    }
  }

  // Errores
  html += `<div class="insp-section">Errores (${Inspector.errors.length})</div>`;
  if (Inspector.errors.length === 0) {
    html += `<div class="insp-empty">Sin errores</div>`;
  } else {
    const errs = Inspector.errors.slice(-5).reverse();
    for (const e of errs) {
      const secs3 = Math.floor(e.t / 1000);
      html += `<div class="insp-error"><span>${secs3}s</span><span>${e.msg}</span></div>`;
    }
  }

  // Procesos: estado del socket y eventos de cierre
  html += `<div class="insp-section">Procesos</div>`;
  html += `<div class="insp-row"><span>Socket</span><b class="${Inspector.socketState === 'conectado' ? 'ok' : 'bad'}">${Inspector.socketState}</b></div>`;
  html += `<div class="insp-row"><span>Desconexiones</span><b>${Inspector.disconnectCount}</b></div>`;
  if (Inspector.lastDisconnect) {
    const secs4 = Math.floor(Inspector.lastDisconnect.t / 1000);
    html += `<div class="insp-drop"><span>${secs4}s: ${Inspector.lastDisconnect.reason}</span></div>`;
  }
  if (Inspector.processEvents.length === 0) {
    html += `<div class="insp-empty">Sin eventos de cierre</div>`;
  } else {
    const evts = Inspector.processEvents.slice(-5).reverse();
    for (const ev of evts) {
      const secs5 = Math.floor(ev.t / 1000);
      html += `<div class="insp-drop"><span>${secs5}s: ${ev.type}</span><span class="insp-reason">${ev.detail}</span></div>`;
    }
  }

  panel.innerHTML = html;
}

// Tecla I para alternar (solo admin)
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyI' && window.isAdminUser) toggleInspector();
});

// Botón flotante (ya está en el HTML) — solo visible para admin
const inspectorBtn = document.getElementById('inspector-btn');
if (inspectorBtn) {
  inspectorBtn.addEventListener('click', () => {
    if (window.isAdminUser) toggleInspector();
  });
  // Ocultar por defecto; client.js lo muestra si el usuario es admin
  inspectorBtn.classList.add('hidden');
}