/* ============================================================
   ENENSYS GLOBAL PARTNER MAP - MAIN SCRIPT
   Version 1.0 - All data driven from partners.json
   ============================================================ */

'use strict';

// ============================================================
//  SUPABASE DATA LAYER
//  Connects to: https://kjcwbcaeegmsabfsketo.supabase.co
//  All reads/writes go through Supabase.
//  localStorage is used only as offline cache / fallback.
//  Realtime subscription keeps all open browser tabs in sync.
// ============================================================

const SUPABASE_URL  = 'https://kjcwbcaeegmsabfsketo.supabase.co';
const SUPABASE_KEY  = 'sb_publishable_T5eoNRtfpg5g4iGtM99k8g_zAu_SwGI';
const SUPABASE_TABLE = 'business_partners';
const SUPABASE_PUBLISHABLE_KEY = SUPABASE_KEY;

let sbClient = null;
let sbRealtimeChannel = null;
let sbRealtimeRefreshTimer = null;

// ── Marker rebuild guard ──────────────────────────────────────
// Prevents Leaflet recursive stack overflow (RangeError in LineUtil.js).
// Set to true for the entire duration of buildMarkers(); any re-entrant
// call is silently dropped with a console warning.
let _rebuildingMarkers = false;

// ── Own-save guard (v2.5.6) ───────────────────────────────────
// When savePartnerFromForm() succeeds it sets this to saved.id.
// The realtime INSERT handler checks this flag — if the INSERT event
// is for our own mutation (already handled surgically) it skips the
// full rebuild entirely, preventing existing markers from disappearing.
// Auto-cleared 3 s after save as a safety net.
let _pendingSaveId = null;

function getSupabaseClient() {
  if (sbClient) return sbClient;

  if (!window.supabase || typeof window.supabase.createClient !== 'function') {
    const err = new Error('Supabase client library is not loaded. Check the @supabase/supabase-js script tag in index.html.');
    console.error('[Supabase] Client unavailable:', err);
    throw err;
  }

  sbClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return sbClient;
}

function logSupabaseError(action, error) {
  const detail = {
    message: error?.message || String(error),
    code: error?.code || '',
    details: error?.details || '',
    hint: error?.hint || '',
  };
  console.error(`[Supabase] ${action} failed on "${SUPABASE_TABLE}": ${JSON.stringify(detail)}`, error);
}

async function sbUpsertRows(rows) {
  const client = getSupabaseClient();
  const payload = (Array.isArray(rows) ? rows : [rows]).map(prepareSupabaseRow);
  const withUuid = payload.filter(row => isSupabaseUuid(row.id));
  const withoutUuid = payload
    .filter(row => !isSupabaseUuid(row.id))
    .map(({ id, ...row }) => row);
  const saved = [];

  if (withUuid.length) {
    const { data, error } = await client
      .from(SUPABASE_TABLE)
      .upsert(withUuid, { onConflict: 'id' })
      .select('*');

    if (error) {
      logSupabaseError('Upsert existing partners', error);
      throw error;
    }
    if (Array.isArray(data)) saved.push(...data);
  }

  if (withoutUuid.length) {
    const { data, error } = await client
      .from(SUPABASE_TABLE)
      .insert(withoutUuid)
      .select('*');

    if (error) {
      logSupabaseError('Insert new partners', error);
      throw error;
    }
    if (Array.isArray(data)) saved.push(...data);
  }

  return saved;
}

function isSupabaseUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || ''));
}

function normalizeSupabaseProducts(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map(item => safe(item)).filter(Boolean))];
  }
  if (value == null || value === '') return [];
  if (typeof value === 'string') {
    let text = value.trim();
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return normalizeSupabaseProducts(parsed);
    } catch(e) {}
    if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
    return [...new Set(text
      .split(',')
      .map(item => safe(item).replace(/^["'\[\]\s]+|["'\[\]\s]+$/g, ''))
      .filter(Boolean))];
  }
  return [];
}

function prepareSupabaseRow(row) {
  const clean = { ...row };
  if (!isSupabaseUuid(clean.id)) delete clean.id;
  clean.products = normalizeSupabaseProducts(clean.products);
  if (!Array.isArray(clean.products)) {
    throw new Error('Invalid products array: products must be a JavaScript array for Supabase text[].');
  }
  return clean;
}

function getSupabaseUserMessage(action, error) {
  const message = String(error?.message || error || '');
  const code = String(error?.code || '');
  if (/Failed to fetch|NetworkError|Load failed|Supabase client library/i.test(message)) {
    return `Supabase connection failed while trying to ${action}.`;
  }
  if (/products|array literal|text\[\]/i.test(message)) {
    return `Invalid products array while trying to ${action}.`;
  }
  if (code === '23502' || /null value|required/i.test(message)) {
    return `Missing required field while trying to ${action}.`;
  }
  if (code === '22P02' || /invalid input syntax|invalid input/i.test(message)) {
    return `Database rejected ${action}: invalid input.`;
  }
  return `Database rejected ${action}. See the console for details.`;
}

function scheduleRealtimeRefresh() {
  clearTimeout(sbRealtimeRefreshTimer);
  sbRealtimeRefreshTimer = setTimeout(async () => {
    sbRealtimeRefreshTimer = null;
    console.info('[Refresh] Realtime event triggered full refresh.');
    await refreshAllData({ silent: true, source: 'realtime' });
  }, 800); // 800ms debounce — batches rapid realtime events
}

// Column mapper: JS object to Supabase row

/**
 * Convert our normalised JS partner object into a Supabase table row.
 * Only columns that actually exist in the table are written.
 */
function partnerToRow(p) {
  const row = {
    company_name:     p.companyName   || '',
    country:          p.country       || '',
    city:             p.city          || '',
    region:           p.region        || '',
    partner_type:     p.partnerType   || '',
    sector:           p.sector        || '',
    status:           p.status        || '',
    belt:             normalizeBelt(p.belt || p.intelligence?.trainingBelt || p.intelligence?.trainingStatus) || '',
    key_account:      p.keyAccount    || '',
    website:          p.website       || '',
    logo_url:         p.logoUrl       || '',
    description:      p.description   || '',
    notes:            p.notes         || '',
    products:         normalizeSupabaseProducts(p.enensysSolutions),
    revenue_target:   p.revenueTarget !== '' && p.revenueTarget !== null ? Number(p.revenueTarget) || null : null,
    generated_sales:  p.generatedSales !== '' && p.generatedSales !== null ? Number(p.generatedSales) || null : null,
    budget_status:    p.budgetStatus   || '',
    bp_key_people:    normalizeKeyPeople(p.keyPeople || p.intelligence?.keyPeople || []),
    revenue_history:  parseSupabaseObject(p.revenues || p.intelligence?.revenueByYear || {}),
    latitude:         p.latitude  != null && Number.isFinite(Number(p.latitude))  ? Number(p.latitude)  : null,
    longitude:        p.longitude != null && Number.isFinite(Number(p.longitude)) ? Number(p.longitude) : null,
  };

  if (isSupabaseUuid(p.id)) row.id = p.id;

  return row;
}

function parseSupabaseArray(value, fallback = []) {
  if (Array.isArray(value)) return value;
  if (value == null || value === '') return fallback;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch(e) {
      return value.split(',').map(item => item.trim()).filter(Boolean);
    }
  }
  return fallback;
}

function parseSupabaseObject(value, fallback = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (value == null || value === '') return fallback;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch(e) {}
  }
  return fallback;
}

/**
 * Convert a Supabase table row back into our normalised JS partner object.
 * Preserves all intelligence / meta fields that may exist in the row.
 */
function rowToPartner(row) {
  const solutions = parseSupabaseArray(row.products);
  const keyPeople = parseSupabaseArray(row.bp_key_people);
  const revenues = parseSupabaseObject(row.revenue_history);
  const belt = normalizeBelt(row.belt);

  return {
    id:                row.id            || '',
    companyName:       row.company_name  || '',
    country:           row.country       || '',
    city:              row.city          || '',
    region:            row.region        || '',
    partnerType:       row.partner_type  || '',
    sector:            row.sector        || '',
    status:            row.status        || '',
    belt,
    keyAccount:        row.key_account   || '',
    website:           row.website       || '',
    logoUrl:           row.logo_url      || '',
    description:       row.description   || '',
    notes:             row.notes         || '',
    enensysSolutions:  solutions,
    revenueTarget:     row.revenue_target   != null ? Number(row.revenue_target)  : '',
    generatedSales:    row.generated_sales  != null ? Number(row.generated_sales) : '',
    budgetStatus:      row.budget_status    || '',
    keyPeople,
    revenues,
    latitude:          row.latitude  != null ? Number(row.latitude)  : NaN,
    longitude:         row.longitude != null ? Number(row.longitude) : NaN,
    // Reconstruct minimal intelligence sub-object so existing profile/popup
    // rendering still works without changes
    intelligence: {
      keyAccount:    row.key_account    || '',
      keyPeople,
      budgetStatus:  row.budget_status  || '',
      trainingBelt:  belt,
      revenueByYear: revenues,
      revenueTarget: row.revenue_target  != null ? `${Number(row.revenue_target).toLocaleString('en-US')} EUR` : '',
      target:        row.revenue_target  != null ? `${Number(row.revenue_target).toLocaleString('en-US')} EUR` : '',
      generatedSales:row.generated_sales != null ? `${Number(row.generated_sales).toLocaleString('en-US')} EUR` : '',
      revenueTotal:  row.generated_sales != null ? `${Number(row.generated_sales).toLocaleString('en-US')} EUR` : '',
    },
  };
}

// CRUD operations (all go to Supabase first, cache to localStorage)

/**
 * Load all partners from Supabase.
 * Falls back to localStorage cache if Supabase is unreachable.
 */
async function sbLoadPartners() {
  console.info('[sLoadPartners] start');
  setSbStatus('connecting', 'Connecting...');
  try {
    const client = getSupabaseClient();
    console.info('[sLoadPartners] Supabase query sent');
    const { data, error } = await client
      .from(SUPABASE_TABLE)
      .select('*')
      .order('company_name', { ascending: true });

    console.info('[sLoadPartners] Supabase response received');
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    if (!Array.isArray(rows)) throw new Error('Unexpected Supabase response');

    // If table is empty, seed with partners.json (initial import)
    if (rows.length === 0) {
      console.info('[Supabase] Table is empty - seeding from partners.json ...');
      const seeded = await sbSeedFromJson();
      return seeded;
    }

    const partners = rows.map(rowToPartner);
    const enriched = enrichPartnerData(mergeOfficialPartners(partners));
    console.info('[sLoadPartners] partners parsed:', enriched.length);
    // Cache locally for offline fallback
    try { localStorage.setItem(STATE.storageKey, JSON.stringify({ partners: enriched })); } catch(e) {}
    console.info('[sLoadPartners] done —', enriched.length, 'partners loaded from cloud.');
    setSbStatus('online', 'Cloud Active');
    return enriched;

  } catch (err) {
    console.error('[sLoadPartners] failed:', err.message);
    logSupabaseError('Load partners', err);
    setSbStatus('offline', 'Offline (cached)');
    showToast(getSupabaseUserMessage('load partners', err), 'warn');
    return sbLoadFromCache();
  }
}

/** Seed Supabase with all records from partners.json */
async function sbSeedFromJson() {
  try {
    const res = await fetch('partners.json');
    if (!res.ok) throw new Error('Cannot load partners.json');
    const data = await res.json();
    const raw = Array.isArray(data) ? data : (data.partners || []);
    const enriched = enrichPartnerData(mergeOfficialPartners(raw));

    // Upsert all records - idempotent
    const rows = enriched.map(partnerToRow);
    const savedRows = await sbUpsertRows(rows);
    const seededPartners = savedRows.length
      ? enrichPartnerData(mergeOfficialPartners(savedRows.map(rowToPartner)))
      : enriched;
    console.info(`[Supabase] Seeded ${rows.length} records from partners.json.`);
    try { localStorage.setItem(STATE.storageKey, JSON.stringify({ partners: seededPartners })); } catch(e) {}
    setSbStatus('online', 'Cloud Active');
    return seededPartners;
  } catch(err) {
    logSupabaseError('Seed from partners.json', err);
    showToast(getSupabaseUserMessage('seed partners', err), 'warn');
    return sbLoadFromCache();
  }
}

