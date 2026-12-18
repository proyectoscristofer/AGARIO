// telegram.js - Notificaciones de recargas por Telegram
// Envía un mensaje al bot de Telegram cuando ocurre una recarga.
// Configuración (variables de entorno):
//   TELEGRAM_BOT_TOKEN = token del bot (de @BotFather)
//   TELEGRAM_CHAT_ID    = id del chat/administrador que recibe las notificaciones
//
// Uso: const tg = require('./telegram');
//      await tg.notifyRechargeCreated({ username, amount, method, ref });
//      await tg.notifyRechargeApproved({ username, amount, method, balance });

const TELEGRAM_API = 'https://api.telegram.org/bot';
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';

// Enviar un mensaje de texto al chat configurado. Devuelve true si se envió.
async function sendMessage(text) {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.warn('[TG] Falta TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID. No se envió la notificación.');
    return false;
  }
  try {
    const url = `${TELEGRAM_API}${BOT_TOKEN}/sendMessage`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: CHAT_ID,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true
      })
    });
    if (!res.ok) {
      const body = await res.text();
      console.error('[TG] Error enviando mensaje:', res.status, body.slice(0, 200));
      return false;
    }
    return true;
  } catch (e) {
    console.error('[TG] Error al conectar con Telegram:', e.message);
    return false;
  }
}

// Formatear fecha legible (hora local de Venezuela, UTC-4)
function fmtDate(ts) {
  const local = new Date((ts || Date.now()) - 4 * 3600 * 1000);
  return local.toLocaleString('es-VE', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
}

function fmtMoney(amount) {
  return Number(amount || 0).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Notificación cuando se CREA una recarga.
// Incluye botones flotantes (inline) para aprobar o rechazar directamente.
async function notifyRechargeCreated(r) {
  const { id, username, amount, method, ref, currency, kind } = r || {};
  const cur = currency || (method && method.startsWith('usdt') ? 'USDT' : 'Bs');
  const k = kind || (method && method.startsWith('usdt') ? 'crypto' : 'bs');
  const texto =
    '🆕 <b>NUEVA RECARGA SOLICITADA</b>\n' +
    '━━━━━━━━━━━━━━\n' +
    '👤 Usuario: <b>' + String(username || '?') + '</b>\n' +
    '💰 Monto: <b>' + fmtMoney(amount) + ' ' + cur + '</b>\n' +
    '💳 Método: ' + (method ? String(method).toUpperCase() : 'Pago móvil') + '\n' +
    (ref ? '🧾 Referencia: ' + String(ref) + '\n' : '') +
      '🕐 ' + fmtDate(Date.now());
    // Botones flotantes para aprobar/rechazar (solo recargas Bs por pago móvil;
    // las cripto se confirman manualmente con txid en el panel)
    if (k === 'bs' && id) {
      return sendMessageWithButtons(texto + '\n\n👇 Elige una acción:', [[
        { text: '✅ Aprobar', callback_data: 'aprove:bs:' + id },
        { text: '❌ Rechazar', callback_data: 'reject:bs:' + id }
      ]]);
    }
    return sendMessage(texto + '\n\n⚠️ Revisa en el panel admin.');
  }

// Notificación cuando se APRUEBA/confirma una recarga
async function notifyRechargeApproved(r) {
  const { username, amount, method, currency, balance } = r || {};
  const cur = currency || (method && method.startsWith('usdt') ? 'USDT' : 'Bs');
  const bal = balance || {};
  const texto =
    '✅ <b>RECARGA APROBADA</b>\n' +
    '━━━━━━━━━━━━━━\n' +
    '👤 Usuario: <b>' + String(username || '?') + '</b>\n' +
    '💰 Monto: <b>' + fmtMoney(amount) + ' ' + cur + '</b>\n' +
    '💳 Método: ' + (method ? String(method).toUpperCase() : 'Pago móvil') + '\n' +
    '🕐 ' + fmtDate(Date.now()) +
    '\n\nSaldo actual: ' + fmtMoney(bal.bsBalance || 0) + ' Bs / ' + fmtMoney(bal.usdtBalance || 0) + ' USDT';
  await sendMessage(texto);
}

// Obtener la geolocalización (país) de una IP usando ip-api.com (gratis, sin clave).
// Devuelve { country, countryCode, region, city, ok } o null si falla.
async function getLocationFromIp(ip) {
  if (!ip) return null;
  // Ignorar IPs locales/proxies que ip-api no puede resolver
  const clean = String(ip).replace('::ffff:', '').trim();
  if (clean === '127.0.0.1' || clean === '::1' || clean === 'localhost') {
    return { country: 'Local', countryCode: 'LO', region: '', city: '', ok: true };
  }
  try {
    const url = 'http://ip-api.com/json/' + encodeURIComponent(clean) + '?fields=status,country,countryCode,regionName,city,query';
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const j = await res.json();
    if (j && j.status === 'success') {
      return {
        ip: clean,
        country: j.country || '',
        countryCode: j.countryCode || '',
        region: j.regionName || '',
        city: j.city || '',
        ok: true
      };
    }
    return null;
  } catch (e) {
    console.warn('[TG] Error geolocalizando IP:', e.message);
    return null;
  }
}

// Notificación cuando un usuario se registra
async function notifyUserRegistered(r) {
  const { username, email, ip, geo } = r || {};
  const loc = geo || (await getLocationFromIp(ip));
  const pais = loc ? (loc.country || 'Desconocido') : 'Desconocido';
  const bandera = loc && loc.countryCode ? String(loc.countryCode).toUpperCase().replace(/./g, c => String.fromCodePoint(127397 + c.charCodeAt(0))) : '🌐';
  const ciudad = loc && loc.city ? loc.city : '';
  const texto =
    '🆕 <b>NUEVO USUARIO REGISTRADO</b>\n' +
    '━━━━━━━━━━━━━━\n' +
    '👤 Usuario: <b>' + String(username || '?') + '</b>\n' +
    '📧 Correo: ' + String(email || '—') + '\n' +
    '🌍 País: ' + bandera + ' ' + pais + (ciudad ? ' (' + ciudad + ')' : '') + '\n' +
    '📍 IP: <code>' + (loc && loc.ip ? loc.ip : String(ip || '—')) + '</code>\n' +
    '🕐 ' + fmtDate(Date.now());
  await sendMessage(texto);
}

// Enviar un mensaje de prueba (para verificar la configuración)
async function sendTest() {
  return sendMessage('🔔 <b>Bot de recargas AGAR.IO-CASH conectado.</b>\nLas notificaciones de recargas llegarán aquí.');
}

// ---------- Bot interactivo (comandos + botones inline) ----------
// Permite al admin ver las recargas pendientes y aprobarlas/rechazarlas
// directamente desde Telegram.

// Enviar mensaje con teclado inline (botones)
async function sendMessageWithButtons(text, buttons) {
  if (!BOT_TOKEN || !CHAT_ID) return false;
  try {
    const res = await fetch(`${TELEGRAM_API}${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: CHAT_ID,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: buttons }
      })
    });
      if (!res.ok) {
        const body = await res.text();
        console.error('[TG] Error botones:', res.status, body.slice(0, 300));
        return false;
      }
      return true;
    } catch (e) {
      console.error('[TG] Error enviando mensaje con botones:', e.message);
      return false;
    }
  }

// Responder a un callback_query (click en botón inline)
async function answerCallback(callbackQueryId, text) {
  if (!BOT_TOKEN) return;
  try {
    await fetch(`${TELEGRAM_API}${BOT_TOKEN}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackQueryId, text: text || '' })
    });
  } catch (e) { /* ignorar */ }
}

