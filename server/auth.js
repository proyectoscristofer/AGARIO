// Sistema de registro de usuarios basado en Firestore (persistente).
// Almacena usuarios con nombre, hash de contraseña y saldo (BS y USDT).

const crypto = require('crypto');
const { db } = require('./firebase');
const { sendPasswordResetEmail } = require('./mailer');

const USERS_COLLECTION = 'users';
const RESET_TOKENS_COLLECTION = 'reset_tokens';
const PAYMENT_METHODS_COLLECTION = 'payment_methods';
const PERFORMANCE_COLLECTION = 'performance';

// Usuarios administradores (pueden aprobar recargas)
const ADMIN_USERNAMES = ['admin', 'cristofer'];

// Si Firebase no está disponible, devolver error
function dbUnavailable() {
  return { ok: false, error: 'Base de datos no disponible' };
}

// Hash de contraseña con salt
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return salt + ':' + hash;
}

function verifyPassword(password, stored) {
  if (!stored) return false;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, hash] = parts;
  const test = crypto.scryptSync(password, salt, 64).toString('hex');
  return test === hash;
}

// Registrar un nuevo usuario
async function register(username, password, email, ip, country) {
  username = String(username || '').trim().slice(0, 16);
  if (!username) return { ok: false, error: 'Nombre requerido' };
  if (!password || String(password).length < 4) {
    return { ok: false, error: 'La contraseña debe tener al menos 4 caracteres' };
  }
  email = String(email || '').trim().slice(0, 64);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Correo electrónico inválido' };
  }
    if (!db) return dbUnavailable();
    try {
      const ref = db.collection(USERS_COLLECTION).doc(username);
    const doc = await ref.get();
    if (doc.exists) return { ok: false, error: 'El usuario ya existe' };
    await ref.set({
      password: hashPassword(String(password)),
      email,
      createdAt: Date.now(),
      ip: String(ip || '').slice(0, 45),
      country: String(country || '').slice(0, 60),
      bestScore: 0,
      bsBalance: 0,
      usdtBalance: 0,
      isAdmin: false
    });
    return { ok: true, user: { username, email, bestScore: 0, bsBalance: 0, usdtBalance: 0, isAdmin: false } };
  } catch (e) {
    console.error('[AUTH] Error registrando:', e);
    return { ok: false, error: 'Error del servidor al registrar' };
  }
}

// Iniciar sesión
async function login(username, password) {
  username = String(username || '').trim().slice(0, 16);
    if (!db) return dbUnavailable();
    try {
      const ref = db.collection(USERS_COLLECTION).doc(username);
      const doc = await ref.get();
      if (!doc.exists) return { ok: false, error: 'Usuario no encontrado' };
    const u = doc.data();
    if (!verifyPassword(String(password), u.password)) {
      return { ok: false, error: 'Contraseña incorrecta' };
    }
    return {
      ok: true,
      user: {
        username,
        bestScore: u.bestScore || 0,
        bsBalance: u.bsBalance || 0,
        usdtBalance: u.usdtBalance || 0,
        isAdmin: !!(u.isAdmin || ADMIN_USERNAMES.includes(username))
      }
    };
  } catch (e) {
    console.error('[AUTH] Error en login:', e);
    return { ok: false, error: 'Error del servidor al iniciar sesión' };
  }
}