/** Load from localStorage fallback */
function sbLoadFromCache() {
  try {
    const raw = localStorage.getItem(STATE.storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const partners = Array.isArray(parsed.partners) ? parsed.partners : [];
    return enrichPartnerData(mergeOfficialPartners(partners));
  } catch(err) {
    console.warn('[Supabase] Cache read failed:', err);
    return [];
  }
}

/**
 * Upsert a single partner into Supabase.
 * Updates STATE.partners and localStorage cache.
 * Returns the saved partner (normalised).
 */
async function sbUpsertPartner(partner) {
  const row = partnerToRow(partner);
  const previousId = partner.id;
  try {
    const [saved] = await sbUpsertRows(row);
    if (!saved) throw new Error('Supabase upsert returned no saved row.');
    const normalised = normalizePartnerRecord(rowToPartner(saved));
    Object.defineProperty(normalised, '_cloudSaved', { value: true, enumerable: false });
    updateStatePartner(normalised, previousId);
    console.info(`[Supabase] Upserted: ${normalised.companyName}`);
    return normalised;
  } catch(err) {
    logSupabaseError(`Save partner "${partner.companyName || partner.id}"`, err);
    updateStatePartner(partner);
    Object.defineProperty(partner, '_cloudSaved', { value: false, enumerable: false });
    showToast(`${getSupabaseUserMessage('save partner', err)} Saved locally only.`, 'warn');
    return partner;
  }
}

/**
 * Delete a partner from Supabase by id.
 */
async function sbDeletePartner(partnerId) {
  if (!isSupabaseUuid(partnerId)) {
    console.info(`[Supabase] Skipped cloud delete for local-only partner id=${partnerId}.`);
    return true;
  }

  try {
    const client = getSupabaseClient();
    const { error } = await client
      .from(SUPABASE_TABLE)
      .delete()
      .eq('id', partnerId);

    if (error) throw error;
    console.info(`[Supabase] Deleted partner id=${partnerId}`);
    return true;
  } catch(err) {
    logSupabaseError(`Delete partner "${partnerId}"`, err);
    showToast(getSupabaseUserMessage('delete partner', err), 'warn');
    return false;
  }
}

/** Update STATE.partners array and persist cache */
function updateStatePartner(partner, previousId = partner.id) {
  const idx = STATE.partners.findIndex(p => p.id === partner.id || (previousId && p.id === previousId));
  if (idx >= 0) {
    STATE.partners.splice(idx, 1, partner);
  } else {
    STATE.partners.push(partner);
  }
  try { localStorage.setItem(STATE.storageKey, JSON.stringify({ partners: STATE.partners })); } catch(e) {}
}

// Realtime subscription

/**
 * Subscribe to Supabase Realtime changes on the business_partners table.
 * On any INSERT / UPDATE / DELETE, reload all partners and refresh the UI.
 * Uses the official Supabase client Realtime channel.
 */
function sbSubscribeRealtime() {
  try {
    const client = getSupabaseClient();

    if (sbRealtimeChannel) {
      client.removeChannel(sbRealtimeChannel);
      sbRealtimeChannel = null;
    }

    sbRealtimeChannel = client
      .channel(`public:${SUPABASE_TABLE}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: SUPABASE_TABLE },
        payload => {
          try {
            const type = payload.eventType;
            const record = payload.new || {};
            const old = payload.old || {};

            if (type === 'DELETE') {
              const deletedId = old.id || record.id;
              if (deletedId) {
                STATE.partners = STATE.partners.filter(p => p.id !== deletedId);
                if (STATE.selectedPartnerId === deletedId) closePartnerProfile();
                // Surgical marker removal — removes from registry + cluster immediately
                removeMarkerForPartner(deletedId);
                scheduleRealtimeRefresh();
                showToast('A partner was removed by another user.', 'info');
              }
              return;
            }

            const updated = normalizePartnerRecord(rowToPartner(record));

            if (type === 'UPDATE') {
              // Only rebuild markers if coordinates actually changed.
              // Name/notes/sector changes don't need a map rebuild.
              const prev = STATE.partners.find(p => p.id === updated.id);
              const coordsChanged = !prev ||
                String(prev.latitude)  !== String(updated.latitude) ||
                String(prev.longitude) !== String(updated.longitude);

              updateStatePartner(updated);

              if (coordsChanged) {
                console.info('[Realtime] Coords changed for', updated.companyName, '— scheduling marker rebuild.');
                scheduleRealtimeRefresh();
              } else {
                // Refresh list + stats only — no marker rebuild needed
                console.info('[Realtime] No coord change for', updated.companyName, '— skipping marker rebuild.');
                const _display = STATE.filtered.length ? STATE.filtered : STATE.partners;
                renderPartnerList(_display);
                updateStats(_display);
              }

              showToast(`${updated.companyName} was updated by another user.`, 'info');
              if (STATE.editingId && STATE.editingId === updated.id) {
                showToast(`⚠️ ${updated.companyName} was just updated by another user while you are editing it.`, 'warn');
              }
            } else {
              // INSERT — check if this is our own save (already handled surgically)
              if (_pendingSaveId && updated.id === _pendingSaveId) {
                console.info('[Realtime] INSERT for own BP', updated.companyName, '— skipping rebuild (handled surgically)');
                _pendingSaveId = null;
                updateStatePartner(updated); // ensure state has the server-side copy
                return;
              }
              // Another user's BP — surgical marker add + debounced refresh for list/stats/countries
              console.info('[Realtime] INSERT from another user:', updated.companyName, '— surgical upsert.');
              updateStatePartner(updated);
              upsertMarkerForPartner(updated);
              scheduleRealtimeRefresh();
              showToast(`${updated.companyName} was added by another user.`, 'info');
            }
          } catch (err) {
            logSupabaseError('Handle realtime payload', err);
          }
        }
      )
      .subscribe(status => {
        if (status === 'SUBSCRIBED') {
          console.info('[Supabase Realtime] Connected.');
          setSbStatus('connected', 'Cloud Sync');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.error(`[Supabase Realtime] Subscription ${status}.`);
          setSbStatus('reconnecting', 'Reconnecting...');
        } else if (status === 'CLOSED') {
          console.error('[Supabase Realtime] Subscription closed.');
          setSbStatus('offline', 'Offline (cached)');
        }
      });

    return;
  } catch (err) {
    logSupabaseError('Start realtime subscription', err);
    setSbStatus('offline', 'Offline (cached)');
    return;
  }


}

// Toast notification

/**
 * Show a non-blocking toast message at the bottom of the screen.
 * type: 'info' | 'warn' | 'success'
 */
function setSbStatus(state, label) {
  const dot  = document.getElementById('sb-status-dot');
  const text = document.getElementById('sb-status-label');
  if (dot)  dot.dataset.state = state;
  if (text) text.textContent = label;
}

function showToast(message, type = 'info') {
  let container = document.getElementById('sb-toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'sb-toast-container';
    container.style.cssText = [
      'position:fixed',
      'bottom:90px',
      'left:50%',
      'transform:translateX(-50%)',
      'z-index:99990',
      'display:flex',
      'flex-direction:column',
      'align-items:center',
      'gap:8px',
      'pointer-events:none',
    ].join(';');
    document.body.appendChild(container);
  }

  const colors = {
    info:    'rgba(10,22,14,0.92)',
    warn:    'rgba(40,20,0,0.94)',
    success: 'rgba(10,25,12,0.94)',
  };
  const borders = {
    info:    'rgba(166,206,57,0.4)',
    warn:    'rgba(255,160,40,0.5)',
    success: 'rgba(100,220,80,0.5)',
  };

  const toast = document.createElement('div');
  toast.style.cssText = [
    `background:${colors[type] || colors.info}`,
    `border:1px solid ${borders[type] || borders.info}`,
    'color:#d4f0b8',
    'font-family:\'JetBrains Mono\',monospace',
    'font-size:11px',
    'letter-spacing:0.08em',
    'padding:8px 18px',
    'border-radius:8px',
    'backdrop-filter:blur(12px)',
    'box-shadow:0 4px 20px rgba(0,0,0,0.5)',
    'opacity:0',
    'transition:opacity 0.3s ease',
    'max-width:min(720px,calc(100vw - 32px))',
    'white-space:normal',
    'text-align:center',
  ].join(';');
  toast.textContent = message;
  container.appendChild(toast);

  // Fade in
  requestAnimationFrame(() => { toast.style.opacity = '1'; });

  // Auto-dismiss after 4 s
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 350);
  }, 4000);
}



// State
const STATE = {
  map: null,
  partners: [],
  filtered: [],
  markers: [],
  markersByPartnerId: {},   // fast O(1) lookup: partner.id → Leaflet marker
  markerLayer: null,
  geoLayer: null,
  countryLabelLayer: null,
  hqLayer: null,
  geoData: null,
  presentCountries: new Set(),
  filters: { search: '', region: '', country: '', type: '', sector: '', solution: [], status: '', belt: '', keyAccount: '', budgetStatus: '' },
  sidebarOpen: true,
  countryLabelsVisible: true,
  bpMarkersVisible: true,
  performanceMode: false,
  filterDebounceTimer: null,
  listRenderToken: 0,
  storageKey: 'enensys-partners-v1',
  keyAccountsStorageKey: 'enensys-key-accounts-v1.6',
  labelVisibilityKey: 'enensys-country-labels-v1.6',
  markerVisibilityKey: 'enensys-bp-markers-v1.7',
  performanceModeKey: 'enensys-performance-mode-v1.7',
  editorLayoutKey: 'enensys-editor-layout-v1.5',
  editingId: null,
  selectedPartnerId: null,
  keyAccounts: [],
};

const APP_BOOT_STARTED_AT = performance.now();
let loadingProgressTimer = null;

// Region colour palette
const REGION_COLORS = {
  'APAC':          { fill: '#A6CE39', border: '#C8E870', glow: 'rgba(166,206,57,0.35)' },
  'EMEA':          { fill: '#4DFFD2', border: '#7FFFDF', glow: 'rgba(77,255,210,0.25)' },
  'LATAM':         { fill: '#FFD24D', border: '#FFE080', glow: 'rgba(255,210,77,0.25)' },
  'North America': { fill: '#FF8C4D', border: '#FFB07A', glow: 'rgba(255,140,77,0.25)' },
};

const DEFAULT_REGION_COLOR = { fill: '#A6CE39', border: '#C8E870', glow: 'rgba(166,206,57,0.3)' };

const DEFAULT_REVENUE_YEARS = [2022, 2023, 2024, 2025, 2026];

const SOLUTION_OPTIONS = [
  'AdsEdge',
  'ASIIPGuard',
  'CampaignManager',
  'ccBox',
  'CubeAgent Broadband',
  'CubeAgent CC',
  'CubeAgent Mobile',
  'DTTCaster',
  'DualVyper',
  'EWSCaster',
  'GigaCasterII',
  'InverTS',
  'IPGuardV3',
  'IPGuardX',
  'MediaCast AdsReach',
  'MediaCast ATSC',
  'MediaCast Broadband',
  'MediaCast Mobile',
  'ModulCast',
  'Neptune DualRF',
  'RF Switching Unit',
  'SatCasterII',
  'SatLink',
  'SatXpress',
  'SmartGate ATSC',
  'SmartGate ISDB',
  'SmartGate OneBeam',
  'SmartGate SAT',
  'SmartGate T',
  'SmartGate T2',
  'SmartGate T2MIGen',
  'SmartGate vT',
  'SmartGate vT2',
  'Switching Unit',
  'StreamProbe',
  'StreamProbe 2110',
  'SmartGate',
  'DVB-NIP',
  'Satellite Modulators',
  'Twister DAB',
  'Twister II',
  'TxEdge ISDB',
  'TxEdge OneBeam',
  'TxEdge T2V2',
  'Tyger',
  'vAdsEdge',
  'Vortex II',
  'Vortex III',
  'VYP',
  'Vyper',
  'Wideband DVB-S2X Modem IP',
  'DVB-S2X Modem FPGA IP',
  'Other',
];

const BELT_OPTIONS = ['Gold', 'Silver', 'White'];
const BUDGET_STATUS_OPTIONS = ['OK', 'NOT OK'];
const LEGACY_BELT_FIELD = 'rank' + 'ingBelt';
const LEGACY_LABEL_FIELD = 'rank' + 'ing';
const LEGACY_SHORT_FIELD = 'rank';

const COUNTRY_REGION_HINTS = {
  Canada: 'North America',
  'United States': 'North America',
  Brazil: 'LATAM',
  Colombia: 'LATAM',
  Honduras: 'LATAM',
  Peru: 'LATAM',
  France: 'EMEA',
  Germany: 'EMEA',
  Portugal: 'EMEA',
  Spain: 'EMEA',
  Italy: 'EMEA',
  Croatia: 'EMEA',
  Greece: 'EMEA',
  Russia: 'EMEA',
  'Russian Federation': 'EMEA',
  Serbia: 'EMEA',
  Slovakia: 'EMEA',
  Ukraine: 'EMEA',
  Turkey: 'EMEA',
  'Czech Republic': 'EMEA',
  Czechia: 'EMEA',
  Poland: 'EMEA',
  Netherlands: 'EMEA',
  Belgium: 'EMEA',
  Switzerland: 'EMEA',
  Austria: 'EMEA',
  Sweden: 'EMEA',
  Norway: 'EMEA',
  Finland: 'EMEA',
  'United Arab Emirates': 'EMEA',
};

const BASE_CITY_COORDINATES = [
  { country: 'France', city: 'Rennes', latitude: 48.1173, longitude: -1.6778, region: 'EMEA' },
  { country: 'France', city: 'Paris', latitude: 48.8566, longitude: 2.3522, region: 'EMEA' },
  { country: 'United States', city: 'New York', latitude: 40.7128, longitude: -74.0060, region: 'North America' },
  { country: 'United States', city: 'Los Angeles', latitude: 34.0522, longitude: -118.2437, region: 'North America' },
  { country: 'United States', city: 'Atlanta', latitude: 33.7490, longitude: -84.3880, region: 'North America' },
  { country: 'Canada', city: 'Toronto', latitude: 43.6532, longitude: -79.3832, region: 'North America' },
  { country: 'Brazil', city: 'Sao Paulo', latitude: -23.5505, longitude: -46.6333, region: 'LATAM' },
  { country: 'Brazil', city: 'Rio de Janeiro', latitude: -22.9068, longitude: -43.1729, region: 'LATAM' },
  { country: 'United Kingdom', city: 'London', latitude: 51.5072, longitude: -0.1276, region: 'EMEA' },
  { country: 'Germany', city: 'Berlin', latitude: 52.5200, longitude: 13.4050, region: 'EMEA' },
  { country: 'Spain', city: 'Madrid', latitude: 40.4168, longitude: -3.7038, region: 'EMEA' },
  { country: 'Italy', city: 'Milan', latitude: 45.4642, longitude: 9.1900, region: 'EMEA' },
  { country: 'Russia', city: 'Moscow', latitude: 55.7558, longitude: 37.6173, region: 'EMEA' },
  { country: 'Russia', city: 'Saint Petersburg', latitude: 59.9311, longitude: 30.3609, region: 'EMEA' },
  { country: 'Russia', city: 'Novosibirsk', latitude: 55.0084, longitude: 82.9357, region: 'EMEA' },
  { country: 'United Arab Emirates', city: 'Dubai', latitude: 25.2048, longitude: 55.2708, region: 'EMEA' },
  { country: 'United Arab Emirates', city: 'Abu Dhabi', latitude: 24.4539, longitude: 54.3773, region: 'EMEA' },
  { country: 'Singapore', city: 'Singapore', latitude: 1.3521, longitude: 103.8198, region: 'APAC' },
  { country: 'Japan', city: 'Tokyo', latitude: 35.6762, longitude: 139.6503, region: 'APAC' },
  { country: 'India', city: 'Mumbai', latitude: 19.0760, longitude: 72.8777, region: 'APAC' },
  { country: 'India', city: 'Delhi', latitude: 28.6139, longitude: 77.2090, region: 'APAC' },
  { country: 'China', city: 'Beijing', latitude: 39.9042, longitude: 116.4074, region: 'APAC' },
  { country: 'China', city: 'Shanghai', latitude: 31.2304, longitude: 121.4737, region: 'APAC' },
  { country: 'Australia', city: 'Sydney', latitude: -33.8688, longitude: 151.2093, region: 'APAC' },
  { country: 'Thailand', city: 'Bangkok', latitude: 13.7563, longitude: 100.5018, region: 'APAC' },
];

const EXTRA_PARTNERS = [
  {
    id: 'APAC-029',
    companyName: 'ASAT',
    country: 'Thailand',
    city: 'Bangkok',
    latitude: 13.7563,
    longitude: 100.5018,
    region: 'APAC',
    partnerType: 'Infrastructure Vendor',
    sector: 'Infrastructure',
    website: '',
    logoUrl: '',
    description: 'Infrastructure vendor in Thailand.',
    enensysSolutions: [],
    status: 'Active',
    notes: '',
  },
  {
    id: 'EMEA-009',
    companyName: 'Velocix (via Decimagem)',
    country: 'Portugal',
    city: 'Lisbon',
    latitude: 38.7223,
    longitude: -9.1393,
    region: 'EMEA',
    partnerType: 'Infrastructure Vendor',
    sector: 'Infrastructure',
    website: '',
    logoUrl: '',
    description: 'Infrastructure vendor via Decimagem in Portugal.',
    enensysSolutions: [],
    status: 'Active',
    notes: '',
  },
];

const PARTNER_INTELLIGENCE = {
  'beijing idt': {
    salesforceId: '0013X0000346tNM',
    authorizationStatus: 'Authorized',
    belt: 'Gold',
    intelligence: {
      note: 'Partner for switch product',
      health: 'OK',
      customerRefs: 'NRTA',
      contact: 'Ms Vera Wu; vera_wu@idt-satcom.com',
      owner: 'MHO',
      target: '25 000,00 EUR',
      portfolioRole: 'Primary / Secondary',
      revenueTotal: '597 281,13 EUR',
      revenueHistory: ['0,00 EUR', '41 730,00 EUR', '423 058,13 EUR', '103 678,00 EUR', '28 815,00 EUR'],
    },
  },
  'broadtel systems': {
    salesforceId: '001AZ000005569Q',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      nextReview: '19/08/2025',
      owner: 'DMS, CPR',
      target: '20 000,00 EUR',
      revenueTotal: '2 580,00 EUR',
      revenueHistory: ['0,00 EUR', '0,00 EUR', '0,00 EUR', '1 490,00 EUR', '1 090,00 EUR'],
    },
  },
  'double advance technology ltd': {
    salesforceId: '0010O00002NpZg7',
    authorizationStatus: 'Authorized',
    belt: 'Silver',
    intelligence: {
      health: 'OK',
      owner: 'DMS, CPR',
      target: '50 000,00 EUR',
      initiatives: 'Vyper - Modulator Renewal Wave',
      portfolioRole: 'Primary',
      revenueTotal: '113 347,00 EUR',
      revenueHistory: ['9 675,00 EUR', '26 424,00 EUR', '32 800,00 EUR', '9 364,00 EUR', '35 084,00 EUR'],
    },
  },
  'falcon broadcast': {
    salesforceId: '0010O00002MYP53',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'No BP agreement signed. Mutual understanding.',
      health: 'OK',
      target: '100 000,00 EUR',
      portfolioRole: 'Primary',
      revenueTotal: '1 191 721,34 EUR',
      revenueHistory: ['195 756,04 EUR', '554 706,90 EUR', '305 274,40 EUR', '54 836,00 EUR', '81 148,00 EUR'],
    },
  },
  'gencom': {
    salesforceId: '0010O00001s7W6g',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      contact: 'Keith Bremner; kbremner@gencom.com',
      owner: 'DMS, CPR',
      target: '25 000,00 EUR',
      portfolioRole: 'Primary',
      products: 'EdgeProbe+StreamProbe',
      revenueTotal: '25 936,75 EUR',
      revenueHistory: ['0,00 EUR', '0,00 EUR', '25 693,75 EUR', '0,00 EUR', '243,00 EUR'],
    },
  },
  'hbe horizon broadcast electronics': {
    salesforceId: '0012000001CyPnE',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'Only 2 people left, we had some issues with payment.',
      health: 'OK',
      owner: 'DMS, CPR',
      target: '50 000,00 EUR',
      portfolioRole: 'Primary / Secondary',
      initiatives: 'Vyper - Modulator Renewal Wave',
      products: 'IPGuardX',
      trainingBelt: 'White Belt',
      revenueTotal: '5 424,00 EUR',
      revenueHistory: ['0,00 EUR', '0,00 EUR', '0,00 EUR', '0,00 EUR', '5 424,00 EUR'],
    },
  },
  'ideal systems china': {
    salesforceId: '001AZ000003jKgw',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'Individual entities from Taiwan.',
      health: 'OK',
      initiatives: 'Vyper - Modulator Renewal Wave',
    },
  },
  'ideal systems taiwan': {
    salesforceId: '001AZ000004Jf4L',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      owner: 'DMS, CPR',
      target: '50 000,00 EUR',
      portfolioRole: 'Primary / Secondary',
      revenueTotal: '600 806,20 EUR',
      revenueHistory: ['0,00 EUR', '0,00 EUR', '0,00 EUR', '0,00 EUR', '600 806,20 EUR'],
    },
  },
  'jns co': {
    salesforceId: '0012000001hlGD2',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      owner: 'DMS, CPR',
      target: '20 000,00 EUR',
      products: 'IPGuardV3, EdgeProbe+StreamProbe',
      trainingBelt: 'White Belt',
      revenueTotal: '139 361,00 EUR',
      revenueHistory: ['3 085,50 EUR', '48 987,50 EUR', '64 835,00 EUR', '18 585,00 EUR', '3 868,00 EUR'],
    },
  },
  'magna systems engineering': {
    salesforceId: '0012000001Ehqrb',
    authorizationStatus: 'Authorized',
    belt: 'Gold',
    intelligence: {
      health: 'OK',
      contact: 'Tim Banner; tbanner@magnasys.tv / Matthew Clemesha; mclemesha@magnasys.tv',
      owner: 'DMS, CPR',
      target: '150 000,00 EUR',
      portfolioRole: 'Secondary / Primary',
      products: 'Smartgate vT&vT2 for DVB-T &T2, IPGuardV3',
      trainingBelt: 'White Belt',
      revenueTotal: '712 098,70 EUR',
      revenueHistory: ['112 764,50 EUR', '10 085,00 EUR', '55 746,00 EUR', '308 618,00 EUR', '224 885,20 EUR'],
    },
  },
  'magna systems hk': {
    salesforceId: '0012000001EilNf',
    authorizationStatus: 'Authorized',
    belt: 'Gold',
    intelligence: {
      health: 'OK',
      customerRefs: 'PCCW, RTHK',
      contact: 'Mr Frankie Yau; fyau@magnasys.tv',
      owner: 'MHO',
      target: '25 000,00 EUR',
      portfolioRole: 'Secondary / Primary',
      revenueTotal: '0,00 EUR',
    },
  },
  'magna systems sg': {
    salesforceId: '0012000001EitOk',
    authorizationStatus: 'Authorized',
    belt: 'Gold',
    intelligence: {
      health: 'OK',
      contact: 'Patrick So; pso@magnasys.tv',
      owner: 'DMS, CPR',
      target: '50 000,00 EUR',
      portfolioRole: 'Secondary / Primary',
      revenueTotal: '63 240,00 EUR',
      revenueHistory: ['0,00 EUR', '14 505,00 EUR', '24 420,00 EUR', '951,60 EUR', '23 363,40 EUR'],
    },
  },
  'nec': {
    salesforceId: '0012000001CyFCk',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'Focusing on ISDB-T.',
      health: 'OK',
      contact: 'Atsushi Sagata; a-sagata-ab@nec.com',
      owner: 'HSA',
      target: '0,00 EUR',
      portfolioRole: 'Primary',
    },
  },
  'p s sons thailand': {
    salesforceId: '0012000001hi0FI',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      target: '50 000,00 EUR',
      portfolioRole: 'Primary / Secondary',
      revenueTotal: '7 694,00 EUR',
      revenueHistory: ['0,00 EUR', '0,00 EUR', '4 194,00 EUR', '1 750,00 EUR', '1 750,00 EUR'],
    },
  },
  'proace hk': {
    salesforceId: '0012000001EitOa',
    authorizationStatus: 'Authorized',
    belt: 'Gold',
    intelligence: {
      health: 'OK',
      nextReview: '10/07/2025',
      owner: 'DMS',
      target: '150 000,00 EUR',
    },
  },
  'pt digital broadcast media': {
    salesforceId: '001AZ000005r84s',
    authorizationStatus: 'Authorized',
    belt: 'Gold',
    intelligence: {
      health: 'OK',
      target: '100 000,00 EUR',
      products: 'IPGuardX, EdgeProbe+StreamProbe, StreamProbe OTT & VOD',
      trainingBelt: 'White Belt',
      revenueTotal: '456 612,00 EUR',
      revenueHistory: ['0,00 EUR', '128 002,00 EUR', '282 201,00 EUR', '46 409,00 EUR', '0,00 EUR'],
    },
  },
  'rikei': {
    salesforceId: '0013X00003hsghq',
    authorizationStatus: 'Authorized',
    belt: 'Silver',
    intelligence: {
      note: 'Long term partnership.',
      health: 'OK',
      customerRefs: 'JDS',
      contact: 'Homare Tomita; h.tomita@rikei.co.jp',
      owner: 'DMS, CPR, HSA',
      target: '30 000,00 EUR',
      portfolioRole: 'Secondary / Primary',
      revenueTotal: '168 058,00 EUR',
      revenueHistory: ['44 560,50 EUR', '1 050,00 EUR', '24 789,00 EUR', '34 997,00 EUR', '62 661,50 EUR'],
    },
  },
  'shenzhen dvbei': {
    salesforceId: '001AZ000003jKhp',
    authorizationStatus: 'Authorized',
    belt: 'Silver',
    intelligence: {
      note: 'Partner for testing tool. Also active in Singapore?',
      health: 'OK',
      contact: 'Mr David Liang; dwliang@dvbei.com',
      owner: 'MHO',
      target: '25 000,00 EUR',
      portfolioRole: 'Secondary',
      revenueTotal: '105 755,50 EUR',
      revenueHistory: ['10 825,50 EUR', '16 400,00 EUR', '15 540,00 EUR', '40 455,00 EUR', '22 535,00 EUR'],
    },
  },
  'sinotech xinrui': {
    salesforceId: '0013X00003mhMXT',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'Partner for modem product.',
      health: 'OK',
      contact: 'Mr WangXiaoLiang; wangxiaoliang@sinotechxinrui.com',
      owner: 'MHO',
      target: '25 000,00 EUR',
      portfolioRole: 'Primary',
      revenueTotal: '0,00 EUR',
    },
  },
  'smcns': {
    salesforceId: '0012000001CySuU',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'Not really active in our field anymore. Moved to IoT.',
      health: 'OK',
      target: '0,00 EUR',
      revenueTotal: '58 364,00 EUR',
      revenueHistory: ['28 800,00 EUR', '5 347,00 EUR', '10 473,00 EUR', '2 970,00 EUR', '10 774,00 EUR'],
    },
  },
  'sofia express cambodia co ltd': {
    salesforceId: '0013X00002QQbFS',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'Jan 26: BP Agreement tbs.',
      health: 'OK',
      initiatives: 'Vyper - Modulator Renewal Wave',
    },
  },
  'strong bros': {
    salesforceId: '001AZ000005c0z5',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      owner: 'DMS, CPR',
      target: '50 000,00 EUR',
      portfolioRole: 'Primary',
      revenueTotal: '0,00 EUR',
    },
  },
  'tek systems': {
    salesforceId: '0010O00002Kj624',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      target: '0,00 EUR',
      revenueTotal: '26 451,00 EUR',
      revenueHistory: ['0,00 EUR', '26 451,00 EUR', '0,00 EUR', '0,00 EUR', '0,00 EUR'],
    },
  },
  'tekmark': {
    salesforceId: '001AZ000003jKZl',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      owner: 'DMS, CPR',
      target: '20 000,00 EUR',
      revenueTotal: '18 059,24 EUR',
      revenueHistory: ['18 059,24 EUR', '0,00 EUR', '0,00 EUR', '0,00 EUR', '0,00 EUR'],
    },
  },
  'pt transtel universal': {
    salesforceId: '0012000001QQyGG',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      target: '50 000,00 EUR',
      portfolioRole: 'Primary',
      initiatives: 'Vyper - Modulator Renewal Wave',
      revenueTotal: '63 802,20 EUR',
      revenueHistory: ['17 025,00 EUR', '17 535,00 EUR', '0,00 EUR', '0,00 EUR', '29 242,20 EUR'],
    },
  },
  'trinergy': {
    salesforceId: '0012000001CyFXw',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      target: '0,00 EUR',
      portfolioRole: 'Primary',
      revenueTotal: '87 659,00 EUR',
      revenueHistory: ['0,00 EUR', '28 021,00 EUR', '5 916,00 EUR', '52 722,00 EUR', '1 000,00 EUR'],
    },
  },
  'v media a': {
    salesforceId: '001AZ000005O9ua',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      owner: 'DMS, CPR',
      target: '50 000,00 EUR',
      portfolioRole: 'Primary',
      revenueTotal: '112 621,00 EUR',
      revenueHistory: ['12 264,00 EUR', '16 754,00 EUR', '12 462,00 EUR', '5 541,00 EUR', '65 600,00 EUR'],
    },
  },
  'vietcoms': {
    salesforceId: '0012000001Eh5kc',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      owner: 'DMS, CPR',
      target: '25 000,00 EUR',
      portfolioRole: 'Secondary / Primary',
      revenueTotal: '189 755,80 EUR',
      revenueHistory: ['65 830,80 EUR', '6 030,00 EUR', '117 895,00 EUR', '0,00 EUR', '0,00 EUR'],
    },
  },
  'asat': {
    salesforceId: '',
    authorizationStatus: 'Infrastructure Vendor',
    belt: '',
    intelligence: {
      status: 'Infrastructure Vendor',
      trainingStatus: 'Not Invited',
      revenueTotal: '18 750,00 EUR',
      revenueHistory: ['0,00 EUR', '0,00 EUR', '0,00 EUR', '18 750,00 EUR', '0,00 EUR'],
    },
  },
  'amisys doo': {
    salesforceId: '0010O00001mugHB',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      nextReview: '22/10/2025',
      contact: 'Dragan Vuletic',
      owner: 'REL',
      target: '40 000,00 EUR',
      products: 'StreamProbe OTT & VOD',
      revenueTotal: '0,00 EUR',
    },
  },
  'euplink': {
    salesforceId: '0012000001AdXhT',
    authorizationStatus: 'Authorized',
    belt: 'Gold',
    intelligence: {
      note: 'Attention car on vend en direct en France. Partenaire sur MonacoTelecom et Canal+.',
      health: 'OK',
      nextReview: '10/07/2025',
      products: 'Smartgate vT&vT2 for DVB-T &T2, IPGuardX, IPGuardV3, Streamprobe Generic, StreamProbe OTT & VOD',
      trainingBelt: 'White Belt / Green Belt / Yellow Belt',
      revenueTotal: '209 675,00 EUR',
      revenueHistory: ['0,00 EUR', '0,00 EUR', '4 480,00 EUR', '118 490,00 EUR', '86 705,00 EUR'],
    },
  },
  'velocix via decimagem': {
    salesforceId: '',
    authorizationStatus: 'Infrastructure Vendor',
    belt: '',
    intelligence: {
      note: 'Partenaire strategique mABR.',
      status: 'Infrastructure Vendor',
      trainingStatus: 'Not Invited',
      revenueTotal: '0,00 EUR',
    },
  },
  'kapetanovic': {
    salesforceId: '0010O000021OE0m',
    authorizationStatus: 'Authorized',
    belt: 'Gold',
    intelligence: {
      health: 'OK',
      nextReview: '24/04/2025',
      owner: 'REL',
      target: '60 000,00 EUR',
      products: 'Smartgate vT&vT2 for DVB-T &T2, IPGuardX',
      trainingBelt: 'White Belt',
      note: 'Event at the same time.',
      revenueTotal: '61 426,64 EUR',
      revenueHistory: ['815,64 EUR', '25 073,00 EUR', '6 993,00 EUR', '28 545,00 EUR', '0,00 EUR'],
    },
  },
  'mena nets': {
    salesforceId: '001AZ000004qdgf',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      nextReview: '20/10/2025',
      owner: 'RWK',
      target: '150 000,00 EUR',
      initiatives: 'Vyper - Modulator Renewal Wave',
      products: 'EdgeProbe+StreamProbe',
      trainingBelt: 'White Belt',
    },
  },
  'sipa': {
    salesforceId: '0012000001QIDrA',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'GTT meets them 11/24.',
      health: 'OK',
      nextReview: '28/10/2025',
      customerRefs: 'RDC',
      contact: 'Lenka Djurovic; lenka.djurovic@sipa.me',
      owner: 'REL',
      target: '60 000,00 EUR',
      initiatives: 'Vyper - Modulator Renewal Wave',
      products: 'Smartgate vT&vT2 for DVB-T &T2, IPGuardX',
      trainingBelt: 'White Belt',
      revenueTotal: '0,00 EUR',
    },
  },
  'symbolise': {
    salesforceId: '0010O00001pacPS',
    authorizationStatus: 'Agent',
    belt: 'Authorized',
    intelligence: {
      note: 'Mediakind focused.',
      health: 'OK',
      owner: 'RWK',
      target: '0,00 EUR',
    },
  },
  'telmaco': {
    salesforceId: '0012000001Af7Rh',
    authorizationStatus: 'Authorized',
    belt: 'Gold',
    intelligence: {
      note: 'Last contact 21/11/2024.',
      health: 'OK',
      nextReview: '02/06/2025',
      owner: 'REL',
      target: '60 000,00 EUR',
      products: 'IPGuardX, Streamprobe, EdgeProbe+StreamProbe',
      trainingBelt: 'White Belt',
      revenueTotal: '0,00 EUR',
    },
  },
  'triton digital as': {
    salesforceId: '0012000001BRg1z',
    authorizationStatus: 'Authorized',
    belt: 'Silver',
    intelligence: {
      note: 'Important BP. Also covers Czech republic.',
      health: 'OK',
      customerRefs: 'Tower com',
      owner: 'GTT',
      target: '10 000,00 EUR',
      portfolioRole: 'Primary / Secondary',
      products: 'IPGuardV3, EdgeProbe+StreamProbe',
      trainingBelt: 'Yellow Belt / Green Belt',
      revenueTotal: '61 433,00 EUR',
      revenueHistory: ['3 749,00 EUR', '0,00 EUR', '57 216,00 EUR', '0,00 EUR', '468,00 EUR'],
    },
  },
  'abc translations and technologies': {
    salesforceId: '001AZ000004rhPv',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      nextReview: '06/05/2025',
      owner: 'BTT',
      target: '0,00 EUR',
      portfolioRole: 'Secondary / Primary',
    },
  },
  'igetel': {
    salesforceId: '0013X00003bBsIP',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      nextReview: '16/10/2025',
      owner: 'BTT',
      target: '10 000,00 EUR',
      portfolioRole: 'Primary',
      products: 'StreamProbe OTT & VOD',
    },
  },
  'iradio sas': {
    salesforceId: '001AZ0000052wBU',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      nextReview: '24/06/25',
      target: '20 000,00 EUR',
      portfolioRole: 'Primary',
    },
  },
  'lineup': {
    salesforceId: '001AZ000005HUup',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'June 25: presentation techno DTV+ and Enensys solutions, DTV+ ecosystem, MCATSC + SGATSC technical focus.',
      health: 'OK',
      nextReview: '27/02/2025',
      owner: 'BTT',
      target: '25 000,00 EUR',
      portfolioRole: 'Primary',
    },
  },
  'mediatech lab': {
    salesforceId: '001Sb000007GIQ0',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'Contract sent on 18/02/25.',
      health: 'OK',
      nextReview: '21/03/25',
      target: '0,00 EUR',
      products: 'Ads Monitoring SCTE 35',
    },
  },
  'tv digitalbr': {
    salesforceId: '001Sb00000LjS5i',
    authorizationStatus: 'Agent',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      lifecycle: 'Old one',
      target: '0,00 EUR',
      products: 'Smartgate for ATSC3',
      trainingBelt: 'White Belt',
    },
  },
  'video broadcast': {
    salesforceId: '0010O00001lVnXP',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      health: 'OK',
      nextReview: '12/05/2025',
      target: '10 000,00 EUR',
      portfolioRole: 'Secondary / Primary',
    },
  },
  'mdl communications': {
    salesforceId: '001AZ0000059Gis',
    authorizationStatus: 'Authorized',
    belt: 'Authorized',
    intelligence: {
      note: 'No business yet. Ralph is having a call with a contact today.',
      health: 'OK',
      nextReview: '23/05/2025',
      owner: 'RBN',
      target: '50 000,00 EUR',
      portfolioRole: 'Secondary / Primary',
      initiatives: 'Vyper - Modulator Renewal Wave, BP Portal presentation',
      products: 'IPGuardX, Smartgate for ATSC3',
      trainingBelt: 'White Belt',
      revenueTotal: '0,00 EUR',
    },
  },
};

// Helpers
function safe(val) {
  if (val === null || val === undefined) return null;
  const text = String(val).trim();
  return text === '' ? null : text;
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;',
  }[char]));
}

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function parseOptionalNumber(value) {
  const raw = safe(value);
  if (!raw) return NaN;
  const normalized = raw.replace(/\s/g, '').replace(',', '.');
  const number = Number(normalized);
  return Number.isFinite(number) ? number : NaN;
}

function parseCurrencyValue(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const raw = safe(value);
  if (!raw) return null;
  const cleaned = raw.replace(/[^\d,.-]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === ',' || cleaned === '.') return null;

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized = cleaned;

  if (lastComma >= 0 && lastDot >= 0) {
    normalized = lastComma > lastDot
      ? cleaned.replace(/\./g, '').replace(',', '.')
      : cleaned.replace(/,/g, '');
  } else if (lastComma >= 0) {
    const parts = cleaned.split(',');
    normalized = parts.length > 1 && parts[parts.length - 1].length === 3
      ? parts.join('')
      : cleaned.replace(',', '.');
  } else if (lastDot >= 0) {
    const parts = cleaned.split('.');
    normalized = parts.length > 1 && parts[parts.length - 1].length === 3
      ? parts.join('')
      : cleaned;
  }

  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

function formatEUR(value) {
  const number = typeof value === 'number' ? value : parseCurrencyValue(value);
  if (!Number.isFinite(number)) return '-';
  const hasCents = Math.abs(number % 1) >= 0.005;
  return `${new Intl.NumberFormat('en-US', {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(number)} EUR`;
}

function currencyInputValue(value) {
  const number = parseCurrencyValue(value);
  return number === null ? (safe(value) || '') : String(number);
}

function firstCurrencyValue(...values) {
  for (const value of values) {
    const parsed = parseCurrencyValue(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

function normalizeSolutions(solutions = []) {
  const source = Array.isArray(solutions)
    ? solutions
    : String(solutions || '').split(',');

  return [...new Set(source
    .map(solution => safe(solution))
    .filter(Boolean)
    .map(solution => {
      const normalized = normalizeText(solution);
      const match = SOLUTION_OPTIONS.find(option => normalizeText(option) === normalized);
      if (normalized === 'smartgate' || normalized === 'smart gate') return 'SmartGate';
      if (normalized === 'dtt') return 'DVB-NIP';
      if (normalized === 'monitoring') return 'StreamProbe';
      if (normalized === 'headend') return 'Other';
      if (normalized.includes('satellite') || normalized.includes('modulator')) return 'Satellite Modulators';
      if (normalized.includes('adsedge') && normalized.startsWith('v')) return 'vAdsEdge';
      if (normalized.includes('adsedge')) return 'AdsEdge';
      if (normalized.includes('streamprobe') && normalized.includes('2110')) return 'StreamProbe 2110';
      if (normalized.includes('streamprobe') || normalized.includes('edgeprobe')) return 'StreamProbe';
      if (normalized.includes('ipguardx')) return 'IPGuardX';
      if (normalized.includes('asiipguard')) return 'ASIIPGuard';
      if (normalized.includes('ipguardv3')) return 'IPGuardV3';
      if (normalized.includes('vyper')) return 'Vyper';
      if (normalized.includes('dvb nip')) return 'DVB-NIP';
      return match || solution;
    }))];
}

function normalizeBelt(value) {
  const normalized = normalizeText(value);
  if (!normalized) return '';
  if (normalized.includes('gold')) return 'Gold';
  if (normalized.includes('silver')) return 'Silver';
  if (normalized.includes('white')) return 'White';
  return '';
}

function normalizeBudgetStatus(value) {
  const normalized = normalizeText(value);
  if (!normalized) return '';
  if (normalized === 'ok' || normalized === 'yes' || normalized === 'green' || normalized === 'valid') return 'OK';
  if (normalized === 'not ok' || normalized === 'nok' || normalized === 'no' || normalized === 'red' || normalized === 'not approved') return 'NOT OK';
  return BUDGET_STATUS_OPTIONS.includes(String(value).trim().toUpperCase()) ? String(value).trim().toUpperCase() : '';
}

function normalizeKeyAccount(value) {
  return safe(value) || '';
}

function normalizeKeyPeople(source) {
  const raw = Array.isArray(source)
    ? source
    : (safe(source) ? parseKeyPeopleText(source) : []);

  return raw
    .map(person => {
      if (typeof person === 'string') return { name: safe(person) || '', position: '', email: '', phone: '', notes: '' };
      return {
        name: safe(person?.name || person?.fullName || person?.contactName) || '',
        position: safe(person?.position || person?.role || person?.title) || '',
        email: safe(person?.email || person?.mail) || '',
        phone: safe(person?.phone || person?.mobile || person?.telephone) || '',
        notes: safe(person?.notes || person?.note) || '',
      };
    })
    .filter(person => Object.values(person).some(Boolean));
}

function parseKeyPeopleText(value) {
  return String(value || '')
    .replace(/\r/g, '\n')
    .replace(/\t+/g, ' ')
    .split(/\n+|\s+\/\s+/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const email = line.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || '';
      const phone = line.match(/(?:\+\d{1,3}[\s().-]*)?(?:\d[\s().-]*){6,}/)?.[0]?.trim() || '';
      const name = safe(line
        .replace(email, ' ')
        .replace(phone, ' ')
        .replace(/[:;|,]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()) || (email ? email.split('@')[0] : line);
      return { name, position: '', email, phone, notes: '' };
    });
}

function getRevenueTarget(partner = {}) {
  const intel = partner.intelligence || {};
  return firstCurrencyValue(
    partner.revenueTarget,
    partner.revenue_target,
    partner.target,
    intel.revenueTarget,
    intel.revenue_target,
    intel.target
  );
}

function getGeneratedSales(partner = {}) {
  const intel = partner.intelligence || {};
  const explicit = firstCurrencyValue(
    partner.generatedSales,
    partner.generated_sales,
    partner.generatedSalesEUR,
    intel.generatedSales,
    intel.generated_sales,
    intel.revenueTotal
  );
  return explicit !== null ? explicit : getRevenueTotal(partner);
}

function normalizeRevenueByYear(partner = {}) {
  const revenue = {};
  const intel = partner.intelligence || {};
  const sources = [partner.revenues, partner.revenueByYear, intel.revenueByYear, intel.revenues];

  sources.forEach(source => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return;
    Object.entries(source).forEach(([year, value]) => {
      const parsedYear = Number(year);
      const parsedValue = parseCurrencyValue(value);
      if (Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedValue !== null) {
        revenue[parsedYear] = parsedValue;
      }
    });
  });

  if (Array.isArray(intel.revenueHistory)) {
    intel.revenueHistory.forEach((value, index) => {
      const parsedValue = parseCurrencyValue(value);
      const year = DEFAULT_REVENUE_YEARS[index];
      if (year && parsedValue !== null && revenue[year] === undefined) {
        revenue[year] = parsedValue;
      }
    });
  }

  return Object.fromEntries(
    Object.entries(revenue).sort(([a], [b]) => Number(a) - Number(b))
  );
}

function getRevenueByYear(partner = {}) {
  return normalizeRevenueByYear(partner);
}

function getRevenueEntries(partner = {}) {
  return Object.entries(getRevenueByYear(partner))
    .map(([year, value]) => [Number(year), value])
    .sort(([a], [b]) => a - b);
}

function getRevenueTotal(partner = {}) {
  const values = getRevenueEntries(partner).map(([, value]) => value);
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0);
}

function normalizeCustomFields(partner = {}) {
  const fields = {};
  const intel = partner.intelligence || {};
  const sources = [partner.customFields, partner.fields, partner.metrics, intel.customFields];

  sources.forEach(source => {
    if (!source) return;
    if (Array.isArray(source)) {
      source.forEach(item => {
        const key = safe(item?.key || item?.label || item?.name);
        const value = safe(item?.value);
        if (key && value) fields[key] = value;
      });
      return;
    }

    if (typeof source === 'object') {
      Object.entries(source).forEach(([key, value]) => {
        const cleanedKey = safe(key);
        const cleanedValue = safe(value);
        if (cleanedKey && cleanedValue) fields[cleanedKey] = cleanedValue;
      });
    }
  });

  return fields;
}

function normalizeCustomSections(partner = {}) {
  const intel = partner.intelligence || {};
  const source = Array.isArray(partner.customSections)
    ? partner.customSections
    : (Array.isArray(intel.customSections) ? intel.customSections : []);

  return source
    .map((section, index) => {
      const title = safe(section?.title || section?.name || `Section ${index + 1}`);
      const fields = {};
      const rawFields = section?.fields;

      if (Array.isArray(rawFields)) {
        rawFields.forEach(item => {
          const key = safe(item?.key || item?.label || item?.name);
          const value = safe(item?.value);
          if (key && value) fields[key] = value;
        });
      } else if (rawFields && typeof rawFields === 'object') {
        Object.entries(rawFields).forEach(([key, value]) => {
          const cleanedKey = safe(key);
          const cleanedValue = safe(value);
          if (cleanedKey && cleanedValue) fields[cleanedKey] = cleanedValue;
        });
      }

      return title ? { title, fields } : null;
    })
    .filter(section => section && Object.keys(section.fields).length);
}

function getCustomFields(partner = {}) {
  return normalizeCustomFields(partner);
}

function getCustomSections(partner = {}) {
  return normalizeCustomSections(partner);
}

function normalizePartnerRecord(partner = {}) {
  const revenues = normalizeRevenueByYear(partner);
  const revenueTotal = getRevenueTotal({ revenues });
  const explicitGeneratedSales = firstCurrencyValue(
    partner.generatedSales,
    partner.generated_sales,
    partner.generatedSalesEUR,
    partner.intelligence?.generatedSales,
    partner.intelligence?.generated_sales,
    partner.intelligence?.revenueTotal
  );
  const generatedSales = explicitGeneratedSales !== null ? explicitGeneratedSales : revenueTotal;
  const revenueTarget = getRevenueTarget(partner);
  const customFields = normalizeCustomFields(partner);
  const customSections = normalizeCustomSections(partner);
  const keyAccount = normalizeKeyAccount(
    partner.keyAccount ||
    partner.key_account ||
    partner.keyAccountName ||
    partner.account ||
    partner.intelligence?.keyAccount ||
    partner.intelligence?.key_account
  );
  const keyPeople = normalizeKeyPeople(
    partner.keyPeople ||
    partner.bpKeyPeople ||
    partner.bp_key_people ||
    partner.contacts ||
    partner.contactPeople ||
    partner.intelligence?.keyPeople ||
    partner.intelligence?.bpKeyPeople ||
    partner.intelligence?.contacts ||
    partner.intelligence?.contact
  );
  const budgetStatus = normalizeBudgetStatus(
    partner.budgetStatus ||
    partner.budget_status ||
    partner.intelligence?.budgetStatus ||
    partner.intelligence?.budget_status ||
    partner.intelligence?.budget ||
    partner.intelligence?.budgetHealth ||
    partner.intelligence?.health
  );
  const {
    [LEGACY_BELT_FIELD]: legacyPartnerBelt,
    [LEGACY_LABEL_FIELD]: legacyPartnerLabel,
    [LEGACY_SHORT_FIELD]: legacyPartnerShort,
    belt: partnerBelt,
    ...partnerData
  } = partner;
  const {
    [LEGACY_BELT_FIELD]: legacyIntelBelt,
    [LEGACY_LABEL_FIELD]: legacyIntelLabel,
    [LEGACY_SHORT_FIELD]: legacyIntelShort,
    belt: intelBelt,
    ...cleanIntel
  } = partner.intelligence || {};
  const belt = normalizeBelt(
    partnerBelt ||
    intelBelt ||
    cleanIntel.trainingBelt ||
    cleanIntel.trainingStatus ||
    legacyPartnerBelt ||
    legacyPartnerLabel ||
    legacyPartnerShort ||
    legacyIntelBelt ||
    legacyIntelLabel ||
    legacyIntelShort
  );
  const intelligence = {
    ...cleanIntel,
    revenueByYear: revenues,
    revenueTarget: revenueTarget !== null ? formatEUR(revenueTarget) : (safe(partner.intelligence?.revenueTarget) || ''),
    target: revenueTarget !== null ? formatEUR(revenueTarget) : (safe(partner.intelligence?.target) || ''),
    generatedSales: generatedSales !== null ? formatEUR(generatedSales) : '',
    budgetStatus,
    trainingBelt: belt,
    keyAccount,
    keyPeople,
    customFields,
    customSections,
  };

  if (generatedSales !== null) {
    intelligence.revenueTotal = formatEUR(generatedSales);
  }

  return {
    ...partnerData,
    enensysSolutions: normalizeSolutions(partner.enensysSolutions),
    belt,
    keyAccount,
    keyPeople,
    revenueTarget: revenueTarget !== null ? revenueTarget : '',
    generatedSales: generatedSales !== null ? generatedSales : '',
    budgetStatus,
    logoUrl: safe(partner.logoUrl) || '',
    revenues,
    customFields,
    customSections,
    intelligence,
  };
}

function getRegionColor(region) {
  return REGION_COLORS[region] || DEFAULT_REGION_COLOR;
}

function uniqueValues(arr, key) {
  return [...new Set(arr.map(p => safe(p[key])).filter(Boolean))].sort();
}

function uniqueSolutions(arr) {
  const set = new Set();
  SOLUTION_OPTIONS.forEach(option => set.add(option));
  arr.forEach(p => (p.enensysSolutions || []).forEach(s => s && set.add(s.trim())));
  return [...set].sort((a, b) => a.localeCompare(b));
}

function uniqueBelts(arr) {
  const set = new Set(BELT_OPTIONS);
  arr.forEach(p => {
    const belt = getPartnerBelt(p);
    if (belt) set.add(belt);
  });
  return [...set].sort((a, b) => BELT_OPTIONS.indexOf(a) - BELT_OPTIONS.indexOf(b) || a.localeCompare(b));
}

function uniqueKeyAccounts(partners = STATE.partners) {
  const set = new Set(STATE.keyAccounts);
  partners.forEach(partner => {
    const keyAccount = normalizeKeyAccount(partner.keyAccount || partner.intelligence?.keyAccount);
    if (keyAccount) set.add(keyAccount);
  });
  return [...set].sort((a, b) => a.localeCompare(b));
}

function getPartnerBelt(partner) {
  return normalizeBelt(partner?.belt || partner?.intelligence?.trainingBelt || partner?.intelligence?.trainingStatus || partner?.[LEGACY_BELT_FIELD]);
}


// Load data
// Delegates to Supabase; partners.json is only used as seed if Supabase table is empty.
async function loadPartners() {
  return sbLoadPartners();
}

function persistPartners() {
  // localStorage is now only the offline cache; Supabase is the source of truth.
  try { localStorage.setItem(STATE.storageKey, JSON.stringify({ partners: STATE.partners }, null, 2)); } catch(e) {}
}

function loadKeyAccounts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STATE.keyAccountsStorageKey) || '[]');
    return Array.isArray(parsed) ? parsed.map(normalizeKeyAccount).filter(Boolean) : [];
  } catch (err) {
    console.warn('[ENENSYS CRM] Ignoring invalid key account cache:', err);
    return [];
  }
}

function persistKeyAccounts() {
  localStorage.setItem(STATE.keyAccountsStorageKey, JSON.stringify(uniqueKeyAccounts(), null, 2));
}

function syncKeyAccountsFromPartners(partners = STATE.partners) {
  STATE.keyAccounts = uniqueKeyAccounts(partners);
  populateKeyAccountOptions();
}

function addKeyAccount(value) {
  const keyAccount = normalizeKeyAccount(value);
  if (!keyAccount) return false;
  const exists = STATE.keyAccounts.some(item => normalizeText(item) === normalizeText(keyAccount));
  if (!exists) {
    STATE.keyAccounts.push(keyAccount);
    STATE.keyAccounts.sort((a, b) => a.localeCompare(b));
    persistKeyAccounts();
    populateKeyAccountOptions();
  }
  return true;
}

function mergeOfficialPartners(partners) {
  const merged = [...partners];
  EXTRA_PARTNERS.forEach(extra => {
    const exists = merged.some(partner => normalizeCompanyName(partner.companyName) === normalizeCompanyName(extra.companyName));
    if (!exists) merged.push(extra);
  });
  return merged;
}

function enrichPartnerData(partners) {
  return partners.map(partner => {
    const details = getPartnerIntelligence(partner.companyName);
    if (!details) return normalizePartnerRecord(partner);

    return normalizePartnerRecord({
      ...partner,
      salesforceId: partner.salesforceId || details.salesforceId || '',
      authorizationStatus: partner.authorizationStatus || details.authorizationStatus || '',
      belt: partner.belt || details.belt || details[LEGACY_BELT_FIELD] || '',
      intelligence: {
        ...(details.intelligence || {}),
        ...(partner.intelligence || {}),
      },
    });
  });
}

function normalizeCompanyName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function getPartnerIntelligence(companyName) {
  const normalized = normalizeCompanyName(companyName);
  if (PARTNER_INTELLIGENCE[normalized]) return PARTNER_INTELLIGENCE[normalized];

  const aliases = {
    'amisys d o o': 'amisys doo',
    'triton digital a s': 'triton digital as',
    'tv digital br': 'tv digitalbr',
    'ps sons thailand': 'p s sons thailand',
  };

  const alias = aliases[normalized];
  return alias ? PARTNER_INTELLIGENCE[alias] : null;
}

// GeoJSON (world countries)
async function loadGeoJSON() {
  const topoUrls = [
    'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json',
    'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json',
  ];

  let lastError = null;
  for (const url of topoUrls) {
    try {
      const res = await fetch(url, { cache: 'force-cache' });
      if (!res.ok) throw new Error(`Cannot load world topojson from ${url}`);
      const topo = await res.json();
      if (typeof topojson === 'undefined' || !topojson.feature) {
        throw new Error('TopoJSON client is unavailable');
      }
      const object = topo.objects.countries || Object.values(topo.objects || {})[0];
      const geojson = topojson.feature(topo, object);
      return normalizeWorldGeoJSON(geojson);
    } catch (err) {
      lastError = err;
      console.warn('[ENENSYS Map] Country layer source failed:', err);
    }
  }

  throw lastError || new Error('Cannot load world country layer');
}

function normalizeWorldGeoJSON(geojson) {
  return {
    type: 'FeatureCollection',
    features: (geojson.features || [])
      .filter(shouldRenderCountryFeature)
      .map(normalizeCountryFeatureGeometry)
      .filter(Boolean),
  };
}

function normalizeCountryFeatureGeometry(feature) {
  const geometry = feature?.geometry;
  if (!geometry || !Array.isArray(geometry.coordinates)) return feature;
  const clone = {
    ...feature,
    properties: { ...(feature.properties || {}) },
    geometry: { ...geometry },
  };

  if (geometry.type === 'Polygon') {
    clone.geometry.coordinates = geometry.coordinates.map(unwrapAntimeridianRing);
  } else if (geometry.type === 'MultiPolygon') {
    clone.geometry.coordinates = geometry.coordinates.map(polygon => polygon.map(unwrapAntimeridianRing));
  }

  return clone;
}

function unwrapAntimeridianRing(ring) {
  let previousLng = null;
  return ring.map(point => {
    if (!Array.isArray(point) || point.length < 2) return point;
    let lng = Number(point[0]);
    const lat = Number(point[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return point;
    if (previousLng !== null) {
      while (lng - previousLng > 180) lng -= 360;
      while (previousLng - lng > 180) lng += 360;
    }
    previousLng = lng;
    return [lng, lat, ...point.slice(2)];
  });
}

function shouldRenderCountryFeature(feature) {
  const name = getCountryNameFromFeature(feature);
  if (normalizeCountry(name) === 'antarctica') return false;
  if (normalizeCountry(name) === 'russia') return true;
  const bounds = getFeatureCoordinateBounds(feature);
  if (!bounds) return true;
  if (bounds.maxLat < -55) return false;
  if (name) return true;
  if (bounds.maxLng - bounds.minLng > 355) return false;
  return true;
}

function getFeatureCoordinateBounds(feature) {
  const bounds = { minLat: Infinity, maxLat: -Infinity, minLng: Infinity, maxLng: -Infinity };
  const visit = value => {
    if (!Array.isArray(value)) return;
    if (typeof value[0] === 'number' && typeof value[1] === 'number') {
      const [lng, lat] = value;
      bounds.minLat = Math.min(bounds.minLat, lat);
      bounds.maxLat = Math.max(bounds.maxLat, lat);
      bounds.minLng = Math.min(bounds.minLng, lng);
      bounds.maxLng = Math.max(bounds.maxLng, lng);
      return;
    }
    value.forEach(visit);
  };

  visit(feature?.geometry?.coordinates);
  return Number.isFinite(bounds.minLat) ? bounds : null;
}

// Country name lookup from ISO numeric -> name (partial, for key countries)
// We'll match by checking if feature properties include a name
// The world-atlas dataset uses numeric ISO codes; we'll use a name map
const ISO_NAMES = {
  "4":"Afghanistan","8":"Albania","12":"Algeria","24":"Angola","32":"Argentina",
  "36":"Australia","40":"Austria","50":"Bangladesh","56":"Belgium","64":"Bhutan",
  "68":"Bolivia","76":"Brazil","100":"Bulgaria","104":"Myanmar","116":"Cambodia",
  "120":"Cameroon","124":"Canada","144":"Sri Lanka","152":"Chile","156":"China",
  "170":"Colombia","180":"Congo","188":"Costa Rica","191":"Croatia","192":"Cuba",
  "196":"Cyprus","203":"Czech Republic","208":"Denmark","214":"Dominican Republic",
  "218":"Ecuador","818":"Egypt","222":"El Salvador","231":"Ethiopia","246":"Finland",
  "250":"France","266":"Gabon","276":"Germany","288":"Ghana","300":"Greece",
  "320":"Guatemala","332":"Haiti","340":"Honduras","348":"Hungary","356":"India",
  "360":"Indonesia","344":"Hong Kong","364":"Iran","368":"Iraq","372":"Ireland","376":"Israel",
  "380":"Italy","388":"Jamaica","392":"Japan","400":"Jordan","398":"Kazakhstan",
  "404":"Kenya","410":"South Korea","408":"North Korea","414":"Kuwait","418":"Laos",
  "422":"Lebanon","434":"Libya","458":"Malaysia","484":"Mexico","504":"Morocco",
  "508":"Mozambique","524":"Nepal","528":"Netherlands","554":"New Zealand",
  "566":"Nigeria","578":"Norway","586":"Pakistan","591":"Panama","604":"Peru",
  "608":"Philippines","616":"Poland","620":"Portugal","630":"Puerto Rico",
  "642":"Romania","643":"Russia","682":"Saudi Arabia","694":"Sierra Leone",
  "702":"Singapore","703":"Slovakia","705":"Slovenia","706":"Somalia","710":"South Africa",
  "724":"Spain","728":"South Sudan","729":"Sudan","752":"Sweden","756":"Switzerland",
  "760":"Syria","158":"Taiwan","764":"Thailand","788":"Tunisia","792":"Turkey",
  "800":"Uganda","804":"Ukraine","784":"United Arab Emirates","826":"United Kingdom",
  "840":"United States","858":"Uruguay","860":"Uzbekistan","862":"Venezuela",
  "704":"Vietnam","887":"Yemen","894":"Zambia","716":"Zimbabwe",
  "191":"Croatia","499":"Montenegro","688":"Serbia","300":"Greece",
  "807":"North Macedonia","070":"Bosnia","659":"Saint Kitts","496":"Mongolia",
  "598":"Papua New Guinea","626":"Timor-Leste","044":"Bahamas"
};

// Alias map to match our partner country names to geo names
const COUNTRY_ALIASES = {
  'Russia': ['Russia','Russian Federation'],
  'United States': ['United States','United States of America','USA','U.S.A.','US'],
  'United Kingdom': ['United Kingdom','UK','Great Britain','Britain'],
  'United Arab Emirates': ['United Arab Emirates','UAE'],
  'South Korea': ['South Korea','Korea','Korea, Republic of','Republic of Korea'],
  'North Korea': ['North Korea','Korea, Democratic People\'s Republic of'],
  'Taiwan': ['Taiwan'],
  'Hong Kong': ['Hong Kong'],
  'New Zealand': ['New Zealand','New Zeland'],
  'Vietnam': ['Vietnam','Viet Nam'],
  'Turkey': ['Turkey','Turkiye','Turkiye'],
  'Czech Republic': ['Czech Republic','Czechia','Czech republik'],
  'Bosnia': ['Bosnia','Bosnia and Herzegovina'],
  'Serbia': ['Serbia'],
  'Montenegro': ['Montenegro'],
  'Croatia': ['Croatia'],
  'Slovakia': ['Slovakia'],
  'Greece': ['Greece'],
  'France': ['France'],
  'Cambodia': ['Cambodia'],
  'Honduras': ['Honduras'],
  'Peru': ['Peru'],
  'Colombia': ['Colombia'],
  'Brazil': ['Brazil'],
  'Canada': ['Canada'],
  'Australia': ['Australia'],
  'China': ['China'],
  'India': ['India'],
  'Japan': ['Japan'],
  'Thailand': ['Thailand'],
  'Indonesia': ['Indonesia'],
  'Malaysia': ['Malaysia'],
  'Philippines': ['Philippines'],
  'Singapore': ['Singapore'],
};

// Map initialisation
function initMap() {
  const WORLD_BOUNDS = L.latLngBounds(L.latLng(-84, -220), L.latLng(84, 220));

  const map = L.map('map', {
    center: [18, 14],
    zoom: 2.15,
    minZoom: 1.75,
    maxZoom: 12,
    zoomSnap: 0.25,
    zoomDelta: 0.5,
    wheelPxPerZoomLevel: 96,
    wheelDebounceTime: 36,
    zoomControl: false,
    preferCanvas: true,
    fadeAnimation: false,
    markerZoomAnimation: !STATE.performanceMode,
    inertia: true,
    inertiaDeceleration: 2600,
    easeLinearity: 0.18,
    renderer: L.canvas({ padding: 0.42, tolerance: 4 }),
    worldCopyJump: false,
    maxBoundsViscosity: 0.52,
    maxBounds: WORLD_BOUNDS,
  });

  // Add zoom control bottom-right
  L.control.zoom({ position: 'bottomright' }).addTo(map);

  STATE.map = map;
  bindMapPopupSafety();
  return map;
}

// GeoJSON layer
function buildGeoLayer(geojson) {
  if (STATE.geoLayer) STATE.geoLayer.remove();

  STATE.geoLayer = L.geoJSON(geojson, {
    style: feature => {
      const name = getCountryNameFromFeature(feature);
      const present = hasCountryPartners(name);

      if (present) {
        return {
          fillColor: '#A6CE39',
          fillOpacity: 0.92,
          color: '#FFFFFF',
          weight: 1.45,
          opacity: 1,
          className: 'country-present',
        };
      }
      return {
        fillColor: '#21322D',
        fillOpacity: 0.66,
        color: 'rgba(235,255,236,0.32)',
        weight: 0.72,
        opacity: 0.88,
        className: 'country-empty',
      };
    },
    onEachFeature: (feature, layer) => {
      const name = getCountryNameFromFeature(feature);
      if (!hasCountryPartners(name)) return;

      layer.on({
        mouseover(e) {
          e.target.setStyle({ fillColor: '#A6CE39', fillOpacity: 1.0, weight: 2.5, color: '#FFFFFF' });
          e.target.bringToFront();
        },
        mouseout(e) {
          STATE.geoLayer.resetStyle(e.target);
        },
      });
    },
  }).addTo(STATE.map);

  STATE.geoLayer.eachLayer(layer => {
    const name = getCountryNameFromFeature(layer.feature);
    if (hasCountryPartners(name)) layer.bringToFront();
  });

  STATE.geoData = geojson;
  buildCountryLabels(geojson);
}

function buildCountryLabels(geojson) {
  if (STATE.countryLabelLayer) STATE.countryLabelLayer.remove();
  STATE.countryLabelLayer = null;
  if (!STATE.countryLabelsVisible) return;

  STATE.countryLabelLayer = L.layerGroup().addTo(STATE.map);
  const countryCounts = STATE.partners.reduce((acc, partner) => {
    const country = safe(partner.country);
    if (!country) return acc;
    acc[normalizeCountry(country)] = (acc[normalizeCountry(country)] || 0) + 1;
    return acc;
  }, {});

  // Better label placement: use visual centroid, not bbox center
  // Avoids labels floating in oceans (e.g. France appearing in Atlantic)
  const COUNTRY_LABEL_OVERRIDES = {
    'France': [46.6, 2.3],
    'United States': [39.5, -98.4],
    'Canada': [60, -95],
    'Brazil': [-10, -53],
    'Russia': [60, 90],
    'Australia': [-27, 133],
    'China': [35, 105],
    'India': [20, 78],
    'Argentina': [-35, -64],
    'Chile': [-33, -70],
    'Norway': [64, 14],
    'Spain': [40, -3.5],
    'Sweden': [62, 16],
    'Finland': [64, 26],
    'New Zealand': [-41, 174],
    'Indonesia': [-2, 118],
    'Malaysia': [3.5, 109],
    'Philippines': [13, 122],
    'Japan': [36, 138],
    'Thailand': [15, 101],
    'Vietnam': [16, 106],
    'Colombia': [4, -73],
    'Peru': [-9, -75],
    'Honduras': [15, -87],
  };

  L.geoJSON(geojson, {
    onEachFeature: (feature, layer) => {
      const name = getCountryNameFromFeature(feature);
      const count = countryCounts[normalizeCountry(name)];
      if (!count) return;
      let center;
      if (COUNTRY_LABEL_OVERRIDES[name]) {
        center = L.latLng(COUNTRY_LABEL_OVERRIDES[name][0], COUNTRY_LABEL_OVERRIDES[name][1]);
      } else {
        center = layer.getBounds().getCenter();
      }
      L.tooltip({
        permanent: true,
        direction: 'center',
        className: 'country-bp-label',
        opacity: 1,
      })
        .setLatLng(center)
        .setContent(`${escapeHTML(name)} <span class="bp-count">${count} BP</span>`)
        .addTo(STATE.countryLabelLayer);
    },
  });
}

function initCountryLabelToggle() {
  const stored = localStorage.getItem(STATE.labelVisibilityKey);
  if (stored !== null) STATE.countryLabelsVisible = stored === 'true';
  const toggle = document.getElementById('toggle-country-labels');
  if (!toggle) return;
  toggle.checked = STATE.countryLabelsVisible;
  toggle.addEventListener('change', event => {
    setCountryLabelsVisible(event.target.checked);
  });
}

function setCountryLabelsVisible(visible) {
  STATE.countryLabelsVisible = Boolean(visible);
  localStorage.setItem(STATE.labelVisibilityKey, String(STATE.countryLabelsVisible));
  const toggle = document.getElementById('toggle-country-labels');
  if (toggle) toggle.checked = STATE.countryLabelsVisible;
  if (STATE.geoData) buildCountryLabels(STATE.geoData);
}

function initBPMarkerToggle() {
  const stored = localStorage.getItem(STATE.markerVisibilityKey);
  if (stored !== null) STATE.bpMarkersVisible = stored === 'true';
  const toggle = document.getElementById('toggle-bp-markers');
  if (!toggle) return;
  toggle.checked = STATE.bpMarkersVisible;
  toggle.addEventListener('change', event => {
    setBPMarkersVisible(event.target.checked);
  });
}

function setBPMarkersVisible(visible) {
  STATE.bpMarkersVisible = Boolean(visible);
  localStorage.setItem(STATE.markerVisibilityKey, String(STATE.bpMarkersVisible));
  const toggle = document.getElementById('toggle-bp-markers');
  if (toggle) toggle.checked = STATE.bpMarkersVisible;
  updateMarkerLayerVisibility();
}

function updateMarkerLayerVisibility() {
  if (!STATE.map || !STATE.markerLayer) return;
  const hasLayer = STATE.map.hasLayer(STATE.markerLayer);
  if (STATE.bpMarkersVisible && !hasLayer) {
    STATE.map.addLayer(STATE.markerLayer);
  } else if (!STATE.bpMarkersVisible && hasLayer) {
    STATE.map.closePopup();
    STATE.map.removeLayer(STATE.markerLayer);
  }
}

function initPerformanceModeToggle() {
  const stored = localStorage.getItem(STATE.performanceModeKey);
  if (stored !== null) STATE.performanceMode = stored === 'true';
  setPerformanceMode(STATE.performanceMode, { persist: false, rebuild: false });
  const toggle = document.getElementById('toggle-performance-mode');
  if (!toggle) return;
  toggle.checked = STATE.performanceMode;
  toggle.addEventListener('change', event => {
    setPerformanceMode(event.target.checked);
  });
}

function setPerformanceMode(enabled, { persist = true, rebuild = true } = {}) {
  STATE.performanceMode = Boolean(enabled);
  document.body.classList.toggle('performance-mode', STATE.performanceMode);
  const toggle = document.getElementById('toggle-performance-mode');
  if (toggle) toggle.checked = STATE.performanceMode;
  if (persist) localStorage.setItem(STATE.performanceModeKey, String(STATE.performanceMode));
  if (rebuild && STATE.map) {
    // buildMarkers() handles layer destruction internally — no manual clearLayers() needed
    buildMarkers(STATE.partners.length ? STATE.filtered : STATE.partners, 'setPerformanceMode');
    if (STATE.geoData) buildGeoLayer(STATE.geoData);
  }
}

function getCountryNameFromFeature(feature) {
  // world-atlas numeric codes - look up in ISO_NAMES
  const id = String(feature.id || '');
  const fromISO = ISO_NAMES[id];
  if (fromISO) return fromISO;
  return feature.properties && (feature.properties.name || feature.properties.NAME || '');
}

function getRegionForCountry(countryName) {
  for (const p of STATE.partners) {
    if (normalizeCountry(p.country) === normalizeCountry(countryName)) {
      return p.region;
    }
  }
  return 'APAC';
}

function normalizeCountry(name) {
  if (!name) return '';
  const n = normalizeText(name);
  const aliasMap = {
    'russian federation': 'russia',
    'united states of america': 'united states',
    'usa': 'united states',
    'u s a': 'united states',
    'us': 'united states',
    'uk': 'united kingdom',
    'great britain': 'united kingdom',
    'britain': 'united kingdom',
    'united arab emirates': 'united arab emirates',
    'uae': 'united arab emirates',
    'south korea': 'south korea',
    'korea': 'south korea',
    'korea republic of': 'south korea',
    'republic of korea': 'south korea',
    'north korea': 'north korea',
    'korea democratic people s republic of': 'north korea',
    'viet nam': 'vietnam',
    'turkiye': 'turkey',
    'turkiye republic of': 'turkey',
    'czech republik': 'czech republic',
    'czechia': 'czech republic',
    'bosnia and herzegovina': 'bosnia',
    'new zeland': 'new zealand',
    'new zealand': 'new zealand',
  };
  return aliasMap[n] || n;
}

function hasCountryPartners(countryName) {
  return STATE.presentCountries.has(normalizeCountry(countryName));
}

// Build the set of present countries from partners data
function buildPresentCountries(partners) {
  STATE.presentCountries.clear();
  partners.forEach(p => {
    const c = safe(p.country);
    if (c) {
      const norm = normalizeCountry(c);
      STATE.presentCountries.add(norm);
      Object.entries(COUNTRY_ALIASES).forEach(([canonical, aliases]) => {
        if (normalizeCountry(canonical) === norm || aliases.some(alias => normalizeCountry(alias) === norm)) {
          STATE.presentCountries.add(normalizeCountry(canonical));
          aliases.forEach(alias => STATE.presentCountries.add(normalizeCountry(alias)));
        }
      });
      Object.entries(ISO_NAMES).forEach(([, name]) => {
        if (normalizeCountry(name) === norm) STATE.presentCountries.add(normalizeCountry(name));
      });
    }
  });
}

// Markers — v2.5.5
// KEY FIXES:
//  1. _rebuildingMarkers guard prevents any re-entrant call (stops recursive stack overflow).
//  2. Always destroy + recreate MarkerClusterGroup — NEVER call clearLayers() on a cluster
//     group. clearLayers() recurses through the internal cluster tree via
//     _recursivelyRemoveChildClusters and overflows the JS call stack (RangeError in LineUtil.js).
//  3. Collect all markers into _markersToAdd[], then call addLayers([]) once — a single
//     batched call instead of N individual addLayer() calls that each trigger Leaflet processing.
//  4. Add cluster to map BEFORE addLayers() — with animate:true + chunkedLoading:true, async
//     chunks firing while the cluster is off-map silently lose their markers (animation system
//     has nowhere to render). Performance mode hides this because animate:false renders
//     synchronously via a single addLayer() call at the end. Fix: pre-register on map so
//     every chunk fires while Leaflet knows the layer is live.
function buildMarkers(partners, source) {
  const _src = source || 'unknown';

  if (_rebuildingMarkers) {
    console.log('[Markers] Rebuild prevented - already running. Requested by:', _src);
    return;
  }

  console.log('[Markers] Rebuild requested by:', _src, '| partners:', partners.length);
  _rebuildingMarkers = true;

  try {
    // ── Destroy existing layer + clear marker registry ────────
    // CRITICAL: Do NOT call clearLayers() — it recurses through the cluster tree
    // and causes RangeError: Maximum call stack size exceeded in Leaflet's LineUtil.js.
    // Instead, remove from map and null the reference so GC can clean up.
    if (STATE.markerLayer) {
      if (STATE.map && STATE.map.hasLayer(STATE.markerLayer)) {
        STATE.map.removeLayer(STATE.markerLayer);
      }
      STATE.markerLayer = null;
    }
    STATE.markersByPartnerId = {}; // reset registry on full rebuild
    STATE.markers = [];            // also reset array (will be repopulated below)

    // ── Create fresh MarkerClusterGroup ───────────────────────
    // eslint-disable-next-line no-undef
    STATE.markerLayer = L.markerClusterGroup({
      maxClusterRadius: STATE.performanceMode ? 60 : 50,
      showCoverageOnHover: false,
      // NEVER use removeOutsideVisibleBounds: true — it causes markers to
      // silently disappear when they are panned off-screen, and with animate: true
      // they may not reappear correctly after the cluster group is added to the map.
      removeOutsideVisibleBounds: false,
      // At zoom >= 7 individual markers always show — no clustering hides newly created BPs.
      disableClusteringAtZoom: 7,
      chunkedLoading: true,
      chunkInterval: STATE.performanceMode ? 18 : 28,
      chunkDelay: STATE.performanceMode ? 8 : 12,
      iconCreateFunction(cluster) {
        const count = cluster.getChildCount();
        const size = count > 20 ? 52 : count > 10 ? 46 : 40;
        const half = size / 2;
        return L.divIcon({
          html: `<div class="cluster-inner" style="width:${size}px;height:${size}px;line-height:${size}px;">${count}</div>`,
          className: 'marker-cluster-custom',
          iconSize: [size, size],
          iconAnchor: [half, half],
        });
      },
      spiderfyOnMaxZoom: true,
      zoomToBoundsOnClick: true,
      animate: !STATE.performanceMode,
    });

    const _markersToAdd = []; // batch array — added in ONE call at the end
    let _markerCount = 0;
    let _markerSkipped = 0;
    let _validCoords = 0;

    console.info('[Markers] Total partners:', partners.length);

    partners.forEach(partner => {
      try {
        let lat = parseFloat(partner.latitude);
        let lng = parseFloat(partner.longitude);

        // Coordinate fallback: never silently drop a BP
        if (isNaN(lat) || isNaN(lng)) {
          const cityCoords = findCityCoordinates(partner.city, partner.country);
          if (cityCoords) {
            lat = cityCoords.latitude;
            lng = cityCoords.longitude;
            console.info('[Marker] Used city coords for ' + partner.companyName + ' (' + partner.city + ', ' + partner.country + ')');
          } else {
            const countryCoords = findCountryCoordinates(partner.country);
            if (countryCoords) {
              lat = countryCoords.latitude;
              lng = countryCoords.longitude;
              console.info('[Marker] Used country coords for ' + partner.companyName + ' (' + partner.country + ')');
            } else {
              console.warn('[Markers] Skipped BP reason: "' + partner.companyName + '" (id=' + partner.id + ') -- no coords for city="' + partner.city + '" country="' + partner.country + '"');
              _markerSkipped++;
              return;
            }
          }
        } else {
          _validCoords++;
        }

        const regionClass = (partner.region || 'APAC').replace(/\s+/g, '-');

        const icon = L.divIcon({
          html: `<div class="enensys-marker marker-${regionClass}">
                   <div class="marker-ring"></div>
                   <div class="marker-inner" title="${partner.companyName || ''}"></div>
                 </div>`,
          className: '',
          iconSize: [28, 28],
          iconAnchor: [14, 14],
          popupAnchor: [0, -18],
        });

        const marker = L.marker([lat, lng], { icon });

        marker.bindPopup(buildPopupHTML(partner), {
          maxWidth: Math.min(460, Math.max(300, window.innerWidth - 56)),
          minWidth: Math.min(360, Math.max(280, window.innerWidth - 56)),
          maxHeight: Math.min(560, Math.max(260, window.innerHeight - 112)),
          className: 'enensys-popup',
          autoPan: true,
          keepInView: true,
          autoPanPaddingTopLeft: [24, 84],
          autoPanPaddingBottomRight: [24, 84],
        });

        marker.partnerData = partner;
        // No rebuild-triggering click handlers — popup opens via Leaflet default behaviour
        STATE.markers.push(marker);
        STATE.markersByPartnerId[partner.id] = marker; // register for O(1) lookup
        _markersToAdd.push(marker); // accumulate — do NOT call addLayer() here
        _markerCount++;
      } catch (err) {
        console.warn('[Markers] Skipped BP reason: error building marker for "' + (partner.companyName || partner.id) + '":', err.message);
        _markerSkipped++;
      }
    });

    // ── Add cluster to map BEFORE addLayers() ────────────────
    // CRITICAL FIX (v2.5.5): With animate: true and chunkedLoading: true,
    // addLayers() fires async setTimeout chunks. If the cluster is NOT on
    // the map when a chunk fires, Leaflet's animation system silently drops
    // those markers — they never appear. In performance mode (animate: false)
    // Leaflet renders synchronously when addLayer() is finally called, so all
    // markers show up regardless of order. The fix: always put the cluster on
    // the map FIRST so every chunk fires while Leaflet has it in on-map state.
    // updateMarkerLayerVisibility() below is still called — it handles the
    // bpMarkersVisible=false case by removing the layer.
    if (STATE.map && STATE.bpMarkersVisible) {
      STATE.map.addLayer(STATE.markerLayer);
    }

    // ── Single batched addLayers() call ───────────────────────
    // addLayers([]) is O(1) Leaflet calls regardless of partner count.
    // Calling addLayer() N times in the loop above would trigger N recursive
    // cluster-tree-processing operations and risk stack overflow.
    if (_markersToAdd.length > 0) {
      STATE.markerLayer.addLayers(_markersToAdd);
    }

    console.info('[Markers] Valid coordinates:', _validCoords);
    console.info('[Markers] Created markers:', _markerCount);
    console.info('[Markers] Skipped markers:', _markerSkipped);

    // Sync visibility state (handles bpMarkersVisible toggle &
    // the case where we skipped addLayer above because !bpMarkersVisible)
    updateMarkerLayerVisibility();

  } finally {
    // Always release the guard — even if an error is thrown
    _rebuildingMarkers = false;
  }
}

// ── reconcileMarkers (v2.5.6) ─────────────────────────────────
// Non-destructive marker sync. Unlike buildMarkers() which destroys the
// entire cluster and rebuilds from scratch, reconcileMarkers():
//   • adds markers for partners that have no marker yet
//   • removes markers for partners no longer in the list
//   • replaces markers whose coordinates changed
//   • skips (only updates popup content) for unchanged partners
//
// The map is NEVER blank during this operation — existing markers remain
// visible throughout. Safe to call from refreshAllData at any time.
function reconcileMarkers(partners, source) {
  const _src = source || 'unknown';
  console.info('[Markers] reconcile start —', _src);

  if (!STATE.map || !STATE.markerLayer) {
    // No layer yet — fall back to a full build (first load)
    console.info('[Markers] reconcile: no layer yet — falling back to buildMarkers.');
    buildMarkers(partners, _src);
    return;
  }

  const existingIds = Object.keys(STATE.markersByPartnerId);
  const newIdSet    = new Set(partners.map(p => p.id));
  console.info('[Markers] existing markers:', existingIds.length);
  console.info('[Markers] expected partners:', partners.length);

  let added = 0, updated = 0, removed = 0, skipped = 0;

  // ── 1. Remove stale markers (partner deleted or filtered out) ─
  existingIds.forEach(id => {
    if (!newIdSet.has(id)) {
      removeMarkerForPartner(id);
      removed++;
    }
  });

  // ── 2. Add missing markers / replace changed coords ───────────
  partners.forEach(partner => {
    const existing = STATE.markersByPartnerId[partner.id];

    if (!existing) {
      // No marker for this partner yet — create one
      const m = upsertMarkerForPartner(partner);
      if (m) added++;
    } else {
      // Partner already has a marker — only replace if coords moved
      const newLat = parseFloat(partner.latitude);
      const newLng = parseFloat(partner.longitude);
      const mll    = existing.getLatLng();
      const coordsChanged =
        !Number.isFinite(newLat) || !Number.isFinite(newLng) ||
        Math.abs(newLat - mll.lat) > 0.0001 ||
        Math.abs(newLng - mll.lng) > 0.0001;

      if (coordsChanged) {
        upsertMarkerForPartner(partner); // replaces in-place
        updated++;
      } else {
        // Same position — just refresh popup text (name/region/status may differ)
        try { existing.setPopupContent(buildPopupHTML(partner)); } catch (_) {}
        existing.partnerData = partner;
        skipped++;
      }
    }
  });

  console.info('[Markers] added:', added);
  console.info('[Markers] updated:', updated);
  console.info('[Markers] removed:', removed);
  console.info('[Markers] skipped:', skipped);
  console.info('[Markers] reconcile done');
}

// ── Surgical single-marker operations (v2.5.6) ────────────────
// Used by save/delete flows so we never need a full buildMarkers()
// rebuild for a single-partner change. Safe to call at any time
// since we use addLayer()/removeLayer() for one marker (no recursion).

/**
 * Add or replace the map marker for one partner.
 * If a marker for this partner already exists in STATE.markers it is
 * removed from the cluster first, then a fresh one is created.
 * Returns the new marker, or null if no usable coordinates were found.
 */
function upsertMarkerForPartner(partner) {
  if (!STATE.map || !STATE.markerLayer) return null;

  // Resolve coordinates with same fallback chain as buildMarkers
  let lat = parseFloat(partner.latitude);
  let lng = parseFloat(partner.longitude);
  if (isNaN(lat) || isNaN(lng)) {
    const cityCoords = findCityCoordinates(partner.city, partner.country);
    if (cityCoords) {
      lat = cityCoords.latitude; lng = cityCoords.longitude;
      console.info('[Markers] upsertMarker: city fallback for', partner.companyName);
    } else {
      const countryCoords = findCountryCoordinates(partner.country);
      if (countryCoords) {
        lat = countryCoords.latitude; lng = countryCoords.longitude;
        console.info('[Markers] upsertMarker: country fallback for', partner.companyName);
      } else {
        console.warn('[Markers] upsertMarker: no coords for', partner.companyName, '— skipped.');
        return null;
      }
    }
  }

  // Remove existing marker for this partner (if any) — use registry for O(1) lookup
  const existing = STATE.markersByPartnerId[partner.id];
  if (existing) {
    STATE.markerLayer.removeLayer(existing);
    const existingIdx = STATE.markers.indexOf(existing);
    if (existingIdx >= 0) STATE.markers.splice(existingIdx, 1);
    delete STATE.markersByPartnerId[partner.id];
    console.info('[Markers] upsertMarker: replaced existing marker for', partner.companyName);
  }

  // Build new marker (same style as buildMarkers loop)
  const regionClass = (partner.region || 'APAC').replace(/\s+/g, '-');
  const icon = L.divIcon({
    html: `<div class="enensys-marker marker-${regionClass}">
             <div class="marker-ring"></div>
             <div class="marker-inner" title="${partner.companyName || ''}"></div>
           </div>`,
    className: '',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -18],
  });

  const marker = L.marker([lat, lng], { icon });
  marker.bindPopup(buildPopupHTML(partner), {
    maxWidth:  Math.min(460, Math.max(300, window.innerWidth - 56)),
    minWidth:  Math.min(360, Math.max(280, window.innerWidth - 56)),
    maxHeight: Math.min(560, Math.max(260, window.innerHeight - 112)),
    className: 'enensys-popup',
    autoPan: true,
    keepInView: true,
    autoPanPaddingTopLeft:     [24, 84],
    autoPanPaddingBottomRight: [24, 84],
  });
  marker.partnerData = partner;
  STATE.markers.push(marker);
  STATE.markersByPartnerId[partner.id] = marker; // register

  // addLayer() is safe for a single marker — no recursion risk
  if (STATE.bpMarkersVisible) {
    STATE.markerLayer.addLayer(marker);
  }

  console.info('[Markers] upsertMarker: done for', partner.companyName, 'at', lat, lng);
  return marker;
}

/**
 * Remove the map marker for a partner by id.
 * No-op if the partner has no marker (e.g. was created without coords).
 */
function removeMarkerForPartner(partnerId) {
  if (!STATE.markerLayer) return;
  // O(1) registry lookup — no array scan
  const marker = STATE.markersByPartnerId[partnerId];
  if (marker) {
    STATE.markerLayer.removeLayer(marker);
    const idx = STATE.markers.indexOf(marker);
    if (idx >= 0) STATE.markers.splice(idx, 1);
    delete STATE.markersByPartnerId[partnerId];
    console.info('[Markers] removeMarker: done for partner id=', partnerId);
  } else {
    console.info('[Markers] removeMarker: no marker found for partner id=', partnerId);
  }
}

// Popup HTML
function buildPopupHTML(p) {
  const intel = p.intelligence || {};
  const solutions = (p.enensysSolutions || [])
    .map(s => `<span class="solution-tag">${escapeHTML(s)}</span>`)
    .join('');

  const websiteBtn = safe(p.website)
    ? `<a class="popup-website-btn" href="${escapeHTML(p.website)}" target="_blank" rel="noopener"> Website</a>`
    : '';
  const logo = safe(p.logoUrl)
    ? `<img class="popup-logo" src="${escapeHTML(p.logoUrl)}" alt="${escapeHTML(safe(p.companyName) || 'Partner')} logo" loading="lazy" />`
    : '';

  const status = safe(p.status) || 'Active';
  const id = escapeHTML(p.id);
  const belt = getPartnerBelt(p);
  const auth = safe(p.authorizationStatus) || safe(intel.status) || safe(p.partnerType) || 'Partner';
  const note = safe(intel.note) || safe(p.notes);
  const products = safe(intel.products);
  const revenueEntries = getRevenueEntries(p);
  const generatedSales = getGeneratedSales(p);
  const revenueTarget = getRevenueTarget(p);
  const budgetStatus = normalizeBudgetStatus(p.budgetStatus || intel.budgetStatus || intel.budget || intel.budgetHealth || intel.health);
  const customFields = Object.entries(getCustomFields(p));
  const revenueHistory = revenueEntries.length
    ? `<div class="popup-revenue-strip">${revenueEntries.map(([year, value]) => `<span><strong>${year}</strong> ${escapeHTML(formatEUR(value))}</span>`).join('')}</div>`
    : '';
  const customFieldRows = customFields
    .map(([label, value]) => buildPopupRow(label, value))
    .join('');
  const summaryCards = [
    ['Authorization', auth],
    ['Belt', belt || '-'],
    ['Key Account', safe(p.keyAccount) || '-'],
    ['Budget', budgetStatus || '-'],
    ['Target', revenueTarget !== null ? formatEUR(revenueTarget) : '-'],
    ['Generated', generatedSales !== null ? formatEUR(generatedSales) : '-'],
  ].map(([label, value]) => `
    <div class="popup-metric">
      <span>${escapeHTML(label)}</span>
      <strong>${escapeHTML(value)}</strong>
    </div>
  `).join('');

  return `
    <div class="popup-content">
      <div class="popup-header">
        ${logo}
        <div class="popup-header-badges">
          <div class="popup-badge region-${escapeHTML(safe(p.region) || 'APAC')}">${escapeHTML(safe(p.region) || 'APAC')}</div>
          ${belt ? `<div class="belt-badge ${getBeltClass(belt)}">${escapeHTML(belt)} Belt</div>` : ''}
        </div>
        <div class="popup-company">${escapeHTML(safe(p.companyName) || 'Unknown')}</div>
        <div class="popup-location">
          <span>${escapeHTML(safe(p.city) || '-')}</span>  -  ${escapeHTML(safe(p.country) || '-')}
        </div>
      </div>
      <div class="popup-body">
        <div class="popup-summary-grid">${summaryCards}</div>
        ${revenueHistory}
        ${buildPopupRow('Owner', intel.owner)}
        ${buildPopupRow('Key Account', p.keyAccount || intel.keyAccount)}
        ${buildPopupRow('Contact', intel.contact)}
        ${buildPopupRow('Customers', intel.customerRefs)}
        ${buildPopupRow('Review', intel.nextReview)}
        ${buildPopupRow('Portfolio', intel.portfolioRole)}
        ${buildPopupRow('Belt', belt)}
        ${budgetStatus ? buildPopupRow('Budget Status', budgetStatus) : ''}
        ${buildPopupRow('Projects', intel.initiatives)}
        ${buildPopupRow('Products', products)}
        ${customFieldRows}
        ${safe(p.description) ? `
        <div class="popup-row">
          <span class="popup-row-label">About</span>
          <span class="popup-row-value description">${escapeHTML(p.description)}</span>
        </div>` : ''}
        <div class="popup-row">
          <span class="popup-row-label">Type</span>
          <span class="popup-row-value">${escapeHTML(safe(p.partnerType) || '-')}</span>
        </div>
        <div class="popup-row">
          <span class="popup-row-label">Sector</span>
          <span class="popup-row-value">${escapeHTML(safe(p.sector) || '-')}</span>
        </div>
        ${solutions ? `
        <div class="popup-row">
          <span class="popup-row-label">Solutions</span>
          <div class="popup-solutions">${solutions}</div>
        </div>` : ''}
        <div class="popup-row">
          <span class="popup-row-label">Status</span>
          <span class="status-badge ${escapeHTML(status.toLowerCase())}">${escapeHTML(status)}</span>
        </div>
        ${buildPopupRow('Notes', note, 'description')}
      </div>
      <div class="popup-footer">
        <span class="popup-type-tag">${escapeHTML(auth)}</span>
        ${websiteBtn}
        <span class="popup-actions">
          <button class="popup-edit-btn" type="button" data-profile-id="${id}" title="Open profile">Profile</button>
          ${authCan('edit') ? '<button class="popup-edit-btn" type="button" data-edit-id="' + id + '" title="Edit partner">Edit</button>' : ''}
          ${authCan('delete') ? '<button class="popup-delete-btn" type="button" data-delete-id="' + id + '" title="Delete partner">Delete</button>' : ''}
        </span>
      </div>
    </div>`;
}

function buildPopupRow(label, value, className = '') {
  const cleaned = safe(value);
  if (!cleaned) return '';
  return `
    <div class="popup-row">
      <span class="popup-row-label">${escapeHTML(label)}</span>
      <span class="popup-row-value ${className}">${escapeHTML(cleaned)}</span>
    </div>`;
}

function getBeltClass(belt) {
  const normalized = String(belt || '').toLowerCase();
  if (normalized.includes('gold')) return 'belt-gold';
  if (normalized.includes('silver')) return 'belt-silver';
  if (normalized.includes('white')) return 'belt-white';
  return 'belt-neutral';
}

function openPartnerProfile(partnerId) {
  // v2.4.6: re-entry guard prevents infinite recursion
  if (openPartnerProfile._opening) {
    console.info('[BP Profile] Already opening, ignored:', partnerId);
    return;
  }
  openPartnerProfile._opening = true;

  try {
    console.info('[BP Profile] Opening:', partnerId);
    const partner = STATE.partners.find(p => p.id === partnerId);
    if (!partner) {
      console.warn('[BP Profile] Partner not found:', partnerId);
      return;
    }

    STATE.selectedPartnerId = partnerId;
    renderPartnerProfile(partner);
    document.getElementById('bp-profile-panel')?.classList.remove('hidden');

    document.querySelectorAll('.partner-item').forEach(item => {
      item.classList.toggle('active', item.dataset.id === partnerId);
    });

    // Init history panel toggle (lazy, once per element)
    const toggleBtn = document.getElementById('bp-history-toggle');
    if (toggleBtn && !toggleBtn.dataset.bound) {
      toggleBtn.dataset.bound = '1';
      initBpHistoryPanel();
    }
    openBpHistoryFor(partnerId);

    console.info('[BP Profile] Rendered successfully:', partnerId);
  } catch(e) {
    console.error('[BP Profile] Error:', e.message);
  } finally {
    // Always release the guard
    openPartnerProfile._opening = false;
  }
}

function closePartnerProfile() {
  STATE.selectedPartnerId = null;
  document.getElementById('bp-profile-panel')?.classList.add('hidden');
}

function getPartnerInitials(partner = {}) {
  const name = safe(partner.companyName) || safe(partner.country) || 'BP';
  const words = name.split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map(word => word[0]).join('').toUpperCase() || 'BP';
}

function renderPartnerProfile(partner) {
  const intel = partner.intelligence || {};
  const belt = getPartnerBelt(partner);
  const keyAccount = normalizeKeyAccount(partner.keyAccount || intel.keyAccount);
  const keyPeople = normalizeKeyPeople(partner.keyPeople || intel.keyPeople);
  const budgetStatus = normalizeBudgetStatus(partner.budgetStatus || intel.budgetStatus || intel.budget || intel.budgetHealth || intel.health);
  const location = [partner.city, partner.country].filter(Boolean).join(', ');
  const products = [
    ...(partner.enensysSolutions || []),
    safe(intel.products),
    safe(intel.initiatives),
  ].filter(Boolean).join(', ');
  const generatedSales = getGeneratedSales(partner);
  const revenueTarget = getRevenueTarget(partner);
  const revenueEntries = getRevenueEntries(partner);
  const customFields = Object.entries(getCustomFields(partner));
  const customSections = getCustomSections(partner);

  setText('bp-profile-name', safe(partner.companyName) || 'Unknown partner');
  setText('bp-profile-location', location || '-');
  setText('bp-profile-kicker', 'Partner profile');

  const logo = document.getElementById('bp-profile-logo');
  if (logo) {
    const logoUrl = safe(partner.logoUrl);
    logo.innerHTML = logoUrl
      ? `<img src="${escapeHTML(logoUrl)}" alt="${escapeHTML(safe(partner.companyName) || 'Partner')} logo" loading="lazy" />`
      : `<span>${escapeHTML(getPartnerInitials(partner))}</span>`;
  }

  const badges = document.getElementById('bp-profile-badges');
  if (badges) {
    badges.innerHTML = [
      safe(partner.partnerType),
      safe(partner.sector),
      safe(partner.status),
      keyAccount && `KA: ${keyAccount}`,
      belt && `${belt} Belt`,
    ].filter(Boolean).map(chip => `<span class="profile-info-chip">${escapeHTML(chip)}</span>`).join('');
    if (!badges.innerHTML) badges.innerHTML = '<span class="profile-info-chip">Partner</span>';
  }

  const metrics = document.getElementById('bp-profile-metrics');
  if (metrics) {
    metrics.innerHTML = [
      profileMetric('Generated Sales', generatedSales !== null ? formatEUR(generatedSales) : '0 EUR'),
      profileMetric('Revenue Target', revenueTarget !== null ? formatEUR(revenueTarget) : '0 EUR'),
      profileMetric('Budget Status', budgetStatus || '-', budgetStatus ? `budget-${normalizeText(budgetStatus).replace(/\s+/g, '-')}` : ''),
      profileMetric('Belt', belt ? `${belt} Belt` : '-'),
    ].join('');
  }

  const partnerRows = [
    ['Partner Type', partner.partnerType],
    ['Sector', partner.sector],
    ['Status', partner.status],
    ['Products', products],
    ['Website', partner.website],
    ['Salesforce ID', partner.salesforceId],
  ];
  const commercialRows = [
    ['Key Account', keyAccount],
    ['Owner / Sales', intel.owner],
    ['Belt', belt],
    ['Budget Status', budgetStatus],
    ['Revenue Target', revenueTarget !== null ? formatEUR(revenueTarget) : '0 EUR'],
    ['Generated Sales', generatedSales !== null ? formatEUR(generatedSales) : '0 EUR'],
  ];
  const intelligenceRows = [
    ['Authorization', partner.authorizationStatus || intel.authorizationStatus],
    ['Health', intel.health],
    ['Lifecycle', intel.lifecycle],
    ['Customers', intel.customerRefs],
    ['Next Review', intel.nextReview],
    ['Portfolio Role', intel.portfolioRole],
    ['Belt', belt],
    ['Projects', intel.initiatives],
    ['Product Intelligence', intel.products],
    ['Contact Source', intel.contact],
    ['Notes', intel.note || partner.notes],
  ];
  const displayedIntelKeys = [
    'authorizationStatus', 'health', 'lifecycle', 'customerRefs', 'nextReview',
    'portfolioRole', 'trainingBelt', 'trainingStatus', 'initiatives', 'products',
    'contact', 'note', 'revenueByYear', 'revenues', 'revenueHistory', 'revenueTotal',
    'revenueTarget', 'target', 'generatedSales', 'budgetStatus', 'budget', 'budgetHealth',
    'owner', 'keyAccount', 'keyPeople', 'customFields', 'customSections', 'status'
  ];
  const fullIntelRows = [
    ...intelligenceRows,
    ...profileAdditionalIntelRows(intel, displayedIntelKeys),
  ];

  const body = document.getElementById('bp-profile-body');
  if (body) {
    body.innerHTML = `
      <div class="profile-section">
        <div class="profile-section-title">Partner details</div>
        ${partnerRows.map(([label, value]) => profileRow(label, value)).join('')}
      </div>
      ${profileKeyPeopleSection(keyPeople)}
      <div class="profile-section">
        <div class="profile-section-title">Commercial intelligence</div>
        ${commercialRows.map(([label, value]) => profileRow(label, value)).join('')}
      </div>
      <div class="profile-section">
        <div class="profile-section-title">Targets & generated sales</div>
        <div class="profile-revenue-list">
          <div class="profile-revenue-item"><span>Revenue Target</span><strong>${escapeHTML(revenueTarget !== null ? formatEUR(revenueTarget) : '0 EUR')}</strong></div>
          <div class="profile-revenue-item"><span>Generated Sales</span><strong>${escapeHTML(generatedSales !== null ? formatEUR(generatedSales) : '0 EUR')}</strong></div>
          ${revenueEntries.map(([year, value]) => `<div class="profile-revenue-item"><span>${escapeHTML(year)}</span><strong>${escapeHTML(formatEUR(value))}</strong></div>`).join('')}
        </div>
      </div>
      <div class="profile-section">
        <div class="profile-section-title">Full BP intelligence</div>
        ${fullIntelRows.map(([label, value]) => profileRow(label, value)).join('') || '<div class="empty-profile-note">No additional intelligence saved yet.</div>'}
      </div>
      ${customFields.length ? `<div class="profile-section"><div class="profile-section-title">Custom fields</div>${customFields.map(([label, value]) => profileRow(label, value)).join('')}</div>` : ''}
      ${customSections.map(section => `<div class="profile-section"><div class="profile-section-title">${escapeHTML(section.title)}</div>${Object.entries(section.fields).map(([label, value]) => profileRow(label, value)).join('')}</div>`).join('')}`;
  }

  const editBtn = document.getElementById('profile-edit-btn');
  const deleteBtn = document.getElementById('profile-delete-btn');
  if (editBtn) { editBtn.dataset.editId = partner.id; editBtn.style.display = authCan('edit') ? '' : 'none'; }
  if (deleteBtn) { deleteBtn.dataset.deleteId = partner.id; deleteBtn.style.display = authCan('delete') ? '' : 'none'; }
}

function profileMetric(label, value, className = '') {
  return `
    <div class="bp-profile-metric ${escapeHTML(className)}">
      <span>${escapeHTML(label)}</span>
      <strong>${escapeHTML(value)}</strong>
    </div>`;
}

function profileRow(label, value) {
  const cleaned = safe(value);
  if (!cleaned) return '';
  return `
    <div class="profile-row">
      <span>${escapeHTML(label)}</span>
      <strong>${escapeHTML(cleaned)}</strong>
    </div>`;
}

function profileAdditionalIntelRows(intel = {}, excludeKeys = []) {
  const excluded = new Set(excludeKeys);
  return Object.entries(intel)
    .filter(([key, value]) => !excluded.has(key) && safe(formatProfileValue(value)))
    .map(([key, value]) => [humanizeFieldName(key), formatProfileValue(value)]);
}

function formatProfileValue(value) {
  if (Array.isArray(value)) {
    return value
      .map(item => typeof item === 'object' ? JSON.stringify(item) : safe(item))
      .filter(Boolean)
      .join(' | ');
  }
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .map(([key, nestedValue]) => `${humanizeFieldName(key)}: ${formatProfileValue(nestedValue)}`)
      .filter(Boolean)
      .join(' | ');
  }
  return safe(value) || '';
}

function humanizeFieldName(key) {
  return String(key || '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, char => char.toUpperCase());
}

function profileKeyPeopleSection(keyPeople = []) {
  const people = normalizeKeyPeople(keyPeople);
  const content = people.length
    ? `<div class="profile-key-people">${people.map(person => `
        <article class="profile-key-person">
          <div class="profile-key-person-main">
            <strong>${escapeHTML(person.name || 'Unnamed contact')}</strong>
            ${person.position ? `<span>${escapeHTML(person.position)}</span>` : ''}
          </div>
          <div class="profile-key-person-details">
            ${person.email ? `<a href="mailto:${escapeHTML(person.email)}">${escapeHTML(person.email)}</a>` : ''}
            ${person.phone ? `<a href="tel:${escapeHTML(person.phone)}">${escapeHTML(person.phone)}</a>` : ''}
            ${person.notes ? `<p>${escapeHTML(person.notes)}</p>` : ''}
          </div>
        </article>
      `).join('')}</div>`
    : '<div class="empty-profile-note">No BP key people saved yet.</div>';

  return `
    <div class="profile-section profile-key-people-section">
      <div class="profile-section-title">BP Key People</div>
      ${content}
    </div>`;
}

function bindMapPopupSafety() {
  if (!STATE.map || STATE.map._enensysPopupSafetyBound) return;
  STATE.map._enensysPopupSafetyBound = true;
  STATE.map.on('popupopen', event => {
    requestAnimationFrame(() => ensurePopupWithinViewport(event.popup));
    setTimeout(() => ensurePopupWithinViewport(event.popup), 90);
    setTimeout(() => ensurePopupWithinViewport(event.popup), 240);
  });
  window.addEventListener('resize', () => {
    if (STATE.map?._popup) ensurePopupWithinViewport(STATE.map._popup);
  }, { passive: true });
}

function openPartnerPopup(marker) {
  if (!marker || !STATE.bpMarkersVisible) return;
  if (STATE.markerLayer && !STATE.map.hasLayer(STATE.markerLayer)) return;
  marker.openPopup();
  requestAnimationFrame(() => ensurePopupWithinViewport(marker.getPopup()));
}

function ensurePopupWithinViewport(popup) {
  const popupEl = popup?.getElement?.();
  const mapEl = STATE.map?.getContainer?.();
  if (!popupEl || !mapEl) return;

  const margin = 18;
  const mapBounds = mapEl.getBoundingClientRect();
  const bounds = {
    left: Math.max(0, mapBounds.left),
    right: Math.min(window.innerWidth, mapBounds.right),
    top: Math.max(0, mapBounds.top),
    bottom: Math.min(window.innerHeight, mapBounds.bottom),
  };
  const availableHeight = Math.max(220, bounds.bottom - bounds.top - margin * 2);
  const contentEl = popupEl.querySelector('.leaflet-popup-content');
  const baseTransform = (popupEl.style.transform || '').replace(/\s+translate\([^)]*\)$/u, '');

  popupEl.style.transform = `${baseTransform} translate(0px, 0px)`.trim();

  if (contentEl) {
    contentEl.style.maxHeight = `${Math.min(560, availableHeight)}px`;
    if (contentEl.getBoundingClientRect().height > availableHeight) {
      contentEl.style.height = `${availableHeight}px`;
    }
    contentEl.style.overflowY = 'auto';
  }

  const rect = popupEl.getBoundingClientRect();
  let shiftX = 0;
  let shiftY = 0;

  if (rect.left < bounds.left + margin) shiftX = bounds.left + margin - rect.left;
  if (rect.right > bounds.right - margin) shiftX = bounds.right - margin - rect.right;
  if (rect.top < bounds.top + margin) shiftY = bounds.top + margin - rect.top;
  if (rect.bottom > bounds.bottom - margin) shiftY = bounds.bottom - margin - rect.bottom;

  popupEl.style.transform = `${baseTransform} translate(${Math.round(shiftX)}px, ${Math.round(shiftY)}px)`.trim();
  popupEl.dataset.popupShiftX = String(Math.round(shiftX));
  popupEl.dataset.popupShiftY = String(Math.round(shiftY));
}

function focusPartnerOnMap(partnerId) {
  const partner = STATE.partners.find(p => p.id === partnerId);
  if (!partner) return;
  const lat = Number(partner.latitude);
  const lng = Number(partner.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  STATE.map.flyTo([lat, lng], 6, { duration: 0.9 });
  setTimeout(() => {
    const marker = STATE.markers.find(m => m.partnerData?.id === partnerId);
    if (marker) openPartnerPopup(marker);
  }, 900);
}

// Filters
function populateFilters(partners) {
  const regions   = uniqueValues(partners, 'region');
  const countries = uniqueValues(partners, 'country');
  const types     = uniqueValues(partners, 'partnerType');
  const sectors   = uniqueValues(partners, 'sector');
  const statuses  = uniqueValues(partners, 'status');
  const belts     = uniqueBelts(partners);
  const keyAccounts = uniqueKeyAccounts(partners);

  fillSelect('filter-region',   regions);
  fillSelect('filter-country',  countries);
  fillSelect('filter-type',     types);
  fillSelect('filter-sector',   sectors);
  fillSelect('filter-status',   statuses);
  fillSelect('filter-belt',  belts);
  fillSelect('filter-key-account', keyAccounts);
  fillSelect('filter-budget-status', BUDGET_STATUS_OPTIONS);
  renderSolutionSelectors();
}

function fillSelect(id, values) {
  const el = document.getElementById(id);
  if (!el) return;
  const current = el.value;
  el.innerHTML = `<option value="">All</option>` +
    values.map(v => `<option value="${escapeHTML(v)}"${v===current?' selected':''}>${escapeHTML(v)}</option>`).join('');
  el.classList.toggle('has-value', Boolean(el.value));
}

function syncActiveFilterStyles() {
  const search = document.getElementById('search-input');
  if (search) search.classList.toggle('has-value', Boolean(search.value.trim()));
  ['filter-region','filter-country','filter-type','filter-sector','filter-status','filter-belt','filter-key-account','filter-budget-status']
    .forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('has-value', Boolean(el.value));
    });
  document.getElementById('filter-solution-toggle')?.classList.toggle('has-value', Boolean(STATE.filters.solution.length));
}

// ── Filter logic extracted into a reusable helper ─────────────
// Called by applyFilters (full rebuild) and by surgical post-save
// updates that need the filtered list WITHOUT rebuilding all markers.
function filterPartners(partners, f) {
  return partners.filter(p => {
    if (f.search) {
      const q = normalizeText(f.search);
      const people = normalizeKeyPeople(p.keyPeople || p.intelligence?.keyPeople)
        .flatMap(person => [person.name, person.position, person.email, person.phone, person.notes]);
      const haystack = [
        p.companyName, p.country, p.city, p.region, p.partnerType, p.sector, p.status,
        p.keyAccount, p.budgetStatus, p.revenueTarget, p.generatedSales,
        p.intelligence?.owner, p.intelligence?.target, p.intelligence?.revenueTotal,
        ...(p.enensysSolutions || []),
        ...people,
      ].map(v => normalizeText(v)).join(' ');
      if (!haystack.includes(q)) return false;
    }
    if (f.region   && p.region      !== f.region)   return false;
    if (f.country  && p.country     !== f.country)  return false;
    if (f.type     && p.partnerType !== f.type)     return false;
    if (f.sector   && p.sector      !== f.sector)   return false;
    if (f.status   && p.status      !== f.status)   return false;
    if (f.belt && getPartnerBelt(p) !== f.belt) return false;
    if (f.keyAccount && normalizeText(p.keyAccount || p.intelligence?.keyAccount) !== normalizeText(f.keyAccount)) return false;
    if (f.budgetStatus && normalizeBudgetStatus(p.budgetStatus || p.intelligence?.budgetStatus) !== f.budgetStatus) return false;
    if (f.solution.length && !f.solution.some(solution => (p.enensysSolutions || []).includes(solution))) return false;
    return true;
  });
}

function applyFilters(source) {
  STATE.filtered = filterPartners(STATE.partners, STATE.filters);
  buildMarkers(STATE.filtered, source || 'applyFilters');
  renderPartnerList(STATE.filtered);
  updateStats(STATE.filtered);
  syncActiveFilterStyles();
}

function scheduleApplyFilters(delay = 90) {
  clearTimeout(STATE.filterDebounceTimer);
  STATE.filterDebounceTimer = setTimeout(() => {
    STATE.filterDebounceTimer = null;
    applyFilters('filter-change');
  }, delay);
}

function refreshAfterDataChange({ persist = true, source = 'refreshAfterDataChange' } = {}) {
  if (persist) persistPartners();
  buildPresentCountries(STATE.partners);
  if (STATE.geoData) buildGeoLayer(STATE.geoData);
  syncKeyAccountsFromPartners(STATE.partners);
  populateFilters(STATE.partners);
  applyFilters(source);
  drawHqMarker();
}

function generatePartnerId(region) {
  const prefixMap = {
    APAC: 'APAC',
    EMEA: 'EMEA',
    LATAM: 'LATAM',
    'North America': 'NOAM',
  };
  const prefix = prefixMap[region] || 'BP';
  const max = STATE.partners.reduce((highest, partner) => {
    if (!String(partner.id || '').startsWith(`${prefix}-`)) return highest;
    const num = Number(String(partner.id).split('-')[1]);
    return Number.isFinite(num) ? Math.max(highest, num) : highest;
  }, 0);
  return `${prefix}-${String(max + 1).padStart(3, '0')}`;
}

function addOptionIfMissing(selectId, value) {
  const el = document.getElementById(selectId);
  const text = safe(value);
  if (!el || !text || el.tagName !== 'SELECT') return;
  const exists = [...el.options].some(option => option.value === text || option.textContent === text);
  if (!exists) el.appendChild(new Option(text, text));
}

function getKnownCountryNames() {
  const names = new Set([
    ...Object.values(ISO_NAMES),
    ...BASE_CITY_COORDINATES.map(item => item.country),
    ...STATE.partners.map(partner => safe(partner.country)).filter(Boolean),
  ]);
  return [...names].sort((a, b) => a.localeCompare(b));
}

function getKnownCities(country = '') {
  const countryKey = normalizeCountry(country);
  const cities = new Map();
  [...BASE_CITY_COORDINATES, ...STATE.partners].forEach(item => {
    const city = safe(item.city);
    const itemCountry = safe(item.country);
    if (!city || !itemCountry) return;
    if (countryKey && normalizeCountry(itemCountry) !== countryKey) return;
    const key = `${normalizeText(city)}|${normalizeCountry(itemCountry)}`;
    if (!cities.has(key)) cities.set(key, { city, country: itemCountry });
  });
  return [...cities.values()].sort((a, b) => a.city.localeCompare(b.city));
}

function populateCountryOptions() {
  const datalist = document.getElementById('country-options');
  if (!datalist) return;
  datalist.innerHTML = getKnownCountryNames()
    .map(country => `<option value="${escapeHTML(country)}"></option>`)
    .join('');
}

function populateKeyAccountOptions() {
  const accounts = uniqueKeyAccounts();
  const datalist = document.getElementById('key-account-options');
  if (datalist) {
    datalist.innerHTML = accounts
      .map(account => `<option value="${escapeHTML(account)}"></option>`)
      .join('');
  }
  fillSelect('filter-key-account', accounts);
}

function updateCitySuggestions() {
  const datalist = document.getElementById('city-options');
  if (!datalist) return;
  const country = getFormValue('partner-country');
  datalist.innerHTML = getKnownCities(country)
    .map(({ city, country: itemCountry }) => `<option value="${escapeHTML(city)}">${escapeHTML(itemCountry)}</option>`)
    .join('');
}

function inferRegionForCountry(country) {
  const normalized = normalizeCountry(country);
  const partner = STATE.partners.find(item => normalizeCountry(item.country) === normalized && safe(item.region));
  if (partner) return partner.region;

  const base = BASE_CITY_COORDINATES.find(item => normalizeCountry(item.country) === normalized && item.region);
  if (base) return base.region;

  const hint = Object.entries(COUNTRY_REGION_HINTS)
    .find(([name]) => normalizeCountry(name) === normalized);
  return hint ? hint[1] : '';
}

function findCityCoordinates(city, country) {
  const cityKey = normalizeText(city);
  const countryKey = normalizeCountry(country);
  if (!cityKey || !countryKey) return null;

  const sources = [...STATE.partners, ...BASE_CITY_COORDINATES];
  const exact = sources.find(item =>
    normalizeText(item.city) === cityKey &&
    normalizeCountry(item.country) === countryKey &&
    Number.isFinite(Number(item.latitude)) &&
    Number.isFinite(Number(item.longitude))
  );

  if (!exact) return null;
  return {
    city: exact.city,
    country: exact.country,
    latitude: Number(exact.latitude),
    longitude: Number(exact.longitude),
    region: exact.region || inferRegionForCountry(country),
  };
}

// ── World country centre-points fallback ──────────────────────
// Used when a BP has no lat/lng AND no known city. Covers all
// countries referenced in the CRM + common problem countries
// (South Africa, Russia, Canada, large territories, aliases).
const WORLD_COUNTRY_CENTERS = {
  'afghanistan':          [33.93, 67.71],
  'albania':              [41.15, 20.17],
  'algeria':              [28.03, 1.66],
  'angola':               [-11.20, 17.87],
  'argentina':            [-38.42, -63.62],
  'armenia':              [40.07, 45.04],
  'australia':            [-25.27, 133.78],
  'austria':              [47.52, 14.55],
  'azerbaijan':           [40.14, 47.58],
  'bangladesh':           [23.68, 90.36],
  'belarus':              [53.71, 27.95],
  'belgium':              [50.50, 4.47],
  'bolivia':              [-16.29, -63.59],
  'bosnia':               [43.92, 17.68],
  'brazil':               [-14.24, -51.93],
  'bulgaria':             [42.73, 25.49],
  'cambodia':             [12.57, 104.99],
  'cameroon':             [3.85, 11.50],
  'canada':               [56.13, -106.35],
  'chile':                [-35.68, -71.54],
  'china':                [35.86, 104.20],
  'colombia':             [4.57, -74.30],
  'croatia':              [45.10, 15.20],
  'czech republic':       [49.82, 15.47],
  'denmark':              [56.26, 9.50],
  'ecuador':              [-1.83, -78.18],
  'egypt':                [26.82, 30.80],
  'ethiopia':             [9.15, 40.49],
  'finland':              [61.92, 25.75],
  'france':               [46.23, 2.21],
  'germany':              [51.17, 10.45],
  'ghana':                [7.95, -1.02],
  'greece':               [39.07, 21.82],
  'honduras':             [15.20, -86.24],
  'hungary':              [47.16, 19.50],
  'india':                [20.59, 78.96],
  'indonesia':            [-0.79, 113.92],
  'iran':                 [32.43, 53.69],
  'iraq':                 [33.22, 43.68],
  'ireland':              [53.41, -8.24],
  'israel':               [31.05, 34.85],
  'italy':                [41.87, 12.57],
  'ivory coast':          [7.54, -5.55],
  'japan':                [36.20, 138.25],
  'jordan':               [30.59, 36.24],
  'kazakhstan':           [48.02, 66.92],
  'kenya':                [-0.02, 37.91],
  'korea':                [35.91, 127.77],
  'south korea':          [35.91, 127.77],
  'kuwait':               [29.31, 47.49],
  'latvia':               [56.88, 24.60],
  'lebanon':              [33.85, 35.86],
  'libya':                [26.34, 17.23],
  'lithuania':            [55.17, 23.88],
  'malaysia':             [4.21, 108.00],
  'mexico':               [23.63, -102.55],
  'moldova':              [47.41, 28.37],
  'morocco':              [31.79, -7.09],
  'mozambique':           [-18.67, 35.53],
  'myanmar':              [19.15, 95.96],
  'netherlands':          [52.13, 5.29],
  'new zealand':          [-40.90, 174.89],
  'nigeria':              [9.08, 8.68],
  'norway':               [60.47, 8.47],
  'oman':                 [21.51, 55.92],
  'pakistan':             [30.38, 69.35],
  'peru':                 [-9.19, -75.02],
  'philippines':          [12.88, 121.77],
  'poland':               [51.92, 19.15],
  'portugal':             [39.40, -8.22],
  'qatar':                [25.35, 51.18],
  'romania':              [45.94, 24.97],
  'russia':               [61.52, 105.32],
  'russian federation':   [61.52, 105.32],
  'saudi arabia':         [23.89, 45.08],
  'senegal':              [14.50, -14.45],
  'serbia':               [44.02, 21.01],
  'singapore':            [1.35, 103.82],
  'slovakia':             [48.67, 19.70],
  'slovenia':             [46.15, 14.99],
  'south africa':         [-30.56, 22.94],
  'spain':                [40.46, -3.75],
  'sri lanka':            [7.87, 80.77],
  'sweden':               [60.13, 18.64],
  'switzerland':          [46.82, 8.23],
  'syria':                [34.80, 38.99],
  'taiwan':               [23.70, 120.96],
  'tanzania':             [-6.37, 34.89],
  'thailand':             [15.87, 100.99],
  'tunisia':              [33.89, 9.54],
  'turkey':               [38.96, 35.24],
  'ukraine':              [48.38, 31.17],
  'united arab emirates': [23.42, 53.85],
  'united kingdom':       [55.38, -3.44],
  'united states':        [37.09, -95.71],
  'uruguay':              [-32.52, -55.77],
  'uzbekistan':           [41.38, 64.59],
  'venezuela':            [6.42, -66.59],
  'vietnam':              [14.06, 108.28],
  'zambia':               [-13.13, 27.85],
  'zimbabwe':             [-19.02, 29.15],
};

function findCountryCoordinates(country) {
  const countryKey = normalizeCountry(country);
  if (!countryKey) return null;

  // 1. Search existing partners + known base cities first
  const sources = [...STATE.partners, ...BASE_CITY_COORDINATES];
  const match = sources.find(item =>
    normalizeCountry(item.country) === countryKey &&
    Number.isFinite(Number(item.latitude)) &&
    Number.isFinite(Number(item.longitude))
  );

  if (match) {
    return {
      city: safe(match.city),
      country: match.country,
      latitude: Number(match.latitude),
      longitude: Number(match.longitude),
      region: match.region || inferRegionForCountry(country),
    };
  }

  // 2. Fallback to comprehensive world country centres table
  const center = WORLD_COUNTRY_CENTERS[countryKey];
  if (center) {
    console.info('[Markers] World centre fallback for country:', country, '→', center);
    return {
      city: '',
      country,
      latitude:  center[0],
      longitude: center[1],
      region: inferRegionForCountry(country),
    };
  }

  return null;
}

function setCoordinateFields(location) {
  if (!location) return;
  setFormValue('partner-latitude', Number(location.latitude).toFixed(4));
  setFormValue('partner-longitude', Number(location.longitude).toFixed(4));
  if (location.region) setFormValue('partner-region', location.region);
}

function setGeoStatus(message, type = 'info') {
  const el = document.getElementById('geo-status');
  if (!el) return;
  el.textContent = message;
  el.className = `form-message ${type}`;
}

function clearFormError() {
  const el = document.getElementById('partner-form-error');
  if (!el) return;
  el.textContent = '';
  el.classList.add('hidden');
}

function showFormError(message, focusId = '') {
  const el = document.getElementById('partner-form-error');
  if (el) {
    el.textContent = message;
    el.classList.remove('hidden');
    el.scrollIntoView({ block: 'nearest' });
  }
  if (focusId) document.getElementById(focusId)?.focus();
}

function resolveKnownCoordinatesForForm() {
  const city = getFormValue('partner-city');
  const country = getFormValue('partner-country');
  const match = findCityCoordinates(city, country);
  if (!match) return false;
  setCoordinateFields(match);
  setGeoStatus(`Coordinates resolved for ${match.city}, ${match.country}.`, 'success');
  return true;
}

async function fetchGeocodedCoordinates(city, country) {
  const params = new URLSearchParams({
    format: 'json',
    limit: '1',
    city,
    country,
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const first = Array.isArray(data) ? data[0] : null;
    if (!first) return null;
    const latitude = Number(first.lat);
    const longitude = Number(first.lon);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    return { city, country, latitude, longitude, region: inferRegionForCountry(country) };
  } catch (err) {
    console.warn('[ENENSYS Map] Geocoding unavailable:', err);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function ensureCoordinatesForForm() {
  const lat = parseOptionalNumber(getFormValue('partner-latitude'));
  const lng = parseOptionalNumber(getFormValue('partner-longitude'));
  if (Number.isFinite(lat) && Number.isFinite(lng)) return true;

  if (resolveKnownCoordinatesForForm()) return true;

  const city = getFormValue('partner-city');
  const country = getFormValue('partner-country');
  if (!city && country) {
    const countryMatch = findCountryCoordinates(country);
    if (countryMatch) {
      setCoordinateFields(countryMatch);
      setGeoStatus(`Country-level coordinates resolved for ${countryMatch.country}.`, 'success');
      return true;
    }
  }
  if (!city || !country) return false;

  setGeoStatus('Searching coordinates from city and country...', 'info');
  const remote = await fetchGeocodedCoordinates(city, country);
  if (remote) {
    setCoordinateFields(remote);
    setGeoStatus(`Coordinates resolved for ${city}, ${country}.`, 'success');
    return true;
  }

  setGeoStatus('Coordinates could not be resolved automatically. Open advanced coordinates if needed.', 'error');
  return false;
}

function initMultiSelects() {
  renderSolutionSelectors();
  bindCheckboxMultiSelect({
    rootSelector: '[data-multiselect="partner-solutions"]',
    toggleId: 'partner-solutions-toggle',
    menuId: 'partner-solutions-menu',
    searchId: 'partner-solutions-search',
    checkboxName: 'partner-solutions',
    onChange: updateSolutionsSummary,
  });
  bindCheckboxMultiSelect({
    rootSelector: '[data-multiselect="filter-solutions"]',
    toggleId: 'filter-solution-toggle',
    menuId: 'filter-solution-menu',
    searchId: 'filter-solution-search',
    checkboxName: 'filter-solutions',
    onChange: () => {
      STATE.filters.solution = getSelectedFilterSolutions();
      updateFilterSolutionsSummary();
      scheduleApplyFilters(60);
    },
  });
}

function renderSolutionSelectors() {
  const options = uniqueSolutions(STATE.partners);
  renderSolutionCheckboxes('partner-solutions-options', 'partner-solutions', options);
  renderSolutionCheckboxes('filter-solution-options', 'filter-solutions', options);
  setSelectedSolutions(getSelectedSolutions());
  setSelectedFilterSolutions(STATE.filters.solution);
}

function renderSolutionCheckboxes(containerId, name, options) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const selected = new Set(getSelectedCheckboxValues(name));
  container.innerHTML = options.map(option => `
    <label>
      <input type="checkbox" name="${name}" value="${escapeHTML(option)}"${selected.has(option) ? ' checked' : ''} />
      <span>${escapeHTML(option)}</span>
    </label>
  `).join('');
}

function bindCheckboxMultiSelect({ rootSelector, toggleId, menuId, searchId, checkboxName, onChange }) {
  const root = document.querySelector(rootSelector);
  const toggle = document.getElementById(toggleId);
  const menu = document.getElementById(menuId);
  const search = document.getElementById(searchId);
  if (!root || !toggle || !menu || toggle.dataset.bound === 'true') return;

  toggle.dataset.bound = 'true';
  toggle.addEventListener('click', () => {
    const isOpen = !menu.classList.contains('hidden');
    menu.classList.toggle('hidden', isOpen);
    toggle.setAttribute('aria-expanded', String(!isOpen));
    if (!isOpen) setTimeout(() => search?.focus(), 0);
  });

  menu.addEventListener('change', event => {
    if (event.target.matches(`input[name="${checkboxName}"]`)) onChange();
  });

  search?.addEventListener('input', () => filterCheckboxMenu(menu, search.value));

  document.addEventListener('click', event => {
    if (!event.target.closest(rootSelector)) {
      menu.classList.add('hidden');
      toggle.setAttribute('aria-expanded', 'false');
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      menu.classList.add('hidden');
      toggle.setAttribute('aria-expanded', 'false');
    }
  });
}

function filterCheckboxMenu(menu, query) {
  const q = normalizeText(query);
  menu.querySelectorAll('.checkbox-options label').forEach(label => {
    const matches = !q || normalizeText(label.textContent).includes(q);
    label.classList.toggle('filtered-out', !matches);
  });
}

function setSelectedSolutions(values = []) {
  const selected = new Set(normalizeSolutions(values));
  document.querySelectorAll('input[name="partner-solutions"]').forEach(input => {
    input.checked = selected.has(input.value);
  });
  updateSolutionsSummary();
}

function getSelectedSolutions() {
  return getSelectedCheckboxValues('partner-solutions');
}

function updateSolutionsSummary() {
  const summary = document.getElementById('partner-solutions-summary');
  const selected = getSelectedSolutions();
  if (!summary) return;
  summary.textContent = selected.length ? selected.join(', ') : 'Select solutions';
}

function setSelectedFilterSolutions(values = []) {
  const selected = new Set(normalizeSolutions(values));
  document.querySelectorAll('input[name="filter-solutions"]').forEach(input => {
    input.checked = selected.has(input.value);
  });
  updateFilterSolutionsSummary();
}

function getSelectedFilterSolutions() {
  return getSelectedCheckboxValues('filter-solutions');
}

function getSelectedCheckboxValues(name) {
  return [...document.querySelectorAll(`input[name="${name}"]:checked`)]
    .map(input => input.value);
}

function updateFilterSolutionsSummary() {
  const summary = document.getElementById('filter-solution-summary');
  const selected = getSelectedFilterSolutions();
  if (!summary) return;
  if (!selected.length) {
    summary.textContent = 'All solutions';
  } else if (selected.length === 1) {
    summary.textContent = selected[0];
  } else {
    summary.textContent = `${selected.length} solutions selected`;
  }
}

function renderRevenueEditor(partner = {}) {
  const editor = document.getElementById('revenue-editor');
  if (!editor) return;
  const revenues = getRevenueByYear(partner);
  const years = Object.keys(revenues)
    .map(Number)
    .filter(Number.isInteger)
    .sort((a, b) => a - b);

  if (!years.length) {
    editor.innerHTML = '<div class="empty-editor-note">No revenue years yet. Add any calendar year below.</div>';
    return;
  }

  editor.innerHTML = years.map(year => {
    const value = revenues[year];
    const inputValue = Number.isFinite(value) ? value : '';
    return `
      <div class="revenue-row" data-year="${year}">
        <label>
          Year
          <input class="revenue-year-input" type="number" min="1900" step="1" inputmode="numeric" value="${year}" aria-label="Revenue year" />
        </label>
        <div class="revenue-input-wrap">
          <input class="revenue-value-input" type="number" min="0" step="0.01" inputmode="decimal" value="${escapeHTML(inputValue)}" aria-label="${year} revenue in EUR" />
          <span>EUR</span>
          <button class="remove-revenue-year" type="button" aria-label="Remove ${year} revenue field">Remove</button>
        </div>
      </div>`;
  }).join('');
}

function addRevenueYear(year) {
  const parsedYear = Number(year);
  if (!Number.isInteger(parsedYear) || parsedYear < 1900) {
    showFormError('Enter a valid calendar year.', 'partner-revenue-year');
    return;
  }
  const editor = document.getElementById('revenue-editor');
  if (!editor) return;
  if (Object.prototype.hasOwnProperty.call(readRevenueEditorValues(), parsedYear)) {
    showFormError(`${parsedYear} is already in the revenue list.`, 'partner-revenue-year');
    return;
  }

  clearFormError();
  const current = { revenues: readRevenueEditorValues() };
  current.revenues[parsedYear] = 0;
  renderRevenueEditor(current);
  document.querySelector(`#revenue-editor .revenue-row[data-year="${parsedYear}"] .revenue-value-input`)?.focus();
}

function readRevenueEditorValues() {
  const values = {};
  document.querySelectorAll('#revenue-editor .revenue-row').forEach(row => {
    const year = Number(row.querySelector('.revenue-year-input')?.value || row.dataset.year);
    const input = row.querySelector('.revenue-value-input');
    const amount = parseOptionalNumber(input?.value || '');
    if (Number.isInteger(year) && Number.isFinite(amount)) values[year] = amount;
  });
  return values;
}

function validateRevenueEditor() {
  const seen = new Set();
  const rows = document.querySelectorAll('#revenue-editor .revenue-row');

  for (const row of rows) {
    const yearInput = row.querySelector('.revenue-year-input');
    const valueInput = row.querySelector('.revenue-value-input');
    const year = Number(yearInput?.value || '');
    const amount = parseOptionalNumber(valueInput?.value || '');

    if (!Number.isInteger(year) || year < 1900) {
      showFormError('Enter a valid calendar year for every revenue row.');
      yearInput?.focus();
      return false;
    }
    if (seen.has(year)) {
      showFormError(`${year} appears more than once. Each revenue year must be unique.`);
      yearInput?.focus();
      return false;
    }
    if (!Number.isFinite(amount)) {
      showFormError(`Enter a revenue amount for ${year}, or remove that year.`);
      valueInput?.focus();
      return false;
    }
    seen.add(year);
  }

  return true;
}

function resortRevenueEditor() {
  renderRevenueEditor({ revenues: readRevenueEditorValues() });
}

function updateLogoPreview(url = getFormValue('partner-logo-url'), companyName = getFormValue('partner-company')) {
  const preview = document.getElementById('partner-logo-preview');
  if (!preview) return;
  const logoUrl = safe(url);
  preview.innerHTML = logoUrl
    ? `<img src="${escapeHTML(logoUrl)}" alt="${escapeHTML(companyName || 'Partner')} logo preview" loading="lazy" />`
    : `<span>${escapeHTML((companyName || 'BP').slice(0, 2).toUpperCase())}</span>`;
}

function syncBudgetStatusClass() {
  const select = document.getElementById('partner-budget-status');
  if (!select) return;
  const status = normalizeBudgetStatus(select.value);
  select.classList.toggle('budget-ok', status === 'OK');
  select.classList.toggle('budget-not-ok', status === 'NOT OK');
}

function createKeyPersonRow(person = {}) {
  return `
    <div class="key-person-row">
      <label>
        Name
        <input class="key-person-name" value="${escapeHTML(person.name || '')}" autocomplete="name" />
      </label>
      <label>
        Position
        <input class="key-person-position" value="${escapeHTML(person.position || '')}" autocomplete="organization-title" />
      </label>
      <label>
        Email
        <input class="key-person-email" type="email" value="${escapeHTML(person.email || '')}" autocomplete="email" />
      </label>
      <label>
        Phone
        <input class="key-person-phone" value="${escapeHTML(person.phone || '')}" autocomplete="tel" />
      </label>
      <label class="key-person-notes-field">
        Notes
        <textarea class="key-person-notes" rows="2">${escapeHTML(person.notes || '')}</textarea>
      </label>
      <div class="custom-row-actions key-person-actions">
        <button class="remove-key-person" type="button" aria-label="Remove key person">Remove</button>
      </div>
    </div>`;
}

function renderKeyPeopleEditor(partner = {}) {
  const editor = document.getElementById('key-people-editor');
  if (!editor) return;
  const people = normalizeKeyPeople(partner.keyPeople || partner.intelligence?.keyPeople);
  editor.innerHTML = people.length
    ? people.map(createKeyPersonRow).join('')
    : '<div class="empty-editor-note">No BP key people yet.</div>';
}

function addKeyPersonRow(person = {}) {
  const editor = document.getElementById('key-people-editor');
  if (!editor) return;
  const emptyState = editor.querySelector('.empty-editor-note');
  if (emptyState) editor.innerHTML = '';
  editor.insertAdjacentHTML('beforeend', createKeyPersonRow(person));
  editor.querySelector('.key-person-row:last-child .key-person-name')?.focus();
}

function readKeyPeopleEditorValues() {
  return [...document.querySelectorAll('#key-people-editor .key-person-row')]
    .map(row => ({
      name: safe(row.querySelector('.key-person-name')?.value) || '',
      position: safe(row.querySelector('.key-person-position')?.value) || '',
      email: safe(row.querySelector('.key-person-email')?.value) || '',
      phone: safe(row.querySelector('.key-person-phone')?.value) || '',
      notes: safe(row.querySelector('.key-person-notes')?.value) || '',
    }))
    .filter(person => Object.values(person).some(Boolean));
}

function createCustomFieldRow(label = '', value = '') {
  return `
    <div class="custom-field-row">
      <label>
        Field
        <input class="custom-field-key" value="${escapeHTML(label)}" placeholder="Market Share" />
      </label>
      <label>
        Value
        <input class="custom-field-value" value="${escapeHTML(value)}" placeholder="18%" />
      </label>
      <div class="custom-row-actions">
        <button class="remove-custom-field" type="button" aria-label="Remove custom field">Remove</button>
      </div>
    </div>`;
}

function renderCustomFieldsEditor(partner = {}) {
  const editor = document.getElementById('custom-fields-editor');
  if (!editor) return;
  const entries = Object.entries(getCustomFields(partner));
  editor.innerHTML = entries.length
    ? entries.map(([label, value]) => createCustomFieldRow(label, value)).join('')
    : '<div class="empty-editor-note">No custom fields yet.</div>';
}

function addCustomFieldRow() {
  const editor = document.getElementById('custom-fields-editor');
  if (!editor) return;
  const emptyState = editor.querySelector('.empty-editor-note');
  if (emptyState) editor.innerHTML = '';
  editor.insertAdjacentHTML('beforeend', createCustomFieldRow());
  editor.querySelector('.custom-field-row:last-child .custom-field-key')?.focus();
}

function readCustomFieldEditorValues() {
  const fields = {};
  document.querySelectorAll('#custom-fields-editor .custom-field-row').forEach(row => {
    const key = safe(row.querySelector('.custom-field-key')?.value);
    const value = safe(row.querySelector('.custom-field-value')?.value);
    if (key && value) fields[key] = value;
  });
  return fields;
}

function createCustomSection(title = 'New section', fields = {}) {
  const fieldRows = Object.entries(fields);
  return `
    <div class="custom-section-row">
      <div class="custom-section-topline">
        <label>
          Section name
          <input class="custom-section-title-input" value="${escapeHTML(title)}" placeholder="Partner enablement" />
        </label>
        <div class="custom-row-actions">
          <button class="remove-custom-section" type="button" aria-label="Remove custom section">Remove</button>
        </div>
      </div>
      <div class="custom-section-fields">
        ${fieldRows.length ? fieldRows.map(([label, value]) => createCustomSectionField(label, value)).join('') : '<div class="empty-editor-note">No fields in this section yet.</div>'}
      </div>
      <button class="ghost-btn add-custom-section-field" type="button">Add field</button>
    </div>`;
}

function createCustomSectionField(label = '', value = '') {
  return `
    <div class="custom-section-field-row">
      <label>
        Field
        <input class="custom-section-field-key" value="${escapeHTML(label)}" placeholder="Enablement status" />
      </label>
      <label>
        Value
        <input class="custom-section-field-value" value="${escapeHTML(value)}" placeholder="Ready" />
      </label>
      <div class="custom-row-actions">
        <button class="remove-section-field" type="button" aria-label="Remove field">Remove</button>
      </div>
    </div>`;
}

function renderCustomSectionsEditor(partner = {}) {
  const editor = document.getElementById('custom-sections-editor');
  if (!editor) return;
  const sections = getCustomSections(partner);
  editor.innerHTML = sections.length
    ? sections.map(section => createCustomSection(section.title, section.fields)).join('')
    : '<div class="empty-editor-note">No custom sections yet.</div>';
}

function addCustomSection() {
  const editor = document.getElementById('custom-sections-editor');
  if (!editor) return;
  const emptyState = editor.querySelector('.empty-editor-note');
  if (emptyState) editor.innerHTML = '';
  editor.insertAdjacentHTML('beforeend', createCustomSection());
  editor.querySelector('.custom-section-row:last-child .custom-section-title-input')?.focus();
}

function addCustomSectionField(sectionRow) {
  const fieldList = sectionRow?.querySelector('.custom-section-fields');
  if (!fieldList) return;
  const emptyState = fieldList.querySelector('.empty-editor-note');
  if (emptyState) fieldList.innerHTML = '';
  fieldList.insertAdjacentHTML('beforeend', createCustomSectionField());
  fieldList.querySelector('.custom-section-field-row:last-child .custom-section-field-key')?.focus();
}

function readCustomSectionEditorValues() {
  return [...document.querySelectorAll('#custom-sections-editor .custom-section-row')]
    .map(section => {
      const title = safe(section.querySelector('.custom-section-title-input')?.value);
      const fields = {};
      section.querySelectorAll('.custom-section-field-row').forEach(row => {
        const key = safe(row.querySelector('.custom-section-field-key')?.value);
        const value = safe(row.querySelector('.custom-section-field-value')?.value);
        if (key && value) fields[key] = value;
      });
      return title && Object.keys(fields).length ? { title, fields } : null;
    })
    .filter(Boolean);
}

function initEditorCustomization() {
  const form = document.getElementById('partner-form');
  if (!form || form.dataset.editorCustomizationBound === 'true') return;
  form.dataset.editorCustomizationBound = 'true';

  decorateEditorSections();
  decorateEditorFields();
  applySavedEditorLayout();
  bindEditorCustomizationControls();
  updateDefaultFieldSelect();
}

function decorateEditorSections() {
  document.querySelectorAll('.editor-section[data-editor-section]').forEach(section => {
    if (!section.dataset.defaultIndex) {
      const siblings = [...section.parentElement.querySelectorAll(':scope > .editor-section[data-editor-section]')];
      section.dataset.defaultIndex = String(siblings.indexOf(section));
    }
  });
}

function decorateEditorFields() {
  document.querySelectorAll('.editor-field[data-editor-field]').forEach(field => {
    if (!field.dataset.defaultIndex) {
      const siblings = [...field.parentElement.querySelectorAll(':scope > .editor-field[data-editor-field]')];
      field.dataset.defaultIndex = String(siblings.indexOf(field));
    }
    if (field.querySelector(':scope > .editor-field-toolbar')) return;
    const required = field.dataset.editorRequired === 'true';
    const label = field.dataset.editorLabel || field.dataset.editorField;
    field.insertAdjacentHTML('afterbegin', `
      <div class="editor-field-toolbar">
        <span>${escapeHTML(label)}${required ? ' (required)' : ''}</span>
        <div class="editor-field-actions">
          ${required ? '<span class="editor-field-lock">Locked</span>' : `<button class="editor-field-remove" type="button" aria-label="Remove ${escapeHTML(label)} field">Remove</button>`}
        </div>
      </div>
    `);
  });
}

function bindEditorCustomizationControls() {
  const form = document.getElementById('partner-form');
  form?.addEventListener('click', event => {
    const field = event.target.closest('.editor-field[data-editor-field]');
    if (event.target.closest('.editor-field-remove') && field && field.dataset.editorRequired !== 'true') {
      field.classList.add('editor-field-removed');
      saveEditorLayout();
      updateDefaultFieldSelect();
    }
  });

  document.getElementById('add-default-field-select')?.addEventListener('change', event => {
    const key = event.target.value;
    const field = key ? document.querySelector(`.editor-field[data-editor-field="${CSS.escape(key)}"]`) : null;
    if (field) {
      field.classList.remove('editor-field-removed');
      saveEditorLayout();
      updateDefaultFieldSelect();
    }
    event.target.value = '';
  });

  document.getElementById('restore-editor-layout-btn')?.addEventListener('click', () => {
    localStorage.removeItem(STATE.editorLayoutKey);
    document.querySelectorAll('.editor-field-removed').forEach(field => field.classList.remove('editor-field-removed'));
    restoreDefaultEditorOrder();
    saveEditorLayout();
    updateDefaultFieldSelect();
  });
}

function getEditorLayout() {
  const sections = {};
  document.querySelectorAll('.editor-section[data-editor-section]').forEach(section => {
    sections[section.dataset.editorSection] = [...section.querySelectorAll(':scope .editor-field[data-editor-field]')]
      .map(field => field.dataset.editorField);
  });
  return {
    sectionOrder: [...document.querySelectorAll('.editor-section[data-editor-section]')].map(section => section.dataset.editorSection),
    sections,
    hiddenFields: [...document.querySelectorAll('.editor-field-removed[data-editor-field]')].map(field => field.dataset.editorField),
  };
}

function saveEditorLayout() {
  localStorage.setItem(STATE.editorLayoutKey, JSON.stringify(getEditorLayout()));
}

function loadEditorLayout() {
  try {
    return JSON.parse(localStorage.getItem(STATE.editorLayoutKey) || '{}') || {};
  } catch (err) {
    console.warn('[ENENSYS Editor] Ignoring invalid editor layout:', err);
    return {};
  }
}

function applySavedEditorLayout() {
  const layout = loadEditorLayout();
  const sectionContainer = document.getElementById('partner-form');
  if (sectionContainer && Array.isArray(layout.sectionOrder)) {
    layout.sectionOrder.forEach(key => {
      const section = sectionContainer.querySelector(`.editor-section[data-editor-section="${CSS.escape(key)}"]`);
      if (section) sectionContainer.insertBefore(section, document.querySelector('.custom-fields-section'));
    });
  }

  Object.entries(layout.sections || {}).forEach(([sectionKey, fieldOrder]) => {
    const section = document.querySelector(`.editor-section[data-editor-section="${CSS.escape(sectionKey)}"] .editor-field-list`);
    if (!section || !Array.isArray(fieldOrder)) return;
    fieldOrder.forEach(key => {
      const field = section.querySelector(`.editor-field[data-editor-field="${CSS.escape(key)}"]`);
      if (field) section.appendChild(field);
    });
  });

  (layout.hiddenFields || []).forEach(key => {
    const field = document.querySelector(`.editor-field[data-editor-field="${CSS.escape(key)}"]`);
    if (field && field.dataset.editorRequired !== 'true') field.classList.add('editor-field-removed');
  });
}

function restoreDefaultEditorOrder() {
  const form = document.getElementById('partner-form');
  const anchor = document.querySelector('.custom-fields-section');
  if (form && anchor) {
    [...form.querySelectorAll(':scope > .editor-section[data-editor-section]')]
      .sort((a, b) => Number(a.dataset.defaultIndex || 0) - Number(b.dataset.defaultIndex || 0))
      .forEach(section => form.insertBefore(section, anchor));
  }
  document.querySelectorAll('.editor-section[data-editor-section]').forEach(section => {
    const list = section.querySelector(':scope > .editor-field-list');
    if (!list) return;
    [...list.querySelectorAll(':scope > .editor-field[data-editor-field]')]
      .sort((a, b) => Number(a.dataset.defaultIndex || 0) - Number(b.dataset.defaultIndex || 0))
      .forEach(field => list.appendChild(field));
  });
}

function updateDefaultFieldSelect() {
  const select = document.getElementById('add-default-field-select');
  if (!select) return;
  const removed = [...document.querySelectorAll('.editor-field-removed[data-editor-field]')];
  select.innerHTML = '<option value="">Add removed field</option>' + removed
    .map(field => `<option value="${escapeHTML(field.dataset.editorField)}">${escapeHTML(field.dataset.editorLabel || field.dataset.editorField)}</option>`)
    .join('');
  select.disabled = removed.length === 0;
}

function openPartnerEditor(partnerId = null) {
  if (partnerId && !authCan('edit')) return authGuard('edit');
  if (!partnerId && !authCan('add')) return authGuard('add');
  const modal = document.getElementById('partner-editor');
  const title = document.getElementById('partner-editor-title');
  const deleteBtn = document.getElementById('delete-partner-btn');
  const partner = partnerId ? STATE.partners.find(p => p.id === partnerId) : null;
  const intel = partner?.intelligence || {};

  STATE.editingId = partner ? partner.id : null;
  title.textContent = partner ? 'Edit business partner' : 'Add business partner';
  deleteBtn.classList.toggle('hidden', !partner);
  clearFormError();
  populateCountryOptions();
  populateKeyAccountOptions();

  setFormValue('partner-id', partner?.id || '');
  setFormValue('partner-company', partner?.companyName || '');
  setFormValue('partner-country', partner?.country || '');
  setFormValue('partner-city', partner?.city || '');
  setFormValue('partner-latitude', partner?.latitude ?? '');
  setFormValue('partner-longitude', partner?.longitude ?? '');
  setFormValue('partner-region', partner?.region || 'APAC');
  setFormValue('partner-type', partner?.partnerType || 'Business Partner');
  setFormValue('partner-salesforce', partner?.salesforceId || '');
  setFormValue('partner-belt', getPartnerBelt(partner) || '');
  setFormValue('partner-sector', partner?.sector || 'Broadcast');
  setFormValue('partner-status', partner?.status || 'Active');
  setFormValue('partner-website', partner?.website || '');
  setFormValue('partner-logo-url', partner?.logoUrl || '');
  updateLogoPreview(partner?.logoUrl || '', partner?.companyName || '');
  setFormValue('partner-owner', intel.owner || '');
  setFormValue('partner-key-account', partner?.keyAccount || intel.keyAccount || '');
  setFormValue('partner-target', currencyInputValue(partner?.revenueTarget ?? intel.revenueTarget ?? intel.target ?? ''));
  setFormValue('partner-generated-sales', currencyInputValue(partner?.generatedSales ?? intel.generatedSales ?? intel.revenueTotal ?? ''));
  setFormValue('partner-budget-status', normalizeBudgetStatus(partner?.budgetStatus || intel.budgetStatus || intel.budget || intel.budgetHealth || intel.health) || '');
  syncBudgetStatusClass();
  setSelectedSolutions(partner?.enensysSolutions || []);
  setFormValue('partner-products', [intel.products, intel.initiatives].filter(Boolean).join(' | '));
  setFormValue('partner-notes', partner?.notes || '');
  updateCitySuggestions();
  renderRevenueEditor(partner || {});
  renderKeyPeopleEditor(partner || {});
  renderCustomFieldsEditor(partner || {});
  renderCustomSectionsEditor(partner || {});
  if (Number.isFinite(Number(partner?.latitude)) && Number.isFinite(Number(partner?.longitude))) {
    setGeoStatus('Saved coordinates are available for this partner.', 'success');
  } else {
    setGeoStatus('Coordinates will be resolved from country and city.', 'info');
  }

  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');
  document.getElementById('partner-company')?.focus();
}

function closePartnerEditor() {
  const modal = document.getElementById('partner-editor');
  modal.classList.add('hidden');
  modal.setAttribute('aria-hidden', 'true');
  STATE.editingId = null;
  document.getElementById('partner-form')?.reset();
  document.getElementById('partner-solutions-menu')?.classList.add('hidden');
  document.getElementById('partner-solutions-toggle')?.setAttribute('aria-expanded', 'false');
  clearFormError();
}

function openKeyAccountManager() {
  renderKeyAccountManager();
  const modal = document.getElementById('key-account-manager');
  modal?.classList.remove('hidden');
  modal?.setAttribute('aria-hidden', 'false');
  document.getElementById('new-key-account')?.focus();
}

function closeKeyAccountManager() {
  const modal = document.getElementById('key-account-manager');
  modal?.classList.add('hidden');
  modal?.setAttribute('aria-hidden', 'true');
}

function renderKeyAccountManager() {
  const list = document.getElementById('key-account-list');
  if (!list) return;
  const accounts = uniqueKeyAccounts();
  list.innerHTML = accounts.length
    ? accounts.map(account => `
      <div class="key-account-row">
        <input class="key-account-manager-input" value="${escapeHTML(account)}" aria-label="Key Account name" />
        <button class="remove-key-account" type="button" aria-label="Remove ${escapeHTML(account)}">Remove</button>
      </div>`).join('')
    : '<div class="empty-editor-note">No Key Accounts saved yet.</div>';
}

function readKeyAccountManagerValues() {
  return [...document.querySelectorAll('#key-account-list .key-account-manager-input')]
    .map(input => normalizeKeyAccount(input.value))
    .filter(Boolean);
}

function saveKeyAccountManagerValues() {
  STATE.keyAccounts = [...new Set(readKeyAccountManagerValues().map(account => account.trim()))]
    .sort((a, b) => a.localeCompare(b));
  persistKeyAccounts();
  populateKeyAccountOptions();
  populateFilters(STATE.partners);
  closeKeyAccountManager();
}

function setFormValue(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  if (el.tagName === 'SELECT') addOptionIfMissing(id, value);
  el.value = value;
}

function getFormValue(id) {
  return document.getElementById(id)?.value.trim() || '';
}

function readPartnerForm() {
  const region = getFormValue('partner-region') || 'APAC';
  const id = STATE.editingId || generatePartnerId(region);
  const existing = STATE.editingId ? STATE.partners.find(p => p.id === STATE.editingId) : null;
  const existingIntel = existing?.intelligence || {};
  const revenues = readRevenueEditorValues();
  const revenueTotal = getRevenueTotal({ revenues });
  const customFields = readCustomFieldEditorValues();
  const customSections = readCustomSectionEditorValues();
  const belt = normalizeBelt(getFormValue('partner-belt'));
  const keyAccount = getFormValue('partner-key-account');
  const keyPeople = readKeyPeopleEditorValues();
  const revenueTarget = parseCurrencyValue(getFormValue('partner-target'));
  const generatedSales = parseCurrencyValue(getFormValue('partner-generated-sales'));
  const budgetStatus = normalizeBudgetStatus(getFormValue('partner-budget-status'));
  if (keyAccount) addKeyAccount(keyAccount);

  return {
    id,
    companyName: getFormValue('partner-company'),
    country: getFormValue('partner-country'),
    city: getFormValue('partner-city'),
    latitude: parseOptionalNumber(getFormValue('partner-latitude')),
    longitude: parseOptionalNumber(getFormValue('partner-longitude')),
    region,
    partnerType: getFormValue('partner-type') || 'Business Partner',
    salesforceId: getFormValue('partner-salesforce'),
    authorizationStatus: existing?.authorizationStatus || '',
    belt,
    keyAccount,
    keyPeople,
    revenueTarget: revenueTarget !== null ? revenueTarget : '',
    generatedSales: generatedSales !== null ? generatedSales : (revenueTotal !== null ? revenueTotal : ''),
    budgetStatus,
    sector: getFormValue('partner-sector') || 'Broadcast',
    website: getFormValue('partner-website'),
    logoUrl: getFormValue('partner-logo-url'),
    description: existing?.description || '',
    enensysSolutions: getSelectedSolutions(),
    status: getFormValue('partner-status') || 'Active',
    notes: getFormValue('partner-notes'),
    revenues,
    customFields,
    customSections,
    intelligence: {
      ...existingIntel,
      owner: getFormValue('partner-owner'),
      keyAccount,
      keyPeople,
      target: revenueTarget !== null ? formatEUR(revenueTarget) : '',
      revenueTarget: revenueTarget !== null ? formatEUR(revenueTarget) : '',
      products: getFormValue('partner-products'),
      revenueByYear: revenues,
      generatedSales: generatedSales !== null ? formatEUR(generatedSales) : '',
      revenueTotal: generatedSales !== null ? formatEUR(generatedSales) : (revenueTotal !== null ? formatEUR(revenueTotal) : (existingIntel.revenueTotal || '')),
      budgetStatus,
      trainingBelt: belt,
      trainingStatus: '',
      customFields,
      customSections,
    },
  };
}

async function savePartnerFromForm(event) {
  event.preventDefault();
  const isNew = !getFormValue('partner-id');
  if (isNew && !authGuard('add')) return;
  if (!isNew && !authGuard('edit')) return;
  clearFormError();

  const requiredFields = [
    ['partner-company', 'Enter the company name.'],
    ['partner-country', 'Select or enter the country.'],
  ];

  for (const [fieldId, message] of requiredFields) {
    if (!getFormValue(fieldId)) {
      showFormError(message, fieldId);
      return;
    }
  }

  if (!validateRevenueEditor()) return;

  const hasCoordinates = await ensureCoordinatesForForm();
  const partner = normalizePartnerRecord(readPartnerForm());
  if (!hasCoordinates || !Number.isFinite(partner.latitude) || !Number.isFinite(partner.longitude)) {
    document.querySelector('.advanced-fields')?.setAttribute('open', '');
    showFormError('Coordinates could not be found. Select a suggested city or add latitude and longitude in Advanced coordinates.', 'partner-city');
    return;
  }

  // Capture snapshot before editor closes (for diff logging)
  capturePreSaveSnapshot();
  // Save to Supabase (falls back to localStorage if offline)
  closePartnerEditor();
  showToast('Saving...', 'info');

  SYNC.isSaving = true; // block auto-poll & visibility refresh during save
  try {
    const saved = await sbUpsertPartner(partner);
    logActivity(isNew ? 'bp_created' : 'bp_updated', { company: saved.companyName, id: saved.id });
    logBpChanges(_preSaveSnapshot, saved, isNew ? 'bp_created' : 'bp_updated');

    // ── Guard: suppress self-triggered realtime rebuild ───────
    // The Supabase realtime subscription will fire an INSERT/UPDATE event
    // ~800 ms from now for this very save. Without this guard the event
    // would call scheduleRealtimeRefresh → refreshAllData → reconcileMarkers
    // which is harmless but redundant. With it we skip that extra work.
    _pendingSaveId = saved.id;
    setTimeout(() => { if (_pendingSaveId === saved.id) _pendingSaveId = null; }, 3000);

    // ── Surgical UI update — no full buildMarkers() rebuild ───
    // Only this partner's marker is added/replaced. All other markers
    // remain untouched. Country colors and filters are refreshed in
    // case the partner has a new country or region.
    console.info('[Refresh] Surgical marker upsert after BP save:', saved.companyName);
    safeRun('upsertMarker',          () => upsertMarkerForPartner(saved));
    safeRun('buildPresentCountries', () => buildPresentCountries(STATE.partners));
    safeRun('buildGeoLayer',         () => { if (STATE.geoData) buildGeoLayer(STATE.geoData); });
    safeRun('syncKeyAccounts',       () => syncKeyAccountsFromPartners(STATE.partners));
    safeRun('populateFilters',       () => populateFilters(STATE.partners));
    safeRun('updateListAndStats',    () => {
      // Re-filter without rebuilding markers, then refresh list + KPIs
      STATE.filtered = filterPartners(STATE.partners, STATE.filters);
      renderPartnerList(STATE.filtered);
      updateStats(STATE.filtered);
      syncActiveFilterStyles();
    });
    safeRun('persistPartners',       () => persistPartners());

    openPartnerProfile(saved.id);
    if (saved._cloudSaved) {
      showToast(`${saved.companyName} saved to Supabase.`, 'success');
    }

    // Fly to the new/updated marker at zoom 7 — above disableClusteringAtZoom(6)
    // so the individual dot is always visible immediately after save.
    const marker = STATE.markersByPartnerId[saved.id];
    if (marker && Number.isFinite(saved.latitude) && Number.isFinite(saved.longitude)) {
      STATE.map.flyTo([saved.latitude, saved.longitude], 7, { duration: 0.9 });
      setTimeout(() => openPartnerPopup(marker), 950);
    }
  } catch (saveErr) {
    console.error('[Save BP] Unexpected error:', saveErr.message);
    showToast('Save failed: ' + saveErr.message, 'warn');
  } finally {
    SYNC.isSaving = false;
  }
}

async function deletePartner(partnerId) {
  if (!authGuard('delete')) return;
  const partner = STATE.partners.find(p => p.id === partnerId);
  if (!partner) return;

  showDeleteBpModal(partner, async () => {
    SYNC.isSaving = true; // block auto-poll & visibility refresh during delete
    try {
      const deleted = await sbDeletePartner(partnerId);
      if (!deleted) return;

      logActivity('bp_deleted', { company: partner.companyName, id: partnerId });
      logBpChanges(partner, null, 'bp_deleted');

      // Remove from state FIRST, then do surgical marker removal
      STATE.partners = STATE.partners.filter(p => p.id !== partnerId);
      if (STATE.selectedPartnerId === partnerId) closePartnerProfile();
      closePartnerEditor();

      // ── Surgical UI update — no full rebuild ─────────────────
      safeRun('removeMarker',          () => removeMarkerForPartner(partnerId));
      safeRun('buildPresentCountries', () => buildPresentCountries(STATE.partners));
      safeRun('buildGeoLayer',         () => { if (STATE.geoData) buildGeoLayer(STATE.geoData); });
      safeRun('syncKeyAccounts',       () => syncKeyAccountsFromPartners(STATE.partners));
      safeRun('populateFilters',       () => populateFilters(STATE.partners));
      safeRun('updateListAndStats',    () => {
        STATE.filtered = filterPartners(STATE.partners, STATE.filters);
        renderPartnerList(STATE.filtered);
        updateStats(STATE.filtered);
        syncActiveFilterStyles();
      });
      safeRun('persistPartners',       () => persistPartners());

      showToast(`${partner.companyName} deleted.`, 'info');
    } catch (err) {
      console.error('[Delete BP] Failed:', err.message);
      showToast('Delete failed: ' + err.message, 'warn');
    } finally {
      SYNC.isSaving = false;
    }
  });
}

function exportPartners() {
  logActivity('json_exported', { count: STATE.partners.length });
  const payload = JSON.stringify({ partners: STATE.partners }, null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'partners.updated.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function importPartnersFromFile(file) {
  if (!authGuard('import')) return;
  logActivity('json_imported', { filename: file?.name || 'unknown' });
  if (!file) return;
  const reader = new FileReader();

  reader.onload = async () => {
    try {
      const parsed = JSON.parse(String(reader.result || ''));
      const partners = Array.isArray(parsed) ? parsed : parsed.partners;
      if (!Array.isArray(partners)) {
        showToast('Import failed: JSON must be an array or an object with a partners array.', 'warn');
        return;
      }

      showToast('Importing partners to cloud...', 'info');
      const enriched = enrichPartnerData(mergeOfficialPartners(partners));
      let importedPartners = enriched;

      // Upsert all imported partners to Supabase in one batch
      try {
        const rows = enriched.map(partnerToRow);
        const savedRows = await sbUpsertRows(rows);
        if (savedRows.length) {
          importedPartners = enrichPartnerData(mergeOfficialPartners(savedRows.map(rowToPartner)));
        }
        showToast(`${enriched.length} partners imported to cloud.`, 'success');
      } catch(err) {
        logSupabaseError('Import partners', err);
        showToast(`${getSupabaseUserMessage('import partners', err)} Saved locally only.`, 'warn');
      }

      STATE.partners = importedPartners;
      STATE.filtered = STATE.partners;
      persistPartners();
      closePartnerProfile();
      refreshAfterDataChange();
      showToast(`Imported ${STATE.partners.length} partners successfully.`, 'success');
    } catch (err) {
      console.error('[ENENSYS Map] Import failed:', err);
      showToast('Import failed: the selected file is not valid JSON.', 'warn');
    }
  };

  reader.readAsText(file);
}

// Partner list
function renderPartnerList(partners) {
  const ul = document.getElementById('partner-list');
  const badge = document.getElementById('partner-count-badge');
  if (!ul) return;

  badge && (badge.textContent = partners.length);

  ul.innerHTML = partners.map(p => {
    const id = escapeHTML(p.id);
    const logoUrl = safe(p.logoUrl);
    const logo = logoUrl
      ? `<img src="${escapeHTML(logoUrl)}" alt="" loading="lazy" />`
      : `<span>${escapeHTML(getPartnerInitials(p))}</span>`;
    const location = [safe(p.country), safe(p.city)].filter(Boolean).join(' / ');
    const belt = getPartnerBelt(p);
    return `<li class="partner-item" data-id="${id}" tabindex="0" role="button" aria-label="${escapeHTML(p.companyName)}">
      <span class="partner-item-main">
        <span class="partner-list-logo">${logo}</span>
        <span class="partner-item-copy">
          <span class="partner-item-name">${escapeHTML(safe(p.companyName) || '-')}</span>
          <span class="partner-item-meta">
            <span class="partner-item-country">${escapeHTML(location || '-')}</span>
            <span class="partner-item-type">${escapeHTML(safe(p.partnerType) || 'Partner')}</span>
            ${belt ? `<span class="partner-belt-badge ${getBeltClass(belt)}">${escapeHTML(belt)}</span>` : ''}
          </span>
        </span>
      </span>
      <span class="partner-item-actions">
        <button class="mini-action" type="button" data-profile-id="${id}" title="Profile">Profile</button>
        ${authCan('edit') ? '<button class="mini-action" type="button" data-edit-id="' + id + '" title="Edit">Edit</button>' : ''}
        ${authCan('delete') ? '<button class="mini-action danger" type="button" data-delete-id="' + id + '" title="Delete">Delete</button>' : ''}
      </span>
    </li>`;
  }).join('');

  ul.querySelectorAll('.partner-item').forEach(li => {
    li.addEventListener('click', event => {
      if (event.target.closest('button')) return;
      const id = li.dataset.id;
      const partner = STATE.partners.find(p => p.id === id);
      if (!partner) return;
      openPartnerProfile(id);
      // Fly to marker
      const lat = parseFloat(partner.latitude);
      const lng = parseFloat(partner.longitude);
      if (!isNaN(lat) && !isNaN(lng)) {
        STATE.map.flyTo([lat, lng], 6, { duration: 1.2 });
        // Find and open popup
        setTimeout(() => {
          const mk = STATE.markers.find(m => m.partnerData && m.partnerData.id === id);
          if (mk) openPartnerPopup(mk);
        }, 1300);
      }
      // Highlight
      ul.querySelectorAll('.partner-item').forEach(i => i.classList.remove('active'));
      li.classList.add('active');
    });
    li.addEventListener('keydown', e => { if (e.key === 'Enter') li.click(); });
  });
}

// Stats
function updateStats(partners) {
  const total      = partners.length;
  const countries  = new Set(partners.map(p => normalizeCountry(p.country)).filter(Boolean)).size;
  const continents = new Set(partners.map(p => p.region).filter(Boolean)).size;
  const strategic  = partners.filter(p => p.partnerType === 'Strategic Partner').length;
  const active     = partners.filter(p => (p.status || '').toLowerCase() === 'active').length;

  setText('stat-total',      total);
  setText('stat-countries',  countries);
  setText('stat-continents', continents);
  setText('stat-strategic',  strategic);
  setText('stat-active',     active);

  const regionCounts = { APAC: 0, EMEA: 0, LATAM: 0, NOAM: 0 };
  partners.forEach(p => {
    const key = getRegionKpiKey(p.region);
    if (key) regionCounts[key] += 1;
  });

  setText('stat-region-apac', regionCounts.APAC);
  setText('stat-region-emea', regionCounts.EMEA);
  setText('stat-region-latam', regionCounts.LATAM);
  setText('stat-region-noam', regionCounts.NOAM);
}

function getRegionKpiKey(region) {
  const normalized = normalizeText(region);
  if (normalized === 'apac') return 'APAC';
  if (normalized === 'emea') return 'EMEA';
  if (normalized === 'latam') return 'LATAM';
  if (normalized === 'north america' || normalized === 'noam') return 'NOAM';
  return null;
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el && el.textContent !== String(val)) el.textContent = val;
}

// Sidebar toggle
function initSidebarToggle() {
  const btn     = document.getElementById('toggle-sidebar-btn');
  const sidebar = document.getElementById('sidebar');
  if (!btn || !sidebar) return;

  const syncSidebar = () => {
    sidebar.classList.toggle('collapsed', !STATE.sidebarOpen);
    btn.querySelector('.toggle-label').textContent = STATE.sidebarOpen ? 'Filters' : 'Filters';
    btn.querySelector('.toggle-icon').textContent  = STATE.sidebarOpen ? '<' : '>';
    btn.setAttribute('aria-expanded', String(STATE.sidebarOpen));
    setTimeout(() => STATE.map && STATE.map.invalidateSize(), 320);
  };

  if (window.matchMedia('(max-width: 900px)').matches) {
    STATE.sidebarOpen = false;
    syncSidebar();
  }

  btn.addEventListener('click', () => {
    STATE.sidebarOpen = !STATE.sidebarOpen;
    syncSidebar();
  });
}

// Event bindings
function bindFilters() {
  const searchEl = document.getElementById('search-input');
  if (searchEl) {
    searchEl.addEventListener('input', e => {
      STATE.filters.search = e.target.value;
      scheduleApplyFilters();
    });
  }

  const selectors = [
    ['filter-region',   'region'],
    ['filter-country',  'country'],
    ['filter-type',     'type'],
    ['filter-sector',   'sector'],
    ['filter-status',   'status'],
    ['filter-belt',  'belt'],
    ['filter-key-account', 'keyAccount'],
    ['filter-budget-status', 'budgetStatus'],
  ];

  selectors.forEach(([id, key]) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', e => {
      STATE.filters[key] = e.target.value;
      scheduleApplyFilters(45);
    });
  });

  const resetBtn = document.getElementById('reset-filters-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      Object.keys(STATE.filters).forEach(k => STATE.filters[k] = k === 'solution' ? [] : '');
      document.getElementById('search-input') && (document.getElementById('search-input').value = '');
      ['filter-region','filter-country','filter-type','filter-sector','filter-status','filter-belt','filter-key-account','filter-budget-status']
        .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
      setSelectedFilterSolutions([]);
      applyFilters('reset-filters');
    });
  }
}

