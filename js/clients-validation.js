// Validation, normalisation et extraction du dossier client & contact d'urgence (AYIFIN)
// Module pur sans dépendance DOM — testable dans Node et dans le navigateur.

export const EMERGENCY_RELATIONS = [
  'père',
  'mère',
  'conjoint(e)',
  'frère',
  'sœur',
  'enfant',
  'ami(e)',
  'autre',
];

export const CLIENT_STATUSES = ['ACTIF', 'INACTIF', 'SUSPENDU'];

export const EMERGENCY_COLUMNS = [
  'contact_urgence_nom',
  'contact_urgence_lien',
  'contact_urgence_telephone',
  'contact_urgence_telephone_secondaire',
  'contact_urgence_adresse',
  'contact_urgence_note',
  'contact_urgence_consentement',
];

export const OPTIONAL_V8_CLIENT_COLUMNS = [
  'statut',
  'numero_client',
  'employeur',
  'personne_reference',
  'contact_urgence',
];

export function cleanText(v) {
  const s = String(v ?? '').trim();
  return s || null;
}

export function normalizePhoneDigits(tel) {
  return String(tel ?? '').replace(/\D/g, '');
}

export function isValidPhone(tel) {
  const raw = String(tel ?? '').trim();
  if (!raw) return false;
  if (!/^[+\d\s().-]+$/.test(raw)) return false;
  const digits = normalizePhoneDigits(raw);
  return digits.length >= 8 && digits.length <= 15;
}

export function formatEmergencyRelation(lien) {
  if (!lien) return '—';
  return lien.charAt(0).toUpperCase() + lien.slice(1);
}

/**
 * Extrait de manière homogène le contact d'urgence d'un client,
 * qu'il provienne des nouvelles colonnes structurées ou d'une ancienne fiche v4.2/v8.
 */
export function getEmergencyContactInfo(client) {
  if (!client) {
    return {
      hasData: false,
      isComplete: false,
      isLegacyOnly: false,
      nom: '',
      lien: '',
      telephone: '',
      telephone_secondaire: '',
      adresse: '',
      note: '',
      consentement: false,
    };
  }

  const nom = String(client.contact_urgence_nom || '').trim();
  const lien = String(client.contact_urgence_lien || '').trim();
  const telephone = String(client.contact_urgence_telephone || '').trim();
  const telephone_secondaire = String(client.contact_urgence_telephone_secondaire || '').trim();
  const adresse = String(client.contact_urgence_adresse || '').trim();
  const note = String(client.contact_urgence_note || '').trim();
  const consentement = Boolean(client.contact_urgence_consentement);
  const legacyRaw = String(client.contact_urgence || '').trim();

  const hasStructured = Boolean(nom || lien || telephone || telephone_secondaire || adresse || note);
  const isLegacyOnly = !hasStructured && Boolean(legacyRaw);

  return {
    hasData: hasStructured || isLegacyOnly,
    isComplete: Boolean(nom && lien && telephone),
    isLegacyOnly,
    nom: nom || legacyRaw,
    lien: lien || (isLegacyOnly ? 'autre' : ''),
    telephone,
    telephone_secondaire,
    adresse,
    note,
    consentement,
  };
}

/**
 * Valide toutes les données d'un formulaire client (création ou modification)
 * et retourne un objet prêt pour Supabase INSERT / UPDATE sans perte de champs.
 */
