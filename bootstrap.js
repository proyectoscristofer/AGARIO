// bootstrap.js - Carga .env y arranca el servidor
// Uso en el VPS: pm2 start bootstrap.js --name agario --time
// El .env contiene FIREBASE_SERVICE_ACCOUNT con comillas escapadas (\" y \n),
// por lo que no se puede cargar con `source` en bash. Este script lo parsea.
const fs = require('fs');
const path = require('path');

// Leer .env manualmente (el JSON tiene comillas escapadas)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const content = fs.readFileSync(envPath, 'utf8');
  // Cargar FIREBASE_SERVICE_ACCOUNT (JSON con comillas escapadas)
  const match = content.match(/^FIREBASE_SERVICE_ACCOUNT=(.*)$/m);
  if (match) {
    // Desescapar SOLO las comillas (\" -> "), mantener \n como escape JSON
    let json = match[1].trim();
    json = json.replace(/\\"/g, '"');
    process.env.FIREBASE_SERVICE_ACCOUNT = json;
    console.log('[BOOT] FIREBASE_SERVICE_ACCOUNT cargada (' + json.length + ' chars)');
    // Validar que sea JSON valido
    try {
      JSON.parse(json);
      console.log('[BOOT] JSON valido');
    } catch (e) {
      console.error('[BOOT] JSON invalido:', e.message);
    }
  }
  // Cargar el resto de variables simples (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, etc.)
  for (const line of content.split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (!m) continue;
    const key = m[1];
    if (process.env[key] !== undefined) continue; // no sobreescribir
    if (key === 'FIREBASE_SERVICE_ACCOUNT') continue; // ya cargada arriba
    process.env[key] = m[2].trim();
  }
}

// Arrancar el servidor
require('./server/index.js');