function bindPartnerEditor() {
  initMultiSelects();
  initEditorCustomization();
  document.getElementById('add-partner-btn')?.addEventListener('click', () => openPartnerEditor());
  document.getElementById('export-partners-btn')?.addEventListener('click', exportPartners);
  document.getElementById('import-partners-btn')?.addEventListener('click', () => {
    document.getElementById('import-partners-input')?.click();
  });
  document.getElementById('import-partners-input')?.addEventListener('change', event => {
    importPartnersFromFile(event.target.files?.[0]);
    event.target.value = '';
  });
  document.getElementById('close-editor-btn')?.addEventListener('click', closePartnerEditor);
  document.getElementById('cancel-editor-btn')?.addEventListener('click', closePartnerEditor);
  document.getElementById('close-profile-btn')?.addEventListener('click', closePartnerProfile);
  document.getElementById('profile-close-action-btn')?.addEventListener('click', closePartnerProfile);
  document.getElementById('profile-delete-btn')?.addEventListener('click', event => {
    const partnerId = event.currentTarget.dataset.deleteId;
    if (partnerId) deletePartner(partnerId);
  });
  document.getElementById('manage-key-accounts-btn')?.addEventListener('click', openKeyAccountManager);
  document.getElementById('manage-key-accounts-filter-btn')?.addEventListener('click', openKeyAccountManager);
  document.getElementById('close-key-account-manager-btn')?.addEventListener('click', closeKeyAccountManager);
  document.getElementById('cancel-key-account-manager-btn')?.addEventListener('click', closeKeyAccountManager);
  document.getElementById('save-key-account-manager-btn')?.addEventListener('click', saveKeyAccountManagerValues);
  document.getElementById('add-key-account-btn')?.addEventListener('click', () => {
    const input = document.getElementById('new-key-account');
    if (addKeyAccount(input?.value)) {
      if (input) input.value = '';
      renderKeyAccountManager();
    }
  });
  document.getElementById('partner-form')?.addEventListener('submit', savePartnerFromForm);
  document.getElementById('partner-logo-url')?.addEventListener('input', () => updateLogoPreview());
  document.getElementById('partner-company')?.addEventListener('input', () => updateLogoPreview());
  document.getElementById('partner-key-account')?.addEventListener('change', event => {
    if (event.target.value) addKeyAccount(event.target.value);
  });
  document.getElementById('partner-budget-status')?.addEventListener('change', syncBudgetStatusClass);
  document.getElementById('delete-partner-btn')?.addEventListener('click', () => {
    if (STATE.editingId) deletePartner(STATE.editingId);
  });
  document.getElementById('partner-country')?.addEventListener('input', () => {
    updateCitySuggestions();
    const region = inferRegionForCountry(getFormValue('partner-country'));
    if (region) setFormValue('partner-region', region);
    setFormValue('partner-latitude', '');
    setFormValue('partner-longitude', '');
    setGeoStatus('Coordinates will be resolved from country and city.', 'info');
  });
  document.getElementById('partner-city')?.addEventListener('input', () => {
    setFormValue('partner-latitude', '');
    setFormValue('partner-longitude', '');
    resolveKnownCoordinatesForForm();
  });
  document.getElementById('partner-city')?.addEventListener('blur', resolveKnownCoordinatesForForm);
  document.getElementById('add-revenue-year-btn')?.addEventListener('click', () => {
    addRevenueYear(getFormValue('partner-revenue-year'));
    setFormValue('partner-revenue-year', '');
  });
  document.getElementById('revenue-editor')?.addEventListener('click', event => {
    const button = event.target.closest('.remove-revenue-year');
    if (!button) return;
    button.closest('.revenue-row')?.remove();
  });
  document.getElementById('revenue-editor')?.addEventListener('change', event => {
    if (event.target.closest('.revenue-year-input')) resortRevenueEditor();
  });
  document.getElementById('add-key-person-btn')?.addEventListener('click', () => addKeyPersonRow());
  document.getElementById('key-people-editor')?.addEventListener('click', event => {
    const row = event.target.closest('.key-person-row');
    if (event.target.closest('.remove-key-person') && row) {
      const editor = document.getElementById('key-people-editor');
      row.remove();
      if (editor && !editor.querySelector('.key-person-row')) {
        editor.innerHTML = '<div class="empty-editor-note">No BP key people yet.</div>';
      }
    }
  });
  document.getElementById('key-account-list')?.addEventListener('click', event => {
    if (!event.target.closest('.remove-key-account')) return;
    const row = event.target.closest('.key-account-row');
    row?.remove();
    const list = document.getElementById('key-account-list');
    if (list && !list.querySelector('.key-account-row')) {
      list.innerHTML = '<div class="empty-editor-note">No Key Accounts saved yet.</div>';
    }
  });
  document.getElementById('add-custom-field-btn')?.addEventListener('click', addCustomFieldRow);
  document.getElementById('custom-fields-editor')?.addEventListener('click', event => {
    const row = event.target.closest('.custom-field-row');
    const button = event.target.closest('.remove-custom-field');
    if (!button) return;
    button.closest('.custom-field-row')?.remove();
    const editor = document.getElementById('custom-fields-editor');
    if (editor && !editor.querySelector('.custom-field-row')) {
      editor.innerHTML = '<div class="empty-editor-note">No custom fields yet.</div>';
    }
  });
  document.getElementById('add-custom-section-btn')?.addEventListener('click', addCustomSection);
  document.getElementById('custom-sections-editor')?.addEventListener('click', event => {
    const section = event.target.closest('.custom-section-row');
    const sectionField = event.target.closest('.custom-section-field-row');
    if (event.target.closest('.add-custom-section-field') && section) {
      addCustomSectionField(section);
      return;
    }
    if (event.target.closest('.remove-custom-section') && section) {
      section.remove();
      const editor = document.getElementById('custom-sections-editor');
      if (editor && !editor.querySelector('.custom-section-row')) {
        editor.innerHTML = '<div class="empty-editor-note">No custom sections yet.</div>';
      }
      return;
    }
    if (event.target.closest('.remove-section-field') && sectionField) {
      const fieldList = sectionField.parentElement;
      sectionField.remove();
      if (fieldList && !fieldList.querySelector('.custom-section-field-row')) {
        fieldList.innerHTML = '<div class="empty-editor-note">No fields in this section yet.</div>';
      }
    }
  });

  document.addEventListener('click', event => {
    const profileButton = event.target.closest('[data-profile-id]');
    if (profileButton) {
      event.preventDefault();
      event.stopPropagation();
      const profileId = profileButton.dataset.profileId;
      console.info('[Markers] Profile button clicked:', profileId);
      STATE.map?.closePopup();
      openPartnerProfile(profileId);
      return;
    }

    const editButton = event.target.closest('[data-edit-id]');
    if (editButton) {
      event.preventDefault();
      openPartnerEditor(editButton.dataset.editId);
      return;
    }

    const deleteButton = event.target.closest('[data-delete-id]');
    if (deleteButton) {
      event.preventDefault();
      deletePartner(deleteButton.dataset.deleteId);
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !document.getElementById('key-account-manager')?.classList.contains('hidden')) {
      closeKeyAccountManager();
    } else if (event.key === 'Escape' && !document.getElementById('partner-editor')?.classList.contains('hidden')) {
      closePartnerEditor();
    } else if (event.key === 'Escape' && !document.getElementById('bp-profile-panel')?.classList.contains('hidden')) {
      closePartnerProfile();
    }
  });
}

