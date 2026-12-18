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

// Notificación cuando se CREA una recarga
async function notifyRechargeCreated(r) {
  const { username, amount, method, ref, currency } = r || {};
  const cur = currency || (method && method.startsWith('usdt') ? 'USDT' : 'Bs');
  const texto =
    '🆕 <b>NUEVA RECARGA SOLICITADA</b>\n' +
    '━━━━━━━━━━━━━━\n' +
    '👤 Usuario: <b>' + String(username || '?') + '</b>\n' +
    '💰 Monto: <b>' + fmtMoney(amount) + ' ' + cur + '</b>\n' +
    '💳 Método: ' + (method ? String(method).toUpperCase() : 'Pago móvil') + '\n' +
    (ref ? '🧾 Referencia: ' + String(ref) + '\n' : '') +
    '🕐 ' + fmtDate(Date.now()) +
    '\n\n⚠️ Revisa y aprueba en el panel admin.';
  await sendMessage(texto);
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

// Enviar un mensaje de prueba (para verificar la configuración)
async function sendTest() {
  return sendMessage('🔔 <b>Bot de recargas AGAR.IO-CASH conectado.</b>\nLas notificaciones de recargas llegarán aquí.');
}

module.exports = { sendMessage, notifyRechargeCreated, notifyRechargeApproved, sendTest };