// Servidor HTTP + Socket.io

const path = require('path');
const v8 = require('v8');
const fs = require('fs');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const CONFIG = require('./config');
const { Game } = require('./game');
const auth = require('./auth');
const tg = require('./telegram');

const app = express();
const server = http.createServer(app);

// Tiempo de arranque del servidor (para el uptime)
const serverStartTime = Date.now();
function formatUptime(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (d > 0) return d + 'd ' + h + 'h ' + m + 'm';
  if (h > 0) return h + 'h ' + m + 'm ' + s + 's';
  if (m > 0) return m + 'm ' + s + 's';
  return s + 's';
}

// Registrar errores fatales ANTES de morir: así Cloud Run muestra la razón
// exacta del cierre en los logs (usado por el inspector de procesos).
process.on('uncaughtException', (err) => {
  console.error('[FATAL] uncaughtException:', err && err.stack ? err.stack : err);
  if (process.env.NODE_ENV === 'production') process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('[FATAL] unhandledRejection:', reason && reason.stack ? reason.stack : reason);
  if (process.env.NODE_ENV === 'production') process.exit(1);
});

// CORS: permitir que el frontend (Firebase Hosting) se conecte al backend.
// En producción, SERVER_URL apunta a este servidor.
const io = new Server(server, {
  cors: {
    origin: '*', // permitir cualquier origen (ajustar en producción)
    methods: ['GET', 'POST']
  }
});

// CORS para las rutas HTTP de Express (las rutas /api/*)
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Endpoint de diagnóstico: guarda un heap snapshot (dev only)
app.get('/__snapshot', (req, res) => {
  const file = path.join(__dirname, '..', `heap-${Date.now()}.heapsnapshot`);
  const fd = fs.openSync(file, 'w');
  const stream = v8.getHeapSnapshot();
  stream.pipe(fs.createWriteStream(file));
  stream.on('end', () => {
    console.log('[SNAP] guardado:', file);
    res.end('ok: ' + file);
  });
  stream.on('error', (e) => {
    console.error('[SNAP] error:', e);
    res.status(500).end(String(e));
  });
});

// Endpoint de diagnóstico: estado de memoria JSON (dev only)
app.get('/__mem', (req, res) => {
  const m = process.memoryUsage();
  let sockets = 0;
  for (const s of io.of('/').sockets.values()) sockets++;
  let cells = 0;
  let players = 0;
  for (const g of Object.values(rooms)) {
    players += g.players.size;
    for (const p of g.players.values()) cells += p.cells.length;
  }
  res.json({
    rssMB: +(m.rss / 1048576).toFixed(1),
    heapMB: +(m.heapUsed / 1048576).toFixed(1),
    externalMB: +(m.external / 1048576).toFixed(1),
    sockets,
    players,
    cells,
    handles: process._getActiveHandles ? process._getActiveHandles().length : -1,
    reqs: process._getActiveRequests ? process._getActiveRequests().length : -1
  });
});

// Endpoint de diagnóstico: estado de Firebase (dev only)
app.get('/__fb', async (req, res) => {
  const { db } = require('./firebase');
  const info = {
    hasDb: !!db,
    hasEnvVar: !!process.env.FIREBASE_SERVICE_ACCOUNT,
    envVarLength: process.env.FIREBASE_SERVICE_ACCOUNT ? process.env.FIREBASE_SERVICE_ACCOUNT.length : 0,
    projectId: process.env.GOOGLE_CLOUD_PROJECT || 'agario-f1247'
  };
  if (db) {
    try {
      const snap = await db.collection('users').limit(1).get();
      info.firestoreRead = 'ok';
      info.usersCount = snap.size;
    } catch (e) {
      info.firestoreRead = 'error: ' + (e.message || e);
    }
  }
  res.json(info);
});

// Servir archivos estáticos del cliente
app.use(express.static(path.join(__dirname, '..', 'public')));

// ---------- Restauración de contraseña ----------
app.use(express.json());
app.use(express.urlencoded({ extended: true })); // Paykassa envía form-urlencoded

// Solicitar restauración (envía el correo con el enlace)
app.post('/api/forgot-password', async (req, res) => {
  await auth.requestPasswordReset(req.body && req.body.email);
  // Siempre responder ok para no revelar si el correo existe
  res.json({ ok: true });
});

// Validar el token del enlace
app.get('/api/reset-password', async (req, res) => {
  const result = await auth.validateResetToken(req.query && req.query.token);
  res.json(result);
});

// Restablecer la contraseña con el token
app.post('/api/reset-password', async (req, res) => {
  const result = await auth.resetPassword(req.body && req.body.token, req.body && req.body.password);
  res.json(result);
});

// ---------- Recargas cripto (Paykassa) ----------

// Crear una orden de recarga cripto (USDT BEP20/TRC20, BTC)
app.post('/api/crypto-recharge', async (req, res) => {
  const { username, amount, method } = req.body || {};
  const result = await auth.createCryptoRecharge(username, amount, method);
  res.json(result);
  // Notificar al bot de Telegram cuando se crea una recarga cripto
  if (result && result.ok) {
      tg.notifyRechargeCreated({ id: result.orderId, username, amount, method, currency: String(method || '').startsWith('usdt') ? 'USDT' : 'BTC' }).catch(() => {});
  }
});

