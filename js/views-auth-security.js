import {
  aggregateDevicesAndIps,
  ALERT_RULE_LABELS,
  AUTH_EVENT_LABELS,
  AUTH_LIMITATIONS,
  AUTH_SEC_TABS,
  build14DayAuthSeries,
  buildUserSecurityProfile,
  canAccessAuthSecurity,
  computeAuthSecurityStats,
  FAILURE_REASON_LABELS,
  filterAuthLogs,
  paginateItems,
} from './auth-security-logic.js';
import { ROLE_LBL } from './finance.js';
import { empty, esc, fdt, statutBadge, today } from './utils.js';

function entName(SA, entId) {
  if (!entId) return 'Plateforme';
  const e = (SA?.entreprises || []).find(x => x.id === entId);
  return e ? e.nom : 'Institution';
}

function sevBadge(v) {
  const k = String(v || '').toUpperCase();
  const cls = {
    CRITIQUE: 'red', ELEVEE: 'red', REVOQUEE: 'red', CONNEXION_ECHOUEE: 'red', BLOCAGE_AUTH_ADMIN: 'red',
    MOYENNE: 'or', EN_ANALYSE: 'or', INACTIVE: 'or', EXPIREE: 'or',
    OUVERTE: 'blue', VERIFIEE_EDGE: 'blue', SUPABASE_ADMIN: 'blue', EDGE_FUNCTION: 'blue',
    ACTIVE: 'green', RESOLUE: 'green', CONNEXION_REUSSIE: 'green', DEBLOCAGE_AUTH_ADMIN: 'green',
    FAIBLE: '', IGNOREE: '', DECONNECTEE: '', INCONNU: '', OBSERVEE_AYIFIN: '', CLIENT_OBSERVED: '',
  }[k] || '';
  return `<span class="badge ${cls}">${esc(k)}</span>`;
}

function render14DayChartSvg(series) {
  const { labels, successCounts, failedCounts } = series;
  const W = 620, H = 210, padL = 40, padB = 34, padT = 16, padR = 12;
  const cw = W - padL - padR;
  const ch = H - padT - padB;
  const maxVal = Math.max(1, ...successCounts, ...failedCounts);
  const slot = cw / Math.max(1, labels.length);
  const bw = Math.max(5, Math.min(12, slot * 0.32));

  const bars = labels.map((lbl, i) => {
    const x0 = padL + i * slot + slot / 2;
    const hOk = Math.round((successCounts[i] / maxVal) * ch);
    const hFail = Math.round((failedCounts[i] / maxVal) * ch);
    const showLbl = i % 2 === 0 || i === labels.length - 1;
    return `
      <rect x="${x0 - bw - 1}" y="${padT + ch - hOk}" width="${bw}" height="${hOk}" rx="2" fill="#15803d">
        <title>${esc(lbl)} · Réussies : ${successCounts[i]}</title>
      </rect>
      <rect x="${x0 + 1}" y="${padT + ch - hFail}" width="${bw}" height="${hFail}" rx="2" fill="#dc2626">
        <title>${esc(lbl)} · Échouées : ${failedCounts[i]}</title>
      </rect>
      ${showLbl ? `<text x="${x0}" y="${H - 10}" text-anchor="middle" font-size="9.5" fill="currentColor" opacity="0.7">${esc(lbl)}</text>` : ''}`;
  }).join('');

  return `<div class="card">
    <h3 style="margin-top:0">Évolution des connexions et échecs (14 derniers jours)</h3>
    <div class="chart-box">
      <svg viewBox="0 0 ${W} ${H}" width="100%" style="min-width:340px;display:block">
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ch}" stroke="currentColor" opacity="0.18"/>
        <line x1="${padL}" y1="${padT + ch}" x2="${W - padR}" y2="${padT + ch}" stroke="currentColor" opacity="0.22"/>
        <text x="${padL - 6}" y="${padT + 9}" text-anchor="end" font-size="9.5" fill="currentColor" opacity="0.6">${maxVal}</text>
        <text x="${padL - 6}" y="${padT + ch}" text-anchor="end" font-size="9.5" fill="currentColor" opacity="0.6">0</text>
        ${bars}
      </svg>
    </div>
    <div class="chart-legend">
      <span><i style="background:#15803d"></i>Connexions réussies</span>
      <span><i style="background:#dc2626"></i>Tentatives échouées</span>
    </div>
  </div>`;
}

function renderPagination(tabKey, page, totalPages, total) {
  if (total <= 0) return '';
  return `<div class="bar" style="justify-content:space-between;margin-top:10px">
    <small>Total : ${total} enregistrement(s) — Page ${page} / ${totalPages}</small>
    <div class="acts" style="margin:0">
      <button type="button" class="btn sm alt" data-a="authsec_page" data-tab="${esc(tabKey)}" data-id="${Math.max(1, page - 1)}" ${page <= 1 ? 'disabled' : ''}>Précédent</button>
      <button type="button" class="btn sm alt" data-a="authsec_page" data-tab="${esc(tabKey)}" data-id="${Math.min(totalPages, page + 1)}" ${page >= totalPages ? 'disabled' : ''}>Suivant</button>
    </div>
  </div>`;
}

