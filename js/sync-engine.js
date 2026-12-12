import {
  detectMissingColumn,
  EMERGENCY_COLUMNS,
  normalizePhoneDigits,
  OPTIONAL_V8_CLIENT_COLUMNS,
} from './clients-validation.js';
import { r2 } from './finance.js';
import {
  idbAddSyncLog,
  idbDeleteOutbox,
  idbListOutbox,
  idbListSyncLogs,
  idbPutOutbox,
  makeNamespace,
} from './offline-db.js';
import { sb, sbGetSession, sbRpc } from './supabase-client.js';
import { errMsg, uuid } from './utils.js';

export const SYNC_STATUS = {
  ONLINE: 'EN LIGNE',
  OFFLINE: 'HORS LIGNE',
  SYNCING: 'SYNCHRONISATION EN COURS',
  SYNCED: 'SYNCHRONISÉ',
  ERROR: 'ERREUR DE SYNCHRONISATION',
};

// Opérations autorisées en préparation locale hors ligne (jamais validées définitivement avant confirmation serveur)
export const OFFLINE_ALLOWED_OPS = new Set([
  'CLIENT_CREATE',
  'CLIENT_UPDATE',
  'COMPTE_OPEN',
  'DEPOT',
  'RETRAIT',
  'PRET_DEMANDE',
  'PRET_PAIEMENT',
]);

// Opérations sensibles strictement impossibles hors ligne
export const SERVER_ONLY_OPS = new Set([
  'PRET_APPROVE',
  'PRET_REJECT',
  'COMPTE_CLOSE',
  'USER_MANAGE',
  'CLOTURE_CAISSE',
]);

export function createSyncState() {
  return {
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    status: typeof navigator !== 'undefined' && !navigator.onLine ? SYNC_STATUS.OFFLINE : SYNC_STATUS.ONLINE,
    lastSyncAt: null,
    outbox: [],
    history: [],
    syncing: false,
  };
}

export async function refreshSyncQueues(syncState, entId, userId) {
  const ns = makeNamespace(entId, userId);
  syncState.outbox = await idbListOutbox(ns);
  syncState.history = await idbListSyncLogs(ns);
  updateBadgeStatus(syncState);
}

export function updateBadgeStatus(syncState) {
  if (!syncState.online) {
    syncState.status = SYNC_STATUS.OFFLINE;
    return;
  }
  if (syncState.syncing) {
    syncState.status = SYNC_STATUS.SYNCING;
    return;
  }
  const hasErr = syncState.outbox.some(x => x.status === 'ERROR' || x.status === 'CONFLICT');
  if (hasErr) {
    syncState.status = SYNC_STATUS.ERROR;
    return;
  }
  const hasPending = syncState.outbox.some(x => x.status === 'PENDING');
  if (hasPending) {
    syncState.status = SYNC_STATUS.ONLINE;
    return;
  }
  syncState.status = syncState.lastSyncAt ? SYNC_STATUS.SYNCED : SYNC_STATUS.ONLINE;
}

export async function enqueueOfflineOp(syncState, { entId, userId, type, payload, summary }) {
  if (!OFFLINE_ALLOWED_OPS.has(type)) {
    throw new Error('Cette opération sensible nécessite une connexion active et une validation serveur immédiate.');
  }
  const ns = makeNamespace(entId, userId);
  const op = {
    uuid: uuid(),
    ns,
    entreprise_id: entId,
    user_id: userId,
    type,
    payload,
    summary: summary || type,
    local_time: new Date().toLocaleString('fr-FR'),
    created_at: new Date().toISOString(),
    status: 'PENDING',
    attempts: 0,
    last_error: null,
    conflict_info: null,
    server_ref: null,
  };
  await idbPutOutbox(op);
  await idbAddSyncLog(ns, {
    id: uuid(),
    at: op.created_at,
    type,
    status: 'PENDING',
    message: `Mise en file hors ligne : ${op.summary}`,
  });
  await refreshSyncQueues(syncState, entId, userId);
  return op;
}

async function saveClientWithOptionalRetry(clientId, entrepriseId, fields) {
  const payload = { ...fields };
  const optionalSet = new Set(OPTIONAL_V8_CLIENT_COLUMNS);
  const emergencySet = new Set(EMERGENCY_COLUMNS);

  for (let i = 0; i <= optionalSet.size; i++) {
    const res = clientId
      ? await sb.from('clients').update(payload).eq('id', clientId).select('id').single()
      : await sb.from('clients').insert({ ...payload, entreprise_id: entrepriseId }).select('id').single();
    if (!res.error) return res.data?.id || clientId;
    const missing = detectMissingColumn(res.error);
    if (missing && emergencySet.has(missing)) {
      throw new Error(`La colonne « ${missing} » du contact d'urgence est absente de Supabase. Exécutez migrations/006_client_emergency_contact.sql.`);
    }
    if (missing && optionalSet.has(missing) && Object.prototype.hasOwnProperty.call(payload, missing)) {
      delete payload[missing];
      continue;
    }
    throw res.error;
  }
  return clientId;
}