// Confirmar una recarga cripto (verificación manual del admin)
app.post('/api/crypto-recharge/confirm', async (req, res) => {
  const { orderId, txid } = req.body || {};
  const result = await auth.confirmCryptoRecharge(orderId, txid);
  res.json(result);
  // Notificar al bot de Telegram cuando se confirma una recarga cripto
  if (result && result.ok) {
    tg.notifyRechargeApproved({ username: result.username, amount: result.amount, method: 'Cripto', currency: 'USDT', balance: result.balance }).catch(() => {});
  }
});

// Listar recargas cripto de un usuario
app.get('/api/crypto-recharges', async (req, res) => {
  const result = await auth.getCryptoRecharges(req.query && req.query.username);
  res.json(result);
});

// Generar QR de pago para una orden cripto
app.get('/api/crypto-recharge/qr', async (req, res) => {
  const { orderId } = req.query || {};
  if (!orderId) return res.status(400).json({ error: 'orderId requerido' });
  try {
    const { db } = require('./firebase');
    const doc = await db.collection('crypto_recharges').doc(String(orderId)).get();
    if (!doc.exists) return res.status(404).json({ error: 'Orden no encontrada' });
    const r = doc.data();
    if (!r.wallet) return res.status(400).json({ error: 'Sin dirección de pago' });
    // Generar el QR con la dirección de pago
    const QRCode = require('qrcode');
    const qrData = r.method === 'btc' ? 'bitcoin:' + r.wallet + '?amount=' + r.amount : r.wallet;
    const qr = await QRCode.toDataURL(qrData, { width: 300, margin: 2 });
    res.json({ ok: true, qr, wallet: r.wallet, amount: r.amount, method: r.method });
  } catch (e) {
    console.error('[QR] Error generando QR:', e);
    res.status(500).json({ error: 'Error generando QR' });
  }
});

// Webhook de Paykassa: notificación de pago de factura [sci_confirm_order]
app.post('/api/paykassa/webhook', async (req, res) => {
  const body = req.body || {};
  const { paykassa } = require('./paykassa');
  // Verificar firma si Paykassa la envía
  const signature = req.headers['x-paykassa-signature'] || body.signature;
  if (signature && !paykassa.verifyWebhookSignature(body, signature)) {
    return res.status(400).json({ error: 'Firma inválida' });
  }
  // Confirmar la orden si el pago fue exitoso
  // Paykassa envía: order_id, invoice_id, status (success), txid, amount, currency
  const orderId = body.order_id || body.orderId || body.order;
  const status = String(body.status || '').toLowerCase();
  if (status === 'success' || status === 'paid' || body.status === 1 || body.status === '1') {
    const result = await auth.confirmCryptoRecharge(orderId, body.txid || body.hash || '');
    return res.json(result);
  }
  res.json({ ok: true });
});

// Webhook de Paykassa: notificación de transacción [sci_confirm_transaction_notification]
app.post('/api/paykassa/transaction', async (req, res) => {
  const body = req.body || {};
  const orderId = body.order_id || body.orderId || body.order;
  const status = String(body.status || '').toLowerCase();
  if (status === 'success' || status === 'paid' || body.status === 1 || body.status === '1') {
    const result = await auth.confirmCryptoRecharge(orderId, body.txid || body.hash || '');
    return res.json(result);
  }
  res.json({ ok: true });
});

// Salas de juego. Cada sala es un Game independiente con su propio mapa,
// jugadores y estado.
// BOLÍVARES: bs-500 (500 BS), bs-1000 (1000 BS), bs-3000 (3000 BS)
// DÓLARES: usd-1 (1$), usd-5 (5$)
const rooms = {
  'bs-500': new Game(500),
  'bs-1000': new Game(1000),
  'bs-3000': new Game(3000),
  'usd-1': new Game(1),
  'usd-5': new Game(5)
};

// Obtener la sala de un socket (por defecto bs-500)
function getGame(socket) {
  const room = socket.data && socket.data.room;
  return rooms[room] || rooms['bs-500'];
}

// Costo de entrada por sala (en la moneda de la sala)
// BOLÍVARES: bs-500 = 500 Bs, bs-1000 = 1000 Bs, bs-3000 = 3000 Bs
// DÓLARES: usd-1 = 1 USDT, usd-5 = 5 USDT
const ROOM_FEES = {
  'bs-500': { bs: 500, usdt: 0 },
  'bs-1000': { bs: 1000, usdt: 0 },
  'bs-3000': { bs: 3000, usdt: 0 },
  'usd-1': { bs: 0, usdt: 1 },
  'usd-5': { bs: 0, usdt: 5 }
};

