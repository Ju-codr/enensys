<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ENENSYS · Business Partner Network</title>

  <!-- ── Leaflet CSS ── -->
  <link rel="stylesheet"
        href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"
        crossorigin="" />

  <!-- ── Leaflet MarkerCluster CSS ── -->
  <link rel="stylesheet"
        href="https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.css"
        crossorigin="" />
  <link rel="stylesheet"
        href="https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.Default.css"
        crossorigin="" />

  <!-- ── App CSS ── -->
  <link rel="stylesheet" href="style.css?v=1.7.4" />

  <!-- ── Animated arc dash keyframe (injected globally) ── -->
  <style>
    .leaflet-tooltip.hq-tooltip {
      background: rgba(10,18,10,0.9);
      border: 1px solid rgba(166,206,57,0.35);
      color: #A6CE39;
      font-family: 'JetBrains Mono', monospace;
      font-size: 10px;
      letter-spacing: 0.12em;
      border-radius: 4px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.5);
      white-space: nowrap;
    }
    .leaflet-tooltip.hq-tooltip::before { display: none; }
    /* Country BP labels - visible, positioned, styled */
    .leaflet-tooltip.country-bp-label {
      background: rgba(4, 10, 6, 0.93) !important;
      border: 1.5px solid rgba(166, 206, 57, 0.72) !important;
      border-radius: 6px !important;
      color: #F5FFE7 !important;
      font-family: 'Rajdhani', sans-serif !important;
      font-size: 13px !important;
      font-weight: 600 !important;
      letter-spacing: 0.05em !important;
      padding: 4px 10px !important;
      white-space: nowrap !important;
      box-shadow: 0 0 16px rgba(166, 206, 57, 0.35), 0 2px 8px rgba(0,0,0,0.75) !important;
      pointer-events: none !important;
      text-shadow: none !important;
    }
    .leaflet-tooltip.country-bp-label::before { display: none !important; }
    .leaflet-tooltip.country-bp-label .bp-count {
      color: #BFDF50;
      font-weight: 700;
      margin-left: 3px;
    }
    /* Country present glow effect via CSS filter */
    .country-present {
      filter: drop-shadow(0 0 6px rgba(166,206,57,0.5));
    }
    /* Marker clusters */
    .marker-cluster-custom .cluster-inner {
      background: linear-gradient(135deg, #A6CE39 0%, #7AA820 100%);
      border: 2.5px solid rgba(255,255,255,0.9);
      border-radius: 50%;
      color: #071007;
      font-family: 'Rajdhani', sans-serif;
      font-size: 15px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 0 0 3px rgba(166,206,57,0.3), 0 0 20px rgba(166,206,57,0.4);
      transition: transform 0.18s ease;
    }
    .marker-cluster-custom:hover .cluster-inner {
      transform: scale(1.12);
    }
  </style>
</head>

<body>

<!-- ══════════════════════════════════════════
     LOADING SCREEN
══════════════════════════════════════════ -->
<div id="loading-screen" role="status" aria-live="polite" aria-label="Loading ENENSYS Business Partner Network">
  <div class="loading-grid" aria-hidden="true"></div>
  <div class="loading-orbital" aria-hidden="true">
    <span class="loading-ring ring-outer"></span>
    <span class="loading-ring ring-inner"></span>
    <span class="loading-particle" style="--i:0"></span>
    <span class="loading-particle" style="--i:1"></span>
    <span class="loading-particle" style="--i:2"></span>
    <span class="loading-particle" style="--i:3"></span>
    <span class="loading-particle" style="--i:4"></span>
    <span class="loading-particle" style="--i:5"></span>
    <span class="loading-particle" style="--i:6"></span>
    <span class="loading-particle" style="--i:7"></span>
    <span class="loading-particle" style="--i:8"></span>
    <span class="loading-particle" style="--i:9"></span>
    <span class="loading-particle" style="--i:10"></span>
    <span class="loading-particle" style="--i:11"></span>
    <span class="loading-particle" style="--i:12"></span>
    <span class="loading-particle" style="--i:13"></span>
    <span class="loading-particle" style="--i:14"></span>
    <span class="loading-particle" style="--i:15"></span>
  </div>
  <div class="loading-logo-wrap">
    <img class="loading-logo-img" src="data:image/png;base64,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" alt="ENENSYS" />
    <div class="loading-tagline">Business Partner</div>
    <div class="loading-creator">Created by Justin André</div>
  </div>
  <div class="loading-bar-wrap" aria-hidden="true">
    <div class="loading-bar-fill"></div>
  </div>
  <div class="loading-progress" id="loading-percentage">0%</div>
  <div class="loading-status">Loading partner intelligence and world map...</div>
</div>


<!-- ══════════════════════════════════════════
     APP SHELL
══════════════════════════════════════════ -->
<div id="app">

  <!-- ── HEADER ── -->
  <header id="header" role="banner">
    <div class="header-left">
      <div id="logo-container">
        <img id="logo-img" src="data:image/png;base64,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" alt="ENENSYS" />
      </div>
      <div class="header-divider"></div>
      <div>
        <div class="header-title">Business Partner Network</div>
        <div class="header-subtitle">Business Partner Network · v2.4</div>
      </div>
    </div>

    <div class="header-center">
      <div class="pulse-dot" aria-hidden="true"></div>
      <span class="status-label">Live</span>
      <div class="sb-status" id="sb-status" title="Supabase cloud sync status" aria-label="Cloud sync status">
        <span class="sb-status-dot" id="sb-status-dot"></span>
        <span class="sb-status-label" id="sb-status-label">Connecting…</span>
      </div>
      <div class="sync-status" id="sync-status" title="Last sync time">
        <span class="sync-dot" id="sync-dot"></span>
        <span id="sync-label">Synced</span>
      </div>
    </div>

    <div class="header-right">
      <button id="admin-panel-btn" class="admin-panel-btn hidden" type="button" aria-label="Admin Panel" title="Admin Panel">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
        Admin
      </button>
      <button id="refresh-data-btn" class="refresh-data-btn" type="button" aria-label="Refresh data">
        <svg id="refresh-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        Refresh
      </button>
      <button id="toggle-sidebar-btn" aria-label="Toggle filters sidebar">
        <span class="toggle-icon" aria-hidden="true">◀</span>
        <span class="toggle-label">Filters</span>
      </button>
    </div>
  </header>


  <!-- ── SIDEBAR ── -->
  <aside id="sidebar" role="complementary" aria-label="Filters and partner list">

    <!-- Search -->
    <div class="sidebar-section">
      <div class="sidebar-section-title">Search</div>
      <div class="search-wrapper">
        <span class="search-icon" aria-hidden="true">⌕</span>
        <input type="search"
               id="search-input"
               placeholder="Company, country, city…"
               aria-label="Search partners"
               autocomplete="off"
               spellcheck="false" />
      </div>
    </div>

    <!-- Filters -->
    <div class="sidebar-section collapsible-section">
      <details id="filters-details" open>
        <summary class="sidebar-section-title">Filters</summary>
        <div class="filter-section-body">

      <div class="filter-group">
        <label class="filter-label" for="filter-region">Region</label>
        <select id="filter-region" class="filter-select" aria-label="Filter by region">
          <option value="">All regions</option>
        </select>
      </div>

      <div class="filter-group">
        <label class="filter-label" for="filter-country">Country</label>
        <select id="filter-country" class="filter-select" aria-label="Filter by country">
          <option value="">All countries</option>
        </select>
      </div>

      <div class="filter-group">
        <label class="filter-label" for="filter-type">Partner Type</label>
        <select id="filter-type" class="filter-select" aria-label="Filter by partner type">
          <option value="">All types</option>
        </select>
      </div>

      <div class="filter-group">
        <label class="filter-label" for="filter-sector">Sector</label>
        <select id="filter-sector" class="filter-select" aria-label="Filter by sector">
          <option value="">All sectors</option>
        </select>
      </div>

      <div class="filter-group">
        <div id="filter-solution-label" class="filter-label">ENENSYS Solution</div>
        <div class="checkbox-dropdown solution-filter" data-multiselect="filter-solutions">
          <button id="filter-solution-toggle"
                  class="dropdown-toggle filter-select"
                  type="button"
                  aria-haspopup="true"
                  aria-expanded="false"
                  aria-controls="filter-solution-menu">
            <span id="filter-solution-summary">All solutions</span>
          </button>
          <div id="filter-solution-menu" class="checkbox-menu searchable-menu hidden" role="group" aria-labelledby="filter-solution-label">
            <input id="filter-solution-search" class="dropdown-search" type="search" placeholder="Search products..." autocomplete="off" />
            <div id="filter-solution-options" class="checkbox-options"></div>
          </div>
        </div>
      </div>

      <div class="filter-group">
        <label class="filter-label" for="filter-status">Status</label>
        <select id="filter-status" class="filter-select" aria-label="Filter by status">
          <option value="">All statuses</option>
        </select>
      </div>

      <div class="filter-group">
        <label class="filter-label" for="filter-belt">Belt</label>
        <select id="filter-belt" class="filter-select" aria-label="Filter by belt">
          <option value="">All belts</option>
        </select>
      </div>

      <div class="filter-group">
        <label class="filter-label" for="filter-key-account">Key Account</label>
        <select id="filter-key-account" class="filter-select" aria-label="Filter by Key Account">
          <option value="">All Key Accounts</option>
        </select>
        <button id="manage-key-accounts-filter-btn" class="ghost-btn compact" type="button">Manage Key Accounts</button>
      </div>

      <div class="filter-group">
        <label class="filter-label" for="filter-budget-status">Budget Status</label>
        <select id="filter-budget-status" class="filter-select" aria-label="Filter by budget status">
          <option value="">All budget statuses</option>
        </select>
      </div>

      <div class="filter-group toggle-filter">
        <label class="filter-toggle-row" for="toggle-country-labels">
          <input id="toggle-country-labels" type="checkbox" checked />
          <span>Country labels</span>
        </label>
      </div>

      <div class="filter-group toggle-filter">
        <label class="filter-toggle-row" for="toggle-bp-markers">
          <input id="toggle-bp-markers" type="checkbox" checked />
          <span>Show BP Markers</span>
        </label>
      </div>

      <div class="filter-group toggle-filter">
        <label class="filter-toggle-row" for="toggle-performance-mode">
          <input id="toggle-performance-mode" type="checkbox" />
          <span>Performance mode</span>
        </label>
      </div>

      <button id="reset-filters-btn" aria-label="Reset all filters">↺ Reset Filters</button>
        </div>
      </details>
    </div>

    <!-- Partner List -->
    <div id="partner-list-section">
      <div class="partner-list-header">
        <span class="partner-list-title">Partners</span>
        <div class="partner-list-actions">
          <button id="import-partners-btn" class="icon-btn wide" type="button" aria-label="Import partners from JSON" title="Import JSON">Import</button>
          <input id="import-partners-input" class="visually-hidden" type="file" accept="application/json,.json" aria-label="Choose partners JSON file" />
          <button id="export-partners-btn" class="icon-btn wide" type="button" aria-label="Export partners JSON" title="Export JSON">Export</button>
          <button id="add-partner-btn" class="icon-btn primary" type="button" aria-label="Add partner" title="Add partner">+</button>
          <span id="partner-count-badge">0</span>
        </div>
      </div>
      <ul id="partner-list" role="listbox" aria-label="Partner list"></ul>
    </div>

  </aside>


  <!-- ── MAP ── -->
  <main id="map-container" role="main" aria-label="World map">
    <div id="map" aria-label="Interactive world map showing ENENSYS partner locations"></div>

    <!-- Vignette -->
    <div id="map-vignette" aria-hidden="true"></div>

    <!-- Corner badges -->
    <div class="map-corner tl" aria-hidden="true">
      <div class="corner-badge">
        <strong id="stat-countries-corner">—</strong> Countries · <strong id="stat-regions-corner">—</strong> Regions
      </div>
    </div>
    <div class="map-corner tr" aria-hidden="true">
      <div class="corner-badge">ENENSYS · Broadcast · Satellite · Telecom</div>
    </div>

    <aside id="bp-profile-panel" class="bp-profile-panel hidden" role="dialog" aria-modal="true" aria-labelledby="bp-profile-name" aria-label="Business partner profile">
      <div class="bp-profile-header">
        <div class="bp-profile-copy">
          <div id="bp-profile-kicker" class="bp-profile-kicker">Partner profile</div>
          <h2 id="bp-profile-name">Select a partner</h2>
          <div id="bp-profile-location" class="bp-profile-location">Click a marker to inspect BP details</div>
        </div>
        <div id="bp-profile-logo" class="bp-profile-logo" aria-hidden="true"></div>
        <button id="close-profile-btn" class="icon-btn" type="button" aria-label="Close partner profile">Close</button>
      </div>

      <div id="bp-profile-badges" class="bp-profile-badges"></div>
      <div id="bp-profile-metrics" class="bp-profile-metrics"></div>
      <div id="bp-profile-body" class="bp-profile-body"></div>
      <div id="bp-history-section" class="bp-history-section hidden">
        <div class="bp-history-header">
          <span class="bp-history-title">Modification History</span>
          <button class="bp-history-toggle-btn" id="bp-history-toggle" type="button" aria-expanded="false">Show</button>
        </div>
        <div id="bp-history-body" class="bp-history-body hidden"></div>
      </div>

      <div class="bp-profile-actions">
        <button id="profile-edit-btn" class="ghost-btn" type="button">Edit</button>
        <button id="profile-delete-btn" class="danger-btn" type="button">Delete</button>
        <button id="profile-close-action-btn" class="ghost-btn" type="button">Close</button>
      </div>
    </aside>

    <footer id="stats-bar" role="contentinfo" aria-label="Dashboard statistics">
      <div class="stat-item">
        <span class="stat-icon" aria-hidden="true">01</span>
        <div class="stat-content">
          <div class="stat-value" id="stat-total">-</div>
          <div class="stat-label">Total Partners</div>
        </div>
      </div>

      <div class="stat-item">
        <span class="stat-icon" aria-hidden="true">02</span>
        <div class="stat-content">
          <div class="stat-value" id="stat-countries">-</div>
          <div class="stat-label">Countries</div>
        </div>
      </div>

      <div class="stat-item">
        <span class="stat-icon" aria-hidden="true">03</span>
        <div class="stat-content">
          <div class="stat-value" id="stat-continents">-</div>
          <div class="stat-label">Regions</div>
        </div>
      </div>

      <div class="stat-item">
        <span class="stat-icon" aria-hidden="true">04</span>
        <div class="stat-content">
          <div class="stat-value" id="stat-strategic">-</div>
          <div class="stat-label">Strategic Partners</div>
        </div>
      </div>

      <div class="stat-item">
        <span class="stat-icon" aria-hidden="true">05</span>
        <div class="stat-content">
          <div class="stat-value" id="stat-active">-</div>
          <div class="stat-label">Active Partners</div>
        </div>
      </div>

      <div class="stat-item region-stat">
        <div class="stat-content">
          <div class="stat-value" id="stat-region-apac">-</div>
          <div class="stat-label">APAC</div>
        </div>
      </div>

      <div class="stat-item region-stat">
        <div class="stat-content">
          <div class="stat-value" id="stat-region-emea">-</div>
          <div class="stat-label">EMEA</div>
        </div>
      </div>

      <div class="stat-item region-stat">
        <div class="stat-content">
          <div class="stat-value" id="stat-region-latam">-</div>
          <div class="stat-label">LATAM</div>
        </div>
      </div>

      <div class="stat-item region-stat">
        <div class="stat-content">
          <div class="stat-value" id="stat-region-noam">-</div>
          <div class="stat-label">NOAM</div>
        </div>
      </div>
    </footer>
  </main>

  <section id="partner-editor" class="modal hidden" aria-hidden="true">
    <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="partner-editor-title">
      <div class="modal-header">
        <div>
          <div class="sidebar-section-title">Partner editor</div>
          <h2 id="partner-editor-title">Add business partner</h2>
        </div>
        <button id="close-editor-btn" class="icon-btn" type="button" aria-label="Close editor">Close</button>
      </div>

      <form id="partner-form" class="partner-form" novalidate>
        <input type="hidden" id="partner-id" />
        <div id="partner-form-error" class="form-message error hidden" role="alert"></div>

        <div class="editor-layout-toolbar" aria-label="Partner editor customization">
          <div>
            <div class="field-label">Editor fields</div>
            <p class="field-hint">Company Name and Country are locked. Every other default field can be removed.</p>
          </div>
          <div class="editor-layout-actions">
            <select id="add-default-field-select" class="editor-select" aria-label="Add removed default field">
              <option value="">Add removed field</option>
            </select>
            <button id="restore-editor-layout-btn" class="ghost-btn" type="button">Restore defaults</button>
          </div>
        </div>

        <section class="editor-section" data-editor-section="identity" aria-labelledby="identity-section-title">
          <div class="form-section-header">
            <div>
              <h3 id="identity-section-title">Identity</h3>
              <p class="field-hint">Core location and company fields.</p>
            </div>
          </div>
          <div class="editor-field-list">
            <div class="editor-field required" data-editor-field="companyName" data-editor-label="Company Name" data-editor-required="true">
              <label>
                Company name
                <input id="partner-company" required autocomplete="organization" />
              </label>
            </div>
            <div class="editor-field required" data-editor-field="country" data-editor-label="Country" data-editor-required="true">
              <label>
                Country
                <input id="partner-country" list="country-options" required autocomplete="country-name" aria-describedby="partner-country-help" />
                <datalist id="country-options"></datalist>
                <span id="partner-country-help" class="field-hint">Start typing to search countries from the current partner database.</span>
              </label>
            </div>
            <div class="editor-field" data-editor-field="city" data-editor-label="City">
              <label>
                City
                <input id="partner-city" list="city-options" autocomplete="address-level2" aria-describedby="partner-city-help geo-status" />
                <datalist id="city-options"></datalist>
                <span id="partner-city-help" class="field-hint">Pick a suggestion when available; coordinates are filled automatically.</span>
              </label>
            </div>
            <div class="editor-field" data-editor-field="region" data-editor-label="Region">
              <label>
                Region
                <select id="partner-region" class="editor-select">
                  <option>APAC</option>
                  <option>EMEA</option>
                  <option>LATAM</option>
                  <option>North America</option>
                </select>
              </label>
            </div>
            <div class="editor-field" data-editor-field="coordinates" data-editor-label="Coordinates">
              <details class="advanced-fields">
                <summary>Advanced coordinates</summary>
                <div class="form-grid two">
                  <label>
                    Latitude
                    <input id="partner-latitude" type="number" step="0.0001" inputmode="decimal" />
                  </label>
                  <label>
                    Longitude
                    <input id="partner-longitude" type="number" step="0.0001" inputmode="decimal" />
                  </label>
                </div>
              </details>
            </div>
          </div>
        </section>

        <div id="geo-status" class="form-message info" aria-live="polite">Coordinates will be resolved from country and city.</div>

        <section class="editor-section" data-editor-section="profile" aria-labelledby="profile-section-title">
          <div class="form-section-header">
            <div>
              <h3 id="profile-section-title">Profile</h3>
              <p class="field-hint">Partner classification and public profile details.</p>
            </div>
          </div>
          <div class="editor-field-list">
            <div class="editor-field" data-editor-field="partnerType" data-editor-label="Type">
              <label>
                Type
                <select id="partner-type" class="editor-select">
                  <option>Business Partner</option>
                  <option>Strategic Partner</option>
                  <option>Infrastructure Vendor</option>
                  <option>Agent</option>
                </select>
              </label>
            </div>
            <div class="editor-field" data-editor-field="sector" data-editor-label="Sector">
              <label>
                Sector
                <select id="partner-sector" class="editor-select">
                  <option>Broadcast</option>
                  <option>Telecom</option>
                  <option>Satellite</option>
                  <option>Infrastructure</option>
                  <option>Monitoring</option>
                  <option>Media</option>
                  <option>Other</option>
                </select>
              </label>
            </div>
            <div class="editor-field" data-editor-field="status" data-editor-label="Status">
              <label>
                Status
                <select id="partner-status" class="editor-select">
                  <option>Active</option>
                  <option>Prospect</option>
                  <option>Onboarding</option>
                  <option>Inactive</option>
                  <option>Archived</option>
                </select>
              </label>
            </div>
            <div class="editor-field" data-editor-field="logo" data-editor-label="Logo">
              <label>
                Logo
                <input id="partner-logo-url" type="url" placeholder="https://example.com/logo.svg" />
              </label>
              <div id="partner-logo-preview" class="partner-logo-preview" aria-hidden="true"><span>BP</span></div>
            </div>
            <div class="editor-field" data-editor-field="website" data-editor-label="Website">
              <label>
                Website
                <input id="partner-website" type="url" placeholder="https://..." />
              </label>
            </div>
          </div>
        </section>

        <section class="editor-section" data-editor-section="commercial" aria-labelledby="commercial-section-title">
          <div class="form-section-header">
            <div>
              <h3 id="commercial-section-title">Commercial</h3>
              <p class="field-hint">Revenue, ownership, Belt and Salesforce administration.</p>
            </div>
          </div>
          <div class="editor-field-list">
            <div class="editor-field" data-editor-field="owner" data-editor-label="Owner">
              <label>
                Owner / Sales
                <input id="partner-owner" placeholder="DMS, CPR..." />
              </label>
            </div>
            <div class="editor-field" data-editor-field="keyAccount" data-editor-label="Key Account">
              <label>
                Key Account
                <input id="partner-key-account" list="key-account-options" placeholder="Select or create a Key Account" />
                <datalist id="key-account-options"></datalist>
              </label>
              <button id="manage-key-accounts-btn" class="ghost-btn compact" type="button">Manage Key Accounts</button>
            </div>
            <div class="editor-field" data-editor-field="target" data-editor-label="Revenue Target">
              <label>
                Revenue target
                <span class="currency-input-wrap">
                  <input id="partner-target" type="number" min="0" step="0.01" inputmode="decimal" placeholder="150000" />
                  <span>EUR</span>
                </span>
              </label>
            </div>
            <div class="editor-field" data-editor-field="generatedSales" data-editor-label="Generated Sales">
              <label>
                Generated sales
                <span class="currency-input-wrap">
                  <input id="partner-generated-sales" type="number" min="0" step="0.01" inputmode="decimal" placeholder="65000" />
                  <span>EUR</span>
                </span>
              </label>
            </div>
            <div class="editor-field" data-editor-field="budgetStatus" data-editor-label="Budget Status">
              <label>
                Budget Status
                <select id="partner-budget-status" class="editor-select">
                  <option value="">Unset</option>
                  <option>OK</option>
                  <option>NOT OK</option>
                </select>
              </label>
            </div>
            <section class="revenue-section editor-field" data-editor-field="revenue" data-editor-label="Revenue" aria-labelledby="revenue-section-title">
              <div class="form-section-header">
                <div>
                  <h3 id="revenue-section-title">Yearly revenues</h3>
                  <p class="field-hint">Values are saved by real calendar year and formatted in EUR.</p>
                </div>
              </div>
              <div id="revenue-editor" class="revenue-editor"></div>
              <div class="revenue-add-row">
                <label>
                  Add year
                  <input id="partner-revenue-year" type="number" min="1900" step="1" placeholder="2027" inputmode="numeric" />
                </label>
                <button id="add-revenue-year-btn" class="ghost-btn" type="button">Add year</button>
              </div>
            </section>
            <div class="editor-field" data-editor-field="belt" data-editor-label="Belt">
              <label>
                Belt
                <select id="partner-belt" class="editor-select">
                  <option value="">No belt</option>
                  <option>Gold</option>
                  <option>Silver</option>
                  <option>White</option>
                </select>
              </label>
            </div>
            <div class="editor-field" data-editor-field="salesforceId" data-editor-label="Salesforce ID">
              <label>
                Salesforce ID
                <input id="partner-salesforce" placeholder="001..." />
              </label>
            </div>
          </div>
        </section>

        <section class="editor-section" data-editor-section="solutions" aria-labelledby="solutions-section-title">
          <div class="form-section-header">
            <div>
              <h3 id="solutions-section-title">Solutions</h3>
              <p class="field-hint">Search and select every relevant ENENSYS product.</p>
            </div>
          </div>
          <div class="editor-field-list">
            <div class="editor-field" data-editor-field="solutions" data-editor-label="Solutions">
              <div class="field-block">
                <div id="partner-solutions-label" class="field-label">ENENSYS solutions</div>
                <div class="checkbox-dropdown" data-multiselect="partner-solutions">
                  <button id="partner-solutions-toggle"
                          class="dropdown-toggle"
                          type="button"
                          aria-haspopup="true"
                          aria-expanded="false"
                          aria-controls="partner-solutions-menu">
                    <span id="partner-solutions-summary">Select solutions</span>
                  </button>
                  <div id="partner-solutions-menu" class="checkbox-menu searchable-menu hidden" role="group" aria-labelledby="partner-solutions-label">
                    <input id="partner-solutions-search" class="dropdown-search" type="search" placeholder="Search products..." autocomplete="off" />
                    <div id="partner-solutions-options" class="checkbox-options"></div>
                  </div>
                </div>
              </div>
            </div>
            <div class="editor-field" data-editor-field="products" data-editor-label="Products">
              <label>
                Products / projects
                <textarea id="partner-products" rows="2" placeholder="IPGuardX, StreamProbe, Vyper..."></textarea>
              </label>
            </div>
          </div>
        </section>

        <section class="editor-section" data-editor-section="keyPeople" aria-labelledby="key-people-section-title">
          <div class="form-section-header">
            <div>
              <h3 id="key-people-section-title">BP Key People</h3>
              <p class="field-hint">Main contacts for the Business Partner record.</p>
            </div>
          </div>
          <div id="key-people-editor" class="key-people-editor"></div>
          <button id="add-key-person-btn" class="ghost-btn" type="button">Add key person</button>
        </section>

        <section class="editor-section" data-editor-section="notes" aria-labelledby="notes-section-title">
          <div class="form-section-header">
            <div>
              <h3 id="notes-section-title">Notes</h3>
              <p class="field-hint">Internal partner notes.</p>
            </div>
          </div>
          <div class="editor-field-list">
            <div class="editor-field" data-editor-field="notes" data-editor-label="Notes">
              <label>
                Notes
                <textarea id="partner-notes" rows="2"></textarea>
              </label>
            </div>
          </div>
        </section>

        <section class="custom-fields-section" aria-labelledby="custom-fields-title">
          <div class="form-section-header">
            <div>
              <h3 id="custom-fields-title">Custom fields</h3>
              <p class="field-hint">Add or remove flexible business metrics such as employees, market share, or partnership start year.</p>
            </div>
          </div>
          <div id="custom-fields-editor" class="custom-fields-editor"></div>
          <button id="add-custom-field-btn" class="ghost-btn" type="button">Add field</button>
        </section>

        <section class="custom-sections-section" aria-labelledby="custom-sections-title">
          <div class="form-section-header">
            <div>
              <h3 id="custom-sections-title">Custom sections</h3>
              <p class="field-hint">Create additional sections with their own fields for partner-specific data models.</p>
            </div>
          </div>
          <div id="custom-sections-editor" class="custom-sections-editor"></div>
          <button id="add-custom-section-btn" class="ghost-btn" type="button">Add section</button>
        </section>

        <div class="form-actions">
          <button id="delete-partner-btn" class="danger-btn hidden" type="button">Delete</button>
          <button class="ghost-btn" type="button" id="cancel-editor-btn">Cancel</button>
          <button class="save-btn" type="submit">Save partner</button>
        </div>
      </form>
    </div>
  </section>


  <!-- ── STATS BAR ── -->
  <section id="key-account-manager" class="modal hidden" aria-hidden="true">
    <div class="modal-panel key-account-manager-panel" role="dialog" aria-modal="true" aria-labelledby="key-account-manager-title">
      <div class="modal-header">
        <div>
          <div class="sidebar-section-title">Global CRM data</div>
          <h2 id="key-account-manager-title">Manage Key Accounts</h2>
        </div>
        <button id="close-key-account-manager-btn" class="icon-btn" type="button" aria-label="Close Key Account manager">Close</button>
      </div>
      <div id="key-account-list" class="key-account-list"></div>
      <div class="key-account-add-row">
        <label>
          New Key Account
          <input id="new-key-account" list="key-account-options" placeholder="Company group, operator, strategic account..." />
        </label>
        <button id="add-key-account-btn" class="ghost-btn" type="button">Add</button>
      </div>
      <div class="form-actions">
        <button class="ghost-btn" type="button" id="cancel-key-account-manager-btn">Cancel</button>
        <button class="save-btn" type="button" id="save-key-account-manager-btn">Save Key Accounts</button>
      </div>
    </div>
  </section>
</div><!-- /#app -->


<!-- ══════════════════════════════════════════
     SCRIPTS
══════════════════════════════════════════ -->

<!-- TopoJSON client (needed for world-atlas GeoJSON conversion) -->
<script src="https://unpkg.com/topojson-client@3/dist/topojson-client.min.js" crossorigin=""></script>

<!-- Leaflet -->
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" crossorigin=""></script>

<!-- Leaflet MarkerCluster -->
<script src="https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js" crossorigin=""></script>

<!-- Supabase client -->
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2" crossorigin=""></script>

<!-- App -->
  <script src="script.js?v=1.8.0"></script>

<!-- Sync corner stat badges -->
<script>
  // After stats update, mirror to corner badge
  const _origSetText = window._origSetText;
  document.addEventListener('DOMContentLoaded', () => {
    const observer = new MutationObserver(() => {
      const c = document.getElementById('stat-countries');
      const reg = document.getElementById('stat-continents');
      const cc = document.getElementById('stat-countries-corner');
      const rc = document.getElementById('stat-regions-corner');
      if (c && cc) cc.textContent = c.textContent;
      if (reg && rc) rc.textContent = reg.textContent;
    });
    const c = document.getElementById('stat-countries');
    if (c) observer.observe(c, { childList: true, subtree: true, characterData: true });
  });
</script>

</body>
</html>