// Menú principal con botones flotantes (diseño llamativo)
async function showMenu(chatId) {
  const text =
    '🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n' +
    '<b>🍀 AGAR.IO-CASH</b>\n' +
    '<i>Panel de administración</i>\n' +
    '🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n\n' +
    '🎛 <b>Menú principal</b>\n' +
    '👇 Elige una opción:';
  const buttons = [
    [
      { text: '💳 Recargas pendientes', callback_data: 'menu:recargas' },
      { text: '📊 Estadísticas', callback_data: 'menu:stats' }
    ],
    [
      { text: '👥 Nuevos registros', callback_data: 'menu:registros' },
      { text: '📈 Rendimiento', callback_data: 'menu:rendimiento' }
    ],
    [
      { text: '🔄 Actualizar recargas', callback_data: 'menu:actualizar' }
    ]
  ];
  return sendMessageWithButtons(text, buttons);
}

// Listar recargas pendientes con botones de aprobar/rechazar + menú
async function listRecharges(chatId) {
  const auth = require('./auth');
  const res = await auth.getPendingRecharges();
  const list = res && res.list ? res.list : [];
  if (list.length === 0) {
    return sendMessageWithButtons('🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n<b>💳 RECARGAS</b>\n🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n\n✅ No hay recargas pendientes.\nTodo está al día.', [
      [{ text: '🏠 Menú principal', callback_data: 'menu:inicio' }]
    ]);
  }
  let text =
    '🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n' +
    '<b>💳 RECARGAS PENDIENTES</b>\n' +
    '🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n\n' +
    '⏳ <b>' + list.length + '</b> esperando revisión:\n━━━━━━━━━━━━━━\n';
  const buttons = [];
  list.slice(0, 10).forEach((r, i) => {
    text += '\n' + (i + 1) + '. 👤 <b>' + String(r.username) + '</b>\n' +
      '    💰 <b>' + fmtMoney(r.amount) + ' Bs</b>' +
      (r.ref ? '\n    🧾 Ref: <code>' + String(r.ref) + '</code>' : '') + '\n' +
      '    🕐 ' + fmtDate(r.createdAt);
    buttons.push([
      { text: '✅ Aprobar', callback_data: 'aprove:bs:' + r.id },
      { text: '❌ Rechazar', callback_data: 'reject:bs:' + r.id }
    ]);
  });
  if (list.length > 10) text += '\n\n… y ' + (list.length - 10) + ' más.';
  text += '\n\n👇 Toca un botón para cada recarga:';
  buttons.push([{ text: '🏠 Menú principal', callback_data: 'menu:inicio' }]);
  return sendMessageWithButtons(text, buttons);
}