export function validateAndBuildClientPayload(raw, opts = {}) {
  const {
    existingClients = [],
    editingClientId = '',
    existingClient = null,
    todayIso = new Date().toISOString().slice(0, 10),
    requireEmergencyContact = true,
  } = opts;

  const d = raw || {};
  const nom_complet = String(d.nom_complet ?? '').trim();
  const nif_cin = String(d.nif_cin ?? '').trim();
  const telephone = String(d.telephone ?? '').trim();
  const email = cleanText(d.email);
  const adresse = cleanText(d.adresse);
  const ville = cleanText(d.ville);
  const date_naissance = cleanText(d.date_naissance);
  const sexe = ['M', 'F', 'O', 'N'].includes(d.sexe) ? d.sexe : (existingClient?.sexe || 'N');
  const profession = cleanText(d.profession);
  const statut = CLIENT_STATUSES.includes(d.statut) ? d.statut : (existingClient?.statut || 'ACTIF');

  const numero_client = cleanText(d.numero_client);
  const employeur = cleanText(d.employeur);
  const personne_reference = cleanText(d.personne_reference);

  // Champs structurés du CONTACT D'URGENCE
  const contact_urgence_nom = cleanText(d.contact_urgence_nom);
  const contact_urgence_lien = cleanText(d.contact_urgence_lien);
  const contact_urgence_telephone = cleanText(d.contact_urgence_telephone);
  const contact_urgence_telephone_secondaire = cleanText(d.contact_urgence_telephone_secondaire);
  const contact_urgence_adresse = cleanText(d.contact_urgence_adresse);
  const contact_urgence_note = cleanText(d.contact_urgence_note);
  const contact_urgence_consentement = Boolean(
    d.contact_urgence_consentement === true
    || d.contact_urgence_consentement === 'on'
    || d.contact_urgence_consentement === '1'
    || d.contact_urgence_consentement === 'true'
  );

  // 1. Validations des champs obligatoires personnels
  if (nom_complet.length < 2) {
    throw new Error('Le nom complet du client est obligatoire (2 caractères minimum).');
  }
  if (nif_cin.length < 3) {
    throw new Error('Le numéro de pièce d\'identité (NIF / CIN) est obligatoire.');
  }
  if (!isValidPhone(telephone)) {
    throw new Error('Le numéro de téléphone personnel du client est invalide (8 à 15 chiffres requis).');
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('L\'adresse email du client est invalide.');
  }
  if (date_naissance) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date_naissance)) {
      throw new Error('Format de date de naissance invalide.');
    }
    if (date_naissance > todayIso) {
      throw new Error('La date de naissance ne peut pas être dans le futur.');
    }
    if (date_naissance < '1900-01-01') {
      throw new Error('La date de naissance est invalide (antérieure à 1900).');
    }
  }

  // 2. Validations du CONTACT D'URGENCE
  if (requireEmergencyContact) {
    if (!contact_urgence_nom || contact_urgence_nom.length < 2) {
      throw new Error('Le nom complet du contact d\'urgence est obligatoire.');
    }
    if (!contact_urgence_lien || !EMERGENCY_RELATIONS.includes(contact_urgence_lien)) {
      throw new Error('Veuillez sélectionner le lien du contact d\'urgence avec le client.');
    }
    if (!contact_urgence_telephone || !isValidPhone(contact_urgence_telephone)) {
      throw new Error('Le numéro de téléphone principal du contact d\'urgence est obligatoire et doit être valide (8 à 15 chiffres).');
    }
  } else {
    if (contact_urgence_lien && !EMERGENCY_RELATIONS.includes(contact_urgence_lien)) {
      throw new Error('Lien du contact d\'urgence invalide.');
    }
    if (contact_urgence_telephone && !isValidPhone(contact_urgence_telephone)) {
      throw new Error('Le téléphone principal du contact d\'urgence est invalide.');
    }
  }

  if (contact_urgence_telephone_secondaire && !isValidPhone(contact_urgence_telephone_secondaire)) {
    throw new Error('Le téléphone secondaire du contact d\'urgence est invalide (8 à 15 chiffres).');
  }

  // Interdire toute confusion entre le téléphone personnel du client et celui du contact d'urgence
  const clientDigits = normalizePhoneDigits(telephone);
  const urg1Digits = normalizePhoneDigits(contact_urgence_telephone);
  const urg2Digits = normalizePhoneDigits(contact_urgence_telephone_secondaire);

  if (urg1Digits && clientDigits && urg1Digits === clientDigits) {
    throw new Error('Le téléphone du contact d\'urgence doit être différent du téléphone personnel du client.');
  }
  if (urg2Digits && clientDigits && urg2Digits === clientDigits) {
    throw new Error('Le téléphone secondaire du contact d\'urgence ne peut pas être identique au téléphone du client.');
  }
  if (urg2Digits && urg1Digits && urg2Digits === urg1Digits) {
    throw new Error('Le téléphone secondaire du contact d\'urgence doit être différent du téléphone principal du contact.');
  }

  // 3. Contrôle de doublons au sein de la même entreprise
  const nifLower = nif_cin.toLowerCase();
  const numLower = numero_client ? numero_client.toLowerCase() : '';
  for (const other of existingClients) {
    if (editingClientId && other.id === editingClientId) continue;
    if (String(other.nif_cin || '').trim().toLowerCase() === nifLower) {
      throw new Error(`Doublon détecté : un client existe déjà avec ce NIF / CIN (${other.nom_complet}).`);
    }
    if (normalizePhoneDigits(other.telephone) && normalizePhoneDigits(other.telephone) === clientDigits) {
      throw new Error(`Doublon détecté : ce numéro de téléphone est déjà attribué à ${other.nom_complet}.`);
    }
    if (numLower && String(other.numero_client || '').trim().toLowerCase() === numLower) {
      throw new Error(`Doublon détecté : ce code client est déjà utilisé par ${other.nom_complet}.`);
    }
  }

  // Résumé lisible rétrocompatible pour l'ancienne colonne contact_urgence si présente
  const contact_urgence = contact_urgence_nom
    ? [
        `${contact_urgence_nom}${contact_urgence_lien ? ` (${contact_urgence_lien})` : ''}`,
        contact_urgence_telephone,
      ].filter(Boolean).join(' · ')
    : null;

  return {
    basePayload: {
      nom_complet,
      nif_cin,
      telephone,
      email,
      adresse,
      ville,
      date_naissance,
      sexe,
      profession,
    },
    emergencyPayload: {
      contact_urgence_nom,
      contact_urgence_lien,
      contact_urgence_telephone,
      contact_urgence_telephone_secondaire,
      contact_urgence_adresse,
      contact_urgence_note,
      contact_urgence_consentement,
    },
    optionalExtras: {
      statut,
      numero_client,
      employeur,
      personne_reference,
      contact_urgence,
    },
  };
}

/**
 * Détecte le nom d'une colonne manquante dans une erreur PostgreSQL / PostgREST (42703 / PGRST204).
 */
export function detectMissingColumn(error) {
  const msg = String(error?.message || error?.details || '');
  const pgMatch = msg.match(/column\s+["']?([a-zA-Z0-9_]+)["']?(?:\s+of relation|\s+does not exist)/i);
  if (pgMatch) return pgMatch[1];
  const pgrstMatch = msg.match(/Could not find the ['"]([a-zA-Z0-9_]+)['"] column/i);
  if (pgrstMatch) return pgrstMatch[1];
  return null;
}