// Login con Google: busca por email, vincula o crea usuario
async function googleLogin(email, username, googleUid, ip, country) {
  email = String(email || '').trim().toLowerCase().slice(0, 64);
  if (!email) return { ok: false, error: 'Correo requerido' };
  if (!db) return dbUnavailable();
  try {
    // Buscar si existe un usuario con ese email
    const snap = await db.collection(USERS_COLLECTION)
      .where('email', '==', email)
      .limit(1)
      .get();

    let usernameToUse = '';
    if (!snap.empty) {
      // Existe: vincular con el email (mantener saldo)
      usernameToUse = snap.docs[0].id;
      const ref = db.collection(USERS_COLLECTION).doc(usernameToUse);
      await ref.update({ googleUid: googleUid || '' });
    } else {
      // No existe: crear usuario con el nombre de Google
      usernameToUse = String(username || '').slice(0, 16);
      if (!usernameToUse) usernameToUse = 'user_' + Math.floor(Math.random() * 99999);
      // Asegurar que el username no exista
      const existing = await db.collection(USERS_COLLECTION).doc(usernameToUse).get();
      if (existing.exists) {
        usernameToUse = usernameToUse + '_' + Math.floor(Math.random() * 999);
      }
      await db.collection(USERS_COLLECTION).doc(usernameToUse).set({
        email,
        googleUid: googleUid || '',
        createdAt: Date.now(),
              ip: String(ip || '').slice(0, 45),
              country: String(country || '').slice(0, 60),
              bestScore: 0,
              bsBalance: 0,
              usdtBalance: 0,
              isAdmin: false
            });
                  // Indicar que se creó un usuario nuevo (para notificar en Telegram)
                  return {
                    ok: true,
                    isNew: true,
                    user: {
                      username: usernameToUse,
                      email,
                      bestScore: 0,
                      bsBalance: 0,
                      usdtBalance: 0,
                      isAdmin: false
                    }
                  };
          }

    // Obtener los datos del usuario
    const userDoc = await db.collection(USERS_COLLECTION).doc(usernameToUse).get();
    const u = userDoc.data() || {};
    const isAdminUser = !!(u.isAdmin || ADMIN_USERNAMES.includes(usernameToUse));

    return {
      ok: true,
      user: {
        username: usernameToUse,
        email: u.email || email,
        bestScore: u.bestScore || 0,
        bsBalance: u.bsBalance || 0,
        usdtBalance: u.usdtBalance || 0,
        isAdmin: isAdminUser
      }
    };
  } catch (e) {
    console.error('[AUTH] Error en googleLogin:', e);
    return { ok: false, error: 'Error del servidor al iniciar con Google' };
  }
}

// Actualizar mejor puntaje
async function updateBestScore(username, score) {
  if (!username) return;
  if (!db) return;
  try {
    const ref = db.collection(USERS_COLLECTION).doc(username);
    const doc = await ref.get();
    if (!doc.exists) return;
    const u = doc.data();
    if (score > (u.bestScore || 0)) {
      await ref.update({ bestScore: score });
    }
  } catch (e) {
    console.error('[AUTH] Error actualizando bestScore:', e);
  }
}

// Guardar la configuración del HUD del usuario (posiciones/tamaños de botones)
async function saveHudLayout(username, layout) {
  if (!username) return null;
  if (!db) return null;
  try {
    const ref = db.collection(USERS_COLLECTION).doc(username);
    const doc = await ref.get();
    if (!doc.exists) return null;
    await ref.update({ hudLayout: layout || {} });
    return { ok: true };
  } catch (e) {
    console.error('[AUTH] Error guardando hudLayout:', e);
    return null;
  }
}

// Obtener la configuración del HUD del usuario
async function getHudLayout(username) {
  if (!username) return null;
  if (!db) return null;
  try {
    const ref = db.collection(USERS_COLLECTION).doc(username);
    const doc = await ref.get();
    if (!doc.exists) return null;
    const u = doc.data();
    return u.hudLayout || null;
  } catch (e) {
    console.error('[AUTH] Error obteniendo hudLayout:', e);
    return null;
  }
}

// Obtener el saldo (BS y USDT) de un usuario
async function getBalance(username) {
  if (!username) return { bsBalance: 0, usdtBalance: 0 };
  if (!db) return { bsBalance: 0, usdtBalance: 0 };
  try {
    const ref = db.collection(USERS_COLLECTION).doc(username);
    const doc = await ref.get();
    if (!doc.exists) return { bsBalance: 0, usdtBalance: 0 };
    const u = doc.data();
    return { bsBalance: u.bsBalance || 0, usdtBalance: u.usdtBalance || 0 };
  } catch (e) {
    console.error('[AUTH] Error obteniendo saldo:', e);
    return { bsBalance: 0, usdtBalance: 0 };
  }
}

