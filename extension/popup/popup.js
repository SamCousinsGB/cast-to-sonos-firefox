const $ = (id) => document.getElementById(id);

const QUALITY_INFO = {
  mono: { short: 'Mono · 96k', desc: '96 kbps MP3 · Lowest bandwidth & latency' },
  stereo: { short: 'Stereo · 192k', desc: '192 kbps MP3 · Balanced stereo' },
  hifi: { short: 'Hi-Fi · 320k', desc: '320 kbps MP3 · Crisp studio stereo' },
  lossless: { short: 'Lossless · WAV', desc: '1411 kbps WAV PCM · Uncompressed 44.1 kHz' },
};

const ui = {
  mainView: $('mainView'),
  settingsView: $('settingsView'),
  liveDot: $('liveDot'),
  refreshBtn: $('refreshBtn'),
  settingsBtn: $('settingsBtn'),
  backBtn: $('backBtn'),
  tabArtwork: $('tabArtwork'),
  eqOverlay: $('eqOverlay'),
  eqBar1: $('eqBar1'),
  eqBar2: $('eqBar2'),
  eqBar3: $('eqBar3'),
  tabTitle: $('tabTitle'),
  tabArtist: $('tabArtist'),
  switchTabBtn: $('switchTabBtn'),
  playPauseBtn: $('playPauseBtn'),
  playPauseIcon: $('playPauseIcon'),
  alertBanner: $('alertBanner'),
  offlineCard: $('offlineCard'),
  retryBridgeBtn: $('retryBridgeBtn'),
  mainControls: $('mainControls'),
  speakersHeader: $('speakersHeader'),
  selectAllBtn: $('selectAllBtn'),
  deviceList: $('deviceList'),
  castBtn: $('castBtn'),
  castBtnLabel: $('castBtnLabel'),
  sonosMuteBtn: $('sonosMuteBtn'),
  volIcon: $('volIcon'),
  volFill: $('volFill'),
  volumeSlider: $('volumeSlider'),
  volumeValue: $('volumeValue'),
  // Settings Sheet
  settingsQualityCaption: $('settingsQualityCaption'),
  qualityGrid: $('qualityGrid'),
  qualityDesc: $('qualityDesc'),
  localMuteToggle: $('localMuteToggle'),
  frameSyncToggle: $('frameSyncToggle'),
  syncControls: $('syncControls'),
  syncDelaySlider: $('syncDelaySlider'),
  syncDelayValue: $('syncDelayValue'),
  measuredLatencyLabel: $('measuredLatencyLabel'),
  autoSyncBtn: $('autoSyncBtn'),
  dynamicColorsToggle: $('dynamicColorsToggle'),
  bridgeMetaLabel: $('bridgeMetaLabel'),
  bridgePortInput: $('bridgePortInput'),
  manualIpForm: $('manualIpForm'),
  manualIpInput: $('manualIpInput'),
  manualIpList: $('manualIpList'),
  resetBtn: $('resetBtn'),
};

let activeTab = null;
let tabMeta = null;
let extState = null;
let rooms = []; // Flat list of all visible Sonos rooms
let selectedRoomUuids = new Set();
let selectedQuality = 'hifi';
let sonosMuted = false;
let levelTimer = null;
let volumeDebounce = null;
let portDebounce = null;
let roomToggleBusy = false;

function showAlert(message, isError = false) {
  if (!message) {
    ui.alertBanner.classList.add('hidden');
    return;
  }
  ui.alertBanner.textContent = message;
  ui.alertBanner.classList.toggle('error', isError);
  ui.alertBanner.classList.remove('hidden');
}

function parseRgb(color) {
  if (!color) return null;
  const c = color.trim();
  if (c.startsWith('#') && (c.length === 7 || c.length === 4)) {
    let hex = c.slice(1);
    if (hex.length === 3) hex = hex.split('').map((ch) => ch + ch).join('');
    return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
  }
  const m = c.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return null;
}

function applyAmbientGlow(color) {
  if (extState?.settings?.dynamicColors === false) {
    document.documentElement.style.setProperty('--glow', 'rgba(255, 255, 255, 0.05)');
    return;
  }
  const rgb = parseRgb(color);
  if (!rgb) return;
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const sat = max > 0 ? (max - min) / max : 0;
  if (luma > 215 || luma < 40 || sat < 0.2) {
    document.documentElement.style.setProperty('--glow', 'rgba(255, 255, 255, 0.06)');
    return;
  }
  document.documentElement.style.setProperty('--glow', `rgba(${r}, ${g}, ${b}, 0.22)`);
}