// Monitor de memoria (diagnóstico de fugas)
setInterval(() => {
  const mem = process.memoryUsage();
  const mb = (b) => (b / 1024 / 1024).toFixed(1);
  let sockets = 0;
  let writableBytes = 0;
  for (const s of io.of('/').sockets.values()) {
    sockets++;
    try {
      const ws = s.conn && s.conn.transport && s.conn.transport.socket;
      if (ws && ws._writableState && typeof ws._writableState.length === 'number') {
        writableBytes += ws._writableState.length;
      }
    } catch (e) { /* transport polling no tiene socket */ }
  }
  let cells = 0;
  let botCells = 0;
  let maxBotCells = 0;
  let playersTotal = 0;
  let foodTotal = 0;
  let pelletsTotal = 0;
  let virusesTotal = 0;
  let powerupsTotal = 0;
  let projectilesTotal = 0;
  for (const g of Object.values(rooms)) {
    playersTotal += g.players.size;
    foodTotal += g.food.size;
    pelletsTotal += g.pellets.size;
    virusesTotal += g.viruses.size;
    powerupsTotal += g.powerups.size;
    projectilesTotal += g.projectiles.size;
    for (const p of g.players.values()) {
      cells += p.cells.length;
      if (p.isBot) {
        botCells += p.cells.length;
        if (p.cells.length > maxBotCells) maxBotCells = p.cells.length;
      }
    }
  }
  let handles = 0;
  let requests = 0;
  try {
    handles = process._getActiveHandles().length;
    requests = process._getActiveRequests().length;
  } catch (e) {}
  console.log(
    `[MEM] rss=${mb(mem.rss)}MB heap=${mb(mem.heapUsed)}MB ext=${mb(mem.external)}MB ` +
    `ab=${mb(mem.arrayBuffers)}MB sockets=${sockets} wrBuf=${mb(writableBytes)}MB ` +
    `players=${playersTotal} cells=${cells} botCells=${botCells}(max${maxBotCells}) ` +
    `food=${foodTotal} pellets=${pelletsTotal} viruses=${virusesTotal} ` +
    `powerups=${powerupsTotal} projectiles=${projectilesTotal} ` +
    `handles=${handles} reqs=${requests}`
  );

  // Salir limpiamente antes del OOM para que el gestor externo reinicie
  if (mem.heapUsed > 1900 * 1024 * 1024) {
    console.log('[MEM] HEAP CRITICO -> saliendo para reinicio automático');
    process.exit(1);
  }
}, 30000);

// Chequeo rápido de seguridad (cada 5s) para no perder el crash entre logs de 30s
setInterval(() => {
  const heap = process.memoryUsage().heapUsed;
  if (heap > 1500 * 1024 * 1024) {
    console.log(`[MEM] alerta: heap=${(heap / 1024 / 1024).toFixed(0)}MB`);
  }
}, 5000);

// Bucle del juego
let lastTickAt = Date.now();
setInterval(() => {
  try {
    for (const g of Object.values(rooms)) {
      g.update();
      // Si la ronda terminó con un ganador humano y aún no se notificó,
      // enviar la pantalla de victoria a todos los jugadores reales de la sala.
      if (g.match && g.match.overEmitted === false) {
        const result = g.getFinalResult();
        if (result) {
          g.match.overEmitted = true;
                  // Determinar la moneda según la sala
                  const isBs = g === rooms['bs-500'] || g === rooms['bs-1000'] || g === rooms['bs-3000'];
                  result.currency = isBs ? 'Bs' : 'USDT';
                  for (const p of g.players.values()) {
                    if (!p.isBot && p.id) {
                      io.to(p.id).emit('game_over', result);
                    }
                  }
                  console.log('[GAME_OVER] sala terminó, ganador:', result.winner, 'premio:', result.prize);
                }
      }
    }
    lastTickAt = Date.now();
  } catch (e) {
    console.error('[TICK] error en game.update():', e);
    // Si el tick falla, el juego se queda colgado para todos. Reiniciar el
    // proceso para que el gestor externo (Cloud Run / PM2 / script) lo levante.
    process.exit(1);
  }
}, CONFIG.TICK_MS);

// Watchdog: si el event loop se bloquea (loop infinito, GC gigante, etc.)
// el tick deja de correr. Detectar y reiniciar en vez de quedar colgado.
setInterval(() => {
  const idle = Date.now() - lastTickAt;
  if (idle > 5000) {
    console.error(`[WATCHDOG] tick congelado ${idle}ms -> reiniciando`);
    process.exit(1);
  }
}, 2000);