// Sumar saldo (monto positivo o negativo). No deja el saldo en negativo.
async function addBalance(username, bsAmount, usdtAmount) {
  if (!username) return null;
  if (!db) return null;
  try {
    const ref = db.collection(USERS_COLLECTION).doc(username);
    const doc = await ref.get();
    if (!doc.exists) return null;
    const u = doc.data();
    const newBs = Math.max(0, Math.round(((u.bsBalance || 0) + (bsAmount || 0)) * 100) / 100);
    const newUsdt = Math.max(0, Math.round(((u.usdtBalance || 0) + (usdtAmount || 0)) * 100) / 100);
    await ref.update({ bsBalance: newBs, usdtBalance: newUsdt });
    return { bsBalance: newBs, usdtBalance: newUsdt };
  } catch (e) {
    console.error('[AUTH] Error actualizando saldo:', e);
    return null;
  }
}

// ---------- Recargas de saldo (Bs. por pago móvil) ----------
const RECHARGES_COLLECTION = 'recharges';
const CRYPTO_RECHARGES_COLLECTION = 'crypto_recharges';

// Crear una solicitud de recarga (pendiente de aprobación del admin)
async function requestRecharge(username, amount, ref) {
  username = String(username || '').trim().slice(0, 16);
  amount = Math.round((Number(amount) || 0) * 100) / 100;
  ref = String(ref || '').trim().slice(0, 60);
  if (!username) return { ok: false, error: 'Usuario requerido' };
  if (amount < 1) return { ok: false, error: 'Monto mínimo: 1 Bs.' };
  if (!ref) return { ok: false, error: 'Referencia requerida' };
  if (!db) return dbUnavailable();
  try {
    const id = username + '_' + Date.now();
    await db.collection(RECHARGES_COLLECTION).doc(id).set({
      username,
      amount,
      ref,
      status: 'pending', // pending | approved | rejected
      createdAt: Date.now(),
      reviewedAt: null
    });
    return { ok: true, id };
  } catch (e) {
    console.error('[AUTH] Error creando recarga:', e);
    return { ok: false, error: 'Error del servidor al crear la recarga' };
  }
}

// Listar las recargas de un usuario (más recientes primero)
async function getRecharges(username) {
  username = String(username || '').trim().slice(0, 16);
  if (!username) return { list: [] };
  if (!db) return { list: [] };
  try {
    // Sin índice compuesto: traer todas y filtrar/ordenar en memoria
    const snap = await db.collection(RECHARGES_COLLECTION)
      .limit(200)
      .get();
    const list = [];
    snap.forEach((d) => {
      const r = d.data();
      if (r.username !== username) return;
      list.push({
        id: d.id,
        amount: r.amount || 0,
        ref: r.ref || '',
        status: r.status || 'pending',
        createdAt: r.createdAt || 0
      });
    });
    // Ordenar por fecha (más recientes primero)
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return { list: list.slice(0, 20) };
  } catch (e) {
    console.error('[AUTH] Error listando recargas:', e);
    return { list: [] };
  }
}

// Aprobar una recarga: suma el saldo al usuario y marca como aprobada
async function approveRecharge(id) {
  if (!id) return { ok: false, error: 'ID requerido' };
  if (!db) return dbUnavailable();
  try {
    const ref = db.collection(RECHARGES_COLLECTION).doc(String(id));
    const doc = await ref.get();
    if (!doc.exists) return { ok: false, error: 'Recarga no encontrada' };
    const r = doc.data();
    if (r.status === 'approved') return { ok: false, error: 'Ya fue aprobada' };
    if (r.status === 'rejected') return { ok: false, error: 'Ya fue rechazada' };
    // Sumar el saldo en Bs.
    const bal = await addBalance(r.username, r.amount, 0);
    if (!bal) return { ok: false, error: 'No se pudo actualizar el saldo' };
    await ref.update({ status: 'approved', reviewedAt: Date.now() });
    return { ok: true, username: r.username, amount: r.amount, balance: bal };
  } catch (e) {
    console.error('[AUTH] Error aprobando recarga:', e);
    return { ok: false, error: 'Error del servidor al aprobar' };
  }
}