// Animated connection arcs (canvas overlay)
function drawHqMarker() {
  const hqLat = 48.1173, hqLng = -1.6778; // Rennes, France - ENENSYS HQ
  if (!STATE.map) return;
  if (STATE.hqLayer) STATE.hqLayer.remove();
  STATE.hqLayer = L.layerGroup().addTo(STATE.map);

  // HQ marker
  const hqIcon = L.divIcon({
    html: `<div style="
      width:14px;height:14px;border-radius:50%;
      background:#fff;border:2px solid #A6CE39;
      box-shadow:0 0 0 6px rgba(166,206,57,0.15),0 0 16px rgba(166,206,57,0.6);
      position:relative;
    ">
      <div style="
        position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);
        width:6px;height:6px;border-radius:50%;background:#A6CE39;
      "></div>
    </div>`,
    className: '',
    iconSize: [14, 14],
    iconAnchor: [7, 7],
  });

  L.marker([hqLat, hqLng], { icon: hqIcon, zIndexOffset: 2000 })
    .bindTooltip('ENENSYS HQ  -  Rennes, France', {
      permanent: false,
      direction: 'top',
      className: 'hq-tooltip',
    })
    .addTo(STATE.hqLayer);

}

// Loading screen
function startLoadingProgress() {
  const el = document.getElementById('loading-percentage');
  if (!el || loadingProgressTimer) return;
  const totalMs = 1400;
  loadingProgressTimer = setInterval(() => {
    const elapsed = performance.now() - APP_BOOT_STARTED_AT;
    const eased = Math.min(0.96, 1 - Math.pow(1 - Math.min(elapsed / totalMs, 1), 2.6));
    el.textContent = `${Math.round(eased * 100)}%`;
  }, 60);
}

