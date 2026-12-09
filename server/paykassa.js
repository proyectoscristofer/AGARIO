// Integración con Paykassa.pro (SCI - Smart Checkout Interface)
// Para recargas de USDT (BEP20/TRC20) y BTC.
// Configuración por variables de entorno:
//   PAYKASSA_SCI_ID  = ID de comerciante SCI
//   PAYKASSA_SCI_KEY = Clave secreta SCI
//   PAYKASSA_TEST    = '1' para modo prueba

const https = require('https');
const crypto = require('crypto');

const SCI_URL = 'https://paykassa.app/sci/0.4/index.php';
const SCI_ID = process.env.PAYKASSA_SCI_ID || '';
const SCI_KEY = process.env.PAYKASSA_SCI_KEY || '';
const IS_TEST = process.env.PAYKASSA_TEST === '1';

// Sistemas soportados por Paykassa
const SYSTEMS = {
  'usdt-bep20': { system: '31', currency: 'USDT', label: 'USDT BEP20' },
  'usdt-trc20': { system: '30', currency: 'USDT', label: 'USDT TRC20' },
  'btc': { system: '11', currency: 'BTC', label: 'BTC' }
};

function postSCI(params) {
  return new Promise((resolve) => {
    const body = new URLSearchParams(params).toString();
    const req = https.request(SCI_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body)
      }
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { resolve({ error: true, message: 'Respuesta inválida de Paykassa' }); }
      });
    });
    req.on('error', (e) => resolve({ error: true, message: e.message }));
    req.write(body);
    req.end();
  });
}

// Crear una orden de pago (devuelve URL de pago o dirección cripto)
async function createOrder({ orderId, amount, method, comment }) {
  const sys = SYSTEMS[method];
  if (!sys) return { ok: false, error: 'Método de pago no soportado' };
  if (!SCI_ID || !SCI_KEY) return { ok: false, error: 'Paykassa no configurado en el servidor' };

  const params = {
    func: 'sci_create_order',
    sci_id: SCI_ID,
    sci_key: SCI_KEY,
    order_id: String(orderId),
    amount: String(amount),
    currency: sys.currency,
    system: sys.system,
    comment: comment || '',
    paid_commission: 'shop',
    phone: 'false',
    test: IS_TEST ? '1' : '0'
  };

  const res = await postSCI(params);
  if (res.error) return { ok: false, error: res.message || 'Error de Paykassa' };
  const d = res.data || {};
  return {
    ok: true,
    url: d.url || null,
    invoice: d.invoice || null,
    method: d.method || null,
    params: d.params || null
  };
}

// Confirmar una orden de pago (verificar si fue pagada)
async function confirmOrder({ orderId, invoiceId }) {
  if (!SCI_ID || !SCI_KEY) return { ok: false, error: 'Paykassa no configurado' };
  const params = {
    func: 'sci_confirm_order',
    sci_id: SCI_ID,
    sci_key: SCI_KEY,
    order_id: String(orderId),
    invoice_id: String(invoiceId || ''),
    test: IS_TEST ? '1' : '0'
  };
  const res = await postSCI(params);
  if (res.error) return { ok: false, error: res.message || 'Error de Paykassa' };
  const d = res.data || {};
  return {
    ok: true,
    status: d.status || 'waiting', // success | waiting | error
    amount: d.amount || 0,
    currency: d.currency || '',
    txid: d.txid || ''
  };
}

// Generar dirección de pago (para QR) [sci_create_order_get_data]
async function generateAddress({ orderId, amount, method, comment }) {
  const sys = SYSTEMS[method];
  if (!sys) return { ok: false, error: 'Método de pago no soportado' };
  if (!SCI_ID || !SCI_KEY) return { ok: false, error: 'Paykassa no configurado en el servidor' };

  const params = {
    func: 'sci_create_order_get_data',
    sci_id: SCI_ID,
    sci_key: SCI_KEY,
    order_id: String(orderId),
    amount: String(amount),
    currency: sys.currency,
    system: sys.system,
    comment: comment || '',
    paid_commission: 'shop',
    phone: 'false',
    test: IS_TEST ? '1' : '0'
  };

  const res = await postSCI(params);
  if (res.error) return { ok: false, error: res.message || 'Error de Paykassa' };
  const d = res.data || {};
  return {
    ok: true,
    invoiceId: d.invoice_id || null,
    status: d.status || 'waiting',
    orderId: d.order_id || orderId,
    wallet: d.wallet || null, // dirección de pago para el QR
    amount: d.amount || amount,
    currency: d.currency || sys.currency
  };
}

// Verificar firma de un webhook de Paykassa
// Paykassa firma con MD5 de los parámetros (ordenados) + la clave SCI
function verifyWebhookSignature(body, signature) {
  if (!signature) return false;
  try {
    // Ordenar las claves alfabéticamente y concatenar clave=valor
    const keys = Object.keys(body).filter((k) => k !== 'signature').sort();
    const str = keys.map((k) => k + '=' + body[k]).join('&');
    const expected = crypto.createHash('md5').update(str + SCI_KEY).digest('hex');
    return expected === String(signature).toLowerCase();
  } catch (e) {
    console.error('[PAYKASSA] Error verificando firma:', e.message || e);
    return false;
  }
}

module.exports = { createOrder, confirmOrder, generateAddress, verifyWebhookSignature, SYSTEMS };