// Rechazar una recarga
async function rejectRecharge(id) {
  if (!id) return { ok: false, error: 'ID requerido' };
  if (!db) return dbUnavailable();
  try {
    const ref = db.collection(RECHARGES_COLLECTION).doc(String(id));
    const doc = await ref.get();
    if (!doc.exists) return { ok: false, error: 'Recarga no encontrada' };
    const r = doc.data();
    if (r.status !== 'pending') return { ok: false, error: 'Solo se pueden rechazar recargas pendientes' };
    await ref.update({ status: 'rejected', reviewedAt: Date.now() });
    return { ok: true, username: r.username };
  } catch (e) {
    console.error('[AUTH] Error rechazando recarga:', e);
    return { ok: false, error: 'Error del servidor al rechazar' };
  }
}

// Listar recargas pendientes (para el panel del admin)
async function getPendingRecharges() {
  if (!db) return { list: [] };
  try {
    // Sin índice compuesto: traer todas y filtrar/ordenar en memoria
    const snap = await db.collection(RECHARGES_COLLECTION)
      .limit(200)
      .get();
    const list = [];
    snap.forEach((d) => {
      const r = d.data();
      if (r.status !== 'pending') return;
      list.push({
        id: d.id,
        username: r.username || '',
        amount: r.amount || 0,
        ref: r.ref || '',
        createdAt: r.createdAt || 0
      });
    });
    // Ordenar por fecha (más antiguas primero)
    list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    return { list: list.slice(0, 50) };
  } catch (e) {
    console.error('[AUTH] Error listando recargas pendientes:', e);
    return { list: [] };
  }
}

// ---------- Restauración de contraseña ----------

// Solicitar restauración: busca el usuario por correo y envía el enlace
async function requestPasswordReset(email) {
  email = String(email || '').trim().toLowerCase().slice(0, 64);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Correo electrónico inválido' };
  }
  if (!db) return dbUnavailable();
  try {
    // Buscar el usuario cuyo correo coincida
    const snap = await db.collection(USERS_COLLECTION)
      .where('email', '==', email)
      .limit(1)
      .get();
    if (snap.empty) {
      // No revelar si el correo existe o no (seguridad)
      return { ok: true };
    }
    const username = snap.docs[0].id;
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + 30 * 60 * 1000; // 30 minutos
    await db.collection(RESET_TOKENS_COLLECTION).doc(token).set({
      username,
      email,
      expiresAt,
      used: false,
      createdAt: Date.now()
    });
    const mailRes = await sendPasswordResetEmail(email, token);
    if (!mailRes.ok) return mailRes;
    return { ok: true };
  } catch (e) {
    console.error('[AUTH] Error solicitando restauración:', e);
    return { ok: false, error: 'Error del servidor al solicitar restauración' };
  }
}

// Validar un token de restauración (sin consumirlo)
async function validateResetToken(token) {
  token = String(token || '');
  if (!token || !db) return { ok: false, error: 'Token inválido' };
  try {
    const ref = db.collection(RESET_TOKENS_COLLECTION).doc(token);
    const doc = await ref.get();
    if (!doc.exists) return { ok: false, error: 'Enlace inválido o ya usado' };
    const t = doc.data();
    if (t.used) return { ok: false, error: 'Enlace ya usado' };
    if (Date.now() > (t.expiresAt || 0)) return { ok: false, error: 'Enlace expirado' };
    return { ok: true, username: t.username };
  } catch (e) {
    console.error('[AUTH] Error validando token:', e);
    return { ok: false, error: 'Error del servidor' };
  }
}