function hideLoading() {
  const el = document.getElementById('loading-screen');
  if (!el) return;
  const minimumVisibleMs = 900;
  const elapsed = performance.now() - APP_BOOT_STARTED_AT;
  const delay = Math.max(120, minimumVisibleMs - elapsed);
  setTimeout(() => {
    if (loadingProgressTimer) {
      clearInterval(loadingProgressTimer);
      loadingProgressTimer = null;
    }
    const progress = document.getElementById('loading-percentage');
    if (progress) progress.textContent = '100%';
    el.classList.add('hidden');
  }, delay);
}

// Main
async function main() {
  // Show splash while checking auth session
  showAuthSplash();
  // Auth gate
  let isAuthenticated = false;
  try { isAuthenticated = await authInit(); } catch (e) { console.error('[Auth] Init failed:', e); }
  hideAuthSplash();
  if (!isAuthenticated) {
    showLoginScreen();
    await waitForAuth();
  }
  startLoadingProgress();
  initSidebarToggle();
  initPerformanceModeToggle();
  initCountryLabelToggle();
  initBPMarkerToggle();
  bindPartnerEditor();
  initMap();

  try {
    // Load partners and geodata in parallel
    const [partners, geojson] = await Promise.all([
      loadPartners(),
      loadGeoJSON(),
    ]);

    STATE.partners = partners;
    STATE.filtered = partners;
    STATE.keyAccounts = loadKeyAccounts();

    buildPresentCountries(partners);
    syncKeyAccountsFromPartners(partners);
    buildGeoLayer(geojson);
    populateFilters(partners);
    bindFilters();
    buildMarkers(partners, 'initDashboard');
    renderPartnerList(partners);
    updateStats(partners);
    drawHqMarker();

  } catch (err) {
    console.error('[ENENSYS Map] Error loading data:', err);
    // Graceful fallback - map still usable, just no data
    const container = document.getElementById('map-container');
    if (container) {
      const warn = document.createElement('div');
      warn.style.cssText = 'position:absolute;top:20px;left:50%;transform:translateX(-50%);' +
        'background:rgba(255,77,77,0.15);border:1px solid rgba(255,77,77,0.4);color:#FF4D4D;' +
        'font-family:monospace;font-size:11px;padding:8px 16px;border-radius:6px;z-index:9000;letter-spacing:0.1em;';
      warn.textContent = 'Warning: Could not load partner data. Check partners.json and network.';
      container.appendChild(warn);
    }
  }

  // Start Supabase Realtime - keeps all open tabs in sync
  sbSubscribeRealtime();

  // Apply role UI after boot
  applyRoleUI();
  renderUserBadge();
  if (!_viewModeInit) { _viewModeInit = true; initViewModeToggle(); }
  renderNotifToggle();
  startAdminLogsRealtime();
  initRefreshButton();
  initVisibilityRefresh();
  startSmartPolling();
  updateSyncTimestamp();

  hideLoading();
}