function renderOverviewTab(state, stats, SA, td) {
  const series = build14DayAuthSeries(state.logs, td);
  const { devices, ips } = aggregateDevicesAndIps(state.logs, state.sessions);
  const recentAlerts = (state.alerts || []).slice(0, 5);
  const recentLogs = (state.logs || []).slice(0, 6);

  return `
    <div class="alert">${esc(AUTH_LIMITATIONS.supabaseSessionsScope)}</div>
    <div class="grid">
      <div class="card hero-kpi"><small>Connexions réussies (auj.)</small><b class="n">${stats.todaySuccess}</b><small>${stats.totalSuccess} au total sur journal</small></div>
      <div class="card"><small>Échecs de connexion (24h)</small><b class="n ${stats.failed24h ? 'red' : 'green'}">${stats.failed24h}</b><small>${stats.todayFailed} aujourd'hui · ${stats.totalFailed} total</small></div>
      <div class="card"><small>Sessions observées actives</small><b class="n blue">${stats.activeSessionsCount}</b><small>${stats.connectedUsersCount} utilisateur(s) · ${stats.inactiveSessionsCount} inactive(s)</small></div>
      <div class="card"><small>Alertes sécurité ouvertes</small><b class="n ${stats.openAlertsCount ? 'red' : 'green'}">${stats.openAlertsCount}</b><small>${stats.criticalAlertsCount} élevée(s) / critique(s)</small></div>
      <div class="card"><small>IP distinctes observées</small><b class="n">${stats.distinctIpsCount}</b><small>${ips.filter(i => i.suspicious).length} IP à surveiller</small></div>
      <div class="card"><small>Changements de mot de passe (30j)</small><b class="n">${stats.passwordChanges30d}</b></div>
      <div class="card"><small>Comptes Auth synchronisés</small><b class="n">${stats.authUsersCount}</b><small>${stats.bannedAuthUsersCount} suspendu(s) / banni(s)</small></div>
      <div class="card"><small>Rétention des journaux</small><b class="n">${state.settings?.retention_jours || 90} j</b><small>Seuil alerte : ${state.settings?.failed_attempts_threshold || 5} échecs</small></div>
    </div>

    <div class="grid-charts">
      ${render14DayChartSvg(series)}
      <div class="card">
        <h3 style="margin-top:0">Répartition appareils & navigateurs</h3>
        ${devices.slice(0, 6).map(d => `<div class="stat-row">
          <span class="k">${esc(d.device_type)} · ${esc(d.browser)} (${esc(d.os)})</span>
          <span class="v">${d.eventsCount} évts · ${d.usersCount} util.</span>
        </div>`).join('') || empty('Aucune donnée enregistrée')}
      </div>
    </div>

    <div class="grid-charts">
      <div class="card">
        <h3 style="margin-top:0">Alertes de sécurité récentes</h3>
        ${recentAlerts.map(a => `<div class="row wrap">
          <div>
            <b>${esc(a.titre)}</b>${sevBadge(a.severite)}${sevBadge(a.statut)}
            <small>${esc(ALERT_RULE_LABELS[a.rule_code] || a.rule_code)} · IP ${esc(a.ip_address || '—')} · ${fdt(a.created_at)}</small>
          </div>
          ${a.user_id ? `<a class="btn sm alt" href="#/authsec/user/${esc(a.user_id)}">Fiche</a>` : ''}
        </div>`).join('') || empty('Aucune alerte enregistrée')}
      </div>

      <div class="card">
        <h3 style="margin-top:0">Derniers événements Auth</h3>
        ${recentLogs.map(l => `<div class="row wrap">
          <div>
            <b>${esc(l.user_nom || l.email_masked || 'Inconnu')}</b>${sevBadge(l.event_type)}
            <small>${esc(entName(SA, l.entreprise_id))} · IP ${esc(l.ip_address || 'Indisponible')} · ${fdt(l.created_at)}</small>
          </div>
          ${l.user_id ? `<a class="btn sm alt" href="#/authsec/user/${esc(l.user_id)}">Détails</a>` : ''}
        </div>`).join('') || empty('Aucune donnée enregistrée')}
      </div>
    </div>`;
}