// Restablecer la contraseña usando un token válido
async function resetPassword(token, newPassword) {
  token = String(token || '');
  if (!token || !db) return { ok: false, error: 'Token inválido' };
  if (!newPassword || String(newPassword).length < 4) {
    return { ok: false, error: 'La contraseña debe tener al menos 4 caracteres' };
  }
  try {
    const ref = db.collection(RESET_TOKENS_COLLECTION).doc(token);
    const doc = await ref.get();
    if (!doc.exists) return { ok: false, error: 'Enlace inválido o ya usado' };
    const t = doc.data();
    if (t.used) return { ok: false, error: 'Enlace ya usado' };
    if (Date.now() > (t.expiresAt || 0)) return { ok: false, error: 'Enlace expirado' };
    // Actualizar la contraseña del usuario
    await db.collection(USERS_COLLECTION).doc(t.username).update({
      password: hashPassword(String(newPassword))
    });
    // Marcar el token como usado
    await ref.update({ used: true, usedAt: Date.now() });
    return { ok: true, username: t.username };
  } catch (e) {
    console.error('[AUTH] Error restableciendo contraseña:', e);
    return { ok: false, error: 'Error del servidor al restablecer' };
  }
}

// ---------- Recargas cripto (Paykassa: USDT BEP20/TRC20, BTC) ----------

// Crear una recarga cripto: guarda la orden pendiente y devuelve la URL/dirección de pago
async function createCryptoRecharge(username, amount, method) {
  username = String(username || '').trim().slice(0, 16);
  amount = Math.round((Number(amount) || 0) * 100) / 100;
  method = String(method || '').trim();
  if (!username) return { ok: false, error: 'Usuario requerido' };
  if (amount < 1) return { ok: false, error: 'Monto mínimo: 1' };
  if (!['usdt-bep20', 'usdt-trc20', 'btc'].includes(method)) {
    return { ok: false, error: 'Método de pago no soportado' };
  }
  if (!db) return dbUnavailable();
  try {
    const orderId = username + '_' + Date.now();
    const { generateAddress } = require('./paykassa');
    const order = await generateAddress({ orderId, amount, method, comment: 'Recarga ' + username });
    if (!order.ok) return order;
    await db.collection(CRYPTO_RECHARGES_COLLECTION).doc(orderId).set({
      username,
      amount,
      method,
      orderId,
      invoice: order.invoiceId || '',
      wallet: order.wallet || '',
      status: 'pending', // pending | paid | confirmed
      createdAt: Date.now(),
      paidAt: null
    });
    return { ok: true, orderId, wallet: order.wallet, invoice: order.invoiceId, amount: order.amount, currency: order.currency };
  } catch (e) {
    console.error('[AUTH] Error creando recarga cripto:', e);
    return { ok: false, error: 'Error del servidor al crear la recarga' };
  }
}

// Confirmar una recarga cripto (llamado tras verificar el pago en Paykassa)
async function confirmCryptoRecharge(orderId, txid) {
  orderId = String(orderId || '');
  if (!orderId || !db) return { ok: false, error: 'Orden requerida' };
  try {
    const ref = db.collection(CRYPTO_RECHARGES_COLLECTION).doc(orderId);
    const doc = await ref.get();
    if (!doc.exists) return { ok: false, error: 'Orden no encontrada' };
    const r = doc.data();
    if (r.status === 'confirmed') return { ok: false, error: 'Ya fue confirmada' };
    // Sumar el saldo en USDT
    const bal = await addBalance(r.username, 0, r.amount);
    if (!bal) return { ok: false, error: 'No se pudo actualizar el saldo' };
    await ref.update({ status: 'confirmed', paidAt: Date.now(), txid: txid || '' });
    return { ok: true, username: r.username, amount: r.amount, balance: bal };
  } catch (e) {
    console.error('[AUTH] Error confirmando recarga cripto:', e);
    return { ok: false, error: 'Error del servidor al confirmar' };
  }
}

// Listar recargas cripto de un usuario
async function getCryptoRecharges(username) {
  username = String(username || '').trim().slice(0, 16);
  if (!username || !db) return { list: [] };
  try {
    const snap = await db.collection(CRYPTO_RECHARGES_COLLECTION)
      .where('username', '==', username)
      .limit(50)
      .get();
    const list = [];
    snap.forEach((d) => {
      const r = d.data();
      list.push({
        orderId: r.orderId || d.id,
        amount: r.amount || 0,
        method: r.method || '',
        status: r.status || 'pending',
        createdAt: r.createdAt || 0
      });
    });
    // Ordenar en memoria (más recientes primero) para evitar índice compuesto
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return { list: list.slice(0, 20) };
  } catch (e) {
    console.error('[AUTH] Error listando recargas cripto:', e);
    return { list: [] };
  }
}