document.addEventListener('DOMContentLoaded', main);


// ============================================================
//  AUTH & ROLES — v1.9
//  Supabase Auth + profiles table + role-based UI enforcement
// ============================================================

const AUTH = {
  session: null,
  user: null,
  role: 'viewer',      // 'admin' | 'editor' | 'viewer'
  profile: null,
};

// ── Role helpers ─────────────────────────────────────────────
function authCan(action) {
  const r = AUTH.role;
  switch (action) {
    case 'view':   return true;
    case 'add':    return r === 'admin' || r === 'editor';
    case 'edit':   return r === 'admin' || r === 'editor';
    case 'delete': return r === 'admin';
    case 'import': return r === 'admin';
    case 'export': return true;
    default:       return false;
  }
}

function authGuard(action, onUnauthorized) {
  if (!authCan(action)) {
    const labels = { add: 'add partners', edit: 'edit partners', delete: 'delete partners', import: 'import data' };
    showToast(`Access denied: you do not have permission to ${labels[action] || action}.`, 'warn');
    if (typeof onUnauthorized === 'function') onUnauthorized();
    return false;
  }
  return true;
}

// ── Supabase Auth wrappers ────────────────────────────────────
async function authSignIn(email, password) {
  const client = getSupabaseClient();
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

async function authSignOut() {
  // Delegate to performSignOut (defined in patch v2.0.1) for smooth transition
  if (typeof performSignOut === 'function') { await performSignOut(); return; }
  const client = getSupabaseClient();
  await client.auth.signOut();
  AUTH.session = null;
  AUTH.user = null;
  AUTH.role = 'viewer';
  AUTH.profile = null;
  showLoginScreen();
}

async function authGetSession() {
  const client = getSupabaseClient();
  const { data: { session } } = await client.auth.getSession();
  return session;
}

async function authLoadProfile(userId) {
  try {
    const client = getSupabaseClient();
    const { data, error } = await client
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .single();

    if (error) {
      // Profile may not exist yet — default to viewer
      console.warn('[Auth] Profile not found, defaulting to viewer:', error.message);
      return null;
    }
    return data;
  } catch (e) {
    console.warn('[Auth] Could not load profile:', e);
    return null;
  }
}

async function authInit() {
  const client = getSupabaseClient();

  // Check if this is a password reset redirect
  if (detectPasswordResetFlow()) {
    // Wait for the RECOVERY session event, then show reset form
    return new Promise(resolve => {
      const { data: { subscription } } = client.auth.onAuthStateChange(async (event, session) => {
        if (event === 'PASSWORD_RECOVERY' && session) {
          AUTH.session = session;
          AUTH.user    = session.user;
          // Clear hash to avoid loops
          history.replaceState(null, '', window.location.pathname);
          // Show the reset password form
          let screen = document.getElementById('auth-screen');
          if (!screen) { screen = document.createElement('div'); screen.id = 'auth-screen'; document.body.appendChild(screen); }
          screen.style.display = 'flex';
          switchAuthView('reset');
          subscription.unsubscribe();
          resolve(false); // not fully auth'd yet
        }
      });
    });
  }

  // Listen to session changes (handles refresh, tab restore, etc.)
  client.auth.onAuthStateChange(async (event, session) => {
    if (event === 'SIGNED_OUT' || !session) {
      AUTH.session = null;
      AUTH.user = null;
      AUTH.role = 'viewer';
      AUTH.profile = null;
      showLoginScreen();
      return;
    }
    if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION') {
      AUTH.session = session;
      AUTH.user = session.user;
      const profile = await authLoadProfile(session.user.id);
      AUTH.profile = profile;
      AUTH.role = profile?.role || 'viewer';
    }
  });

  // Check for existing session on load
  const session = await authGetSession();
  if (session) {
    AUTH.session = session;
    AUTH.user = session.user;
    const profile = await authLoadProfile(session.user.id);
    AUTH.profile = profile;
    AUTH.role = profile?.role || 'viewer';
    return true; // already authenticated
  }
  return false;
}

// ── Login screen ──────────────────────────────────────────────


const ENENSYS_LOGO_B64 = document.getElementById('logo-img')?.src || '';

function buildLoginScreen() {
  const screen = document.createElement('div');
  screen.id = 'auth-screen';
  screen.dataset.view = 'login';
  screen.innerHTML = buildLoginView();
  document.body.appendChild(screen);
  bindAuthScreenEvents(screen);
  return screen;
}

// ── View renderers ─────────────────────────────────────────────
function buildLoginView() {
  return `
    <div class="auth-card" id="auth-card">
      <div class="auth-logo-wrap">
        <img class="auth-logo" src="${ENENSYS_LOGO_B64}" alt="ENENSYS" />
      </div>
      <div class="auth-title">Business Partner Network</div>
      <div class="auth-subtitle">Business Partner Network · Secure Access</div>

      <form id="auth-form" class="auth-form" data-mode="login" novalidate autocomplete="on">
        <div id="auth-error" class="auth-error hidden" role="alert"></div>
        <div id="auth-success" class="auth-success hidden" role="status"></div>

        <div class="auth-field">
          <label for="auth-email">Email</label>
          <input id="auth-email" type="email" placeholder="you@enensys.com"
                 autocomplete="email" required />
        </div>

        <div class="auth-field" id="auth-password-wrap">
          <label for="auth-password">Password</label>
          <div class="auth-password-input-wrap">
            <input id="auth-password" type="password" placeholder="••••••••"
                   autocomplete="current-password" required />
            <button type="button" class="auth-eye-btn" id="auth-toggle-pw" aria-label="Toggle password visibility" tabindex="-1">
              <svg id="auth-eye-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          </div>
        </div>

        <div class="auth-forgot-row">
          <button type="button" class="auth-link-btn" id="go-forgot">Forgot password?</button>
        </div>

        <button id="auth-submit" class="auth-btn" type="submit">
          <span id="auth-btn-label">Sign In</span>
          <span id="auth-btn-spinner" class="auth-spinner hidden" aria-hidden="true"></span>
        </button>
      </form>

      <div class="auth-gdpr-notice">For security purposes, login activity and key actions may be logged.</div>
      <div class="auth-footer">ENENSYS Technologies · Confidential</div>
    </div>
  `;
}

function buildRegisterView() {
  return `
    <div class="auth-card" id="auth-card">
      <div class="auth-logo-wrap">
        <img class="auth-logo" src="${ENENSYS_LOGO_B64}" alt="ENENSYS" />
      </div>
      <div class="auth-title">Create Account</div>
      <div class="auth-subtitle">Business Partner Network · New User</div>

      <form id="auth-form" class="auth-form" data-mode="register" novalidate autocomplete="on">
        <div id="auth-error" class="auth-error hidden" role="alert"></div>
        <div id="auth-success" class="auth-success hidden" role="status"></div>

        <div class="auth-field">
          <label for="auth-fullname">Full Name</label>
          <input id="auth-fullname" type="text" placeholder="First Last"
                 autocomplete="name" required />
        </div>

        <div class="auth-field">
          <label for="auth-email">Email</label>
          <input id="auth-email" type="email" placeholder="you@enensys.com"
                 autocomplete="email" required />
        </div>

        <div class="auth-field">
          <label for="auth-password">Password</label>
          <div class="auth-password-input-wrap">
            <input id="auth-password" type="password" placeholder="Min. 8 characters"
                   autocomplete="new-password" required minlength="8" />
            <button type="button" class="auth-eye-btn" id="auth-toggle-pw" aria-label="Toggle password visibility" tabindex="-1">
              <svg id="auth-eye-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          </div>
          <div class="auth-pw-strength" id="auth-pw-strength" aria-live="polite"></div>
        </div>

        <div class="auth-field">
          <label for="auth-confirm">Confirm Password</label>
          <div class="auth-password-input-wrap">
            <input id="auth-confirm" type="password" placeholder="Repeat password"
                   autocomplete="new-password" required />
            <button type="button" class="auth-eye-btn" id="auth-toggle-confirm" aria-label="Toggle confirm visibility" tabindex="-1">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          </div>
        </div>

        <button id="auth-submit" class="auth-btn" type="submit">
          <span id="auth-btn-label">Create Account</span>
          <span id="auth-btn-spinner" class="auth-spinner hidden" aria-hidden="true"></span>
        </button>
      </form>

      <div class="auth-switch-row">
        Already have an account?
        <button type="button" class="auth-link-btn" id="go-login">Sign in</button>
      </div>
      <div class="auth-footer">ENENSYS Technologies · Confidential</div>
    </div>
  `;
}

function buildForgotView() {
  return `
    <div class="auth-card" id="auth-card">
      <div class="auth-logo-wrap">
        <img class="auth-logo" src="${ENENSYS_LOGO_B64}" alt="ENENSYS" />
      </div>
      <div class="auth-title">Reset Password</div>
      <div class="auth-subtitle">Enter your email — we'll send a reset link</div>

      <form id="auth-form" class="auth-form" data-mode="forgot" novalidate autocomplete="on">
        <div id="auth-error" class="auth-error hidden" role="alert"></div>
        <div id="auth-success" class="auth-success hidden" role="status"></div>

        <div class="auth-field">
          <label for="auth-email">Email</label>
          <input id="auth-email" type="email" placeholder="you@enensys.com"
                 autocomplete="email" required />
        </div>

        <button id="auth-submit" class="auth-btn" type="submit">
          <span id="auth-btn-label">Send Reset Link</span>
          <span id="auth-btn-spinner" class="auth-spinner hidden" aria-hidden="true"></span>
        </button>
      </form>

      <div class="auth-switch-row">
        <button type="button" class="auth-link-btn" id="go-login">← Back to Sign In</button>
      </div>
      <div class="auth-footer">ENENSYS Technologies · Confidential</div>
    </div>
  `;
}

function buildResetPasswordView() {
  return `
    <div class="auth-card" id="auth-card">
      <div class="auth-logo-wrap">
        <img class="auth-logo" src="${ENENSYS_LOGO_B64}" alt="ENENSYS" />
      </div>
      <div class="auth-title">Choose New Password</div>
      <div class="auth-subtitle">Enter and confirm your new password</div>

      <form id="auth-form" class="auth-form" data-mode="reset" novalidate autocomplete="on">
        <div id="auth-error" class="auth-error hidden" role="alert"></div>
        <div id="auth-success" class="auth-success hidden" role="status"></div>

        <div class="auth-field">
          <label for="auth-password">New Password</label>
          <div class="auth-password-input-wrap">
            <input id="auth-password" type="password" placeholder="Min. 8 characters"
                   autocomplete="new-password" required minlength="8" />
            <button type="button" class="auth-eye-btn" id="auth-toggle-pw" aria-label="Toggle visibility" tabindex="-1">
              <svg id="auth-eye-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          </div>
          <div class="auth-pw-strength" id="auth-pw-strength" aria-live="polite"></div>
        </div>

        <div class="auth-field">
          <label for="auth-confirm">Confirm New Password</label>
          <div class="auth-password-input-wrap">
            <input id="auth-confirm" type="password" placeholder="Repeat password"
                   autocomplete="new-password" required />
            <button type="button" class="auth-eye-btn" id="auth-toggle-confirm" aria-label="Toggle visibility" tabindex="-1">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          </div>
        </div>

        <button id="auth-submit" class="auth-btn" type="submit">
          <span id="auth-btn-label">Update Password</span>
          <span id="auth-btn-spinner" class="auth-spinner hidden" aria-hidden="true"></span>
        </button>
      </form>

      <div class="auth-footer">ENENSYS Technologies · Confidential</div>
    </div>
  `;
}

// ── Auth screen navigation ─────────────────────────────────────
function switchAuthView(view) {
  const screen = document.getElementById('auth-screen');
  if (!screen) return;
  screen.dataset.view = view;

  const viewBuilders = {
    login:    buildLoginView,
    register: buildRegisterView,
    forgot:   buildForgotView,
    reset:    buildResetPasswordView,
  };
  screen.innerHTML = (viewBuilders[view] || buildLoginView)();
  bindAuthScreenEvents(screen);
}

// ── Event binding for auth screen ─────────────────────────────
function bindAuthScreenEvents(screen) {
  const form = screen.querySelector('#auth-form');
  if (!form) return;

  const mode = form.dataset.mode;

  // Form submit
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (mode === 'login')    await handleLoginSubmit(e);
    if (mode === 'register') await handleRegisterSubmit(e);
    if (mode === 'forgot')   await handleForgotSubmit(e);
    if (mode === 'reset')    await handleResetSubmit(e);
  });

  // Navigation links
  screen.querySelector('#go-login')?.addEventListener('click',    () => switchAuthView('login'));
  screen.querySelector('#go-forgot')?.addEventListener('click',   () => switchAuthView('forgot'));

  // Password visibility toggles
  bindPasswordToggle('auth-toggle-pw',      'auth-password',  'auth-eye-icon');
  bindPasswordToggle('auth-toggle-confirm', 'auth-confirm',   null);

  // Password strength meter
  screen.querySelector('#auth-password')?.addEventListener('input', (e) => {
    renderPasswordStrength(e.target.value);
  });
}

function bindPasswordToggle(btnId, inputId, iconId) {
  const btn   = document.getElementById(btnId);
  const input = document.getElementById(inputId);
  if (!btn || !input) return;
  btn.addEventListener('click', () => {
    const isHidden = input.type === 'password';
    input.type = isHidden ? 'text' : 'password';
    if (iconId) {
      const icon = document.getElementById(iconId);
      if (icon) {
        icon.innerHTML = isHidden
          ? '<line x1="1" y1="1" x2="23" y2="23"/><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>'
          : '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>';
      }
    }
  });
}

// ── Password strength meter ────────────────────────────────────
function renderPasswordStrength(password) {
  const el = document.getElementById('auth-pw-strength');
  if (!el || !password) { if (el) el.innerHTML = ''; return; }

  let score = 0;
  const checks = [
    [/.{8,}/,           'At least 8 characters'],
    [/[A-Z]/,           'Uppercase letter'],
    [/[a-z]/,           'Lowercase letter'],
    [/[0-9]/,           'Number'],
    [/[^A-Za-z0-9]/,   'Special character'],
  ];

  const results = checks.map(([re, label]) => {
    const ok = re.test(password);
    if (ok) score++;
    return { ok, label };
  });

  const labels = ['', 'Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'];
  const colors = ['', '#FF4D4D', '#FF8C4D', '#FFD24D', '#A6CE39', '#4DFFD2'];
  const strength = labels[score] || '';
  const color    = colors[score] || '#FF4D4D';
  const pct      = (score / 5) * 100;

  el.innerHTML = `
    <div class="pw-strength-bar-track">
      <div class="pw-strength-bar-fill" style="width:${pct}%;background:${color}"></div>
    </div>
    <div class="pw-strength-label" style="color:${color}">${strength}</div>
    <ul class="pw-strength-checks">
      ${results.map(r => `<li class="${r.ok ? 'ok' : 'fail'}">${r.ok ? '✓' : '✗'} ${r.label}</li>`).join('')}
    </ul>
  `;
}

// ── Handlers ──────────────────────────────────────────────────
async function handleLoginSubmit() {
  const email    = document.getElementById('auth-email')?.value.trim();
  const password = document.getElementById('auth-password')?.value;

  clearAuthMessages();
  if (!email || !password) { showAuthError('Please enter your email and password.'); return; }

  await withAuthLoading(async () => {
    const data = await authSignIn(email, password);
    AUTH.session = data.session;
    AUTH.user    = data.user;
    const profile = await authLoadProfile(data.user.id);
    AUTH.profile  = profile;
    AUTH.role     = profile?.role || 'viewer';

    // Check account is active
    if (profile && profile.active === false) {
      await getSupabaseClient().auth.signOut();
      AUTH.session = null; AUTH.user = null; AUTH.profile = null;
      throw new Error('Your account has been disabled. Contact an administrator.');
    }

    // Log successful login
    logActivity('login_success', { email, role: AUTH.role });

    // Update last_login_at
    try {
      await getSupabaseClient().from('profiles').update({ last_login_at: new Date().toISOString() }).eq('id', AUTH.user.id);
    } catch(e) {}

    // Force password change on first login
    if (profile?.must_change_password) {
      hideLoginScreen();
      switchAuthView('reset');
      document.getElementById('auth-screen').style.display = 'flex';
      showAuthSuccess('Please set a new password before continuing.');
      return;
    }

    hideLoginScreen();
    applyRoleUI();
    renderUserBadge();
  });
}

async function handleRegisterSubmit() {
  const fullName  = document.getElementById('auth-fullname')?.value.trim();
  const email     = document.getElementById('auth-email')?.value.trim();
  const password  = document.getElementById('auth-password')?.value;
  const confirm   = document.getElementById('auth-confirm')?.value;

  clearAuthMessages();

  if (!fullName)               { showAuthError('Please enter your full name.'); return; }
  if (!email)                  { showAuthError('Please enter your email address.'); return; }
  if (!password)               { showAuthError('Please choose a password.'); return; }
  if (password.length < 8)     { showAuthError('Password must be at least 8 characters.'); return; }
  if (password !== confirm)    { showAuthError('Passwords do not match.'); return; }

  await withAuthLoading(async () => {
    const client = getSupabaseClient();

    // 1. Create account in Supabase Auth
    const { data, error } = await client.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName } },
    });
    if (error) throw error;

    const user = data?.user;
    if (!user) throw new Error('Account creation failed. Please try again.');

    // 2. Upsert profile (also handled by DB trigger, but we do it here for
    //    immediate feedback and to guarantee the row exists)
    if (user.id) {
      const { error: profileError } = await client.from('profiles').upsert({
        id:         user.id,
        email:      email,
        full_name:  fullName,
        role:       'viewer',
      }, { onConflict: 'id' });
      if (profileError) console.warn('[Auth] Profile upsert warning:', profileError.message);
    }

    // 3. If email confirmation is disabled, session exists → sign in immediately
    if (data?.session) {
      AUTH.session = data.session;
      AUTH.user    = user;
      AUTH.profile = { id: user.id, email, full_name: fullName, role: 'viewer' };
      AUTH.role    = 'viewer';
      hideLoginScreen();
      applyRoleUI();
      renderUserBadge();
      showToast(`Welcome, ${fullName}! Your account has been created.`, 'success');
    } else {
      // Email confirmation required
      showAuthSuccess(
        `Account created! Check ${email} for a confirmation link, then sign in.`
      );
    }
  });
}

async function handleForgotSubmit() {
  const email = document.getElementById('auth-email')?.value.trim();
  clearAuthMessages();
  if (!email) { showAuthError('Please enter your email address.'); return; }

  await withAuthLoading(async () => {
    const client = getSupabaseClient();
    const { error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin + window.location.pathname,
    });
    if (error) throw error;
    showAuthSuccess(`Reset link sent to ${email}. Check your inbox (and spam folder).`);
  }, 'Send Reset Link', 'Sending…');
}

async function handleResetSubmit() {
  const password = document.getElementById('auth-password')?.value;
  const confirm  = document.getElementById('auth-confirm')?.value;
  clearAuthMessages();

  if (!password)             { showAuthError('Please enter a new password.'); return; }
  if (password.length < 8)   { showAuthError('Password must be at least 8 characters.'); return; }
  if (password !== confirm)  { showAuthError('Passwords do not match.'); return; }

  await withAuthLoading(async () => {
    const client = getSupabaseClient();
    const { error } = await client.auth.updateUser({ password });
    if (error) throw error;
    // Clear must_change_password flag
    if (AUTH.user?.id) {
      await client.from('profiles').update({ must_change_password: false }).eq('id', AUTH.user.id);
    }
    logActivity('password_changed', { email: AUTH.user?.email });
    showAuthSuccess('Password updated! Signing you in…');
    setTimeout(() => {
      hideLoginScreen();
      applyRoleUI();
      renderUserBadge();
    }, 1800);
  }, 'Update Password', 'Updating…');
}

// ── Auth loading helper ────────────────────────────────────────
async function withAuthLoading(fn, btnLabel = 'Sign In', loadingLabel = 'Signing in…') {
  const btn     = document.getElementById('auth-submit');
  const label   = document.getElementById('auth-btn-label');
  const spinner = document.getElementById('auth-btn-spinner');

  if (btn)     btn.disabled = true;
  if (label)   label.textContent = loadingLabel;
  if (spinner) spinner.classList.remove('hidden');

  try {
    await fn();
  } catch (err) {
    console.error('[Auth]', err);
    const msg = err?.message || String(err);
    // Log failed login attempt (only for login mode to avoid noise)
    if (btnLabel === 'Sign In' && /Invalid login credentials|invalid_credentials|account.*disabled/i.test(msg)) {
      const failEmail = document.getElementById('auth-email')?.value.trim();
      logActivity('login_failed', { email: failEmail, reason: msg.slice(0, 120) });
    }
    if      (/Invalid login credentials|invalid_credentials/i.test(msg)) showAuthError('Incorrect email or password. Please try again.');
    else if (/Email not confirmed/i.test(msg))                            showAuthError('Please confirm your email before signing in.');
    else if (/User already registered/i.test(msg))                       showAuthError('An account with this email already exists.');
    else if (/Password should be at least/i.test(msg))                   showAuthError('Password is too weak. Please choose a stronger password.');
    else if (/network|fetch|Failed to fetch/i.test(msg))                 showAuthError('Connection error. Check your network and try again.');
    else                                                                   showAuthError(`Error: ${msg}`);
  } finally {
    if (btn)     btn.disabled = false;
    if (label)   label.textContent = btnLabel;
    if (spinner) spinner.classList.add('hidden');
  }
}

// ── Message helpers ────────────────────────────────────────────
function clearAuthMessages() {
  ['auth-error', 'auth-success'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.textContent = ''; el.classList.add('hidden'); }
  });
}

