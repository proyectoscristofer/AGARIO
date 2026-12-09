// Envío de correos con Nodemailer (Gmail SMTP).
// Configuración por variables de entorno:
//   EMAIL_USER = tu correo Gmail (remitente)
//   EMAIL_PASS = "app password" de Gmail (16 caracteres, sin espacios)
//   APP_URL    = URL pública del juego (para el enlace de restauración)

const nodemailer = require('nodemailer');

const EMAIL_USER = process.env.EMAIL_USER || '';
const EMAIL_PASS = process.env.EMAIL_PASS || '';
const APP_URL = process.env.APP_URL || 'http://localhost:3000';

let transporter = null;

function getTransporter() {
  if (!EMAIL_USER || !EMAIL_PASS) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: EMAIL_USER, pass: EMAIL_PASS }
    });
  }
  return transporter;
}

// Enviar el correo de restauración de contraseña
async function sendPasswordResetEmail(toEmail, token) {
  const tr = getTransporter();
  if (!tr) {
    console.error('[MAIL] EMAIL_USER/EMAIL_PASS no configurados');
    return { ok: false, error: 'Correo no configurado en el servidor' };
  }
  const resetUrl = APP_URL + '/reset-password.html?token=' + encodeURIComponent(token);
  try {
    await tr.sendMail({
      from: '"AGAR.IO-CASH" <' + EMAIL_USER + '>',
      to: toEmail,
      subject: 'Restaura tu contraseña - AGAR.IO-CASH',
      html:
        '<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;border:1px solid #e0e0e0;border-radius:12px">' +
        '<h2 style="color:#1971c2;margin:0 0 12px">🔐 Restaura tu contraseña</h2>' +
        '<p style="color:#333;line-height:1.5">Recibimos una solicitud para restaurar tu contraseña. ' +
        'Haz clic en el botón para crear una nueva. Este enlace expira en <b>30 minutos</b>.</p>' +
        '<a href="' + resetUrl + '" style="display:inline-block;margin:16px 0;padding:12px 24px;background:#1971c2;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Restaurar contraseña</a>' +
        '<p style="color:#888;font-size:12px">Si no solicitaste esto, ignora este correo.</p>' +
        '</div>'
    });
    return { ok: true };
  } catch (e) {
    console.error('[MAIL] Error enviando correo:', e.message || e);
    return { ok: false, error: 'No se pudo enviar el correo' };
  }
}

module.exports = { sendPasswordResetEmail };