// ---------- Métodos de pago (gestionados por admin) ----------
// Se guardan en un único documento 'config' en la colección payment_methods.
// Cada método: { id, type, name, details: {...}, active, createdAt }

async function getPaymentMethods() {
  if (!db) return { list: [] };
  try {
    const doc = await db.collection(PAYMENT_METHODS_COLLECTION).doc('config').get();
    if (!doc.exists) {
      return { list: [] };
    }
    const data = doc.data();
    return { list: Array.isArray(data.methods) ? data.methods : [] };
  } catch (e) {
    console.error('[AUTH] Error obteniendo métodos de pago:', e);
    return { list: [] };
  }
}

async function savePaymentMethods(methods) {
  if (!db) return dbUnavailable();
  try {
    const clean = (Array.isArray(methods) ? methods : []).map((m) => ({
      id: String(m.id || '').slice(0, 40),
      type: String(m.type || 'bs').slice(0, 10),
      name: String(m.name || '').slice(0, 40),
      details: (m.details && typeof m.details === 'object') ? m.details : {},
      active: m.active !== false,
      createdAt: Number(m.createdAt) || Date.now()
    }));
    await db.collection(PAYMENT_METHODS_COLLECTION).doc('config').set({
      methods: clean,
      updatedAt: Date.now()
    });
    return { ok: true, list: clean };
  } catch (e) {
    console.error('[AUTH] Error guardando métodos de pago:', e);
    return { ok: false, error: 'Error del servidor al guardar métodos de pago' };
  }
}

// ---------- Cuenta de rendimiento (dinero que los bots y la zona roja
// le quitan a jugadores reales) ----------
// Se persiste en Firestore para que no se pierda al reiniciar el servidor.

async function getPerformanceAccount() {
  if (!db) return { ok: false, error: 'Base de datos no disponible' };
  try {
    const doc = await db.collection(PERFORMANCE_COLLECTION).doc('account').get();
    const d = doc.exists ? doc.data() : {};
    return {
      ok: true,
      account: {
        bs: Math.round((d.bs || 0) * 100) / 100,
        usdt: Math.round((d.usdt || 0) * 100) / 100,
        byBotsBs: Math.round((d.byBotsBs || 0) * 100) / 100,
        byBotsUsdt: Math.round((d.byBotsUsdt || 0) * 100) / 100,
        byZoneBs: Math.round((d.byZoneBs || 0) * 100) / 100,
        byZoneUsdt: Math.round((d.byZoneUsdt || 0) * 100) / 100,
        botKills: d.botKills || 0,
        zoneKills: d.zoneKills || 0,
        updatedAt: d.updatedAt || 0
      }
    };
  } catch (e) {
    console.error('[AUTH] Error obteniendo cuenta de rendimiento:', e);
    return { ok: false, error: 'Error obteniendo cuenta de rendimiento' };
  }
}