function showAuthError(message) {
  const el = document.getElementById('auth-error');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function showAuthSuccess(message) {
  const el = document.getElementById('auth-success');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}


// ── waitForAuth: resolve once user successfully signs in ──────
function waitForAuth() {
  return new Promise(resolve => {
    const client = getSupabaseClient();
    const { data: { subscription } } = client.auth.onAuthStateChange(async (event, session) => {
      if ((event === 'SIGNED_IN') && session) {
        AUTH.session = session;
        AUTH.user = session.user;
        const profile = await authLoadProfile(session.user.id);
        AUTH.profile = profile;
        AUTH.role = profile?.role || 'viewer';
        subscription.unsubscribe();
        hideLoginScreen();
        resolve();
      }
    });
  });
}

// ── Detect password reset token in URL (RECOVERY event) ───────
// Supabase redirects back with #access_token & type=recovery
// Called in authInit before rendering login
function detectPasswordResetFlow() {
  const hash = window.location.hash;
  if (!hash) return false;
  const params = new URLSearchParams(hash.slice(1));
  return params.get('type') === 'recovery';
}


// ============================================================
//  PATCH v2.0.1 — User Badge, Logout Modal, Smooth Transitions
// ============================================================

// ── User badge in header ──────────────────────────────────────
function renderUserBadge() {
  const headerRight = document.querySelector('.header-right');
  if (!headerRight) return;

  // Remove old badge if present
  document.getElementById('user-badge')?.remove();

  const badge = document.createElement('div');
  badge.id = 'user-badge';
  badge.className = 'user-badge';

  const email     = AUTH.user?.email || '';
  const role      = AUTH.role || 'viewer';
  const roleLabel = { admin: 'Admin', editor: 'Editor', viewer: 'Viewer' }[role] || 'Viewer';

  badge.innerHTML = `
    <span class="user-badge-email" title="${escapeHTML(email)}">${escapeHTML(email)}</span>
    <span class="user-badge-sep">—</span>
    <span class="user-badge-role role-${escapeHTML(role)}">${escapeHTML(roleLabel)}</span>
    <button id="logout-btn" class="user-logout-btn" type="button" title="Sign out" aria-label="Sign out">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
        <polyline points="16 17 21 12 16 7"/>
        <line x1="21" y1="12" x2="9" y2="12"/>
      </svg>
    </button>
  `;

  // Insert before first child (UTC clock)
  headerRight.insertBefore(badge, headerRight.firstChild);

  document.getElementById('logout-btn')?.addEventListener('click', showLogoutModal);
}

// ── Apply role-based UI permissions ──────────────────────────
function applyRoleUI() {
  syncAdminPanelButton();
  const addBtn     = document.getElementById('add-partner-btn');
  const importBtn  = document.getElementById('import-partners-btn');
  const importInput = document.getElementById('import-partners-input');
  const exportBtn  = document.getElementById('export-partners-btn');

  if (addBtn)     addBtn.style.display    = authCan('add')    ? '' : 'none';
  if (importBtn)  importBtn.style.display = authCan('import') ? '' : 'none';
  if (importInput) importInput.disabled   = !authCan('import');
  if (exportBtn)  exportBtn.style.display = '';
}

// ── Custom logout modal (no confirm()) ───────────────────────
function showLogoutModal() {
  document.getElementById('logout-modal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'logout-modal';
  overlay.className = 'enensys-modal-overlay';
  overlay.innerHTML = `
    <div class="enensys-modal" role="dialog" aria-modal="true" aria-labelledby="logout-modal-title">
      <div class="enensys-modal-header">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#A6CE39" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
          <polyline points="16 17 21 12 16 7"/>
          <line x1="21" y1="12" x2="9" y2="12"/>
        </svg>
        <span id="logout-modal-title">Sign Out</span>
      </div>
      <p class="enensys-modal-body">
        You are about to sign out of the<br>
        <strong>ENENSYS Business Partner Network</strong>.<br>
        Any unsaved changes will be lost.
      </p>
      <div class="enensys-modal-actions">
        <button class="enensys-modal-btn-cancel" id="logout-cancel-btn" type="button">Cancel</button>
        <button class="enensys-modal-btn-confirm" id="logout-confirm-btn" type="button">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
            <polyline points="16 17 21 12 16 7"/>
            <line x1="21" y1="12" x2="9" y2="12"/>
          </svg>
          Sign Out
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  // Animate in
  requestAnimationFrame(() => overlay.classList.add('visible'));

  const close = () => {
    overlay.classList.remove('visible');
    setTimeout(() => overlay.remove(), 250);
  };

  overlay.querySelector('#logout-cancel-btn').addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
  });

  overlay.querySelector('#logout-confirm-btn').addEventListener('click', async () => {
    close();
    await performSignOut();
  });
}

// ── Custom delete BP modal (no confirm()) ────────────────────
function showDeleteBpModal(partner, onConfirm) {
  document.getElementById('delete-bp-modal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'delete-bp-modal';
  overlay.className = 'enensys-modal-overlay';
  overlay.innerHTML = `
    <div class="enensys-modal" role="dialog" aria-modal="true" aria-labelledby="delete-bp-modal-title">
      <div class="enensys-modal-header">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#FF4D4D" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
          <path d="M10 11v6"/><path d="M14 11v6"/>
          <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
        </svg>
        <span id="delete-bp-modal-title">Delete Business Partner</span>
      </div>
      <p class="enensys-modal-body">
        Are you sure you want to permanently delete<br>
        <strong>${escapeHTML(partner.companyName)}</strong>?<br>
        <span style="color:var(--text-dim);font-size:0.92em;">This action cannot be undone.</span>
      </p>
      <div class="enensys-modal-actions">
        <button class="enensys-modal-btn-cancel" id="delete-bp-cancel-btn" type="button">Cancel</button>
        <button class="enensys-modal-btn-danger" id="delete-bp-confirm-btn" type="button">Delete</button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('visible'));

  const close = () => {
    overlay.classList.remove('visible');
    setTimeout(() => overlay.remove(), 250);
  };

  overlay.querySelector('#delete-bp-cancel-btn').addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
  });

  overlay.querySelector('#delete-bp-confirm-btn').addEventListener('click', () => {
    close();
    onConfirm();
  });
}

// ── Sign out with smooth transition ──────────────────────────
async function performSignOut() {
  // v2.4.4: stop all background tasks first
  try { if (typeof stopSmartPolling === 'function') stopSmartPolling(); } catch(e) {}
  try { if (typeof stopAdminLogsRealtime === 'function') stopAdminLogsRealtime(); } catch(e) {}

  // Close any open overlays/modals to prevent stuck UI
  ['logout-modal','admin-confirm-modal','admin-panel-overlay'].forEach(id => {
    try { document.getElementById(id)?.remove(); } catch(e) {}
  });
  try { STATE.map?.closePopup(); } catch(e) {}

  // Fade out dashboard
  const app = document.getElementById('app');
  if (app) {
    app.style.transition = 'opacity 0.3s ease';
    app.style.opacity = '0';
  }
  await new Promise(r => setTimeout(r, 280));

  try {
    logActivity('logout', { email: AUTH.user?.email, role: AUTH.role });
    const client = getSupabaseClient();
    await client.auth.signOut();
  } catch(e) {
    console.warn('[Auth] Sign out error:', e);
  }

  AUTH.session = null;
  AUTH.user    = null;
  AUTH.role    = 'viewer';
  AUTH.profile = null;

  // Clean header UI
  document.getElementById('user-badge')?.remove();
  document.getElementById('admin-notif-toggle')?.remove();
  document.getElementById('admin-panel-btn')?.classList.add('hidden');

  if (app) {
    app.style.display    = 'none';
    app.style.opacity    = '1';
    app.style.transition = '';
  }

  // Show login screen
  let screen = document.getElementById('auth-screen');
  if (!screen) screen = buildLoginScreen();
  else switchAuthView('login');
  screen.style.opacity   = '0';
  screen.style.display   = 'flex';
  screen.style.transition = 'opacity 0.32s ease';
  requestAnimationFrame(() => {
    requestAnimationFrame(() => { screen.style.opacity = '1'; });
  });
  setTimeout(() => { screen.style.transition = ''; }, 380);
}

// ── Smooth transition: login → dashboard ─────────────────────
function hideLoginScreen() {
  const screen = document.getElementById('auth-screen');
  const app    = document.getElementById('app');

  if (screen) {
    screen.style.transition = 'opacity 0.3s ease';
    screen.style.opacity    = '0';
    setTimeout(() => {
      screen.style.display    = 'none';
      screen.style.opacity    = '1';
      screen.style.transition = '';
    }, 300);
  }

  if (app) {
    app.style.display    = '';
    app.style.opacity    = '0';
    app.style.transition = 'opacity 0.4s ease 0.1s';
    requestAnimationFrame(() => {
      requestAnimationFrame(() => { app.style.opacity = '1'; });
    });
    setTimeout(() => { app.style.transition = ''; app.style.opacity = ''; }, 600);
  }
}

// ── Smooth transition: show login screen ─────────────────────
function showLoginScreen() {
  const app     = document.getElementById('app');
  const loading = document.getElementById('loading-screen');

  if (app)     { app.style.display     = 'none'; app.style.opacity = ''; }
  if (loading) { loading.style.display = 'none'; }

  let screen = document.getElementById('auth-screen');
  if (!screen) screen = buildLoginScreen();
  else if (screen.dataset.view !== 'login') switchAuthView('login');

  screen.style.opacity   = '0';
  screen.style.display   = 'flex';
  screen.style.transition = 'opacity 0.3s ease';
  requestAnimationFrame(() => {
    requestAnimationFrame(() => { screen.style.opacity = '1'; });
  });
  setTimeout(() => { screen.style.transition = ''; }, 350);
}

// ── Pre-boot splash screen (before authInit) ─────────────────
function showAuthSplash() {
  let splash = document.getElementById('auth-splash');
  if (splash) return;

  splash = document.createElement('div');
  splash.id = 'auth-splash';
  splash.innerHTML = `
    <img class="auth-splash-logo" src="${document.getElementById('logo-img')?.src || ''}" alt="ENENSYS" />
    <div class="auth-splash-text">Loading ENENSYS Business Partner Network…</div>
    <div class="auth-splash-bar"><div class="auth-splash-bar-fill"></div></div>
  `;
  document.body.appendChild(splash);
}

function hideAuthSplash() {
  const splash = document.getElementById('auth-splash');
  if (!splash) return;
  splash.style.transition = 'opacity 0.4s ease';
  splash.style.opacity = '0';
  setTimeout(() => splash.remove(), 420);
}

// ============================================================
//  PATCH v2.2 — Admin Panel: Access Management + Security Logs
// ============================================================

// ── Audit logging ─────────────────────────────────────────────
async function logActivity(action, metadata = {}) {
  // Fire-and-forget: never block the app
  Promise.resolve().then(async () => {
    try {
      const client = getSupabaseClient();
      await client.from('auth_activity_logs').insert({
        user_id:    AUTH.user?.id    || null,
        email:      AUTH.user?.email || metadata.email || null,
        role:       AUTH.role        || null,
        action,
        ip_address: null, // not available from static frontend
        user_agent: navigator.userAgent,
        metadata:   metadata,
      });
    } catch(e) {
      console.warn('[Activity]', action, e?.message);
    }
  });
}

// ── Show/hide admin panel button ──────────────────────────────
function syncAdminPanelButton() {
  const btn = document.getElementById('admin-panel-btn');
  if (!btn) return;
  if (AUTH.role === 'admin') {
    btn.classList.remove('hidden');
    btn.onclick = openAdminPanel;
  } else {
    btn.classList.add('hidden');
  }
}

// ── Admin panel root ──────────────────────────────────────────
function openAdminPanel(tab = 'access') {
  if (AUTH.role !== 'admin') {
    showToast('Admin access required.', 'warn');
    return;
  }
  document.getElementById('admin-panel-overlay')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'admin-panel-overlay';
  overlay.className = 'admin-overlay';
  overlay.innerHTML = `
    <div class="admin-panel" role="dialog" aria-modal="true" aria-label="Admin Panel">
      <div class="admin-panel-header">
        <div class="admin-panel-title-row">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#A6CE39" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M6 20v-2a6 6 0 0 1 12 0v2"/></svg>
          <span class="admin-panel-title">Admin Panel</span>
          <span class="admin-panel-badge">ENENSYS Internal</span>
        </div>
        <div class="admin-tabs">
          <button class="admin-tab ${tab==='access'?'active':''}" data-tab="access" type="button">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            Access Management
          </button>
          <button class="admin-tab ${tab==='logs'?'active':''}" data-tab="logs" type="button">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
            Security Logs
          </button>
        </div>
        <button class="admin-close-btn" id="admin-panel-close" type="button" aria-label="Close Admin Panel">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="admin-panel-body" id="admin-panel-body">
        <div class="admin-loading">Loading…</div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('visible'));

  overlay.querySelectorAll('.admin-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      overlay.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
      btn.classList.add('active');
      loadAdminTab(btn.dataset.tab);
    });
  });

  const close = () => {
    overlay.classList.remove('visible');
    setTimeout(() => overlay.remove(), 250);
  };
  document.getElementById('admin-panel-close')?.addEventListener('click', close);
  document.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
  });

  loadAdminTab(tab);
}

function loadAdminTab(tab) {
  const body = document.getElementById('admin-panel-body');
  if (!body) return;
  body.innerHTML = '<div class="admin-loading"><div class="admin-loading-spinner"></div>Loading…</div>';
  if (tab === 'access') renderAccessManagement();
  if (tab === 'logs')   renderSecurityLogs();
}

// ═══════════════════════════════════════════════════════════════
//  TAB 1 — ACCESS MANAGEMENT
// ═══════════════════════════════════════════════════════════════
async function renderAccessManagement() {
  const body = document.getElementById('admin-panel-body');
  if (!body) return;

  const client = getSupabaseClient();
  const { data: users, error } = await client
    .from('profiles')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    body.innerHTML = `<div class="admin-error">Failed to load users: ${escapeHTML(error.message)}</div>`;
    return;
  }

  body.innerHTML = `
    <div class="admin-section">
      <div class="admin-section-header">
        <div>
          <h2 class="admin-section-title">Access Management</h2>
          <p class="admin-section-desc">${(users||[]).length} user${(users||[]).length!==1?'s':''} · Only admins can create or modify access.</p>
        </div>
        <button class="admin-action-btn primary" id="create-user-btn" type="button">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          Create Access
        </button>
      </div>

      <div id="create-user-form-wrap" class="create-user-form-wrap hidden"></div>

      <div class="admin-table-wrap">
        <table class="admin-table" id="users-table">
          <thead>
            <tr>
              <th>User</th>
              <th>Role</th>
              <th>Status</th>
              <th>Last Login</th>
              <th>Created</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${(users||[]).map(u => renderUserRow(u)).join('')}
          </tbody>
        </table>
        ${(!users || users.length === 0) ? '<div class="admin-empty">No users yet. Create the first access above.</div>' : ''}
      </div>
    </div>
  `;

  document.getElementById('create-user-btn')?.addEventListener('click', () => {
    const wrap = document.getElementById('create-user-form-wrap');
    if (!wrap) return;
    wrap.classList.toggle('hidden');
    if (!wrap.classList.contains('hidden')) {
      wrap.innerHTML = buildCreateUserForm();
      bindCreateUserForm();
    }
  });

  bindUserTableActions();
}

function renderUserRow(u) {
  const role      = u.role || 'viewer';
  const active    = u.active !== false;
  const lastLogin = u.last_login_at ? new Date(u.last_login_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '—';
  const created   = u.created_at   ? new Date(u.created_at).toLocaleDateString('en-GB', { dateStyle: 'short' }) : '—';
  const mustChg   = u.must_change_password ? '<span class="admin-badge warn" title="User must change password on next login">Temp pwd</span>' : '';

  return `
    <tr class="user-row ${active ? '' : 'disabled-row'}" data-user-id="${escapeHTML(u.id)}">
      <td class="user-cell">
        <div class="user-cell-name">${escapeHTML(u.full_name || '—')}</div>
        <div class="user-cell-email">${escapeHTML(u.email || '—')}</div>
        ${mustChg}
      </td>
      <td>
        <select class="admin-role-select" data-user-id="${escapeHTML(u.id)}" data-current-role="${escapeHTML(role)}" aria-label="Role for ${escapeHTML(u.email)}">
          <option value="admin"  ${role==='admin'  ? 'selected' : ''}>Admin</option>
          <option value="editor" ${role==='editor' ? 'selected' : ''}>Editor</option>
          <option value="viewer" ${role==='viewer' ? 'selected' : ''}>Viewer</option>
        </select>
      </td>
      <td><span class="admin-status-badge ${active ? 'active' : 'inactive'}">${active ? 'Active' : 'Disabled'}</span></td>
      <td class="admin-date">${lastLogin}</td>
      <td class="admin-date">${created}</td>
      <td class="user-actions">
        <button class="admin-row-btn" data-action="reset-pwd" data-user-id="${escapeHTML(u.id)}" data-email="${escapeHTML(u.email)}" title="Send password reset email" type="button">Reset pwd</button>
        <button class="admin-row-btn ${active ? 'warn' : 'ok'}" data-action="toggle-active" data-user-id="${escapeHTML(u.id)}" data-active="${active}" title="${active ? 'Disable' : 'Enable'} user" type="button">${active ? 'Disable' : 'Enable'}</button>
        <button class="admin-row-btn danger" data-action="delete-user" data-user-id="${escapeHTML(u.id)}" data-email="${escapeHTML(u.email)}" title="Delete user" type="button">Delete</button>
      </td>
    </tr>
  `;
}

function buildCreateUserForm() {
  return `
    <form class="create-user-form" id="create-user-form" novalidate>
      <div class="create-user-form-title">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#A6CE39" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        Create New Access
      </div>
      <div id="create-user-error" class="admin-form-error hidden" role="alert"></div>
      <div id="create-user-success" class="admin-form-success hidden" role="status"></div>
      <div class="create-user-grid">
        <div class="admin-form-field">
          <label for="new-user-name">Full Name</label>
          <input id="new-user-name" type="text" placeholder="First Last" autocomplete="off" required />
        </div>
        <div class="admin-form-field">
          <label for="new-user-email">Email</label>
          <input id="new-user-email" type="email" placeholder="user@enensys.com" autocomplete="off" required />
        </div>
        <div class="admin-form-field">
          <label for="new-user-role">Role</label>
          <select id="new-user-role" class="admin-select">
            <option value="viewer">Viewer</option>
            <option value="editor">Editor</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <div class="admin-form-field">
          <label for="new-user-pwd">Temporary Password <span style="opacity:.55;font-weight:400">(leave blank to keep existing)</span></label>
          <div class="auth-password-input-wrap">
            <input id="new-user-pwd" type="password" placeholder="Min. 8 characters — optional if user already exists" autocomplete="new-password" minlength="8" />
            <button type="button" class="auth-eye-btn" id="toggle-new-pwd" tabindex="-1" aria-label="Toggle password">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          </div>
        </div>
      </div>
      <div class="create-user-form-actions">
        <button type="button" class="enensys-modal-btn-cancel" id="cancel-create-user">Cancel</button>
        <button type="submit" class="admin-action-btn primary" id="submit-create-user">
          <span id="create-user-label">Create Access</span>
          <span id="create-user-spinner" class="auth-spinner hidden" aria-hidden="true"></span>
        </button>
      </div>
    </form>
  `;
}

function bindCreateUserForm() {
  bindPasswordToggle('toggle-new-pwd', 'new-user-pwd', null);

  document.getElementById('cancel-create-user')?.addEventListener('click', () => {
    document.getElementById('create-user-form-wrap')?.classList.add('hidden');
  });

  document.getElementById('create-user-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name     = document.getElementById('new-user-name')?.value.trim();
    const email    = document.getElementById('new-user-email')?.value.trim();
    const role     = document.getElementById('new-user-role')?.value || 'viewer';
    const password = document.getElementById('new-user-pwd')?.value;

    const errEl  = document.getElementById('create-user-error');
    const succEl = document.getElementById('create-user-success');
    const label  = document.getElementById('create-user-label');
    const spin   = document.getElementById('create-user-spinner');
    const btn    = document.getElementById('submit-create-user');

    errEl?.classList.add('hidden');
    succEl?.classList.add('hidden');

    if (!name || !email) {
      if (errEl) { errEl.textContent = 'Name and email are required.'; errEl.classList.remove('hidden'); }
      return;
    }
    if (password && password.length < 8) {
      if (errEl) { errEl.textContent = 'Password must be at least 8 characters.'; errEl.classList.remove('hidden'); }
      return;
    }

    btn.disabled = true;
    label.textContent = 'Creating…';
    spin.classList.remove('hidden');

    try {
      const result = await adminCreateUser({ name, email, role, password });
      const isExisting = result?.existing === true;
      const responseMsg = result?.message || (isExisting ? 'Existing user access updated' : 'User created successfully');
      logActivity(isExisting ? 'user_updated' : 'user_created', { created_email: email, role, created_by: AUTH.user?.email });
      if (succEl) {
        succEl.textContent = `${responseMsg} — ${email} (${role})`;
        succEl.classList.remove('hidden');
      }
      document.getElementById('new-user-name').value = '';
      document.getElementById('new-user-email').value = '';
      document.getElementById('new-user-pwd').value = '';
      setTimeout(() => renderAccessManagement(), 1200);
    } catch(err) {
      console.error('[Create User] Failed:', err);
      if (errEl) { errEl.textContent = err.message || 'Failed to create user.'; errEl.classList.remove('hidden'); }
    } finally {
      btn.disabled = false;
      label.textContent = 'Create Access';
      spin.classList.add('hidden');
    }
  });
}

async function adminCreateUser({ name, email, role, password }) {
  const client = getSupabaseClient();

  console.info('[adminCreateUser] Starting — email:', email, 'role:', role);
  console.info('[adminCreateUser] Invoking admin-create-user Edge Function...');

  const { data, error } = await client.functions.invoke('admin-create-user', {
    body: { email, password, full_name: name, role },
  });

  if (error) {
    // Surface the Edge Function's own error message when available
    let msg = error.message || 'Edge Function call failed.';
    try {
      const body = await error.context?.json?.();
      if (body?.error) msg = body.error;
      else if (typeof body === 'string') msg = body;
    } catch (_) { /* response not JSON — keep original message */ }
    console.error('[adminCreateUser] Error:', msg, error);
    throw new Error(msg);
  }

  console.info('[adminCreateUser] Success:', data);
  return data;
}

function bindUserTableActions() {
  const table = document.getElementById('users-table');
  if (!table) return;

  table.querySelectorAll('.admin-role-select').forEach(sel => {
    sel.addEventListener('change', async () => {
      const userId  = sel.dataset.userId;
      const newRole = sel.value;
      const oldRole = sel.dataset.currentRole;
      if (newRole === oldRole) return;
      sel.disabled = true;
      try {
        await getSupabaseClient().from('profiles').update({ role: newRole }).eq('id', userId);
        logActivity('role_changed', { target_user_id: userId, old_role: oldRole, new_role: newRole });
        sel.dataset.currentRole = newRole;
        showToast(`Role updated to ${newRole}.`, 'success');
      } catch(e) {
        showToast(`Failed to update role: ${e.message}`, 'warn');
        sel.value = oldRole;
      } finally { sel.disabled = false; }
    });
  });

  table.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const { action, userId, email, active } = btn.dataset;

    if (action === 'reset-pwd') {
      btn.disabled = true;
      try {
        const { error } = await getSupabaseClient().auth.resetPasswordForEmail(email, {
          redirectTo: window.location.origin + window.location.pathname,
        });
        if (error) throw error;
        logActivity('password_reset_sent', { target_email: email });
        showToast(`Password reset email sent to ${email}.`, 'success');
      } catch(e) { showToast(`Reset failed: ${e.message}`, 'warn'); }
      finally { btn.disabled = false; }
    }

    if (action === 'toggle-active') {
      const isActive = active === 'true';
      btn.disabled = true;
      try {
        await getSupabaseClient().from('profiles').update({ active: !isActive }).eq('id', userId);
        logActivity(isActive ? 'user_disabled' : 'user_enabled', { target_user_id: userId });
        showToast(`User ${isActive ? 'disabled' : 'enabled'}.`, 'success');
        setTimeout(() => renderAccessManagement(), 400);
      } catch(e) { showToast(`Failed: ${e.message}`, 'warn'); btn.disabled = false; }
    }

    if (action === 'delete-user') {
      showAdminConfirm(
        `Delete user <strong>${escapeHTML(email)}</strong>?<br>This removes their profile. The Supabase Auth account must be deleted separately in the Supabase dashboard.`,
        async () => {
          try {
            await getSupabaseClient().from('profiles').delete().eq('id', userId);
            logActivity('user_deleted', { target_user_id: userId, target_email: email });
            showToast(`Profile deleted for ${email}.`, 'info');
            setTimeout(() => renderAccessManagement(), 400);
          } catch(e) { showToast(`Delete failed: ${e.message}`, 'warn'); }
        }
      );
    }
  });
}

// ═══════════════════════════════════════════════════════════════
//  TAB 2 — SECURITY LOGS  (v2.3 — rebuilt)
// ═══════════════════════════════════════════════════════════════

// Pagination state
const LOGS_PAGE_SIZE = 100;
let   logsOffset     = 0;
let   logsHasMore    = false;
let   logsFilterTimer = null;

async function renderSecurityLogs() {
  const body = document.getElementById('admin-panel-body');
  if (!body) return;
  logsOffset = 0;

  body.innerHTML = `
    <div class="admin-section" id="logs-section">
      <div class="admin-section-header">
        <div>
          <h2 class="admin-section-title">Security Logs</h2>
          <p class="admin-section-desc" id="logs-count-desc">Activity audit trail · latest ${LOGS_PAGE_SIZE} entries</p>
        </div>
        <div class="logs-header-right">
          <div class="log-mode-toggle" id="log-mode-toggle" role="group" aria-label="Log type filter">
            <button class="lmt-option active" id="lmt-bp" data-logmode="bp" type="button" aria-pressed="true">BP Edits</button>
            <button class="lmt-option" id="lmt-crm" data-logmode="crm" type="button" aria-pressed="false">CRM Activity</button>
            <div class="lmt-slider" id="lmt-slider" aria-hidden="true"></div>
          </div>
          <button class="admin-action-btn" id="refresh-logs-btn" type="button">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            Refresh
          </button>
        </div>
      </div>

      <div class="admin-filters logs-filters">
        <div class="log-search-wrap">
          <svg class="log-search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input class="admin-filter-input log-search-input" id="log-filter-email" type="search" placeholder="Search by email…" autocomplete="off" aria-label="Search logs by email" />
        </div>
        <select class="admin-select" id="log-filter-action" aria-label="Filter by action">
          <option value="">All actions</option>
          <optgroup label="Authentication">
            <option value="login_success">Login success</option>
            <option value="login_failed">Login failed</option>
            <option value="logout">Logout</option>
            <option value="password_changed">Password changed</option>
          </optgroup>
          <optgroup label="User Management">
            <option value="user_created">User created</option>
            <option value="user_disabled">User disabled</option>
            <option value="user_enabled">User enabled</option>
            <option value="user_deleted">User deleted</option>
            <option value="role_changed">Role changed</option>
            <option value="password_reset_sent">Password reset sent</option>
          </optgroup>
          <optgroup label="Business Partners">
            <option value="bp_created">BP created</option>
            <option value="bp_updated">BP updated</option>
            <option value="bp_deleted">BP deleted</option>
            <option value="json_imported">JSON imported</option>
            <option value="json_exported">JSON exported</option>
          </optgroup>
        </select>
        <select class="admin-select" id="log-filter-role" aria-label="Filter by role">
          <option value="">All roles</option>
          <option value="admin">Admin</option>
          <option value="editor">Editor</option>
          <option value="viewer">Viewer</option>
        </select>
        <input class="admin-filter-input" id="log-filter-date" type="date" title="Show logs from this date" aria-label="Filter from date" />
        <button class="admin-action-btn log-filter-bp-btn" id="log-filter-bp-only" type="button" title="Show BP actions only" aria-pressed="false">BP only</button>
      </div>

      <div id="logs-table-wrap" class="admin-table-wrap">
        <div class="admin-loading"><div class="admin-loading-spinner"></div>Loading logs…</div>
      </div>
      <div id="logs-load-more-wrap" class="logs-load-more-wrap hidden">
        <button class="admin-action-btn" id="logs-load-more-btn" type="button">Load more</button>
        <span class="logs-load-more-hint" id="logs-load-more-hint"></span>
      </div>
    </div>
  `;

  // Refresh
  document.getElementById('refresh-logs-btn')?.addEventListener('click', () => {
    logsOffset = 0;
    fetchAndRenderLogs(false);
  });

  // Log mode toggle (BP Edits / CRM Activity)
  document.getElementById('log-mode-toggle')?.addEventListener('click', e => {
    const btn = e.target.closest('.lmt-option');
    if (!btn) return;
    const mode = btn.dataset.logmode;
    const bpBtn2  = document.getElementById('lmt-bp');
    const crmBtn  = document.getElementById('lmt-crm');
    const slider  = document.getElementById('lmt-slider');
    if (bpBtn2)  { bpBtn2.classList.toggle('active', mode === 'bp');   bpBtn2.setAttribute('aria-pressed',  String(mode === 'bp')); }
    if (crmBtn)  { crmBtn.classList.toggle('active', mode === 'crm');  crmBtn.setAttribute('aria-pressed', String(mode === 'crm')); }
    if (slider)  { slider.classList.add('lmt-animating'); slider.style.transform = mode === 'crm' ? 'translateX(100%)' : 'translateX(0)'; setTimeout(() => slider.classList.remove('lmt-animating'), 280); }
    logsOffset = 0;
    fetchAndRenderLogs(false);
  });

  // BP only toggle (legacy quick-filter button — kept for compat)
  const bpBtn = document.getElementById('log-filter-bp-only');
  bpBtn?.addEventListener('click', () => {
    const pressed = bpBtn.getAttribute('aria-pressed') === 'true';
    bpBtn.setAttribute('aria-pressed', String(!pressed));
    bpBtn.classList.toggle('active', !pressed);
    logsOffset = 0;
    fetchAndRenderLogs(false);
  });

  // Load more
  document.getElementById('logs-load-more-btn')?.addEventListener('click', () => {
    logsOffset += LOGS_PAGE_SIZE;
    fetchAndRenderLogs(true);
  });

  // Debounced filter inputs
  ['log-filter-email','log-filter-action','log-filter-role','log-filter-date'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', () => {
      clearTimeout(logsFilterTimer);
      logsFilterTimer = setTimeout(() => { logsOffset = 0; fetchAndRenderLogs(false); }, 380);
    });
  });

  fetchAndRenderLogs(false);
}

async function fetchAndRenderLogs(append = false) {
  const wrap    = document.getElementById('logs-table-wrap');
  const moreWrap = document.getElementById('logs-load-more-wrap');
  if (!wrap) return;

  if (!append) {
    wrap.innerHTML = '<div class="admin-loading"><div class="admin-loading-spinner"></div>Loading…</div>';
    moreWrap?.classList.add('hidden');
  } else {
    document.getElementById('logs-load-more-btn').disabled = true;
    document.getElementById('logs-load-more-btn').textContent = 'Loading…';
  }

  const email    = document.getElementById('log-filter-email')?.value.trim();
  const action   = document.getElementById('log-filter-action')?.value;
  const role     = document.getElementById('log-filter-role')?.value;
  const dateFrom = document.getElementById('log-filter-date')?.value;
  const bpOnly   = document.getElementById('log-filter-bp-only')?.getAttribute('aria-pressed') === 'true';

  let query = getSupabaseClient()
    .from('auth_activity_logs')
    .select('id, email, role, action, user_agent, ip_address, metadata, created_at', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(logsOffset, logsOffset + LOGS_PAGE_SIZE - 1);

  if (email)    query = query.ilike('email', `%${email}%`);
  if (action)   query = query.eq('action', action);
  if (role)     query = query.eq('role', role);
  if (dateFrom) query = query.gte('created_at', dateFrom + 'T00:00:00');
  if (bpOnly)   query = query.in('action', ['bp_created','bp_updated','bp_deleted','json_imported','json_exported']);

  // Log mode toggle: BP Edits vs CRM Activity
  const logMode = document.getElementById('lmt-bp')?.classList.contains('active') ? 'bp'
                : document.getElementById('lmt-crm')?.classList.contains('active') ? 'crm'
                : null;
  if (logMode === 'bp' && !action && !bpOnly) {
    query = query.in('action', ['bp_created','bp_updated','bp_deleted','json_imported','json_exported']);
  } else if (logMode === 'crm' && !action) {
    query = query.in('action', ['login_success','login_failed','logout','password_changed',
      'user_created','user_deleted','user_disabled','user_enabled','role_changed',
      'password_reset_sent','session_refreshed']);
  }

  let data, error, count;
  try {
    ({ data, error, count } = await query);
  } catch(e) {
    error = e;
  }

  // Graceful error
  if (error) {
    const isTableMissing = /does not exist|relation.*not found|42P01/i.test(error?.message || '');
    wrap.innerHTML = isTableMissing
      ? `<div class="logs-unavailable">
           <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="rgba(148,169,130,0.4)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
           <strong>Security logs are not available yet.</strong>
           <span>Run <code>supabase_v22_setup.sql</code> in your Supabase SQL Editor to create the table.</span>
         </div>`
      : `<div class="admin-error">Failed to load logs: ${escapeHTML(error.message)}</div>`;
    moreWrap?.classList.add('hidden');
    return;
  }

  const logs = data || [];

  // Update count desc
  const desc = document.getElementById('logs-count-desc');
  if (desc && count != null) desc.textContent = `${count} total entr${count!==1?'ies':'y'} · showing ${Math.min(logsOffset + logs.length, count)}`;

  if (!append) {
    if (logs.length === 0) {
      wrap.innerHTML = '<div class="admin-empty">No log entries match your filters.</div>';
      moreWrap?.classList.add('hidden');
      return;
    }
    wrap.innerHTML = buildLogsTable(logs);
  } else {
    // Append rows to existing tbody
    const tbody = wrap.querySelector('tbody');
    if (tbody) tbody.insertAdjacentHTML('beforeend', logs.map(l => renderLogRow(l)).join(''));
    const loadBtn = document.getElementById('logs-load-more-btn');
    if (loadBtn) { loadBtn.disabled = false; loadBtn.textContent = 'Load more'; }
  }

  // Show/hide load more
  logsHasMore = logs.length === LOGS_PAGE_SIZE;
  if (moreWrap) {
    moreWrap.classList.toggle('hidden', !logsHasMore);
    const hint = document.getElementById('logs-load-more-hint');
    if (hint && count != null) {
      const shown = logsOffset + logs.length;
      hint.textContent = `${shown} of ${count} entries loaded`;
    }
  }
}

function buildLogsTable(logs) {
  return `
    <table class="admin-table logs-table" role="table">
      <thead>
        <tr>
          <th>Date / Time</th>
          <th>User</th>
          <th>Role</th>
          <th>Action</th>
          <th>Device</th>
          <th>Details</th>
        </tr>
      </thead>
      <tbody>
        ${logs.map(l => renderLogRow(l)).join('')}
      </tbody>
    </table>
  `;
}

function renderLogRow(l) {
  const dt          = l.created_at ? new Date(l.created_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '—';
  const actionStr   = l.action || '—';
  const role        = l.role   || '—';
  const email       = l.email  || '—';
  const agent       = l.user_agent ? parseUA(l.user_agent) : '—';
  const ip          = l.ip_address || null;
  const metaRaw     = l.metadata || {};
  const metaStr     = formatMetaDetails(metaRaw);
  const actionClass = getActionClass(actionStr);

  return `
    <tr>
      <td class="admin-date log-date">${escapeHTML(dt)}</td>
      <td class="log-email" title="${escapeHTML(email)}">${escapeHTML(shortEmail(email))}</td>
      <td><span class="admin-badge role-${escapeHTML(role)}">${escapeHTML(role)}</span></td>
      <td><span class="log-action-badge ${actionClass}">${escapeHTML(formatAction(actionStr))}</span></td>
      <td class="log-agent" title="${escapeHTML(l.user_agent||'')}">${escapeHTML(agent)}${ip ? `<span class="log-ip">${escapeHTML(ip)}</span>` : ''}</td>
      <td class="log-meta" title="${escapeHTML(metaStr)}">${escapeHTML(metaStr.slice(0, 90))}${metaStr.length > 90 ? '…' : ''}</td>
    </tr>
  `;
}

function formatMetaDetails(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const parts = [];
  if (meta.company)       parts.push(`BP: ${meta.company}`);
  if (meta.created_email) parts.push(`New user: ${meta.created_email}`);
  if (meta.target_email)  parts.push(`Target: ${meta.target_email}`);
  if (meta.old_role && meta.new_role) parts.push(`${meta.old_role} → ${meta.new_role}`);
  if (meta.role && !meta.old_role)    parts.push(`Role: ${meta.role}`);
  if (meta.filename)      parts.push(`File: ${meta.filename}`);
  if (meta.count != null) parts.push(`${meta.count} partners`);
  if (meta.reason)        parts.push(meta.reason.slice(0, 60));
  return parts.join(' · ') || JSON.stringify(meta).replace(/[{}"]/g,'').slice(0, 90);
}

/** Return the local part of an email (before @) for compact display in logs.
 *  Full email is preserved as a tooltip title. */
function shortEmail(email) {
  if (!email || email === '—') return email;
  return email.split('@')[0] || email;
}

function parseUA(ua = '') {
  if (/chrome/i.test(ua) && !/edge|edg/i.test(ua)) return 'Chrome';
  if (/edg/i.test(ua))       return 'Edge';
  if (/firefox/i.test(ua))   return 'Firefox';
  if (/safari/i.test(ua) && !/chrome/i.test(ua)) return 'Safari';
  if (/opera|opr/i.test(ua)) return 'Opera';
  const m = ua.match(/^([A-Za-z]+)\//);
  return m ? m[1] : ua.slice(0, 20);
}

function formatAction(a) {
  return (a || '').replace(/_/g,' ').replace(/\b\w/g, c => c.toUpperCase());
}

function getActionClass(a) {
  if (/login_success|user_enabled|bp_created|user_created/.test(a)) return 'log-ok';
  if (/login_failed|user_disabled|user_deleted|bp_deleted/.test(a)) return 'log-danger';
  if (/logout|password|role_changed|bp_updated/.test(a))            return 'log-warn';
  return 'log-info';
}


// ── Reusable admin confirm modal ──────────────────────────────
function showAdminConfirm(html, onConfirm, confirmLabel = 'Confirm', danger = true) {
  document.getElementById('admin-confirm-modal')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'admin-confirm-modal';
  overlay.className = 'enensys-modal-overlay';
  overlay.innerHTML = `
    <div class="enensys-modal" role="dialog" aria-modal="true">
      <div class="enensys-modal-header">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFD24D" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        <span>Confirm Action</span>
      </div>
      <p class="enensys-modal-body">${html}</p>
      <div class="enensys-modal-actions">
        <button class="enensys-modal-btn-cancel" id="admin-confirm-cancel" type="button">Cancel</button>
        <button class="${danger ? 'enensys-modal-btn-confirm' : 'admin-action-btn primary'}" id="admin-confirm-ok" type="button">${confirmLabel}</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('visible'));
  const close = () => { overlay.classList.remove('visible'); setTimeout(() => overlay.remove(), 250); };
  overlay.querySelector('#admin-confirm-cancel')?.addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  overlay.querySelector('#admin-confirm-ok')?.addEventListener('click', () => { close(); onConfirm(); });
}