// Estadísticas rápidas del servidor (usuarios, recargas, rendimiento)
async function showStats(chatId) {
  const auth = require('./auth');
  const res = await auth.getServerStats();
  const st = (res && res.stats) || {};
  const p = await auth.getPerformanceAccount();
  const perf = (p && p.account) || {};
  const text =
    '🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n' +
    '<b>📊 ESTADÍSTICAS</b>\n' +
    '🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n\n' +
    '👥 Usuarios: <b>' + (st.users || 0) + '</b>\n' +
    '💳 Recargas totales: <b>' + (st.recharges || 0) + '</b>\n' +
    '⏳ Pendientes: <b>' + (st.pendingRecharges || 0) + '</b>\n' +
    '✅ Aprobadas: <b>' + (st.approvedRecharges || 0) + '</b>\n\n' +
    '💰 Total Bs acreditados: <b>' + fmtMoney(st.totalBsPaid || 0) + ' Bs</b>\n' +
    '💵 Total USDT acreditados: <b>' + fmtMoney(st.totalUsdtPaid || 0) + ' USDT</b>\n\n' +
    '──────────────\n' +
    '<b>📈 RENDIMIENTO</b>\n' +
    '🤖 Comido por bots: <b>' + fmtMoney(perf.byBotsBs || 0) + ' Bs / ' + fmtMoney(perf.byBotsUsdt || 0) + ' USDT</b>\n' +
    '🔴 Zona roja: <b>' + fmtMoney(perf.byZoneBs || 0) + ' Bs / ' + fmtMoney(perf.byZoneUsdt || 0) + ' USDT</b>\n' +
    '💀 Bot kills: <b>' + (perf.botKills || 0) + '</b> | Zona kills: <b>' + (perf.zoneKills || 0) + '</b>';
  return sendMessageWithButtons(text, [
    [
      { text: '💳 Recargas', callback_data: 'menu:recargas' },
      { text: '🏠 Menú principal', callback_data: 'menu:inicio' }
    ]
  ]);
}

// Últimos registros de usuarios con país
async function showRegistros(chatId) {
  const auth = require('./auth');
  const snap = await auth.getRecentRegistrations && auth.getRecentRegistrations();
  if (!snap || !snap.list || snap.list.length === 0) {
    return sendMessageWithButtons('🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n<b>👥 NUEVOS REGISTROS</b>\n🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n\nAún no hay registros recientes.', [
      [{ text: '🏠 Menú principal', callback_data: 'menu:inicio' }]
    ]);
  }
  let text =
    '🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n' +
    '<b>👥 NUEVOS REGISTROS</b>\n' +
    '🟢🟢🟢🟢🟢🟢🟢🟢🟢🟢\n\n';
  snap.list.slice(0, 10).forEach((u, i) => {
    const bandera = String(u.country || '').trim() ? '🌍' : '❓';
    text += (i + 1) + '. 👤 <b>' + String(u.username) + '</b>\n' +
      '    ' + bandera + ' ' + (u.country || 'Desconocido') + '\n' +
      '    🕐 ' + fmtDate(u.createdAt) + '\n';
  });
  return sendMessageWithButtons(text, [
    [{ text: '🏠 Menú principal', callback_data: 'menu:inicio' }]
  ]);
}