// Sumar dinero a la cuenta de rendimiento.
// kind: 'bot' (un bot comió a un jugador real) o 'zone' (zona roja mató a un jugador real)
async function addPerformance(username, kind, bsAmount, usdtAmount) {
  if (!db) return;
  bsAmount = Math.round((Number(bsAmount) || 0) * 100) / 100;
  usdtAmount = Math.round((Number(usdtAmount) || 0) * 100) / 100;
  if (bsAmount <= 0 && usdtAmount <= 0) return;
  try {
    const ref = db.collection(PERFORMANCE_COLLECTION).doc('account');
    const doc = await ref.get();
    const d = doc.exists ? doc.data() : {};
    const update = {
      bs: Math.round(((d.bs || 0) + bsAmount) * 100) / 100,
      usdt: Math.round(((d.usdt || 0) + usdtAmount) * 100) / 100,
      updatedAt: Date.now()
    };
    if (kind === 'bot') {
      update.byBotsBs = Math.round(((d.byBotsBs || 0) + bsAmount) * 100) / 100;
      update.byBotsUsdt = Math.round(((d.byBotsUsdt || 0) + usdtAmount) * 100) / 100;
      update.botKills = (d.botKills || 0) + 1;
    } else if (kind === 'zone') {
      update.byZoneBs = Math.round(((d.byZoneBs || 0) + bsAmount) * 100) / 100;
      update.byZoneUsdt = Math.round(((d.byZoneUsdt || 0) + usdtAmount) * 100) / 100;
      update.zoneKills = (d.zoneKills || 0) + 1;
    }
    await ref.set(update, { merge: true });
  } catch (e) {
    console.error('[AUTH] Error actualizando cuenta de rendimiento:', e);
  }
}

module.exports = { register, login, googleLogin, updateBestScore, getBalance, addBalance, requestRecharge, getRecharges, approveRecharge, rejectRecharge, getPendingRecharges, requestPasswordReset, validateResetToken, resetPassword, createCryptoRecharge, confirmCryptoRecharge, getCryptoRecharges, saveHudLayout, getHudLayout, getPaymentMethods, savePaymentMethods, getServerStats, getRecentRegistrations, getPerformanceAccount, addPerformance };

// Listar los registros de usuarios más recientes (con país e IP)
async function getRecentRegistrations(limit = 10) {
  if (!db) return { list: [] };
  try {
    const snap = await db.collection(USERS_COLLECTION)
      .limit(500)
      .get();
    const list = [];
    snap.forEach((d) => {
      const u = d.data() || {};
      list.push({
        username: d.id,
        country: u.country || '',
        ip: u.ip || '',
        createdAt: u.createdAt || 0
      });
    });
    // Ordenar por fecha (más recientes primero) y limitar
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return { list: list.slice(0, limit) };
  } catch (e) {
    console.error('[AUTH] Error listando registros:', e);
    return { list: [] };
  }
}

// ---------- Estadísticas del servidor (panel admin) ----------
// Cuenta usuarios, recargas y calcula totales para el panel de administración.
async function getServerStats() {
  if (!db) return { ok: false, error: 'Base de datos no disponible' };
  const stats = {
    users: 0,
    recharges: 0,
    pendingRecharges: 0,
    approvedRecharges: 0,
    rejectedRecharges: 0,
    totalBsRecharged: 0,
    totalUsdtRecharged: 0,
    totalBsPaid: 0, // Bs acreditados por recargas aprobadas
    totalUsdtPaid: 0,
    lastRechargeAt: 0
  };
  try {
    // Contar usuarios
    const usersSnap = await db.collection(USERS_COLLECTION).limit(1000).get();
    stats.users = usersSnap.size;

    // Contar recargas Bs
    const recSnap = await db.collection(RECHARGES_COLLECTION).limit(2000).get();
    recSnap.forEach((d) => {
      const r = d.data();
      stats.recharges++;
      if (r.status === 'pending') stats.pendingRecharges++;
      else if (r.status === 'approved') {
        stats.approvedRecharges++;
        stats.totalBsPaid += (r.amount || 0);
      }
      else if (r.status === 'rejected') stats.rejectedRecharges++;
      if (r.createdAt && r.createdAt > stats.lastRechargeAt) stats.lastRechargeAt = r.createdAt;
    });

    // Contar recargas cripto
    const cryptoSnap = await db.collection(CRYPTO_RECHARGES_COLLECTION).limit(2000).get();
    cryptoSnap.forEach((d) => {
      const r = d.data();
      if (r.status === 'approved') {
        stats.totalUsdtPaid += (r.amount || 0);
      }
    });

    return { ok: true, stats };
  } catch (e) {
    console.error('[AUTH] Error obteniendo estadísticas:', e);
    return { ok: false, error: 'Error obteniendo estadísticas' };
  }
}