// Enviar estado a cada jugador a ~20 fps (menos que el tick para no saturar)
// volatile: si el cliente va lento, se descartan frames viejos en lugar de
// acumularse en el buffer de escritura (evita fugas de memoria por backpressure)
setInterval(() => {
  for (const g of Object.values(rooms)) {
    for (const player of g.players.values()) {
      if (player.isBot) {
        // Los bots no tienen socket, pero al morir suman dinero al jugador
              // que los comió: la entrada de la sala + todo lo que el bot recolectó.
              // Se acumula en moneyEarned del killer (se acredita al salir/ganar).
              if (player.cells.length === 0 && player.killerId && !player.deathNotified) {
          player.deathNotified = true;
          const killer = g.players.get(player.killerId);
          if (killer && killer.username && killer.username !== player.username) {
            const isBs = g === rooms['bs-500'] || g === rooms['bs-1000'] || g === rooms['bs-3000'];
                  // Total: entrada de la sala + lo que el bot recolectó de otros
                  const total = (player.entryFee || 0) + (player.moneyEarned || 0);
                  if (total > 0) {
                    killer.moneyEarned = (killer.moneyEarned || 0) + total;
                    console.log('Bot comido:', player.name, '->', killer.username, '+', total, isBs ? 'BS' : 'USDT', '(entrada ' + (player.entryFee || 0) + ' + recolectado ' + (player.moneyEarned || 0) + ')');
                  }
                }
              }
              continue; // los bots no tienen socket
            }
      if (player.cells.length === 0) {
              // El jugador murió o salió por una puerta: notificar al cliente una
              // sola vez para que vuelva al menú principal (evita que se quede colgado)
        if (!player.deathNotified) {
          player.deathNotified = true;
                // Actualizar el mejor puntaje del usuario registrado
                if (player.username) {
                                  auth.updateBestScore(player.username, Math.floor(player.score)).catch(() => {});
                }
                      // Transferir el saldo de la sala al jugador que lo comió.
                      // El dinero del muerto = su entrada + todo lo que recolectó.
                      // Se acumula en moneyEarned del killer (no se acredita al
                      // instante) para evitar doble pago al salir/ganar.
                                                                  if ((player.entryFee > 0 || player.moneyEarned > 0) && player.killerId) {
                                                                    const killer = g.players.get(player.killerId);
                                                                    if (killer && killer.username !== player.username) {
                                                                      // Determinar la moneda según la sala
                                                                      const isBs = g === rooms['bs-500'] || g === rooms['bs-1000'] || g === rooms['bs-3000'];
                                                                      // Total que llevaba el muerto: entrada + lo que recolectó
                                                                      const total = (player.entryFee || 0) + (player.moneyEarned || 0);
                                                                      if (killer.isBot) {
                                                                        // El bot acumula el dinero del jugador que comió
                                                                        killer.moneyEarned = (killer.moneyEarned || 0) + total;
                                                                        console.log('Bot', killer.name, 'comió a', player.username || player.name, 'y acumula +', total, isBs ? 'BS' : 'USDT');
                                                                        // El dinero que el bot le quitó al jugador real se suma a la
                                                                        // cuenta de rendimiento (solo si el muerto es jugador real).
                                                                        auth.addPerformance('bot', player.username, isBs ? total : 0, isBs ? 0 : total);
                                                                      } else if (killer.username) {
                                                                        // El jugador acumula el dinero del comido (se acredita al salir/ganar)
                                                                        killer.moneyEarned = (killer.moneyEarned || 0) + total;
                                                                        console.log('Acumulado:', player.username || player.name, '->', killer.username, '+', total, isBs ? 'BS' : 'USDT');
                                                                      }
                                                                    }
                                                                  }
                                                                  // Si el jugador real murió por la ZONA ROJA (sin killer y sin salir
                                                                  // por puerta), el dinero que llevaba se pierde: se suma a la cuenta
                                                                  // de rendimiento.
                                                                  if (!player.killerId && !player.exited && !player.isBot) {
                                                                    const isBs = g === rooms['bs-500'] || g === rooms['bs-1000'] || g === rooms['bs-3000'];
                                                                    const total = (player.entryFee || 0) + (player.moneyEarned || 0);
                                                                    if (total > 0) {
                                                                      auth.addPerformance('zone', player.username, isBs ? total : 0, isBs ? 0 : total);
                                                                      console.log('Zona roja mató a', player.username || player.name, '+', total, isBs ? 'BS' : 'USDT');
                                                                    }
                                                                  }
                                            // Si el jugador salió por una puerta o ganó, acreditar el dinero
                                            // recolectado: moneyEarned ya incluye su entrada de vuelta
                                            // (se suma en exitPlayer) + lo que ganó comiendo a otros.
                                            if (player.exited && player.username && player.moneyEarned > 0) {
                                              const isBs = g === rooms['bs-500'] || g === rooms['bs-1000'] || g === rooms['bs-3000'];
                                              if (isBs) {
                                                auth.addBalance(player.username, player.moneyEarned, 0).catch(() => {});
                                              } else {
                                                auth.addBalance(player.username, 0, player.moneyEarned).catch(() => {});
                                              }
                                              console.log('Salida/ganador:', player.username, 'ganó', player.moneyEarned, isBs ? 'BS' : 'USDT');
                                            }
                                            // Determinar el costo de reaparición (precio de entrada de la sala)
                                            let respawnFee = 0;
                                            let respawnCurrency = 'Bs';
                                            for (const [rid, room] of Object.entries(rooms)) {
                                              if (room === g) {
                                                const fee = ROOM_FEES[rid] || { bs: 0, usdt: 0 };
                                                respawnFee = fee.bs || fee.usdt || 0;
                                                respawnCurrency = fee.bs > 0 ? 'Bs' : 'USDT';
                                                break;
                                              }
                                            }
                                            // Si este jugador es el ganador de la ronda, NO mostrar la
                                                                                        // pantalla de muerte: la de victoria se envía desde el tick.
                                                                                        const isWinner = g.match && g.match.winner && g.match.winner.id === player.id;
                                                                                        if (!isWinner) {
                                                                                                                                      io.to(player.id).volatile.emit('died', {
                                                                                                                                        score: Math.floor(player.score),
                                                                                                                                        exited: !!player.exited,
                                                                                                                                        respawnFee, respawnCurrency,
                                                                                                                                        // true si la ronda ya terminó (el último jugador
                                                                                                                                        // comió a todos): no debe poder reaparecer
                                                                                                                                        matchOver: !!(g.match && g.match.ended)
                                                                                                                                      });
                                                                                                                                    }
                                                                                      }
                                                                                continue;
                                                                              }
      try {
        const state = g.getStateFor(player);
        io.to(player.id).volatile.emit('state', state);
      } catch (e) {
        console.error('[STATE] error en getStateFor(' + player.id + '):', e);
      }
            // Si el jugador tocó una puerta de salida, pedir confirmación (una sola vez)
            if (player.pendingExit && !player.exitPrompted) {
              player.exitPrompted = true;
              const isBs = g === rooms['bs-500'] || g === rooms['bs-1000'] || g === rooms['bs-3000'];
                          io.to(player.id).emit('exit_prompt', {
                money: player.pendingExit.money || 0,
                currency: isBs ? 'Bs' : 'USDT'
              });
            }
    }
  }
}, 50);