// Exécute une opération en file avec vérification idempotente et détection de conflit
async function executeQueuedOp(op, dbSnapshot) {
  const tag = `[OFFLINE:${op.uuid.slice(0, 8)}]`;
  const p = op.payload || {};

  // Vérification d'idempotence via description/transactions déjà enregistrées côté serveur
  const alreadySynced = (dbSnapshot.transactions || []).some(t => String(t.description || '').includes(tag))
    || (dbSnapshot.paiements_pret || []).some(x => String(x.description || '').includes(tag));
  if (alreadySynced) {
    return { alreadyProcessed: true, serverRef: tag };
  }

  if (op.type === 'CLIENT_CREATE') {
    const pDigits = normalizePhoneDigits(p.telephone);
    const dup = (dbSnapshot.clients || []).find(
      c => !c.is_local_offline && (
        String(c.nif_cin || '').trim().toLowerCase() === String(p.nif_cin || '').trim().toLowerCase()
        || (pDigits && normalizePhoneDigits(c.telephone) === pDigits)
      )
    );
    if (dup) {
      const err = new Error(`Conflit : un client existe déjà avec ce NIF/CIN ou téléphone (${dup.nom_complet}).`);
      err.isConflict = true;
      throw err;
    }
    const { local_temp_id, is_local_offline, client_id, expected_updated_at, expected_created_at, ...fields } = p;
    const serverId = await saveClientWithOptionalRetry('', op.entreprise_id, fields);
    return { serverRef: serverId || tag };
  }

  if (op.type === 'CLIENT_UPDATE') {
    const cur = (dbSnapshot.clients || []).find(c => c.id === p.client_id && !c.is_local_offline);
    if (!cur) {
      const err = new Error('Conflit : client introuvable ou supprimé sur le serveur.');
      err.isConflict = true;
      throw err;
    }
    const expectedTs = p.expected_updated_at || p.expected_created_at;
    if (expectedTs && cur.updated_at && cur.updated_at > expectedTs) {
      const err = new Error('Conflit de version : la fiche client a été modifiée sur le serveur depuis sa mise en cache.');
      err.isConflict = true;
      throw err;
    }
    const { local_temp_id, is_local_offline, client_id, expected_updated_at, expected_created_at, ...fields } = p;
    await saveClientWithOptionalRetry(client_id, op.entreprise_id, fields);
    return { serverRef: client_id };
  }

  if (op.type === 'COMPTE_OPEN') {
    const id = await sbRpc('rpc_ouvrir_compte', {
      p_client: p.p_client,
      p_type: p.p_type,
      p_depot: p.p_depot,
      p_date: p.p_date,
      p_op_uuid: op.uuid,
    });
    return { serverRef: id };
  }

  if (op.type === 'DEPOT') {
    const cp = (dbSnapshot.comptes || []).find(c => c.id === p.p_compte);
    if (!cp || cp.statut !== 'ACTIF') {
      const err = new Error('Conflit : le compte n\'est plus actif sur le serveur.');
      err.isConflict = true;
      throw err;
    }
    const desc = `${p.p_desc ? p.p_desc + ' ' : ''}${tag}`.trim();
    await sbRpc('rpc_depot', {
      p_compte: p.p_compte,
      p_montant: r2(p.p_montant),
      p_date: p.p_date,
      p_desc: desc,
      p_op_uuid: op.uuid,
    });
    return { serverRef: tag };
  }

  if (op.type === 'RETRAIT') {
    const cp = (dbSnapshot.comptes || []).find(c => c.id === p.p_compte);
    if (!cp || cp.statut !== 'ACTIF') {
      const err = new Error('Conflit : le compte n\'est plus actif sur le serveur.');
      err.isConflict = true;
      throw err;
    }
    if (r2(p.p_montant || 0) > r2(cp.solde || 0)) {
      const err = new Error(`Conflit de solde : solde serveur (${cp.solde}) insuffisant pour retrait de ${p.p_montant}.`);
      err.isConflict = true;
      throw err;
    }
    const desc = `${p.p_desc ? p.p_desc + ' ' : ''}${tag}`.trim();
    try {
      await sbRpc('rpc_retrait', {
        p_compte: p.p_compte,
        p_montant: r2(p.p_montant),
        p_date: p.p_date,
        p_desc: desc,
        p_op_uuid: op.uuid,
      });
    } catch (rpcErr) {
      if (/PGRST202|p_op_uuid|function .* does not exist/i.test(String(rpcErr?.code || '') + ' ' + String(rpcErr?.message || ''))) {
        throw new Error('Migration SQL AYIFIN_FINANCIAL_INTEGRITY_FIX.sql requise sur Supabase pour sécuriser les retraits.');
      }
      throw rpcErr;
    }
    return { serverRef: tag };
  }

  if (op.type === 'PRET_DEMANDE') {
    const id = await sbRpc('rpc_creer_pret', { ...p, p_op_uuid: op.uuid });
    return { serverRef: id };
  }

  if (op.type === 'PRET_PAIEMENT') {
    const pr = (dbSnapshot.prets || []).find(x => x.id === p.p_pret);
    if (!pr || !['EN_COURS', 'RETARD'].includes(pr.statut)) {
      const err = new Error(`Conflit : ce prêt n'accepte plus de paiement (statut serveur : ${pr ? pr.statut : 'INCONNU'}).`);
      err.isConflict = true;
      throw err;
    }
    if (r2(p.p_montant || 0) > r2(pr.solde_restant || 0)) {
      const err = new Error(`Conflit de solde prêt : reste dû sur serveur = ${pr.solde_restant}.`);
      err.isConflict = true;
      throw err;
    }
    const desc = `${p.p_desc ? p.p_desc + ' ' : ''}${tag}`.trim();
    await sbRpc('rpc_payer_pret', {
      p_pret: p.p_pret,
      p_montant: r2(p.p_montant),
      p_date: p.p_date,
      p_desc: desc,
      p_op_uuid: op.uuid,
    });
    return { serverRef: tag };
  }

  throw new Error(`Type d'opération inconnu : ${op.type}`);
}