function createSvgElement(tag, attrs = {}) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function makeSpeakerSvg() {
  const svg = createSvgElement('svg', {
    viewBox: '0 0 24 24',
    width: 15,
    height: 15,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  svg.append(
    createSvgElement('rect', { x: 5, y: 2, width: 14, height: 20, rx: 3 }),
    createSvgElement('circle', { cx: 12, cy: 14, r: 3.5 }),
    createSvgElement('line', { x1: 12, y1: 6.5, x2: 12.01, y2: 6.5 })
  );
  return svg;
}

function makeCheckSvg() {
  const svg = createSvgElement('svg', {
    viewBox: '0 0 24 24',
    width: 11,
    height: 11,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 3,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  svg.append(createSvgElement('polyline', { points: '20 6 9 17 4 12' }));
  return svg;
}

function setPlayPauseIcon(isPaused) {
  ui.playPauseIcon.replaceChildren();
  if (isPaused) {
    ui.playPauseIcon.appendChild(createSvgElement('polygon', { points: '7 4 20 12 7 20 7 4' }));
  } else {
    ui.playPauseIcon.append(
      createSvgElement('rect', { x: 6, y: 4, width: 4, height: 16, rx: 1.2 }),
      createSvgElement('rect', { x: 14, y: 4, width: 4, height: 16, rx: 1.2 })
    );
  }
}

function setVolumeBar(vol, muted) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(vol) || 0)));
  ui.volumeSlider.value = String(clamped);
  ui.volFill.style.width = `${muted ? 0 : clamped}%`;
  ui.volumeValue.textContent = muted ? 'Muted' : `${clamped}%`;
  ui.sonosMuteBtn.classList.toggle('muted', Boolean(muted));

  ui.volIcon.replaceChildren();
  ui.volIcon.appendChild(createSvgElement('polygon', { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' }));
  if (muted || clamped === 0) {
    ui.volIcon.append(
      createSvgElement('line', { x1: 22, y1: 9, x2: 16, y2: 15 }),
      createSvgElement('line', { x1: 16, y1: 9, x2: 22, y2: 15 })
    );
  } else {
    ui.volIcon.appendChild(createSvgElement('path', { d: 'M15.54 8.46a5 5 0 0 1 0 7.07' }));
    if (clamped > 45) {
      ui.volIcon.appendChild(createSvgElement('path', { d: 'M19.07 4.93a10 10 0 0 1 0 14.14' }));
    }
  }
}

/**
 * Extracts a flat room list from either `cachedRooms` or legacy `cachedGroups`.
 */
function normalizeRooms(rawRooms, rawGroups) {
  if (Array.isArray(rawRooms) && rawRooms.length > 0) {
    return rawRooms;
  }
  const flat = [];
  if (Array.isArray(rawGroups)) {
    for (const group of rawGroups) {
      for (const m of group.members || []) {
        flat.push({
          uuid: m.uuid || m.ip,
          name: m.name || group.name,
          ip: m.ip || group.coordinatorIp,
          groupId: group.id,
          coordinatorUuid: group.coordinatorUuid,
          coordinatorIp: group.coordinatorIp,
          isCoordinator: Boolean(m.isCoordinator),
          groupSize: (group.members || []).length || 1,
          volume: group.volume ?? 30,
          muted: Boolean(group.muted),
        });
      }
    }
  }
  flat.sort((a, b) => a.name.localeCompare(b.name));
  return flat;
}

function getSelectedRooms() {
  return rooms.filter((r) => selectedRoomUuids.has(r.uuid));
}

function reconcileSelectedRooms() {
  if (rooms.length === 0) {
    selectedRoomUuids.clear();
    return;
  }

  const validUuids = new Set(rooms.map((r) => r.uuid));

  // 1. If currently casting, reflect the live active Sonos rooms
  if (extState?.casting && extState.targetGroup) {
    const activeCoordUuid = extState.targetGroup.coordinatorUuid;
    const groupedOnCoord = rooms
      .filter((r) => r.coordinatorUuid === activeCoordUuid)
      .map((r) => r.uuid);
    const explicitUuids = (extState.targetGroup.members || [])
      .map((m) => m.uuid)
      .filter((u) => validUuids.has(u));
    const liveUuids = groupedOnCoord.length > 0 ? groupedOnCoord : explicitUuids;
    if (liveUuids.length > 0) {
      selectedRoomUuids = new Set(liveUuids);
      return;
    }
  }

  // 2. Keep any currently valid user selection
  for (const u of Array.from(selectedRoomUuids)) {
    if (!validUuids.has(u)) selectedRoomUuids.delete(u);
  }
  if (selectedRoomUuids.size > 0) return;

  // 3. Restore previously saved multi-room selection
  const saved = (extState?.settings?.selectedRoomUuids || []).filter((u) => validUuids.has(u));
  if (saved.length > 0) {
    selectedRoomUuids = new Set(saved);
    return;
  }

  // 4. If rooms are already grouped in Sonos app, select all members of the largest active group
  const groupedRoom = rooms.find((r) => (r.groupSize || 1) > 1);
  if (groupedRoom) {
    selectedRoomUuids = new Set(
      rooms.filter((r) => r.coordinatorUuid === groupedRoom.coordinatorUuid).map((r) => r.uuid)
    );
    return;
  }

  // 5. Default to first room
  selectedRoomUuids = new Set([rooms[0].uuid]);
}

function renderMetadata() {
  const meta = extState?.casting && extState.metadata ? extState.metadata : tabMeta;
  if (!meta) return;

  ui.tabTitle.textContent = meta.title || activeTab?.title || 'Current Tab';
  ui.tabArtist.textContent = meta.artist || 'Firefox';

  if (meta.artworkUrl) {
    ui.tabArtwork.src = meta.artworkUrl;
    ui.tabArtwork.onerror = () => {
      ui.tabArtwork.src = '../icons/icon.svg';
    };
  } else {
    ui.tabArtwork.src = '../icons/icon.svg';
  }

  applyAmbientGlow(meta.accentColor || tabMeta?.accentColor);

  if (meta.restricted && !extState?.casting) {
    showAlert('Switch to a media tab like YouTube or Twitch to cast.');
  } else if (meta.drmDetected || extState?.drmDetected) {
    showAlert('DRM-protected media cannot be captured in Firefox.');
  } else if (!extState?.lastError) {
    showAlert('');
  }
}

function syncVolumeFromSelection() {
  const picked = getSelectedRooms();
  if (picked.length === 0) return;
  const vol =
    extState?.casting && typeof extState?.liveVolume === 'number'
      ? extState.liveVolume
      : Math.round(picked.reduce((acc, r) => acc + (typeof r.volume === 'number' ? r.volume : 30), 0) / picked.length);
  sonosMuted =
    extState?.casting && typeof extState?.liveMuted === 'boolean'
      ? extState.liveMuted
      : picked.every((r) => Boolean(r.muted));
  setVolumeBar(vol, sonosMuted);
}

function renderRooms() {
  ui.deviceList.replaceChildren();
  reconcileSelectedRooms();

  const showMultiHeader = rooms.length > 1;
  ui.speakersHeader.classList.toggle('hidden', !showMultiHeader);
  if (showMultiHeader) {
    const allChecked = selectedRoomUuids.size === rooms.length;
    ui.selectAllBtn.textContent = allChecked ? 'All Selected' : 'Select All';
  }

  if (rooms.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No Sonos speakers found. Add a speaker IP in Settings if on another VLAN.';
    ui.deviceList.appendChild(empty);
    updateActionButtons();
    return;
  }

  for (const room of rooms) {
    const isSelected = selectedRoomUuids.has(room.uuid);
    const isLiveHere = Boolean(extState?.casting && isSelected);

    const btn = document.createElement('button');
    btn.className = `speaker-row${isSelected ? ' selected' : ''}${isLiveHere ? ' live' : ''}`;
    btn.type = 'button';

    const glyph = document.createElement('span');
    glyph.className = 'speaker-glyph';
    glyph.appendChild(makeSpeakerSvg());

    const textWrap = document.createElement('div');
    textWrap.className = 'speaker-text';

    const nameEl = document.createElement('div');
    nameEl.className = 'speaker-name';
    nameEl.textContent = room.name;
    textWrap.appendChild(nameEl);

    if (isLiveHere) {
      const subEl = document.createElement('div');
      subEl.className = 'speaker-sub';
      subEl.textContent = extState.paused ? 'Paused' : 'Playing from Firefox';
      textWrap.appendChild(subEl);
    } else if (extState?.casting) {
      const subEl = document.createElement('div');
      subEl.className = 'speaker-sub';
      subEl.textContent = 'Tap to join group';
      textWrap.appendChild(subEl);
    }

    const check = document.createElement('span');
    check.className = 'speaker-check';
    check.appendChild(makeCheckSvg());

    btn.append(glyph, textWrap, check);

    btn.addEventListener('click', () => handleRoomToggle(room));
    ui.deviceList.appendChild(btn);
  }

  syncVolumeFromSelection();
  updateActionButtons();
}

async function handleRoomToggle(room) {
  if (roomToggleBusy) return;
  const currentlySelected = selectedRoomUuids.has(room.uuid);

  if (extState?.casting) {
    // Live multi-room join / leave while casting!
    roomToggleBusy = true;
    showAlert('');
    try {
      const res = await browser.runtime.sendMessage({
        action: 'toggle_live_room',
        room,
        include: !currentlySelected,
      });
      if (res?.error) {
        showAlert(res.error, true);
      } else if (res) {
        extState = res;
        rooms = normalizeRooms(extState.cachedRooms, extState.cachedGroups);
        renderRooms();
      }
    } finally {
      roomToggleBusy = false;
    }
    return;
  }

  // Before casting: toggle multi-select checkmark (keep at least 1 speaker checked)
  if (currentlySelected) {
    if (selectedRoomUuids.size <= 1) return;
    selectedRoomUuids.delete(room.uuid);
  } else {
    selectedRoomUuids.add(room.uuid);
  }

  browser.runtime
    .sendMessage({ action: 'set_selected_rooms', roomUuids: Array.from(selectedRoomUuids) })
    .catch(() => {});
  renderRooms();
}

function updateActionButtons() {
  const isCasting = Boolean(extState?.casting);
  const picked = getSelectedRooms();
  const isRestricted = Boolean(tabMeta?.restricted);
  const castingDifferentTab =
    isCasting && activeTab && extState.tabId !== null && extState.tabId !== activeTab.id && !isRestricted;

  ui.liveDot.classList.toggle('hidden', !isCasting || Boolean(extState?.paused));
  ui.eqOverlay.classList.toggle('hidden', !isCasting || Boolean(extState?.paused));
  ui.playPauseBtn.classList.toggle('hidden', !isCasting);
  ui.switchTabBtn.classList.toggle('hidden', !castingDifferentTab);

  if (isCasting) {
    ui.castBtn.classList.remove('pill-primary');
    ui.castBtn.classList.add('pill-stop');
    ui.castBtn.disabled = false;
    ui.castBtnLabel.textContent = 'Stop Casting';
    setPlayPauseIcon(Boolean(extState.paused));
  } else {
    ui.castBtn.classList.remove('pill-stop');
    ui.castBtn.classList.add('pill-primary');
    ui.castBtn.disabled = picked.length === 0 || isRestricted;
    if (picked.length === 0) {
      ui.castBtnLabel.textContent = 'Select a Speaker';
    } else if (picked.length === 1) {
      ui.castBtnLabel.textContent = `Cast to ${picked[0].name}`;
    } else if (picked.length === rooms.length) {
      ui.castBtnLabel.textContent = 'Cast to All Speakers';
    } else {
      ui.castBtnLabel.textContent = `Cast to ${picked.length} Speakers`;
    }
  }
}

function updateSettingsUI() {
  const info = QUALITY_INFO[selectedQuality] || QUALITY_INFO.hifi;
  ui.settingsQualityCaption.textContent = info.short;
  ui.qualityDesc.textContent = info.desc;

  for (const btn of ui.qualityGrid.querySelectorAll('.seg-btn')) {
    btn.classList.toggle('active', btn.dataset.quality === selectedQuality);
  }

  ui.localMuteToggle.checked = extState?.muteLocalTab !== false;
  ui.dynamicColorsToggle.checked = extState?.settings?.dynamicColors !== false;

  const syncOn = Boolean(extState?.frameSyncEnabled);
  const delayMs = Number(extState?.frameSyncDelayMs ?? 2100);
  const estMs = Number(extState?.estimatedLatencyMs ?? 2000);
  ui.frameSyncToggle.checked = syncOn;
  ui.syncControls.classList.toggle('hidden', !syncOn);
  ui.syncDelaySlider.value = String(delayMs);
  ui.syncDelayValue.textContent = `${(delayMs / 1000).toFixed(2)}s`;
  ui.measuredLatencyLabel.textContent = `Estimated buffer: ${(estMs / 1000).toFixed(2)}s`;

  ui.bridgePortInput.value = String(extState?.settings?.bridgePort || 41900);
  if (extState?.bridgeConnected) {
    const lan = extState.bridgeInfo?.lanIp || '127.0.0.1';
    ui.bridgeMetaLabel.textContent = `Connected · ${lan}`;
  } else {
    ui.bridgeMetaLabel.textContent = 'Offline';
  }

  renderManualIps(extState?.settings?.manualIps || []);
}

function renderManualIps(ips) {
  ui.manualIpList.replaceChildren();
  for (const ip of ips) {
    const row = document.createElement('div');
    row.className = 'saved-ip-row';
    const text = document.createElement('span');
    text.textContent = ip;
    const remove = document.createElement('button');
    remove.className = 'link-btn danger-link';
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      await browser.runtime.sendMessage({ action: 'remove_manual_ip', ip });
      await loadAll(true);
    });
    row.append(text, remove);
    ui.manualIpList.appendChild(row);
  }
}

function startLevelPolling() {
  if (levelTimer) clearInterval(levelTimer);
  levelTimer = setInterval(async () => {
    if (!extState?.casting || extState?.paused) return;
    try {
      const res = await browser.runtime.sendMessage({ action: 'get_levels' });
      if (!res) return;
      const l = res.levels?.left || 0;
      const r = res.levels?.right || 0;
      const mid = (l + r) * 0.55;
      ui.eqBar1.style.height = `${Math.max(18, Math.round(l * 100))}%`;
      ui.eqBar2.style.height = `${Math.max(22, Math.round(mid * 100))}%`;
      ui.eqBar3.style.height = `${Math.max(18, Math.round(r * 100))}%`;
      if (res.estimatedLatencyMs) {
        extState.estimatedLatencyMs = res.estimatedLatencyMs;
        ui.measuredLatencyLabel.textContent = `Estimated buffer: ${(res.estimatedLatencyMs / 1000).toFixed(2)}s`;
      }
      if (res.drmDetected) {
        showAlert('DRM-protected media cannot be captured in Firefox.');
      }
    } catch {
      // popup closed
    }
  }, 110);
}

function openSettingsSheet(show) {
  ui.mainView.classList.toggle('hidden', show);
  ui.settingsView.classList.toggle('hidden', !show);
  ui.settingsView.setAttribute('aria-hidden', String(!show));
  if (show) updateSettingsUI();
}

async function loadAll(refreshDevices = false) {
  if (refreshDevices) ui.refreshBtn.classList.add('spinning');

  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  activeTab = tabs[0] || null;

  const [stateRes, metaRes] = await Promise.all([
    browser.runtime.sendMessage({ action: 'get_state' }),
    activeTab ? browser.runtime.sendMessage({ action: 'inspect_tab', tabId: activeTab.id }) : null,
  ]);

  extState = stateRes;
  tabMeta = metaRes;
  selectedQuality = extState?.quality || extState?.settings?.quality || 'hifi';

  renderMetadata();
  updateSettingsUI();

  if (!extState?.bridgeConnected) {
    ui.offlineCard.classList.remove('hidden');
    ui.mainControls.classList.add('hidden');
    ui.refreshBtn.classList.remove('spinning');
    return;
  }

  ui.offlineCard.classList.add('hidden');
  ui.mainControls.classList.remove('hidden');

  const cached = normalizeRooms(extState.cachedRooms, extState.cachedGroups);
  if (cached.length > 0) {
    rooms = cached;
    renderRooms();
  } else {
    updateActionButtons();
    const scanning = document.createElement('div');
    scanning.className = 'empty-state';
    scanning.textContent = 'Finding Sonos speakers…';
    ui.deviceList.replaceChildren(scanning);
  }

  if (extState.casting) {
    startLevelPolling();
  }

  if (refreshDevices || rooms.length === 0) {
    const disc = await browser.runtime.sendMessage({ action: 'discover_devices', refresh: true });
    if (disc) {
      rooms = normalizeRooms(disc.rooms, disc.groups);
      renderRooms();
    }
  }

  ui.refreshBtn.classList.remove('spinning');
}

// =========================================================================
// Event Handlers
// =========================================================================
ui.refreshBtn.addEventListener('click', () => loadAll(true));
ui.retryBridgeBtn.addEventListener('click', () => loadAll(true));
ui.settingsBtn.addEventListener('click', () => openSettingsSheet(true));
ui.backBtn.addEventListener('click', () => openSettingsSheet(false));

ui.selectAllBtn.addEventListener('click', async () => {
  if (rooms.length === 0 || roomToggleBusy) return;
  const allChecked = selectedRoomUuids.size === rooms.length;

  if (extState?.casting) {
    // Join all unjoined rooms live!
    if (allChecked) return;
    roomToggleBusy = true;
    try {
      for (const room of rooms) {
        if (!selectedRoomUuids.has(room.uuid)) {
          const res = await browser.runtime.sendMessage({
            action: 'toggle_live_room',
            room,
            include: true,
          });
          if (res && !res.error) extState = res;
        }
      }
      rooms = normalizeRooms(extState.cachedRooms, extState.cachedGroups);
      renderRooms();
    } finally {
      roomToggleBusy = false;
    }
    return;
  }

  selectedRoomUuids = allChecked ? new Set([rooms[0].uuid]) : new Set(rooms.map((r) => r.uuid));
  browser.runtime
    .sendMessage({ action: 'set_selected_rooms', roomUuids: Array.from(selectedRoomUuids) })
    .catch(() => {});
  renderRooms();
});

ui.castBtn.addEventListener('click', async () => {
  showAlert('');
  ui.castBtn.disabled = true;

  try {
    if (extState?.casting) {
      extState = await browser.runtime.sendMessage({ action: 'stop_cast' });
      renderRooms();
      updateActionButtons();
      return;
    }

    const picked = getSelectedRooms();
    if (picked.length === 0 || !activeTab) return;

    ui.castBtnLabel.textContent = picked.length > 1 ? 'Grouping & Connecting…' : 'Connecting…';
    const res = await browser.runtime.sendMessage({
      action: 'start_cast',
      tabId: activeTab.id,
      targetRooms: picked,
      quality: selectedQuality,
      muteLocalTab: ui.localMuteToggle.checked,
      frameSyncEnabled: ui.frameSyncToggle.checked,
      frameSyncDelayMs: Number(ui.syncDelaySlider.value),
    });

    if (res?.error) {
      showAlert(res.error, true);
      updateActionButtons();
      return;
    }

    extState = res;
    renderMetadata();
    renderRooms();
    updateSettingsUI();
    startLevelPolling();
  } catch (err) {
    showAlert(err.message || 'Could not start casting.', true);
    updateActionButtons();
  }
});

ui.switchTabBtn.addEventListener('click', async () => {
  const picked = getSelectedRooms();
  if (picked.length === 0 || !activeTab) return;
  ui.switchTabBtn.disabled = true;
  const res = await browser.runtime.sendMessage({
    action: 'start_cast',
    tabId: activeTab.id,
    targetRooms: picked,
    quality: selectedQuality,
    muteLocalTab: ui.localMuteToggle.checked,
    frameSyncEnabled: ui.frameSyncToggle.checked,
    frameSyncDelayMs: Number(ui.syncDelaySlider.value),
  });
  ui.switchTabBtn.disabled = false;
  if (res && !res.error) {
    extState = res;
    renderMetadata();
    renderRooms();
    updateSettingsUI();
    startLevelPolling();
  } else if (res?.error) {
    showAlert(res.error, true);
  }
});

ui.playPauseBtn.addEventListener('click', async () => {
  const command = extState?.paused ? 'play' : 'pause';
  const res = await browser.runtime.sendMessage({ action: 'transport', command });
  if (res && !res.error) {
    extState = res;
    renderRooms();
    updateActionButtons();
    if (!extState.paused) startLevelPolling();
  }
});

ui.volumeSlider.addEventListener('input', () => {
  const vol = Number(ui.volumeSlider.value);
  sonosMuted = false;
  setVolumeBar(vol, false);
  const picked = getSelectedRooms();
  for (const r of picked) r.volume = vol;

  clearTimeout(volumeDebounce);
  volumeDebounce = setTimeout(() => {
    browser.runtime.sendMessage({
      action: 'set_volume',
      coordinatorIp: extState?.casting ? extState.targetGroup?.coordinatorIp : picked[0]?.coordinatorIp,
      targetIps: picked.map((r) => r.ip),
      volume: vol,
      muted: false,
    });
  }, 55);
});

ui.sonosMuteBtn.addEventListener('click', async () => {
  sonosMuted = !sonosMuted;
  setVolumeBar(Number(ui.volumeSlider.value), sonosMuted);
  const picked = getSelectedRooms();
  await browser.runtime.sendMessage({
    action: 'set_volume',
    coordinatorIp: extState?.casting ? extState.targetGroup?.coordinatorIp : picked[0]?.coordinatorIp,
    targetIps: picked.map((r) => r.ip),
    muted: sonosMuted,
  });
});

// Settings Sheet Handlers
ui.qualityGrid.addEventListener('click', async (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  const next = btn.dataset.quality;
  if (next === selectedQuality) return;
  selectedQuality = next;
  updateSettingsUI();

  const res = await browser.runtime.sendMessage({ action: 'set_quality', quality: selectedQuality });
  if (res && !res.error) {
    extState = res;
    updateSettingsUI();
    updateActionButtons();
  } else if (res?.error) {
    showAlert(res.error, true);
  }
});

ui.localMuteToggle.addEventListener('change', async () => {
  const res = await browser.runtime.sendMessage({
    action: 'set_local_mute',
    muted: ui.localMuteToggle.checked,
  });
  if (res && !res.error) extState = res;
});

ui.frameSyncToggle.addEventListener('change', async () => {
  const enabled = ui.frameSyncToggle.checked;
  const delayMs = Number(ui.syncDelaySlider.value);
  ui.syncControls.classList.toggle('hidden', !enabled);
  const res = await browser.runtime.sendMessage({
    action: 'set_frame_sync',
    enabled,
    delayMs,
  });
  if (res && !res.error) extState = res;
});

ui.syncDelaySlider.addEventListener('input', () => {
  const delayMs = Number(ui.syncDelaySlider.value);
  ui.syncDelayValue.textContent = `${(delayMs / 1000).toFixed(2)}s`;
  browser.runtime.sendMessage({ action: 'update_frame_sync_delay', delayMs });
});

ui.autoSyncBtn.addEventListener('click', () => {
  const est = Math.max(0, Math.min(4500, Math.round((extState?.estimatedLatencyMs || 2000) / 50) * 50));
  ui.syncDelaySlider.value = String(est);
  ui.syncDelayValue.textContent = `${(est / 1000).toFixed(2)}s`;
  browser.runtime.sendMessage({ action: 'update_frame_sync_delay', delayMs: est });
});

ui.dynamicColorsToggle.addEventListener('change', async () => {
  const dynamicColors = ui.dynamicColorsToggle.checked;
  const settings = await browser.runtime.sendMessage({
    action: 'save_settings',
    settings: { dynamicColors },
  });
  if (extState) extState.settings = settings;
  applyAmbientGlow(tabMeta?.accentColor);
});

ui.bridgePortInput.addEventListener('input', () => {
  const port = Number(ui.bridgePortInput.value);
  if (port < 1024 || port > 65535) return;
  clearTimeout(portDebounce);
  portDebounce = setTimeout(async () => {
    await browser.runtime.sendMessage({
      action: 'save_settings',
      settings: { bridgePort: port },
    });
    loadAll(true);
  }, 450);
});

ui.manualIpForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const ip = ui.manualIpInput.value.trim();
  if (!ip) return;
  const res = await browser.runtime.sendMessage({ action: 'add_manual_ip', ip });
  if (res?.error) {
    showAlert(res.error, true);
    openSettingsSheet(false);
    return;
  }
  ui.manualIpInput.value = '';
  await loadAll(true);
  updateSettingsUI();
});

ui.resetBtn.addEventListener('click', async () => {
  await browser.runtime.sendMessage({ action: 'reset_all' });
  selectedRoomUuids.clear();
  await loadAll(true);
  openSettingsSheet(false);
});

window.addEventListener('unload', () => {
  if (levelTimer) clearInterval(levelTimer);
});

loadAll(false);