io.on('connection', (socket) => {
  console.log('Cliente conectado:', socket.id);

    // Estado de las salas: si la ronda ya empezó y el tiempo restante
    socket.on('getRoomStates', () => {
      const states = {};
      const myUsername = socket.data && socket.data.username;
      for (const [roomId, g] of Object.entries(rooms)) {
        const z = g.zone;
        const m = g.match;
        const l = g.lobby;
        states[roomId] = {
          active: !!(z && z.active && m && m.active),
          remaining: (z && z.active && m && m.active) ? Math.max(0, z.duration - (Date.now() - z.startTime)) : 0,
          duration: (z && z.duration) || 0,
          players: g.countHumans(),
          maxPlayers: CONFIG.MAX_PLAYERS_PER_ROOM,
          // Lobby: ventana de 3 min para entrar
          lobbyOpen: !!(l && l.open),
          lobbyRemaining: (l && l.open) ? Math.max(0, l.duration - (Date.now() - l.startTime)) : 0,
          lobbyDuration: (l && l.duration) || 0,
          // Cooldown de reentrada: cuánto falta para que ESTE jugador pueda volver
          rejoinCooldown: myUsername ? g.getRejoinCooldown(myUsername) : 0
        };
      }
      socket.emit('roomStates', states);
    });

    // Guardar la configuración del HUD en la cuenta del usuario
    socket.on('saveHudLayout', async (data) => {
      const username = socket.data && socket.data.username;
      if (!username) {
        socket.emit('hudLayoutSaved', { ok: false, error: 'Debes iniciar sesión para guardar la configuración' });
        return;
      }
      const layout = (data && data.layout) || {};
      const res = await auth.saveHudLayout(username, layout);
      socket.emit('hudLayoutSaved', res || { ok: false, error: 'Error al guardar' });
    });

    // Obtener la configuración del HUD de la cuenta del usuario
    socket.on('getHudLayout', async () => {
      const username = socket.data && socket.data.username;
      if (!username) {
        socket.emit('hudLayout', null);
        return;
      }
      const layout = await auth.getHudLayout(username);
      socket.emit('hudLayout', layout);
    });

    // Registro de usuario
        socket.on('register', async (data) => {
              const ip = (socket.handshake && socket.handshake.address) || '';
              // Obtener el país por IP (para guardarlo y notificarlo)
              let country = '';
              try {
                const geo = await tg.getLocationFromIp(ip);
                if (geo && geo.country) country = geo.country;
              } catch (e) { /* ignorar */ }
              const res = await auth.register(data && data.username, data && data.password, data && data.email, ip, country);
              if (res && res.ok) {
                socket.data.username = res.user.username;
                socket.data.isAdmin = !!res.user.isAdmin;
                // Notificar al bot de Telegram: nuevo registro + país por IP
                tg.notifyUserRegistered({ username: res.user.username, email: res.user.email, ip }).catch(() => {});
              }
          socket.emit('register_result', res);
        });

    // Inicio de sesión
        socket.on('login', async (data) => {
          const res = await auth.login(data && data.username, data && data.password);
          if (res && res.ok) {
            socket.data.username = res.user.username;
            socket.data.isAdmin = !!res.user.isAdmin;
          }
      socket.emit('login_result', res);
    });

        // Login con Google
            socket.on('googleLogin', async (data) => {
                      const ip = (socket.handshake && socket.handshake.address) || '';
                      let country = '';
                      try {
                        const geo = await tg.getLocationFromIp(ip);
                        if (geo && geo.country) country = geo.country;
                      } catch (e) { /* ignorar */ }
                      const res = await auth.googleLogin(data && data.email, data && data.username, data && data.googleUid, ip, country);
                      if (res && res.ok) {
                        socket.data.username = res.user.username;
                        socket.data.isAdmin = !!res.user.isAdmin;
                        // Notificar solo cuando Google crea un usuario NUEVO
                        if (res.isNew) {
                          tg.notifyUserRegistered({ username: res.user.username, email: res.user.email, ip }).catch(() => {});
                        }
                      }
                  socket.emit('googleLogin_result', res);
                });

        // Obtener el saldo (BS y USDT) de la cuenta
            socket.on('getBalance', async (data) => {
          const username = data && data.username ? String(data.username) : null;
          if (!username) return;
              const bal = await auth.getBalance(username);
              socket.emit('balance', bal);
            });

            // Sumar saldo a la cuenta (para premios, compras, etc.)
            socket.on('addBalance', async (data) => {
              const username = data && data.username ? String(data.username) : null;
              if (!username) return;
              const bs = typeof data.bs === 'number' ? data.bs : 0;
              const usdt = typeof data.usdt === 'number' ? data.usdt : 0;
              const bal = await auth.addBalance(username, bs, usdt);
              if (bal) socket.emit('balance', bal);
            });

            // Solicitar una recarga de saldo (Bs. por pago móvil)
            socket.on('requestRecharge', async (data) => {
              const username = data && data.username ? String(data.username) : null;
              const amount = data && typeof data.amount === 'number' ? data.amount : 0;
              const ref = data && data.ref ? String(data.ref) : '';
              const res = await auth.requestRecharge(username, amount, ref);
              socket.emit('recharge_result', res);
                            // Notificar al bot de Telegram cuando se crea una recarga
                            if (res && res.ok) {
                                                          tg.notifyRechargeCreated({ id: res.id, username, amount, method: 'Pago móvil', ref, currency: 'Bs' }).catch(() => {});
                            }
                          });

            // Listar las recargas del usuario
            socket.on('getRecharges', async (data) => {
              const username = data && data.username ? String(data.username) : null;
              const res = await auth.getRecharges(username);
              socket.emit('recharges', res);
            });

            // Panel de administrador: listar recargas pendientes
            socket.on('adminGetPendingRecharges', async () => {
              if (!socket.data.isAdmin) return;
              const res = await auth.getPendingRecharges();
              socket.emit('adminPendingRecharges', res);
            });

            // Panel de administrador: aprobar una recarga
            socket.on('adminApproveRecharge', async (data) => {
              if (!socket.data.isAdmin) return;
              const id = data && data.id ? String(data.id) : null;
              const res = await auth.approveRecharge(id);
              socket.emit('adminRechargeResult', res);
              // Notificar al usuario afectado si está conectado
              if (res && res.ok && res.username) {
                for (const s of io.of('/').sockets.values()) {
                  if (s.data && s.data.username === res.username) {
                    s.emit('balance', res.balance);
                    s.emit('recharge_approved', { amount: res.amount });
                  }
                }
                              // Notificar al bot de Telegram cuando se aprueba una recarga
                              tg.notifyRechargeApproved({ username: res.username, amount: res.amount, method: 'Pago móvil', currency: 'Bs', balance: res.balance }).catch(() => {});
                            }
                          });

            // Panel de administrador: rechazar una recarga
            socket.on('adminRejectRecharge', async (data) => {
              if (!socket.data.isAdmin) return;
              const id = data && data.id ? String(data.id) : null;
              const res = await auth.rejectRecharge(id);
              socket.emit('adminRechargeResult', res);
            });

                        // Obtener métodos de pago (admin: todos / usuario: solo activos)
                        socket.on('getPaymentMethods', async (cb) => {
                          const res = await auth.getPaymentMethods();
                          if (socket.data.isAdmin) {
                            socket.emit('paymentMethods', res);
                          } else {
                            socket.emit('paymentMethods', { list: (res.list || []).filter((m) => m.active) });
                          }
                          if (typeof cb === 'function') cb(res);
                        });

                        // Guardar métodos de pago (solo admin)
                        socket.on('savePaymentMethods', async (data, cb) => {
                          if (!socket.data.isAdmin) return;
                          const methods = data && data.methods ? data.methods : [];
                          const res = await auth.savePaymentMethods(methods);
                          if (typeof cb === 'function') cb(res);
                          else socket.emit('paymentMethodsSaved', res);
                        });

                        // Obtener estadísticas del servidor (solo admin)
                        socket.on('adminGetStats', async (cb) => {
                          if (!socket.data.isAdmin) return;
                                                  const t0 = Date.now();
                                                  const res = await auth.getServerStats();
                                                  if (res && res.ok) {
                                                    // Añadir estadísticas del servidor en tiempo real
                                                    const mem = process.memoryUsage();
                                                    const mb = (b) => +(b / 1024 / 1024).toFixed(1);
                                                    let socketsOnline = 0;
                                                    for (const s of io.of('/').sockets.values()) socketsOnline++;
                                                    let playersOnline = 0;
                                                    let botsOnline = 0;
                                                    let cellsTotal = 0;
                                                    const roomsInfo = {};
                                                    for (const [roomId, g] of Object.entries(rooms)) {
                                                      const humans = g.countHumans();
                                                      playersOnline += humans;
                                                      let bots = 0;
                                                      for (const p of g.players.values()) {
                                                        if (p.isBot) bots++;
                                                        cellsTotal += p.cells.length;
                                                      }
                                                      botsOnline += bots;
                                                      const z = g.zone;
                                                      const m = g.match;
                                                      const l = g.lobby;
                                                      roomsInfo[roomId] = {
                                                        players: humans,
                                                        bots,
                                                        active: !!(z && z.active && m && m.active),
                                                        lobbyOpen: !!(l && l.open),
                                                        remaining: (z && z.active && m && m.active) ? Math.max(0, Math.round((z.duration - (Date.now() - z.startTime)) / 1000)) : 0
                                                      };
                                                    }
                                                    res.stats.server = {
                                                      uptimeSec: Math.round(process.uptime()),
                                                      uptime: formatUptime(process.uptime()),
                                                      rssMB: mb(mem.rss),
                                                      heapMB: mb(mem.heapUsed),
                                                      externalMB: mb(mem.external),
                                                      sockets: socketsOnline,
                                                      playersOnline,
                                                      botsOnline,
                                                      cells: cellsTotal,
                                                      rooms: roomsInfo,
                                                      tickMs: CONFIG.TICK_MS,
                                                      nodeVersion: process.version,
                                                      startedAt: serverStartTime,
                                                      latencyMs: Date.now() - t0
                                                    };
                                                  }
                                                  if (typeof cb === 'function') cb(res);
                                                  else socket.emit('adminStats', res);
                                                });

                        // Obtener la cuenta de rendimiento (solo admin):
                        // dinero que los bots y la zona roja le quitaron a jugadores reales.
                        socket.on('adminGetPerformance', async (cb) => {
                          if (!socket.data.isAdmin) return;
                          const res = await auth.getPerformanceAccount();
                          if (typeof cb === 'function') cb(res);
                          else socket.emit('adminPerformance', res);
                        });

    socket.on('join', async (data) => {
      const name = (data && data.name ? String(data.name) : 'Anónimo').slice(0, 16);
      const skinIndex = data && Number.isInteger(data.skinIndex) ? data.skinIndex : 0;
      const mode = data && data.mode ? String(data.mode) : CONFIG.MODES.PVP;
      const username = data && data.username ? String(data.username) : null;
      // Elegir la sub-sala: bs-500/bs-1000/bs-3000 (BOLÍVARES) o usd-1/usd-5 (DÓLARES)
            const subroom = data && data.subroom && rooms[data.subroom] ? String(data.subroom) : 'bs-500';
      socket.data.room = subroom;
      const game = rooms[subroom];
                // Si la partida está en curso y el jugador murió en ella, no puede
                // volver a entrar hasta que la partida termine y la sala se abra.
                if (!game.canJoin(username)) {
                  // Determinar la razón
                  let reason = 'La partida está en curso. Espera a que termine para volver a entrar.';
                  const rejoinCd = game.getRejoinCooldown(username);
                                                    if (game.hasExited(username)) {
                                                      reason = 'Saliste voluntariamente de esta sala. No puedes volver a entrar hasta que termine la ronda.';
                                                    } else if (game.hasRespawned(username)) {
                                                      reason = 'Ya reapareciste esta partida. Solo puedes reaparecer 1 vez. Espera a que termine la ronda.';
                                                    } else if (rejoinCd > 0) {
                                    const secs = Math.ceil(rejoinCd / 1000);
                                    reason = 'Saliste de esta sala. Puedes volver a entrar en ' + secs + 's.';
                                  } else if (game.countHumans() >= CONFIG.MAX_PLAYERS_PER_ROOM) {
                                    reason = 'La sala está llena (' + CONFIG.MAX_PLAYERS_PER_ROOM + ' jugadores). Espera a que termine la ronda.';
                                  } else if (game.lobby.closed) {
                                    reason = 'La entrada a esta sala ya cerró. Espera a la próxima ronda.';
                                  }
                  socket.emit('join_failed', { reason });
                  console.log('Entrada rechazada:', username, 'sala:', subroom, '-', reason);
                  return;
                }
                // Costo de entrada a la sala
                const fee = ROOM_FEES[subroom] || { bs: 0, usdt: 0 };
                // Si el jugador está registrado, cobrar el saldo de entrada
                if (username) {
                const bal = await auth.getBalance(username);
            if (bal.bsBalance < fee.bs || bal.usdtBalance < fee.usdt) {
              socket.emit('join_failed', { reason: 'Saldo insuficiente para entrar a esta sala' });
              console.log('Entrada rechazada (saldo insuficiente):', username, 'sala:', subroom);
              return;
            }
            // Cobrar la entrada
                const newBal = await auth.addBalance(username, -fee.bs, -fee.usdt);
                // Enviar el saldo actualizado al cliente (se descontó la entrada)
                if (newBal) socket.emit('balance', newBal);
          }
          // Configurar el modo de juego (PVP sin bots, práctica con bots)
          game.setMode(mode);
          const player = game.addPlayer(socket.id, name, skinIndex, username, mode, fee.bs || fee.usdt);
          // Si el jugador volvió a entrar dentro de la ventana de reentrada,
          // limpiar el cooldown (ya está dentro de nuevo)
          if (username) game.rejoinCooldowns.delete(username);
          // Sincronizar bots según los modos de los jugadores conectados
          game.syncBots();
          socket.emit('joined', {
            id: socket.id,
            worldSize: CONFIG.WORLD_SIZE,
            startMass: CONFIG.START_MASS,
            mode: game.mode,
            room: subroom
          });
          console.log('Jugador unido:', name, socket.id, 'sala:', subroom, 'modo:', mode, username ? '(' + username + ')' : '');
        });

  socket.on('input', (data) => {
    const game = getGame(socket);
    const player = game.players.get(socket.id);
    if (!player) return;
    if (data) {
      if (typeof data.x === 'number') player.targetX = data.x;
      if (typeof data.y === 'number') player.targetY = data.y;
      if (typeof data.mouseDown === 'boolean') player.mouseDown = data.mouseDown;
      if (typeof data.space === 'boolean') player.spaceDown = data.space;
      if (typeof data.w === 'boolean') player.wDown = data.w;
            if (typeof data.turbo === 'boolean') player.turboDown = data.turbo;
            if (data.shoot) game.fireProjectile(player, Date.now());
            if (data.shootWeb) game.fireWeb(player, Date.now());
          }
        });

    // Ping/pong para medir la latencia (usado por el inspector)
    socket.on('ping', (t) => {
      socket.emit('pong', t);
    });

    // Seleccionar el objetivo del misil teledirigido haciendo click/tap
    // sobre una célula enemiga (requiere 5+ misiles)
    socket.on('selectTarget', (data) => {
      const game = getGame(socket);
      const player = game.players.get(socket.id);
      if (!player) return;
      if (player.splitterCount < 5) return; // solo con 5+ misiles
          // Fijar un centinela enemigo como objetivo
          const sentinelId = data && data.sentinelId ? String(data.sentinelId) : null;
          if (sentinelId) {
            const s = game.sentinels.get(sentinelId);
            if (s && s.owner.id !== player.id) {
              player.guidedTarget = { id: s.id, x: s.x, y: s.y, name: 'Centinela', ownerId: s.owner.id, isSentinel: true };
            }
            return;
          }
          const cellId = data && data.cellId ? String(data.cellId) : null;
          if (!cellId) return;
          // Buscar la célula enemiga con ese id
          for (const other of game.players.values()) {
            if (other === player) continue;
            for (const cell of other.cells) {
              if (cell.id === cellId) {
                player.guidedTarget = { id: cell.id, x: cell.x, y: cell.y, name: other.name, ownerId: other.id };
                return;
              }
            }
          }
        });

    // Reanudar una partida tras una desconexión
    // data.oldId: id del socket original (guardado en el cliente)
    socket.on('resume', (data) => {
      const game = getGame(socket);
      const oldId = data && data.oldId ? String(data.oldId) : socket.id;
      const player = game.resumePlayer(oldId, socket.id);
      if (player) {
        socket.emit('resumed', {
          id: socket.id,
          worldSize: CONFIG.WORLD_SIZE,
          score: Math.floor(player.totalMass),
          cells: player.cells.length
        });
        console.log('Partida reanudada:', oldId, '->', socket.id, 'células:', player.cells.length);
      } else {
        socket.emit('resume_failed', { reason: 'no hay partida para reanudar' });
      }
    });

    // Crear un centinela (busca power-ups y los lleva al jugador)
    socket.on('spawnSentinel', () => {
      const game = getGame(socket);
      const player = game.players.get(socket.id);
      if (!player) return;
          const s = game.addSentinel(player);
          if (!s) {
            // No se pudo crear: hay uno activo o el enfriamiento sigue activo
            socket.emit('sentinel_status', {
              cooldown: Math.max(0, player.sentinelCooldown - Date.now())
            });
            return;
          }
          console.log('Centinela creado para:', socket.id);
        });

    // Salir al menú: eliminar al jugador del juego (sin esperar desconexión)
    socket.on('leave', () => {
      const game = getGame(socket);
      const player = game.players.get(socket.id);
      // Registrar el cooldown de reentrada (2 min) para que no pueda volver
      // a entrar a la misma sala inmediatamente
      if (player && player.username) {
        game.markPlayerLeft(player.username);
        console.log('Jugador salió al menú (cooldown 2min):', player.username, 'sala:', socket.data.room);
      }
      game.removePlayer(socket.id);
      game.syncBots();
      console.log('Jugador salió al menú:', socket.id);
    });

  // Confirmar la salida por puerta (el jugador aceptó salir de la partida)
      socket.on('confirmExit', () => {
        const game = getGame(socket);
        const player = game.players.get(socket.id);
        if (!player) return;
        game.confirmExit(player);
        console.log('Salida confirmada:', socket.id, 'sala:', socket.data.room);
      });

      // Cancelar la salida por puerta (el jugador rechazó salir)
      socket.on('cancelExit', () => {
        const game = getGame(socket);
        const player = game.players.get(socket.id);
        if (!player) return;
        game.cancelExit(player);
        console.log('Salida cancelada:', socket.id);
      });

    socket.on('disconnect', () => {
      const game = getGame(socket);
      game.removePlayer(socket.id);
      // Si ya no hay jugadores en práctica, eliminar los bots
      game.syncBots();
      console.log('Cliente desconectado:', socket.id);
    });
});

const PORT = process.env.PORT || CONFIG.PORT;
server.listen(PORT, () => {
  console.log(`Servidor agar.io escuchando en http://localhost:${PORT}`);
});

// Iniciar el bot de Telegram (polling de comandos y botones)
tg.startBot();