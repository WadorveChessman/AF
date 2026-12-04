// Base locale IndexedDB organisée strictement par entreprise_id + user_id.
// Ne stocke jamais de mots de passe ni de clés secrètes.

const DB_NAME = 'ayifin_v8_local';
const DB_VERSION = 1;

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('snapshots')) {
        db.createObjectStore('snapshots', { keyPath: 'ns' });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        const s = db.createObjectStore('outbox', { keyPath: 'uuid' });
        s.createIndex('ns', 'ns', { unique: false });
      }
      if (!db.objectStoreNames.contains('sync_history')) {
        const s = db.createObjectStore('sync_history', { keyPath: 'id' });
        s.createIndex('ns', 'ns', { unique: false });
      }
      if (!db.objectStoreNames.contains('recent_docs')) {
        const s = db.createObjectStore('recent_docs', { keyPath: 'id' });
        s.createIndex('ns', 'ns', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const makeNamespace = (entId, userId) => `${entId || 'superadmin'}::${userId || 'anon'}`;

function sanitizeUserMinimal(user) {
  if (!user) return null;
  return {
    id: user.id,
    entreprise_id: user.entreprise_id || null,
    username: user.username,
    nom_complet: user.nom_complet || null,
    email: user.email || null,
    telephone: user.telephone || null,
    avatar_url: user.avatar_url || null,
    role: user.role,
    actif: !!user.actif,
  };
}

export async function idbSaveSnapshot(ns, data) {
  const db = await openDb();
  if (!db) return;
  const payload = {
    ns,
    savedAt: new Date().toISOString(),
    user: sanitizeUserMinimal(data.user),
    entreprise: data.entreprise || null,
    clients: data.clients || [],
    comptes: data.comptes || [],
    depots: data.depots || [],
    retraits: data.retraits || [],
    transactions: data.transactions || [],
    prets: data.prets || [],
    echeances: data.echeances || [],
    paiements_pret: data.paiements_pret || [],
    garanties: data.garanties || [],
    types_compte: data.types_compte || [],
    types_pret: data.types_pret || [],
    notifications: data.notifications || [],
    users: (data.users || []).map(sanitizeUserMinimal),
    clotures_caisse: data.clotures_caisse || [],
    client_documents: data.client_documents || [],
    agences: data.agences || [],
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction('snapshots', 'readwrite');
    tx.objectStore('snapshots').put(payload);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbLoadSnapshot(ns) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('snapshots', 'readonly');
    const req = tx.objectStore('snapshots').get(ns);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

// Retourne le dernier snapshot disponible sur l'appareil pour permettre le démarrage hors ligne après une première connexion
export async function idbGetLatestSnapshot() {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('snapshots', 'readonly');
    const req = tx.objectStore('snapshots').getAll();
    req.onsuccess = () => {
      const list = req.result || [];
      list.sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
      resolve(list[0] || null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function idbPutOutbox(item) {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('outbox', 'readwrite');
    tx.objectStore('outbox').put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbListOutbox(ns) {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve, reject) => {
    const tx = db.transaction('outbox', 'readonly');
    const idx = tx.objectStore('outbox').index('ns');
    const req = idx.getAll(ns);
    req.onsuccess = () => {
      const items = req.result || [];
      items.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function idbDeleteOutbox(uuid) {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('outbox', 'readwrite');
    tx.objectStore('outbox').delete(uuid);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbAddSyncLog(ns, entry) {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_history', 'readwrite');
    tx.objectStore('sync_history').put({ ...entry, ns });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbListSyncLogs(ns) {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_history', 'readonly');
    const req = tx.objectStore('sync_history').index('ns').getAll(ns);
    req.onsuccess = () => {
      const list = req.result || [];
      list.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
      resolve(list.slice(0, 60));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function idbSaveRecentDoc(ns, doc) {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('recent_docs', 'readwrite');
    tx.objectStore('recent_docs').put({ ...doc, ns });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbClearNamespace(ns) {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['snapshots', 'outbox', 'sync_history', 'recent_docs'], 'readwrite');
    tx.objectStore('snapshots').delete(ns);
    for (const store of ['outbox', 'sync_history', 'recent_docs']) {
      const idx = tx.objectStore(store).index('ns');
      const req = idx.openCursor(ns);
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) {
          cur.delete();
          cur.continue();
        }
      };
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