// ============================================================
//  PATCH v2.4 — BP History, View Mode Toggle, Admin Realtime,
//               Desktop Notifications, Performance Fixes
// ============================================================

// ── View Mode Toggle (BP / Connections) ──────────────────────
let VIEW_MODE = 'bp'; // 'bp' | 'connections'

function initViewModeToggle() {
  const toggle = document.getElementById('view-mode-toggle');
  if (!toggle) return;

  toggle.addEventListener('click', e => {
    const btn = e.target.closest('.vmt-option');
    if (!btn) return;
    const mode = btn.dataset.mode;
    if (mode === VIEW_MODE) return;
    setViewMode(mode);
  });

  setViewMode('bp', false);
}

function setViewMode(mode, animate = true) {
  VIEW_MODE = mode;
  const bpBtn    = document.getElementById('vmt-bp');
  const connBtn  = document.getElementById('vmt-connections');
  const slider   = document.getElementById('vmt-slider');

  if (bpBtn)   { bpBtn.classList.toggle('active', mode === 'bp');           bpBtn.setAttribute('aria-pressed', String(mode === 'bp')); }
  if (connBtn) { connBtn.classList.toggle('active', mode === 'connections'); connBtn.setAttribute('aria-pressed', String(mode === 'connections')); }
  if (slider && animate) slider.classList.add('animating');
  if (slider)  slider.style.transform = mode === 'connections' ? 'translateX(100%)' : 'translateX(0)';
  if (slider && animate) setTimeout(() => slider.classList.remove('animating'), 280);

  // Show/hide HQ arcs layer based on mode
  if (STATE.hqLayer) {
    if (mode === 'connections') {
      if (STATE.map && !STATE.map.hasLayer(STATE.hqLayer)) STATE.hqLayer.addTo(STATE.map);
    }
    // BP mode: arcs still show (they're part of the HQ marker)
  }
  // Show/hide BP markers
  const bpCheck = document.getElementById('toggle-bp-markers');
  const showMarkers = mode === 'bp' ? (bpCheck ? bpCheck.checked : true) : true;
  setBPMarkersVisible(showMarkers);
}

// ══════════════════════════════════════════════════════════════
//  BP CHANGE LOG — diff & persistence
// ══════════════════════════════════════════════════════════════

// Fields we track with human-readable labels
const BP_TRACKED_FIELDS = {
  companyName:    'Company Name',
  country:        'Country',
  city:           'City',
  region:         'Region',
  partnerType:    'Partner Type',
  sector:         'Sector',
  status:         'Status',
  belt:           'Belt',
  keyAccount:     'Key Account',
  website:        'Website',
  notes:          'Notes',
  salesforceId:   'Salesforce ID',
  revenueTarget:  'Revenue Target',
  generatedSales: 'Generated Sales',
  budgetStatus:   'Budget Status',
  enensysSolutions: 'Solutions',
  keyPeople:      'Key People',
  revenues:       'Revenue History',
};

function serializeFieldValue(key, value) {
  if (value == null || value === '') return '';
  if (Array.isArray(value)) {
    if (key === 'keyPeople') {
      return value.map(p => [p.name, p.title, p.email].filter(Boolean).join(' / ')).join(' | ');
    }
    return value.join(', ');
  }
  if (typeof value === 'object') {
    // revenues: { 2024: 50000, 2025: 65000 }
    return Object.entries(value).map(([y, v]) => `${y}: ${formatEUR ? formatEUR(Number(v)) : v}`).join(', ');
  }
  if (typeof value === 'number' && (key === 'revenueTarget' || key === 'generatedSales')) {
    return formatEUR ? formatEUR(value) : String(value);
  }
  return String(value);
}

async function logBpChanges(oldPartner, newPartner, action = 'bp_updated') {
  // Fire-and-forget
  Promise.resolve().then(async () => {
    try {
      const client = getSupabaseClient();
      const entries = [];
      const bpId   = newPartner?.id || oldPartner?.id;
      const bpName = newPartner?.companyName || oldPartner?.companyName || '';
      const base   = {
        bp_id:      bpId,
        bp_name:    bpName,
        user_id:    AUTH.user?.id    || null,
        user_email: AUTH.user?.email || null,
        user_role:  AUTH.role        || null,
        action,
      };

      if (action === 'bp_created') {
        entries.push({ ...base, field_name: null, old_value: null, new_value: null,
          metadata: { company: bpName, country: newPartner?.country } });
      } else if (action === 'bp_deleted') {
        entries.push({ ...base, field_name: null, old_value: null, new_value: null,
          metadata: { company: bpName } });
      } else {
        // Diff each tracked field
        for (const [key, label] of Object.entries(BP_TRACKED_FIELDS)) {
          const oldVal = serializeFieldValue(key, oldPartner?.[key]);
          const newVal = serializeFieldValue(key, newPartner?.[key]);
          if (oldVal !== newVal) {
            entries.push({ ...base,
              action: action === 'bp_updated' ? 'field_updated' : action,
              field_name: label,
              old_value:  oldVal || null,
              new_value:  newVal || null,
              metadata:   { field_key: key },
            });
          }
        }
        // If no fields changed (e.g. only coordinates), log a generic update
        if (entries.length === 0) return;
      }

      if (entries.length > 0) {
        await client.from('bp_change_logs').insert(entries);
        // Trigger admin notifications for significant changes
        entries.forEach(e => maybeSendAdminNotification(e));
      }
    } catch(e) {
      console.warn('[BPLog]', e?.message);
    }
  });
}

// ── Patch savePartnerFromForm to capture old partner before save ──
// We store the pre-save snapshot here so logBpChanges can diff it
let _preSaveSnapshot = null;

function capturePreSaveSnapshot() {
  const id = document.getElementById('partner-id')?.value;
  if (!id) { _preSaveSnapshot = null; return; }
  _preSaveSnapshot = STATE.partners.find(p => p.id === id) || null;
}

// ══════════════════════════════════════════════════════════════
//  BP HISTORY UI — lazy-loaded in profile panel
// ══════════════════════════════════════════════════════════════

const BP_HISTORY_PAGE = 10;
let _historyBpId = null;
let _historyOffset = 0;
let _historyHasMore = false;

function initBpHistoryPanel() {
  const toggleBtn = document.getElementById('bp-history-toggle');
  if (!toggleBtn) return;
  toggleBtn.addEventListener('click', () => {
    const body    = document.getElementById('bp-history-body');
    const section = document.getElementById('bp-history-section');
    const expanded = toggleBtn.getAttribute('aria-expanded') === 'true';
    if (!expanded) {
      // Open
      toggleBtn.setAttribute('aria-expanded', 'true');
      toggleBtn.textContent = 'Hide';
      body?.classList.remove('hidden');
      if (_historyBpId && body?.innerHTML === '') {
        _historyOffset = 0;
        fetchBpHistory(_historyBpId, false);
      }
    } else {
      toggleBtn.setAttribute('aria-expanded', 'false');
      toggleBtn.textContent = 'Show';
      body?.classList.add('hidden');
    }
  });
}

function openBpHistoryFor(bpId) {
  const section    = document.getElementById('bp-history-section');
  const body       = document.getElementById('bp-history-body');
  const toggleBtn  = document.getElementById('bp-history-toggle');

  if (!section) return;
  _historyBpId = bpId;
  _historyOffset = 0;

  section.classList.remove('hidden');
  if (body) body.innerHTML = '';
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.textContent = 'Show';
  }
  if (body) body.classList.add('hidden');
}

async function fetchBpHistory(bpId, append = false) {
  const body = document.getElementById('bp-history-body');
  if (!body) return;

  if (!append) {
    body.innerHTML = '<div class="bp-history-loading"><div class="admin-loading-spinner"></div></div>';
  }

  try {
    const { data, error, count } = await getSupabaseClient()
      .from('bp_change_logs')
      .select('*', { count: 'exact' })
      .eq('bp_id', bpId)
      .order('created_at', { ascending: false })
      .range(_historyOffset, _historyOffset + BP_HISTORY_PAGE - 1);

    if (error) {
      const missing = /does not exist|42P01/i.test(error.message);
      body.innerHTML = missing
        ? '<div class="bp-history-empty">History not available yet. Run the SQL setup script.</div>'
        : `<div class="bp-history-empty">Could not load history: ${escapeHTML(error.message)}</div>`;
      return;
    }

    if (!data || data.length === 0) {
      if (!append) body.innerHTML = '<div class="bp-history-empty">No modification history yet.</div>';
      return;
    }

    const rows = data.map(renderHistoryRow).join('');
    if (!append) body.innerHTML = rows;
    else body.insertAdjacentHTML('beforeend', rows);

    _historyHasMore = data.length === BP_HISTORY_PAGE;

    // Remove old "load more" if present
    body.querySelector('.bp-history-load-more')?.remove();

    if (_historyHasMore) {
      const more = document.createElement('button');
      more.className = 'bp-history-load-more';
      more.textContent = `Load more (${count - _historyOffset - data.length} remaining)`;
      more.addEventListener('click', () => {
        _historyOffset += BP_HISTORY_PAGE;
        fetchBpHistory(bpId, true);
        more.remove();
      });
      body.appendChild(more);
    }

  } catch(e) {
    body.innerHTML = `<div class="bp-history-empty">Error: ${escapeHTML(e.message)}</div>`;
  }
}

function renderHistoryRow(log) {
  const dt    = log.created_at ? new Date(log.created_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '—';
  const email = log.user_email || '—';
  const role  = log.user_role  || '';
  const action = log.action    || '—';
  const field  = log.field_name;
  const oldVal = log.old_value;
  const newVal = log.new_value;
  const isCreate = action === 'bp_created';
  const isDelete = action === 'bp_deleted';

  return `
    <div class="bp-history-row ${isCreate ? 'bp-history-create' : isDelete ? 'bp-history-delete' : ''}">
      <div class="bp-history-meta">
        <span class="bp-history-dt">${escapeHTML(dt)}</span>
        <span class="bp-history-email" title="${escapeHTML(email)}">${escapeHTML(email)}</span>
        ${role ? `<span class="bp-history-role role-${escapeHTML(role)}">${escapeHTML(role)}</span>` : ''}
      </div>
      ${isCreate ? '<div class="bp-history-change-label">Partner created</div>'
      : isDelete ? '<div class="bp-history-change-label">Partner deleted</div>'
      : field ? `
        <div class="bp-history-change-label">${escapeHTML(field)} changed</div>
        <div class="bp-history-values">
          ${oldVal != null ? `<div class="bp-history-old"><span>Before</span><strong>${escapeHTML(String(oldVal))}</strong></div>` : ''}
          ${newVal != null ? `<div class="bp-history-new"><span>After</span><strong>${escapeHTML(String(newVal))}</strong></div>` : ''}
        </div>` : `<div class="bp-history-change-label">${escapeHTML(formatAction(action))}</div>`}
    </div>
  `;
}

// ══════════════════════════════════════════════════════════════
//  ADMIN DESKTOP NOTIFICATIONS
// ══════════════════════════════════════════════════════════════

const ADMIN_NOTIF_KEY   = 'enensys-admin-notif-v1';
const ADMIN_NOTIF_THROTTLE = 8000; // ms between notifications
let _lastNotifTime = 0;
let _adminLogsRtChannel = null;

function isAdminNotifEnabled() {
  return localStorage.getItem(ADMIN_NOTIF_KEY) === 'true';
}

async function requestAdminNotifPermission() {
  if (!('Notification' in window)) {
    showToast('Browser notifications not supported.', 'info');
    return false;
  }
  if (Notification.permission === 'granted') {
    localStorage.setItem(ADMIN_NOTIF_KEY, 'true');
    showToast('Admin notifications enabled.', 'success');
    return true;
  }
  if (Notification.permission === 'denied') {
    showToast('Notifications blocked. Enable them in browser settings.', 'warn');
    return false;
  }
  const perm = await Notification.requestPermission();
  const granted = perm === 'granted';
  localStorage.setItem(ADMIN_NOTIF_KEY, granted ? 'true' : 'false');
  showToast(granted ? 'Admin notifications enabled.' : 'Notifications not granted.', granted ? 'success' : 'info');
  return granted;
}

function maybeSendAdminNotification(logEntry) {
  if (AUTH.role !== 'admin') return;
  if (!isAdminNotifEnabled()) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;

  const now = Date.now();
  if (now - _lastNotifTime < ADMIN_NOTIF_THROTTLE) return;
  _lastNotifTime = now;

  const action   = logEntry.action || '';
  const company  = logEntry.bp_name || logEntry.metadata?.company || '';
  const email    = logEntry.user_email || '';
  const field    = logEntry.field_name || '';
  const newVal   = logEntry.new_value  || '';

  let title = 'ENENSYS BP Update';
  let body  = '';

  if (action === 'bp_created') { title = 'ENENSYS · New BP'; body = `${email} created ${company}`; }
  else if (action === 'bp_deleted') { title = 'ENENSYS · BP Deleted'; body = `${email} deleted ${company}`; }
  else if (action === 'field_updated' && field) { body = `${email} updated ${company} — ${field}: ${newVal}`; }
  else if (action === 'role_changed') { title = 'ENENSYS · Role Changed'; body = logEntry.metadata ? JSON.stringify(logEntry.metadata) : ''; }
  else if (action === 'login_failed') { title = 'ENENSYS · Login Failed'; body = `Failed login attempt: ${logEntry.email || ''}`; }
  else return; // don't notify for routine actions

  try {
    const n = new Notification(title, {
      body: body.slice(0, 120),
      icon: document.getElementById('logo-img')?.src || '',
      tag:  'enensys-admin',
      silent: false,
    });
    setTimeout(() => n.close(), 6000);
  } catch(e) {
    console.warn('[Notif]', e.message);
  }
}

// ── Admin Realtime subscription for logs (admin only) ─────────
function startAdminLogsRealtime() {
  if (AUTH.role !== 'admin') return;
  if (_adminLogsRtChannel) return; // already subscribed

  try {
    const client = getSupabaseClient();
    _adminLogsRtChannel = client
      .channel('admin:bp_change_logs')
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'bp_change_logs' },
        payload => {
          try {
            const log = payload.new || {};
            maybeSendAdminNotification(log);
            // Refresh logs panel if open
            if (document.getElementById('logs-table-wrap')) {
              clearTimeout(_adminLogsRefreshTimer);
              _adminLogsRefreshTimer = setTimeout(() => {
                if (document.getElementById('logs-table-wrap')) {
                  _histLogsOffset = 0;
                  // only refresh if logs tab is actually visible
                  fetchAndRenderLogs(false);
                }
              }, 1200);
            }
          } catch(e) { console.warn('[AdminRT]', e.message); }
        }
      )
      .subscribe(status => {
        if (status === 'SUBSCRIBED') console.info('[AdminRT] bp_change_logs connected.');
      });
  } catch(e) {
    console.warn('[AdminRT] Could not start realtime:', e.message);
  }
}

let _adminLogsRefreshTimer = null;

function stopAdminLogsRealtime() {
  if (_adminLogsRtChannel) {
    try { getSupabaseClient().removeChannel(_adminLogsRtChannel); } catch(e) {}
    _adminLogsRtChannel = null;
  }
}

// ── Notifications toggle in admin badge area ──────────────────
function renderNotifToggle() {
  const existing = document.getElementById('admin-notif-toggle');
  if (existing || AUTH.role !== 'admin') return;
  const headerRight = document.querySelector('.header-right');
  if (!headerRight) return;
  const wrap = document.createElement('button');
  wrap.id = 'admin-notif-toggle';
  wrap.className = 'admin-notif-btn' + (isAdminNotifEnabled() ? ' active' : '');
  wrap.title = 'Admin notifications';
  wrap.setAttribute('aria-label', 'Toggle admin notifications');
  wrap.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`;
  // Insert before user-badge
  const badge = document.getElementById('user-badge');
  if (badge) headerRight.insertBefore(wrap, badge);
  else headerRight.insertBefore(wrap, headerRight.firstChild);
  wrap.addEventListener('click', async () => {
    if (isAdminNotifEnabled()) {
      localStorage.setItem(ADMIN_NOTIF_KEY, 'false');
      wrap.classList.remove('active');
      showToast('Admin notifications disabled.', 'info');
    } else {
      const ok = await requestAdminNotifPermission();
      if (ok) wrap.classList.add('active');
    }
  });
}

// ══════════════════════════════════════════════════════════════
//  PERFORMANCE FIXES
// ══════════════════════════════════════════════════════════════

// Debounced version of refreshAfterDataChange to prevent rapid redraws
let _refreshDebounceTimer = null;
function scheduleRefresh(delay = 80) {
  clearTimeout(_refreshDebounceTimer);
  _refreshDebounceTimer = setTimeout(() => refreshAfterDataChange({ source: 'scheduleRefresh' }), delay);
}

// Guard: prevent duplicate bindFilters calls
let _filtersBound = false;
const _origBindFilters = typeof bindFilters === 'function' ? bindFilters : null;

// Guard: prevent multiple initViewModeToggle calls
let _viewModeInit = false;

// ══════════════════════════════════════════════════════════════
//  HOOK INTO EXISTING FUNCTIONS
// ══════════════════════════════════════════════════════════════

// openPartnerProfile v2.4 override removed -- logic merged into original (v2.4.6)

// performSignOut v2.4 stub removed -- unified in v2.4.4

// ============================================================
//  PATCH v2.4.3 — Collaborative Refresh, Sync Status,
//                 Force Reconcile, Smart Polling
// ============================================================

// ── Sync state ────────────────────────────────────────────────
const SYNC = {
  lastRefreshAt:    null,   // Date of last successful data refresh
  isRefreshing:     false,  // Guard against concurrent refreshes
  isSaving:         false,  // True while a BP save/delete is in progress — blocks auto-refresh
  refreshCount:     0,      // Monotonic counter — detects superseded refreshes
  autoInterval:     null,   // setInterval handle for polling
  AUTO_INTERVAL_MS: 60000,  // 60 s — stable, not spammy
  STALE_THRESHOLD:  120000, // 2 min — tab-visibility stale threshold
};

// ── withTimeout(promise, ms) ──────────────────────────────────
// Rejects after `ms` milliseconds so a hung network call cannot
// block refreshAllData() past the timeout, preventing the watchdog
// from firing and kicking off an overlapping refresh loop.
function withTimeout(promise, ms, label) {
  const tag = label || 'Operation';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('[Timeout] ' + tag + ' did not complete within ' + ms + 'ms')),
      ms
    );
    Promise.resolve(promise).then(
      v  => { clearTimeout(timer); resolve(v); },
      e  => { clearTimeout(timer); reject(e); }
    );
  });
}

// ── safeRun(label, fn) ────────────────────────────────────────
// Calls fn() and swallows any thrown error so a non-critical UI
// rebuild step cannot prevent the finally block from running and
// releasing SYNC.isRefreshing.
function safeRun(label, fn) {
  try {
    fn();
  } catch (e) {
    console.warn('[Refresh] ' + label + ' threw (non-critical, continuing):', e.message);
  }
}

// ── Sync status display ───────────────────────────────────────
function setSyncStatus(state, label) {
  const dot   = document.getElementById('sync-dot');
  const el    = document.getElementById('sync-label');
  if (dot) dot.dataset.state = state; // 'synced' | 'updating' | 'error'
  if (el)  el.textContent = label;
}

function updateSyncTimestamp() {
  SYNC.lastRefreshAt = new Date();
  setSyncStatus('synced', 'Synced');
}

// ── Core full-app data refresh (no page reload) — v2.5.6 ──────
//
// Loop-prevention design:
//  • SYNC.isRefreshing — blocks concurrent re-entry.
//  • SYNC.isSaving — auto-poll/visibility skips when a BP save is running.
//  • SYNC.refreshCount — monotonic ID; each refresh checks it hasn't
//    been superseded (e.g. watchdog fired + new refresh started while
//    the old await was still pending).
//  • withTimeout(sbLoadPartners(), 15000) — hard-kills hung Supabase
//    fetches at 15 s so the try/catch/finally always completes cleanly.
//  • safeRun() — isolates every non-critical UI step so a thrown error
//    in markers / GeoLayer / stats cannot skip the finally block.
//  • Watchdog at 25 s as last-resort safety net; in normal operation
//    withTimeout(15 s) fires first and the watchdog never triggers.
//    When it does it ONLY resets UI state, never starts a new refresh.
async function refreshAllData({ silent = false, source = 'manual' } = {}) {
  if (SYNC.isRefreshing) {
    console.info('[Refresh] Already in progress — skipping. Source:', source);
    return;
  }

  SYNC.isRefreshing = true;
  const _id = ++SYNC.refreshCount; // this refresh's unique ID

  const refreshBtn = document.getElementById('refresh-data-btn');
  const icon       = document.getElementById('refresh-icon');

  // Shared UI reset — called from both watchdog and finally
  function _resetUI() {
    if (refreshBtn) refreshBtn.disabled = false;
    if (icon)       icon.classList.remove('spin');
  }

  if (!silent) setSyncStatus('updating', 'Updating...');
  if (refreshBtn) refreshBtn.disabled = true;
  if (icon)       icon.classList.add('spin');

  // Last-resort watchdog — fires at 25 s.
  // withTimeout(15 s) should always fire first; this is the parachute.
  // Does NOT start a new refresh — only resets UI state.
  const _watchdog = setTimeout(() => {
    if (!SYNC.isRefreshing || SYNC.refreshCount !== _id) return;
    console.warn('[Refresh] Watchdog fired for refresh #' + _id + ' — UI reset only, no new refresh started.');
    SYNC.isRefreshing = false;
    _resetUI();
    setSyncStatus('error', 'Sync timeout');
    if (!silent) showToast('Refresh timed out. Check connection.', 'warn');
  }, 25000);

  try {
    console.info('[Sync] refresh start source:', source, '| refresh #' + _id);

    // ── Step 1: Load partners — hard 15 s timeout ─────────────
    // SAFE REFRESH: load into temp variable first.
    // STATE.partners is only replaced when we have valid fresh data.
    // If Supabase fails, existing markers + state remain intact.
    const fresh = await withTimeout(sbLoadPartners(), 15000, 'sbLoadPartners');
    if (!Array.isArray(fresh)) throw new Error('sbLoadPartners returned non-array');

    // If a newer refresh started while we were awaiting (watchdog fired
    // + auto-poll kicked in), abort gracefully without overwriting state.
    if (SYNC.refreshCount !== _id) {
      console.warn('[Sync] refresh #' + _id + ' superseded by refresh #' + SYNC.refreshCount + ' — aborting.');
      return;
    }

    // Safe to commit — we have valid data
    STATE.partners = fresh;
    console.info('[Sync] refresh success — partners loaded:', fresh.length);

    // ── Step 2: Non-destructive marker reconcile ───────────────
    // reconcileMarkers only adds/removes/updates individual markers —
    // the map is NEVER blank during this step.
    // Then sync the filtered list and stats without touching markers.
    safeRun('buildPresentCountries', () => buildPresentCountries(STATE.partners));
    safeRun('buildGeoLayer',         () => { if (STATE.geoData) buildGeoLayer(STATE.geoData); });
    safeRun('syncKeyAccounts',       () => syncKeyAccountsFromPartners(STATE.partners));
    safeRun('populateFilters',       () => populateFilters(STATE.partners));
    safeRun('reconcileMarkers',      () => {
      const display = filterPartners(STATE.partners, STATE.filters);
      reconcileMarkers(display, 'refreshAllData');
    });
    safeRun('filterAndRender',       () => {
      STATE.filtered = filterPartners(STATE.partners, STATE.filters);
      renderPartnerList(STATE.filtered);
      updateStats(STATE.filtered);
      syncActiveFilterStyles();
    });
    safeRun('drawHqMarker',          () => drawHqMarker());
    safeRun('persistPartners',       () => persistPartners());

    // ── Step 3: Update open BP profile if data changed ────────
    if (STATE.selectedPartnerId) {
      safeRun('renderPartnerProfile', () => {
        const p = STATE.partners.find(p => p.id === STATE.selectedPartnerId);
        if (p) renderPartnerProfile(p);
      });
    }

    // ── Step 4: Admin logs — fire-and-forget, never awaited ───
    // Cannot block refresh completion regardless of Supabase speed.
    if (AUTH.role === 'admin' && document.getElementById('logs-table-wrap')) {
      try { logsOffset = 0; fetchAndRenderLogs(false); } catch (_) {}
    }

    updateSyncTimestamp();
    if (!silent) showToast('Data refreshed.', 'success');
    console.info('[Sync] refresh #' + _id + ' completed.');

  } catch (e) {
    console.error('[Sync] refresh failed, keeping existing state —', e.message);
    setSyncStatus('error', 'Sync delayed');
    if (!silent) showToast('Sync delayed: ' + e.message, 'warn');
  } finally {
    clearTimeout(_watchdog);
    // Only release the lock if we're still the active refresh.
    // If superseded, the newer refresh manages its own lock.
    if (SYNC.refreshCount === _id) {
      SYNC.isRefreshing = false;
      _resetUI();
    }
  }
}

// ── Force full marker reconciliation ─────────────────────────
function forceMarkerReconcile() {
  console.info('[Markers] Force reconcile triggered.');
  buildPresentCountries(STATE.partners);
  if (STATE.geoData) buildGeoLayer(STATE.geoData);
  const display = filterPartners(STATE.partners, STATE.filters);
  reconcileMarkers(display, 'forceMarkerReconcile');
  STATE.filtered = display;
  renderPartnerList(STATE.filtered);
  updateStats(STATE.filtered);
  syncActiveFilterStyles();
  drawHqMarker();
}

// ── Diagnostic: inspect a single partner's marker state ───────
// Usage in browser console: debugPartnerMarker('partner-uuid-here')
// or: debugPartnerMarker() to list all partners with their marker status
window.debugPartnerMarker = function debugPartnerMarker(partnerId) {
  const check = (p) => {
    let lat = parseFloat(p.latitude);
    let lng = parseFloat(p.longitude);
    const coordsValid = Number.isFinite(lat) && Number.isFinite(lng);
    const marker = STATE.markers.find(m => m.partnerData?.id === p.id);
    const filtered = STATE.filtered.some(f => f.id === p.id);
    let coordSource = coordsValid ? 'direct' : 'none';
    if (!coordsValid) {
      const city = findCityCoordinates(p.city, p.country);
      if (city) { coordSource = 'city-fallback'; lat = city.latitude; lng = city.longitude; }
      else {
        const country = findCountryCoordinates(p.country);
        if (country) { coordSource = 'country-fallback'; lat = country.latitude; lng = country.longitude; }
      }
    }
    return {
      id:           p.id,
      companyName:  p.companyName,
      country:      p.country,
      city:         p.city,
      latitude:     p.latitude,
      longitude:    p.longitude,
      coordsValid:  coordsValid || coordSource !== 'none',
      coordSource,
      resolvedLat:  lat,
      resolvedLng:  lng,
      inFilteredList: filtered,
      markerExists: !!marker,
      markerLatLng: marker ? marker.getLatLng() : null,
    };
  };

  if (partnerId) {
    const p = STATE.partners.find(p => p.id === partnerId || p.companyName === partnerId);
    if (!p) { console.warn('[debugPartnerMarker] Not found:', partnerId); return; }
    const info = check(p);
    info.inRegistry = !!STATE.markersByPartnerId[p.id];
    console.table([info]);
    return info;
  }

  // No ID supplied — print all partners with marker status
  const rows = STATE.partners.map(p => {
    const r = check(p);
    r.inRegistry = !!STATE.markersByPartnerId[p.id];
    return r;
  });
  const missing = rows.filter(r => !r.markerExists);
  const registrySize = Object.keys(STATE.markersByPartnerId).length;
  console.info('[debugPartnerMarker] Total partners:', rows.length,
               '| With marker:', rows.length - missing.length,
               '| Missing marker:', missing.length,
               '| Registry size:', registrySize);
  if (registrySize !== rows.length - missing.length) {
    console.warn('[Markers] registry size:', registrySize, '≠ actual markers:', rows.length - missing.length, '— possible duplicate or stale entry');
  }
  if (missing.length) {
    console.warn('[debugPartnerMarker] Partners without markers:');
    console.table(missing);
  }
  return rows;
};

// ── Smart polling (stable alternative / complement to realtime) ─
function startSmartPolling() {
  stopSmartPolling(); // clear any existing interval first
  SYNC.autoInterval = setInterval(async () => {
    // Skip if tab hidden or user logged out
    if (document.hidden) return;
    if (!AUTH.user) return;
    // Skip if a refresh is already in progress (e.g. realtime or manual)
    if (SYNC.isRefreshing) {
      console.info('[Sync] Poll tick skipped — refresh already running.');
      return;
    }
    // Skip while a BP save/delete is in progress — never interrupt a save
    if (SYNC.isSaving) {
      console.info('[Sync] Poll tick skipped — save/delete in progress.');
      return;
    }
    // Cooldown: skip if a refresh completed very recently (< 30 s ago)
    // Prevents double-fire when visibility refresh and poll tick coincide.
    if (SYNC.lastRefreshAt && Date.now() - SYNC.lastRefreshAt.getTime() < 30000) {
      console.info('[Sync] Poll tick skipped — data refreshed < 30 s ago.');
      return;
    }
    await refreshAllData({ silent: true, source: 'auto-poll' });
  }, SYNC.AUTO_INTERVAL_MS);
  console.info('[Sync] Auto-poll started. Interval:', SYNC.AUTO_INTERVAL_MS / 1000 + 's');
}

function stopSmartPolling() {
  if (SYNC.autoInterval) {
    clearInterval(SYNC.autoInterval);
    SYNC.autoInterval = null;
  }
}

// ── Refresh button binding ────────────────────────────────────
function initRefreshButton() {
  const btn = document.getElementById('refresh-data-btn');
  if (!btn || btn.dataset.bound) return;
  btn.dataset.bound = '1';
  btn.addEventListener('click', () => refreshAllData({ silent: false, source: 'button' }));
}

// scheduleRealtimeRefresh — defined once at the top of the file.
// 800ms debounce → refreshAllData({ silent: true, source: 'realtime' }).
// Duplicate declaration removed (v2.5.3) — duplicate function declarations
// shadow each other via JS hoisting and cause diagnostic confusion.

// ── Page visibility: refresh when tab becomes visible again ───
function initVisibilityRefresh() {
  if (document.visibilityState !== undefined) {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;          // tab is going hidden, not visible
      if (!AUTH.user) return;              // not logged in
      if (SYNC.isRefreshing) return;       // a refresh is already running — don't stack
      if (SYNC.isSaving) return;           // a BP save/delete is in progress — never interrupt
      if (!SYNC.lastRefreshAt) return;     // no previous refresh to compare against
      // Skip if a modal/editor is open — user is mid-action, a refresh would be jarring
      if (document.getElementById('admin-panel-overlay')) return;
      if (document.getElementById('partner-editor') &&
          !document.getElementById('partner-editor').classList.contains('hidden')) return;
      const stale = Date.now() - SYNC.lastRefreshAt.getTime() > SYNC.STALE_THRESHOLD;
      if (stale) {
        console.info('[Sync] Tab visible again, data stale — refreshing. Source: visibility');
        refreshAllData({ silent: true, source: 'visibility' });
      }
    });
  }
}

// ── Extend performSignOut to stop polling ─────────────────────
// performSignOut v2.4.3 stub removed -- unified in v2.4.4

// ── Validate BP before saving (ensure coords present) ─────────
function validateBpCoordinates(partner) {
  const lat = Number(partner.latitude);
  const lng = Number(partner.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lng)) return true;

  // Try fallbacks
  const city    = findCityCoordinates(partner.city, partner.country);
  const country = city || findCountryCoordinates(partner.country);
  if (country) {
    partner.latitude  = country.latitude;
    partner.longitude = country.longitude;
    console.info('[Validate] Applied fallback coords for', partner.companyName);
    return true;
  }
  return false;
}



// ============================================================
//  PATCH v2.4.4 — Freeze Prevention & Stuck Overlay Cleanup
// ============================================================

// Clear any stuck overlays/modals that may block the UI
function clearStuckOverlays() {
  const stuckIds = [
    'logout-modal', 'admin-confirm-modal', 'admin-panel-overlay',
    'auth-splash'
  ];
  stuckIds.forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.remove(); console.warn('[Safety] Removed stuck overlay:', id); }
  });

  // Reset any stuck opacity on #app
  const app = document.getElementById('app');
  if (app && app.style.opacity === '0' && app.style.display !== 'none') {
    app.style.opacity = '';
    app.style.transition = '';
    console.warn('[Safety] Reset stuck app opacity.');
  }

  // Close stuck Leaflet popup
  try { STATE.map?.closePopup(); } catch(e) {}
}

// Escape key global safety handler - clears stuck overlays
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') clearStuckOverlays();
}, { passive: true, capture: false });

// On any error, attempt to restore app usability
window.addEventListener('error', e => {
  console.error('[App Error]', e.message, 'at', e.filename, e.lineno);
  // Only auto-clear if app is visible but stuck
  const app = document.getElementById('app');
  if (app && app.style.opacity === '0') {
    setTimeout(() => {
      app.style.opacity = '';
      app.style.transition = '';
    }, 500);
  }
}, { passive: true });