// Editar un mensaje (para quitar botones tras accionar)
async function editMessageText(chatId, messageId, text) {
  if (!BOT_TOKEN) return;
  try {
    await fetch(`${TELEGRAM_API}${BOT_TOKEN}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML' })
    });
  } catch (e) { /* ignorar */ }
}

// Procesar un callback de botón inline (aprobar/rechazar)
async function handleCallback(chatId, messageId, callbackData) {
  const auth = require('./auth');
  try {
      // Navegación del menú principal
      if (callbackData.startsWith('menu:')) {
        const action = callbackData.slice('menu:'.length);
        if (action === 'recargas') return listRecharges(chatId);
        if (action === 'stats') return showStats(chatId);
        if (action === 'registros') return showRegistros(chatId);
        if (action === 'rendimiento') return showStats(chatId);
        if (action === 'actualizar') return listRecharges(chatId);
        // action === 'inicio' o cualquier otro
        return showMenu(chatId);
      }
      if (callbackData.startsWith('aprove:') || callbackData.startsWith('reject:')) {
      const isApprove = callbackData.startsWith('aprove:');
      // Formato: aprove:bs:<id> o aprove:<id> (compat)
      const parts = callbackData.split(':');
      const id = parts[parts.length - 1];
      if (isApprove) {
        const res = await auth.approveRecharge(id);
            if (res && res.ok) {
              // Acreditar saldo ya lo hace approveRecharge; notificar el detalle
              await editMessageText(chatId, messageId,
                '✅ <b>Recarga aprobada</b>\n👤 ' + String(res.username) + '\n💰 ' + fmtMoney(res.amount) + ' Bs\nNuevo saldo: ' + fmtMoney((res.balance && res.balance.bsBalance) || 0) + ' Bs');
              // Notificación de aprobación
              await notifyRechargeApproved({ username: res.username, amount: res.amount, method: 'Pago móvil', currency: 'Bs', balance: res.balance });
            } else {
              await editMessageText(chatId, messageId, '⚠️ No se pudo aprobar: ' + String((res && res.error) || 'error'));
            }
          } else {
            const res = await auth.rejectRecharge(id);
            if (res && res.ok) {
              await editMessageText(chatId, messageId, '❌ <b>Recarga rechazada</b>\n👤 ' + String(res.username));
            } else {
              await editMessageText(chatId, messageId, '⚠️ No se pudo rechazar: ' + String((res && res.error) || 'error'));
            }
      }
    }
  } catch (e) {
    console.error('[TG] Error en callback:', e.message);
  }
}

// Loop de polling: escucha comandos y botones del admin
let pollingStarted = false;
let offset = 0;
async function pollingLoop() {
  if (!BOT_TOKEN) return;
  try {
    const url = `${TELEGRAM_API}${BOT_TOKEN}/getUpdates?timeout=30&offset=${offset}`;
    const res = await fetch(url);
    if (res.ok) {
      const j = await res.json();
      if (j.ok && j.result) {
        for (const upd of j.result) {
          offset = (upd.update_id || 0) + 1;
          // Comandos de texto
          const msg = upd.message;
          if (msg && String(msg.text || '').startsWith('/')) {
            const cmd = String(msg.text).split(' ')[0];
            const chatId = msg.chat && msg.chat.id;
            if (!chatId) continue;
                      if (cmd === '/recargas' || cmd === '/recharges') {
              await listRecharges(chatId);
                      } else if (cmd === '/menu' || cmd === '/start') {
                        await showMenu(chatId);
                      }
                    }
          // Botones inline
          const cb = upd.callback_query;
          if (cb && cb.data) {
            const chatId = cb.message && cb.message.chat && cb.message.chat.id;
            const messageId = cb.message && cb.message.message_id;
            await answerCallback(cb.id, 'Procesando…');
            if (chatId) await handleCallback(chatId, messageId, cb.data);
          }
        }
      }
    }
  } catch (e) {
    console.error('[TG] Error en polling:', e.message);
  } finally {
    setTimeout(pollingLoop, 1000);
  }
}

// Iniciar el bot interactivo (loop de polling). Idempotente.
function startBot() {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.warn('[TG] No se inicia polling: falta token o chat id.');
    return;
  }
  if (pollingStarted) return;
  pollingStarted = true;
  console.log('[TG] Bot interactivo iniciado (polling).');
  pollingLoop();
}

// Enviar un mensaje de prueba (para verificar la configuración)
async function sendTest() {
  return sendMessage('🔔 <b>Bot de recargas AGAR.IO-CASH conectado.</b>\nLas notificaciones de recargas llegarán aquí.');
}

module.exports = { sendMessage, notifyRechargeCreated, notifyRechargeApproved, notifyUserRegistered, getLocationFromIp, listRecharges, showMenu, showStats, showRegistros, startBot, sendTest };