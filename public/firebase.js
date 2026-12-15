// Integración de Firebase para agar.io
// Funcionalidades: autenticación anónima, leaderboard global,
// guardado de puntajes, analytics y base de datos en tiempo real.
import { initializeApp } from "firebase/app";
import { getAnalytics, logEvent } from "firebase/analytics";
import {
  getAuth,
  signInAnonymously,
  onAuthStateChanged,
  updateProfile
} from "firebase/auth";
import {
  getFirestore,
  collection,
  addDoc,
  query,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  doc,
  setDoc,
  getDoc
} from "firebase/firestore";
import { firebaseConfig } from "./firebase-config.js";

// ---------- Inicialización ----------
const app = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);
const auth = getAuth(app);
const db = getFirestore(app);

// ---------- Estado ----------
const fb = {
  ready: false,
  uid: null,
  displayName: null,
  leaderboard: [],
  onLeaderboard: null, // callback cuando cambia el leaderboard
  onAuthChange: null    // callback cuando cambia el estado de autenticación
};

// ---------- Autenticación anónima ----------
// Permite jugar sin registro y guardar puntajes asociados a un UID estable.
// Si la autenticación anónima no está habilitada en la consola de Firebase,
// el juego sigue funcionando (leaderboard y puntajes sin UID).
export function initFirebase() {
  return new Promise((resolve) => {
    onAuthStateChanged(auth, async (user) => {
      if (user) {
        fb.uid = user.uid;
        fb.displayName = user.displayName;
        fb.ready = true;
        if (fb.onAuthChange) fb.onAuthChange(user);
        // Si el usuario viene de un login con Google (redirect), notificar al juego
        if (fb.onGoogleRedirect && user.providerData && user.providerData.some(p => p.providerId === 'google.com')) {
          fb.onGoogleRedirect(user);
        }
        resolve(user);
      } else {
        try {
          const cred = await signInAnonymously(auth);
          fb.uid = cred.user.uid;
          fb.displayName = cred.user.displayName;
          fb.ready = true;
          if (fb.onAuthChange) fb.onAuthChange(cred.user);
          resolve(cred.user);
        } catch (e) {
          // La autenticación anónima no está habilitada: continuar sin UID.
          console.warn('[FB] Autenticación anónima no disponible:', e.code || e.message);
          fb.ready = true; // permitir leaderboard/puntajes sin UID
          resolve(null);
        }
      }
    });
  });
}

// Registrar callback para el resultado del login con Google (redirect)
export function onGoogleAuthRedirect(cb) {
  fb.onGoogleRedirect = cb;
}

// ---------- Leaderboard global ----------
// Escucha en tiempo real el top N de puntajes guardados.
export function subscribeLeaderboard(topN = 10, cb) {
  fb.onLeaderboard = cb;
  const q = query(
    collection(db, 'scores'),
    orderBy('score', 'desc'),
    limit(topN)
  );
  return onSnapshot(q, (snap) => {
    const list = [];
    snap.forEach((d) => {
      const data = d.data();
      list.push({
        id: d.id,
        name: data.name || 'Anónimo',
        score: data.score || 0,
        uid: data.uid || null
      });
    });
    if (fb.onLeaderboard) fb.onLeaderboard(list);
  }, (err) => {
    console.error('[FB] Error leaderboard:', err);
  });
}

// ---------- Guardar puntaje ----------
// Guarda el puntaje del jugador en Firestore (colección 'scores').
export async function saveScore(name, score) {
  if (!fb.ready) return null;
  try {
    const ref = await addDoc(collection(db, 'scores'), {
      name: String(name || 'Anónimo').slice(0, 16),
      score: Math.floor(score || 0),
      uid: fb.uid || null,
      createdAt: serverTimestamp()
    });
    logEvent(analytics, 'score_saved', { score: Math.floor(score || 0) });
    return ref.id;
  } catch (e) {
    console.error('[FB] Error guardando puntaje:', e);
    return null;
  }
}

// ---------- Analytics ----------
export function trackEvent(name, params) {
  try {
    logEvent(analytics, name, params || {});
  } catch (e) {
    // analytics no disponible en algunos entornos
  }
}

// ---------- Exponer para depuración ----------
window.fb = fb;
window.fbSaveScore = saveScore;
window.fbTrack = trackEvent;