function renderLogFilters(state, SA, showOutcome = true) {
  const entOpts = `<option value="">Toutes les institutions</option>`
    + (SA?.entreprises || []).map(e => `<option value="${esc(e.id)}" ${state.logEnt === e.id ? 'selected' : ''}>${esc(e.nom)}</option>`).join('');
  const eventOpts = `<option value="">Tous les événements</option>`
    + Object.entries(AUTH_EVENT_LABELS).map(([k, v]) => `<option value="${k}" ${state.logEvent === k ? 'selected' : ''}>${esc(v)}</option>`).join('');

  return `<div class="bar">
    <input data-authsecf="logQ" placeholder="Rechercher nom, email masqué, UID, IP, navigateur…" value="${esc(state.logQ || '')}">
    <input data-authsecf="logIp" placeholder="Filtrer par IP…" value="${esc(state.logIp || '')}" style="max-width:165px">
    <select data-authsecf="logPeriod" style="max-width:155px">
      <option value="today" ${state.logPeriod === 'today' ? 'selected' : ''}>Aujourd'hui</option>
      <option value="7d" ${state.logPeriod === '7d' ? 'selected' : ''}>7 derniers jours</option>
      <option value="30d" ${state.logPeriod === '30d' ? 'selected' : ''}>30 derniers jours</option>
      <option value="all" ${state.logPeriod === 'all' ? 'selected' : ''}>Tout l'historique</option>
    </select>
    ${showOutcome ? `<select data-authsecf="logOutcome" style="max-width:150px">
      <option value="all" ${state.logOutcome === 'all' ? 'selected' : ''}>Tous résultats</option>
      <option value="success" ${state.logOutcome === 'success' ? 'selected' : ''}>Réussies</option>
      <option value="failed" ${state.logOutcome === 'failed' ? 'selected' : ''}>Échouées</option>
    </select>` : ''}
    <select data-authsecf="logEnt" style="max-width:190px">${entOpts}</select>
    ${showOutcome ? `<select data-authsecf="logEvent" style="max-width:190px">${eventOpts}</select>` : ''}
    <button type="button" class="btn sm alt" data-a="authsec_reset">Réinitialiser</button>
    <button type="button" class="btn sm" data-a="authsec_csv" data-id="${showOutcome ? 'logins' : 'failures'}">Exporter CSV</button>
  </div>`;
}

function renderLogsTable(rows, SA, showFailureReason = false) {
  if (!rows.length) return empty('Aucune donnée enregistrée');
  return `<div class="table-wrap"><table>
    <thead><tr>
      <th>Date / Heure</th>
      <th>Utilisateur / Email masqué</th>
      <th>Institution</th>
      <th>Événement</th>
      <th>IP & Source</th>
      <th>Appareil / Navigateur / OS</th>
      <th>${showFailureReason ? 'Motif d\'échec' : 'Source'}</th>
      <th>Action</th>
    </tr></thead>
    <tbody>
      ${rows.map(l => `<tr>
        <td>${fdt(l.created_at)}</td>
        <td>
          <b>${esc(l.user_nom || l.email_masked || 'Inconnu')}</b><br>
          <small>${esc(l.email_masked || '')}${l.user_role ? ' · ' + esc(l.user_role) : ''}</small>
          ${l.user_id ? `<br><small style="font-family:monospace">${esc(String(l.user_id).slice(0, 8))}…</small>` : ''}
        </td>
        <td>${esc(entName(SA, l.entreprise_id))}</td>
        <td>${sevBadge(l.event_type)}<br><small>${esc(AUTH_EVENT_LABELS[l.event_type] || l.event_type)}</small></td>
        <td><span class="authsec-ip">${esc(l.ip_address || 'Indisponible')}</span><br><small>${esc(l.ip_source || '')}</small></td>
        <td><b>${esc(l.device_type || 'INCONNU')}</b><br><small>${esc(l.browser || 'Inconnu')} · ${esc(l.os || 'Inconnu')}</small></td>
        <td>${showFailureReason
          ? `<span class="red">${esc(FAILURE_REASON_LABELS[l.failure_reason] || l.failure_reason || 'Échec Auth')}</span>${l.email_hash ? `<br><small>Hash ${esc(l.email_hash.slice(0, 10))}…</small>` : ''}`
          : sevBadge(l.verification_source || 'EDGE_FUNCTION')}</td>
        <td>${l.user_id ? `<a class="btn sm alt" href="#/authsec/user/${esc(l.user_id)}">Fiche</a>` : '—'}</td>
      </tr>`).join('')}
    </tbody>
  </table></div>`;
}

function renderLoginsTab(state, SA) {
  const filtered = filterAuthLogs(state.logs, {
    outcome: state.logOutcome,
    period: state.logPeriod,
    entrepriseId: state.logEnt,
    ip: state.logIp,
    eventType: state.logEvent,
    query: state.logQ,
  });
  const pg = paginateItems(filtered, state.logPage, 25);
  return renderLogFilters(state, SA, true)
    + renderLogsTable(pg.items, SA, false)
    + renderPagination('logins', pg.page, pg.totalPages, pg.total);
}

