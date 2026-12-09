// Inicialización de Firebase Admin para el servidor.
// Credenciales:
//  - En Cloud Run: usa Application Default Credentials (metadata server).
//  - En Render: usa FIREBASE_SERVICE_ACCOUNT (JSON de la service account).
//  - Localmente: usa GOOGLE_APPLICATION_CREDENTIALS o gcloud auth.
const admin = require('firebase-admin');
const { getFirestore } = require('firebase-admin/firestore');

let db = null;

try {
  const apps = typeof admin.getApps === 'function' ? admin.getApps() : (admin.apps || []);
  if (apps.length === 0) {
    let credential = null;

    // En Render: la service account viene como variable de entorno (JSON).
    const saJson = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (saJson) {
      try {
        const sa = JSON.parse(saJson);
        credential = admin.cert(sa);
        console.log('[FB] Usando FIREBASE_SERVICE_ACCOUNT (Render)');
      } catch (e) {
        console.error('[FB] FIREBASE_SERVICE_ACCOUNT inválido:', e.message || e);
      }
    }

    if (!credential) {
      credential = typeof admin.applicationDefault === 'function'
        ? admin.applicationDefault()
        : (admin.credential && admin.credential.applicationDefault());
    }

    admin.initializeApp({
      credential,
      projectId: process.env.GOOGLE_CLOUD_PROJECT || 'agario-f1247'
    });
  }
  db = getFirestore();
  console.log('[FB] Firebase Admin inicializado correctamente');
} catch (e) {
  console.error('[FB] Error inicializando Firebase Admin:', e.message || e);
  // No lanzar: el servidor sigue funcionando, pero las operaciones de
  // base de datos fallarán (se loguean en auth.js).
}

module.exports = { admin, db };