export async function runSyncQueue(syncState, db, reloadFromServer, onProgress) {
  if (!syncState.online || syncState.syncing || !db.user || !db.entreprise || db.blocked) return;
  const session = await sbGetSession();
  if (!session) return;

  const ns = makeNamespace(db.entreprise.id, db.user.id);
  const queue = (await idbListOutbox(ns)).filter(x => x.status === 'PENDING');
  if (!queue.length) {
    syncState.lastSyncAt = new Date().toISOString();
    updateBadgeStatus(syncState);
    return;
  }

  syncState.syncing = true;
  updateBadgeStatus(syncState);
  if (onProgress) onProgress();

  // Charger l'état serveur frais avant de rejouer les opérations
  await reloadFromServer();

  // Ordre logique : clients -> comptes -> dépôts/retraits/prêts -> paiements
  const order = { CLIENT_CREATE: 1, CLIENT_UPDATE: 2, COMPTE_OPEN: 3, DEPOT: 4, RETRAIT: 5, PRET_DEMANDE: 6, PRET_PAIEMENT: 7 };
  queue.sort((a, b) => (order[a.type] || 9) - (order[b.type] || 9) || a.created_at.localeCompare(b.created_at));

  for (const op of queue) {
    op.attempts = (op.attempts || 0) + 1;
    op.status = 'SYNCING';
    await idbPutOutbox(op);
    try {
      const res = await executeQueuedOp(op, db);
      op.status = 'CONFIRMED';
      op.server_ref = res.serverRef;
      op.last_error = null;
      await idbPutOutbox(op);
      await idbAddSyncLog(ns, {
        id: uuid(),
        at: new Date().toISOString(),
        type: op.type,
        status: 'CONFIRMED',
        message: res.alreadyProcessed
          ? `Déjà traité (idempotence) : ${op.summary}`
          : `Synchronisé et confirmé : ${op.summary}`,
      });
      await reloadFromServer();
    } catch (err) {
      op.status = err.isConflict ? 'CONFLICT' : 'ERROR';
      op.last_error = errMsg(err);
      await idbPutOutbox(op);
      await idbAddSyncLog(ns, {
        id: uuid(),
        at: new Date().toISOString(),
        type: op.type,
        status: op.status,
        message: `${op.summary} — ${op.last_error}`,
      });
    }
  }

  syncState.syncing = false;
  syncState.lastSyncAt = new Date().toISOString();
  await refreshSyncQueues(syncState, db.entreprise.id, db.user.id);
  if (onProgress) onProgress();
}

export async function retryOutboxItem(syncState, entId, userId, opUuid) {
  const ns = makeNamespace(entId, userId);
  const list = await idbListOutbox(ns);
  const item = list.find(x => x.uuid === opUuid);
  if (!item) return;
  item.status = 'PENDING';
  item.last_error = null;
  await idbPutOutbox(item);
  await refreshSyncQueues(syncState, entId, userId);
}

export async function discardOutboxItem(syncState, entId, userId, opUuid) {
  await idbDeleteOutbox(opUuid);
  await idbAddSyncLog(makeNamespace(entId, userId), {
    id: uuid(),
    at: new Date().toISOString(),
    type: 'DISCARD',
    status: 'DISCARDED',
    message: `Opération locale annulée (${opUuid.slice(0, 8)})`,
  });
  await refreshSyncQueues(syncState, entId, userId);
}