function renderFailuresTab(state, SA) {
  const filtered = filterAuthLogs(state.logs, {
    outcome: 'failed',
    eventType: 'CONNEXION_ECHOUEE',
    period: state.logPeriod,
    entrepriseId: state.logEnt,
    ip: state.logIp,
    query: state.logQ,
  });
  const pg = paginateItems(filtered, state.failPage, 25);
  return `
    <div class="alert">Confidentialité : aucun mot de passe ni jeton n'est jamais enregistré. Les adresses email des tentatives échouées sont masquées et corrélées par empreinte SHA-256.</div>
    ${renderLogFilters(state, SA, false)}
    ${renderLogsTable(pg.items, SA, true)}
    ${renderPagination('failures', pg.page, pg.totalPages, pg.total)}`;
}

function renderSessionsTab(state, stats, SA, currentUid) {
  const q = String(state.sessQ || '').trim().toLowerCase();
  const st = state.sessStatut || 'TOUS';
  const entId = state.sessEnt || '';

  const rows = (stats.enrichedSessions || []).filter(s => {
    if (st !== 'TOUS' && s.effective_statut !== st) return false;
    if (entId && String(s.entreprise_id || '') !== entId) return false;
    if (q) {
      const hay = [s.user_nom, s.user_email, s.user_id, s.ip_address, s.browser, s.os].map(v => String(v || '').toLowerCase()).join(' ');
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const entOpts = `<option value="">Toutes les institutions</option>`
    + (SA?.entreprises || []).map(e => `<option value="${esc(e.id)}" ${entId === e.id ? 'selected' : ''}>${esc(e.nom)}</option>`).join('');

  return `
    <div class="alert">${esc(AUTH_LIMITATIONS.supabaseSessionsScope)}</div>
    <div class="bar">
      <input data-authsecf="sessQ" placeholder="Filtrer utilisateur, IP, navigateur…" value="${esc(state.sessQ || '')}">
      <select data-authsecf="sessStatut" style="max-width:170px">
        ${['TOUS', 'ACTIVE', 'INACTIVE', 'EXPIREE', 'DECONNECTEE', 'REVOQUEE'].map(x => `<option value="${x}" ${st === x ? 'selected' : ''}>${x}</option>`).join('')}
      </select>
      <select data-authsecf="sessEnt" style="max-width:200px">${entOpts}</select>
      <button type="button" class="btn sm" data-a="authsec_csv" data-id="sessions">Exporter CSV</button>
    </div>
    ${rows.length ? `<div class="table-wrap"><table>
      <thead><tr>
        <th>Utilisateur</th>
        <th>Institution</th>
        <th>Statut & Vérification</th>
        <th>IP</th>
        <th>Appareil / Navigateur</th>
        <th>Début / Dernière activité / Fin</th>
        <th>Actions</th>
      </tr></thead>
      <tbody>
        ${rows.map(s => {
          const canRevoke = (s.effective_statut === 'ACTIVE' || s.effective_statut === 'INACTIVE') && s.user_id !== currentUid;
          return `<tr>
            <td>
              <b>${esc(s.user_nom || s.user_email || 'Utilisateur')}</b><br>
              <small>${esc(s.user_role || '')}${s.user_email ? ' · ' + esc(s.user_email) : ''}</small>
            </td>
            <td>${esc(entName(SA, s.entreprise_id))}</td>
            <td>${sevBadge(s.effective_statut)}<br>${sevBadge(s.verification_level || 'OBSERVEE_AYIFIN')}</td>
            <td><span class="authsec-ip">${esc(s.ip_address || 'Indisponible')}</span></td>
            <td><b>${esc(s.device_type || 'INCONNU')}</b><br><small>${esc(s.browser || 'Inconnu')} · ${esc(s.os || 'Inconnu')}</small></td>
            <td>
              <small>Début : ${fdt(s.started_at)}</small><br>
              <small>Actif : ${fdt(s.last_seen_at)}</small>
              ${s.ended_at ? `<br><small>Fin : ${fdt(s.ended_at)}</small>` : ''}
            </td>
            <td>
              <div class="acts" style="margin:0">
                <a class="btn sm alt" href="#/authsec/user/${esc(s.user_id)}">Fiche</a>
                ${canRevoke ? `<button type="button" class="btn sm del" data-a="authsec_revokesess" data-id="${esc(s.id)}">Révoquer</button>` : ''}
              </div>
            </td>
          </tr>`;
        }).join('')}
      </tbody>
    </table></div>` : empty('Aucune session enregistrée')}`;
}

function renderDevicesTab(state) {
  const { ips, devices } = aggregateDevicesAndIps(state.logs, state.sessions);
  return `
    <div class="alert">${esc(AUTH_LIMITATIONS.ipCollectionScope)}<br><small>${esc(AUTH_LIMITATIONS.sharedIpNote)}</small></div>
    <h2>Adresses IP observées (${ips.length})</h2>
    ${ips.length ? `<div class="table-wrap"><table>
      <thead><tr>
        <th>Adresse IP</th>
        <th>Réussies</th>
        <th>Échecs</th>
        <th>Utilisateurs</th>
        <th>Institutions</th>
        <th>Dernière activité</th>
        <th>État</th>
        <th>Action</th>
      </tr></thead>
      <tbody>
        ${ips.map(ip => `<tr>
          <td><span class="authsec-ip">${esc(ip.ip)}</span></td>
          <td class="green"><b>${ip.successCount}</b></td>
          <td class="${ip.failedCount ? 'red' : ''}"><b>${ip.failedCount}</b></td>
          <td>${ip.usersCount}</td>
          <td>${ip.entreprisesCount}</td>
          <td>${fdt(ip.lastSeenAt)}</td>
          <td>${ip.suspicious ? '<span class="badge red">À SURVEILLER</span>' : '<span class="badge green">NORMAL</span>'}</td>
          <td><button type="button" class="btn sm alt" data-a="authsec_filterip" data-id="${esc(ip.ip)}">Voir logs</button></td>
        </tr>`).join('')}
      </tbody>
    </table></div>` : empty('Aucune adresse IP enregistrée')}

    <h2 style="margin-top:18px">Appareils, navigateurs et systèmes (${devices.length})</h2>
    ${devices.length ? `<div class="table-wrap"><table>
      <thead><tr>
        <th>Type d'appareil</th>
        <th>Navigateur</th>
        <th>Système (OS)</th>
        <th>Événements</th>
        <th>Utilisateurs distincts</th>
        <th>Dernière activité</th>
      </tr></thead>
      <tbody>
        ${devices.map(d => `<tr>
          <td><b>${esc(d.device_type)}</b></td>
          <td>${esc(d.browser)}</td>
          <td>${esc(d.os)}</td>
          <td>${d.eventsCount}</td>
          <td>${d.usersCount}</td>
          <td>${fdt(d.lastSeenAt)}</td>
        </tr>`).join('')}
      </tbody>
    </table></div>` : empty('Aucun appareil enregistré')}`;
}

function renderAlertsTab(state, SA) {
  const fStat = state.alertStatut || 'TOUTES';
  const fSev = state.alertSev || 'TOUTES';
  const list = (state.alerts || []).filter(a => {
    if (fStat !== 'TOUTES' && a.statut !== fStat) return false;
    if (fSev !== 'TOUTES' && a.severite !== fSev) return false;
    return true;
  });

  return `
    <div class="bar">
      <select data-authsecf="alertStatut" style="max-width:180px">
        ${['TOUTES', 'OUVERTE', 'EN_ANALYSE', 'RESOLUE', 'IGNOREE'].map(s => `<option value="${s}" ${fStat === s ? 'selected' : ''}>${s}</option>`).join('')}
      </select>
      <select data-authsecf="alertSev" style="max-width:180px">
        ${['TOUTES', 'CRITIQUE', 'ELEVEE', 'MOYENNE', 'FAIBLE'].map(s => `<option value="${s}" ${fSev === s ? 'selected' : ''}>${s}</option>`).join('')}
      </select>
      <button type="button" class="btn sm" data-a="authsec_csv" data-id="alerts">Exporter CSV</button>
    </div>
    ${list.map(a => `<div class="row wrap">
      <div style="flex:1;min-width:250px">
        <b>${esc(a.titre)}</b>${sevBadge(a.severite)}${sevBadge(a.statut)}<span class="badge">${esc(ALERT_RULE_LABELS[a.rule_code] || a.rule_code)}</span>
        <small>${esc(entName(SA, a.entreprise_id))} · Occurrences : <b>${a.occurrence_count || 1}</b> · IP : <span class="authsec-ip">${esc(a.ip_address || '—')}</span> · ${fdt(a.created_at)}</small>
        ${a.details ? `<small style="color:var(--tx)">${esc(a.details)}</small>` : ''}
      </div>
      <div class="acts" style="margin:0">
        ${a.user_id ? `<a class="btn sm alt" href="#/authsec/user/${esc(a.user_id)}">Fiche utilisateur</a>` : ''}
        ${a.statut === 'OUVERTE' ? `<button type="button" class="btn sm alt" data-a="authsec_alertstat" data-id="${esc(a.id)}" data-statut="EN_ANALYSE">Analyser</button>` : ''}
        ${a.statut !== 'RESOLUE' ? `<button type="button" class="btn sm green" data-a="authsec_alertstat" data-id="${esc(a.id)}" data-statut="RESOLUE">Résoudre</button>` : ''}
        ${a.statut !== 'IGNOREE' && a.statut !== 'RESOLUE' ? `<button type="button" class="btn sm alt" data-a="authsec_alertstat" data-id="${esc(a.id)}" data-statut="IGNOREE">Ignorer</button>` : ''}
      </div>
    </div>`).join('') || empty('Aucune alerte de sécurité enregistrée')}`;
}

function renderUsersIndexTab(state, SA) {
  const q = String(state.userQ || '').trim().toLowerCase();
  const entId = state.userEnt || '';
  const authMap = new Map((state.authUsers || []).map(u => [u.id, u]));

  const users = (SA?.users || []).filter(u => {
    if (entId && String(u.entreprise_id || '') !== entId) return false;
    if (q) {
      const hay = [u.nom_complet, u.username, u.email, u.id, u.role].map(v => String(v || '').toLowerCase()).join(' ');
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const entOpts = `<option value="">Toutes les institutions</option>`
    + (SA?.entreprises || []).map(e => `<option value="${esc(e.id)}" ${entId === e.id ? 'selected' : ''}>${esc(e.nom)}</option>`).join('');

  return `
    <div class="bar">
      <input data-authsecf="userQ" placeholder="Rechercher un utilisateur (nom, email, UID)…" value="${esc(state.userQ || '')}">
      <select data-authsecf="userEnt" style="max-width:210px">${entOpts}</select>
    </div>
    ${users.length ? `<div class="table-wrap"><table>
      <thead><tr>
        <th>Utilisateur</th>
        <th>Rôle & Institution</th>
        <th>Statut AYIFIN / Auth</th>
        <th>Dernière connexion connue</th>
        <th>Réussites / Échecs</th>
        <th>Fiche sécurité</th>
      </tr></thead>
      <tbody>
        ${users.map(u => {
          const prof = buildUserSecurityProfile(u, authMap.get(u.id) || null, state.logs, state.sessions, state.alerts, SA.entreprises, state.settings);
          return `<tr>
            <td><b>${esc(u.nom_complet || u.username)}</b><br><small>${esc(u.email || '')}</small></td>
            <td><span class="badge">${esc(ROLE_LBL[u.role] || u.role)}</span><br><small>${esc(prof.entreprise?.nom || 'Plateforme globale')}</small></td>
            <td>${statutBadge(u.actif ? 'ACTIF' : 'SUSPENDU')} ${prof.isAuthBanned ? '<span class="badge red">BANNI AUTH</span>' : ''}</td>
            <td>${prof.lastSignInKnown ? fdt(prof.lastSignInKnown) : 'Aucune enregistrée'}</td>
            <td><span class="green"><b>${prof.successCount}</b></span> / <span class="${prof.failedCount ? 'red' : ''}"><b>${prof.failedCount}</b></span></td>
            <td><a class="btn sm" href="#/authsec/user/${esc(u.id)}">Ouvrir la fiche</a></td>
          </tr>`;
        }).join('')}
      </tbody>
    </table></div>` : empty('Aucun utilisateur')}`;
}

function renderUserSecurityDetail(uid, state, SA, currentUid) {
  const user = (SA?.users || []).find(u => u.id === uid);
  if (!user) {
    return `<div class="acts"><a class="btn sm alt" href="#/authsec/users">&larr; Retour aux utilisateurs</a></div>` + empty('Utilisateur introuvable');
  }

  const authMeta = state.selectedAuthUser?.id === uid
    ? state.selectedAuthUser
    : (state.authUsers || []).find(a => a.id === uid) || null;
  const prof = buildUserSecurityProfile(user, authMeta, state.logs, state.sessions, state.alerts, SA.entreprises, state.settings);
  const isProtected = user.id === currentUid || user.role === 'SUPERADMIN';

  return `
    <div class="bar">
      <a class="btn sm alt" href="#/authsec/users">&larr; Toutes les fiches utilisateurs</a>
      <button type="button" class="btn sm alt" data-a="authsec_userdetail" data-id="${esc(uid)}">Actualiser métadonnées Auth</button>
    </div>

    <div class="card">
      <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:flex-start">
        <div>
          <h2 style="margin:0">${esc(user.nom_complet || user.username)}</h2>
          <small>${esc(user.email || '—')} · UID Auth : <span class="authsec-ip">${esc(user.id)}</span></small>
          <small>Institution : <b>${esc(prof.entreprise?.nom || 'Plateforme globale')}</b> · Rôle : <span class="badge">${esc(ROLE_LBL[user.role] || user.role)}</span></small>
        </div>
        <div>
          ${statutBadge(user.actif ? 'ACTIF' : 'SUSPENDU')}
          ${prof.isAuthBanned ? `<span class="badge red">SUSPENDU SUPABASE AUTH</span>` : '<span class="badge green">AUTH AUTORISÉ</span>'}
        </div>
      </div>

      <div class="kpi">
        <div class="card"><small>Création Auth</small><b class="n" style="font-size:0.9rem">${prof.authCreatedAt ? fdt(prof.authCreatedAt) : '—'}</b></div>
        <div class="card"><small>Dernière connexion connue</small><b class="n" style="font-size:0.9rem">${prof.lastSignInKnown ? fdt(prof.lastSignInKnown) : 'Jamais'}</b></div>
        <div class="card"><small>Réussies / Échecs (journal)</small><b class="n"><span class="green">${prof.successCount}</span> / <span class="${prof.failedCount ? 'red' : ''}">${prof.failedCount}</span></b></div>
        <div class="card"><small>Sessions actives / Alertes</small><b class="n">${prof.activeSessionsCount} / <span class="${prof.openAlertsCount ? 'red' : 'green'}">${prof.openAlertsCount}</span></b></div>
      </div>

      ${!isProtected ? `<div class="acts">
        <button type="button" class="btn sm alt" data-a="authsec_revokeuser" data-id="${esc(uid)}">Fermer toutes les sessions AYIFIN</button>
        ${prof.isAuthBanned || !user.actif
          ? `<button type="button" class="btn sm green" data-a="authsec_unbanuser" data-id="${esc(uid)}">Débloquer l'accès Auth & Réactiver</button>`
          : `<button type="button" class="btn sm del" data-a="authsec_banuser" data-id="${esc(uid)}">Bloquer l'accès Supabase Auth</button>`}
      </div>` : `<small>Ce compte (${esc(user.role)}) est protégé contre les actions de blocage/révocation depuis ce panneau.</small>`}
    </div>

    <div class="grid-charts">
      <div class="card">
        <h3 style="margin-top:0">Historique des adresses IP (${prof.ips.length})</h3>
        ${prof.ips.map(i => `<div class="row"><div><b class="authsec-ip">${esc(i.ip)}</b><small>${i.count} événement(s)</small></div><small>${fdt(i.lastSeen)}</small></div>`).join('') || empty('Aucune IP enregistrée')}
      </div>
      <div class="card">
        <h3 style="margin-top:0">Appareils et navigateurs (${prof.devices.length})</h3>
        ${prof.devices.map(d => `<div class="row"><div><b>${esc(d.device_type)} · ${esc(d.browser)}</b><small>${esc(d.os)} · ${d.count} événement(s)</small></div><small>${fdt(d.lastSeen)}</small></div>`).join('') || empty('Aucun appareil enregistré')}
      </div>
    </div>

    <h2>Sessions observées (${prof.sessions.length})</h2>
    ${prof.sessions.slice(0, 15).map(s => `<div class="row wrap">
      <div>
        ${sevBadge(s.effective_statut)} ${sevBadge(s.verification_level || 'OBSERVEE_AYIFIN')}
        <b class="authsec-ip">${esc(s.ip_address || 'IP indisponible')}</b> · ${esc(s.browser || 'Inconnu')} / ${esc(s.os || 'Inconnu')}
        <small>Début : ${fdt(s.started_at)} · Dernière activité : ${fdt(s.last_seen_at)}${s.ended_at ? ' · Fin : ' + fdt(s.ended_at) : ''}</small>
      </div>
      ${!isProtected && ['ACTIVE', 'INACTIVE'].includes(s.effective_statut)
        ? `<button type="button" class="btn sm del" data-a="authsec_revokesess" data-id="${esc(s.id)}">Révoquer</button>`
        : ''}
    </div>`).join('') || empty('Aucune session enregistrée')}

    <h2>Alertes de sécurité associées (${prof.alerts.length})</h2>
    ${prof.alerts.map(a => `<div class="row wrap">
      <div><b>${esc(a.titre)}</b>${sevBadge(a.severite)}${sevBadge(a.statut)}<small>${esc(a.details || '')} · ${fdt(a.created_at)}</small></div>
    </div>`).join('') || empty('Aucune alerte associée')}

    <h2>Journal d'activité Auth (${prof.logs.length})</h2>
    ${renderLogsTable(prof.logs.slice(0, 40), SA, false)}`;
}

function renderSettingsTab(state) {
  const s = state.settings || {};
  return `
    <div class="card">
      <h3 style="margin-top:0">Règles de surveillance et seuils d'alertes Auth</h3>
      <form id="fauthsec_settings" class="form">
        <div class="form-grid">
          <label>Expiration d'inactivité session (minutes)
            <input name="session_idle_minutes" type="number" min="5" max="1440" value="${s.session_idle_minutes ?? 30}" required>
          </label>
          <label>Durée maximale de session observée (heures)
            <input name="session_max_hours" type="number" min="1" max="720" value="${s.session_max_hours ?? 24}" required>
          </label>
          <label>Seuil d'échecs successifs pour alerte
            <input name="failed_attempts_threshold" type="number" min="2" max="50" value="${s.failed_attempts_threshold ?? 5}" required>
          </label>
          <label>Fenêtre temporelle des échecs (minutes)
            <input name="failed_window_minutes" type="number" min="1" max="1440" value="${s.failed_window_minutes ?? 15}" required>
          </label>
          <label>Seuil multi-comptes sur une même IP (par heure)
            <input name="multi_account_ip_threshold" type="number" min="2" max="100" value="${s.multi_account_ip_threshold ?? 3}" required>
          </label>
          <label>Durée de conservation des journaux (jours)
            <input name="retention_jours" type="number" min="7" max="3650" value="${s.retention_jours ?? 90}" required>
          </label>
        </div>
        <label class="check-row">
          <input type="checkbox" name="alert_new_ip" ${s.alert_new_ip !== false ? 'checked' : ''}>
          <span>Générer une alerte lors d'une connexion depuis une nouvelle adresse IP</span>
        </label>
        <label class="check-row">
          <input type="checkbox" name="alert_multi_session" ${s.alert_multi_session !== false ? 'checked' : ''}>
          <span>Générer une alerte lors de sessions simultanées sur plusieurs appareils / IP</span>
        </label>
        <button type="submit" class="btn big">Enregistrer les paramètres de sécurité</button>
      </form>
    </div>

    <div class="card">
      <h3 style="margin-top:0">Purge manuelle contrôlée (Rétention ${s.retention_jours ?? 90} jours)</h3>
      <small style="margin-bottom:10px">Supprime uniquement les journaux Auth et sessions fermées plus anciens que la durée de rétention configurée. Aucune donnée financière ou métier n'est touchée.</small>
      <button type="button" class="btn del" data-a="authsec_purge">Purger les journaux expirés</button>
    </div>`;
}

export function renderAuthSecurityView(state, SA, role, currentUid) {
  if (!canAccessAuthSecurity(role)) {
    return '<div class="alert danger">Accès strictement réservé au SUPERADMIN AYIFIN.</div>';
  }

  const td = today();
  const stats = computeAuthSecurityStats(
    state.logs,
    state.sessions,
    state.alerts,
    state.authUsers,
    state.settings,
    td,
  );

  const schemaBanner = !state.schemaReady
    ? `<div class="alert danger"><b>Migration SQL Auth requise :</b> Les tables <code>sa_pro_auth_*</code> ne sont pas encore créées dans Supabase. Exécutez manuellement <b>AYIFIN_AUTH_SECURITY_MIGRATION.sql</b> dans Supabase SQL Editor.</div>`
    : '';

  const edgeBanner = !state.edgeDeployed
    ? `<div class="alert warning"><b>Edge Functions non détectées ou hors ligne${state.edgeStatus ? ` (HTTP ${esc(String(state.edgeStatus))})` : ''} :</b> ${state.edgeError ? `${esc(state.edgeError)} — ` : ''}Déployez <code>auth-login-monitor</code> (avec <code>--no-verify-jwt</code>) et <code>auth-security-admin</code> sur votre projet Supabase pour activer la capture d'IP côté serveur, l'audit des tentatives échouées, la synchronisation <code>auth.users</code> et la révocation distante.</div>`
    : '';

  const header = `<div class="bar">
    <div style="flex:1">
      <h2 style="margin:0">CENTRE DE SÉCURITÉ SUPABASE AUTH</h2>
      <small>Surveillance des connexions, sessions et anomalies · ${state.lastLoadedAt ? 'Actualisé : ' + fdt(state.lastLoadedAt) : 'Chargement…'}</small>
    </div>
    <button type="button" class="btn sm alt" data-a="authsec_refresh">Actualiser</button>
  </div>`;

  if (state.activeUserId) {
    return header + schemaBanner + edgeBanner + renderUserSecurityDetail(state.activeUserId, state, SA, currentUid);
  }

  const tab = state.tab || 'overview';
  const tabsHtml = `<div class="sapro-tabs">
    ${AUTH_SEC_TABS.map(t => `<button type="button" class="sapro-tab ${tab === t.key ? 'on' : ''}" data-a="authsec_tab" data-id="${esc(t.key)}">${esc(t.label)}${t.key === 'alerts' && stats.openAlertsCount ? ` <span class="badge red">${stats.openAlertsCount}</span>` : ''}</button>`).join('')}
  </div>`;

  let body = '';
  if (tab === 'overview') body = renderOverviewTab(state, stats, SA, td);
  else if (tab === 'logins') body = renderLoginsTab(state, SA);
  else if (tab === 'failures') body = renderFailuresTab(state, SA);
  else if (tab === 'sessions') body = renderSessionsTab(state, stats, SA, currentUid);
  else if (tab === 'devices') body = renderDevicesTab(state);
  else if (tab === 'alerts') body = renderAlertsTab(state, SA);
  else if (tab === 'users') body = renderUsersIndexTab(state, SA);
  else if (tab === 'settings') body = renderSettingsTab(state);
  else body = renderOverviewTab(state, stats, SA, td);

  return header + schemaBanner + edgeBanner + tabsHtml + body;
}
