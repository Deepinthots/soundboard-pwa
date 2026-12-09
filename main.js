
/*
  The Archives
  Automatic GitHub sound discovery
  Pitch Only + Pitch and Speed
*/

(() => {
  'use strict';

  const REPO_OWNER = 'Deepinthots';
  const REPO_NAME = 'soundboard-pwa';
  const SOUND_FOLDER = 'public/sounds';

  const API_URL =
    `https://api.github.com/repos/${REPO_OWNER}/` +
    `${REPO_NAME}/contents/${SOUND_FOLDER}?ref=main`;

  const SOUND_CACHE_KEY =
    'the-archives-sound-list-v1';

  const root = new URL('./', document.baseURI);
  const $ = id => document.getElementById(id);

  let sounds = [];

  let mode = 'pitch';
  let position = 0;

  let activeAudio = null;
  let activePlayer = null;
  let activeEffect = null;
  let activeRouting = null;
  let activeSound = null;
  let activeReverse = false;
  let echoLevel = 0;
  let voiceFilter = 'off';
  let overlapEnabled = false;
  let queueEnabled = false;
  const soundQueue = [];
  const pendingTails = new Set();
  const activeInstances = new Set();

  const VOLUME_STORAGE_KEY = 'archives-volume-level-v2';
  let volumeLevel = 50;
  let muted = false;
  try {
    const rawVol = localStorage.getItem(VOLUME_STORAGE_KEY);
    if (rawVol !== null) {
      const storedVol = Number(rawVol);
      if (Number.isFinite(storedVol)) volumeLevel = Math.max(0, Math.min(100, Math.round(storedVol)));
    }
  } catch (error) {
    console.warn('Volume preference unavailable:', error);
  }

  const FAVORITES_STORAGE_KEY = 'archives-favorites-v1';
  let favorites = new Set();
  try {
    const storedFavs = JSON.parse(localStorage.getItem(FAVORITES_STORAGE_KEY) || '[]');
    if (Array.isArray(storedFavs)) {
      favorites = new Set(storedFavs.filter(item => typeof item === 'string'));
    }
  } catch (error) {
    console.warn('Favorites unavailable:', error);
  }
  let filterMode = 'all';
  let sortMode = 'name';

  const PRESETS_STORAGE_KEY = 'archives-fx-presets-v1';
  let fxPresets = {};
  try {
    const storedPresets = JSON.parse(localStorage.getItem(PRESETS_STORAGE_KEY) || '{}');
    if (storedPresets && typeof storedPresets === 'object' && !Array.isArray(storedPresets)) {
      fxPresets = storedPresets;
    }
  } catch (error) {
    console.warn('Effect presets unavailable:', error);
  }

  const SEEN_SOUNDS_KEY = 'archives-seen-sounds-v1';
  const NEW_SOUNDS_KEY = 'archives-new-sounds-v1';
  let seenSounds = new Set();
  let newSounds = new Set();
  try {
    const storedSeen = JSON.parse(localStorage.getItem(SEEN_SOUNDS_KEY) || 'null');
    if (Array.isArray(storedSeen)) {
      seenSounds = new Set(storedSeen.filter(item => typeof item === 'string'));
    } else {
      const prevCached = JSON.parse(localStorage.getItem(SOUND_CACHE_KEY) || '[]');
      if (Array.isArray(prevCached)) {
        seenSounds = new Set(prevCached.map(f => String(f).replace(/\.mp3$/i, '')));
      }
    }
    const storedNew = JSON.parse(localStorage.getItem(NEW_SOUNDS_KEY) || '[]');
    if (Array.isArray(storedNew)) {
      newSounds = new Set(storedNew.filter(item => typeof item === 'string'));
    }
  } catch (error) {
    console.warn('New-sound tracking unavailable:', error);
  }

  const REVERB_STORAGE_KEY = 'archives-reverb-level-v1';
  let reverbLevel = 0;
  try {
    const stored = Number(localStorage.getItem(REVERB_STORAGE_KEY));
    if (Number.isFinite(stored)) reverbLevel = Math.max(0, Math.min(100, stored));
  } catch (error) {
    console.warn('Reverb preference unavailable:', error);
  }


  let sequence = 0;
  let statusTimer;
  let toneWarned = false;

  /*
    SITE-WIDE ANONYMOUS PLAY COUNTS
    Configure once by pasting your Apps Script /exec URL below.
    Works with regular sound buttons and numpad playback.
  */
  const STATS_API_URL = 'https://script.google.com/macros/s/AKfycbwqfMnwwdO4mRRa8ud1GtgHwkSsyfZdGXBBtQNAQJf5pAX2LHnuknW7pYScDjmUOruO/exec';
  const statsConfigured = /^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(STATS_API_URL);
  let sharedPlayCounts = {};
  let statsLoaded = false;
  let statsLoading = false;
  let statsRequestNumber = 0;

  // Submitting a POST with no-cors is required because Google Apps Script
  // does not provide CORS response headers. The opaque response cannot
  // confirm that Sheets actually saved the play. Check the sheet to verify.
  function recordPlay(sound) {
    if (!statsConfigured) return;
    const eventId = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    fetch(STATS_API_URL, {
      method: 'POST',
      mode: 'no-cors',
      keepalive: true,
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ sound: sound.name, eventId })
    }).catch(error => {
      console.warn('Anonymous play event could not be sent:', error);
    });
  }

  function currentStats() {
    const records = sounds.map(sound => ({
      name: sound.name,
      plays: sharedPlayCounts[sound.name] || 0
    }));
    // Also expose any deleted sounds that had previous plays.
    for (const [name, plays] of Object.entries(sharedPlayCounts)) {
      if (!records.some(item => item.name === name)) {
        records.push({ name, plays, removed: true });
      }
    }
    const sort = $('stats-sort')?.value || 'least';
    records.sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name);
      const difference = sort === 'most' ? b.plays - a.plays : a.plays - b.plays;
      return difference || a.name.localeCompare(b.name);
    });
    return records;
  }

  function renderStats() {
    const panel = $('archives-stats');
    if (!panel || panel.hidden) return;
    const summary = $('stats-summary');
    if (!statsConfigured) {
      summary.textContent = 'Setup required: paste your Google Apps Script /exec URL into main.js.';
      $('stats-rows').replaceChildren();
      return;
    }
    if (statsLoading && !statsLoaded) {
      summary.textContent = 'Loading shared play counts…';
      return;
    }
    if (!statsLoaded) {
      summary.textContent = 'Could not load shared play counts. Use Refresh to try again.';
      return;
    }
    const records = currentStats();
    const total = records.reduce((sum, item) => sum + item.plays, 0);
    const current = records.filter(item => !item.removed);
    const unused = current.filter(item => item.plays === 0).length;
    summary.textContent =
      `${total.toLocaleString()} plays across all visitors · ${current.length} current sounds · ${unused} never played`;
    const body = $('stats-rows');
    body.replaceChildren();
    for (const item of records) {
      const row = document.createElement('tr');
      const name = document.createElement('td');
      const plays = document.createElement('td');
      name.textContent = item.name + (item.removed ? ' (removed)' : '');
      plays.textContent = String(item.plays);
      row.append(name, plays);
      body.appendChild(row);
    }
  }

  function exportStatsCSV() {
    if (!statsLoaded) {
      showStatus('Load the shared statistics before exporting.');
      return;
    }
    const escapeCell = value => {
      let text = String(value);
      // Prevent names from being interpreted as spreadsheet formulas.
      if (/^\s*[=+\-@]/.test(text)) text = "'" + text;
      return '"' + text.replace(/"/g, '""') + '"';
    };
    const rows = [['Sound', 'Plays'], ...currentStats().map(item => [item.name, item.plays])];
    const csv = '\uFEFF' + rows.map(row => row.map(escapeCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'the-archives-sitewide-play-counts.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Google ContentService JSON is cross-origin, so use its documented
  // read-only JSONP mechanism. The callback is a fixed, validated name.
  function loadSharedStats() {
    if (!statsConfigured || statsLoading) {
      renderStats();
      return;
    }
    statsLoading = true;
    renderStats();
    const requestNumber = ++statsRequestNumber;
    const callbackName = '__archivesStatsCallback_' + requestNumber;
    const script = document.createElement('script');
    const url = new URL(STATS_API_URL);
    url.searchParams.set('prefix', callbackName);
    url.searchParams.set('_t', String(Date.now()));
    let finished = false;
    let timeout;

    function finish(ok) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      script.remove();
      delete window[callbackName];
      statsLoading = false;
      if (!ok) console.warn('Could not retrieve shared statistics from Apps Script.');
      renderStats();
      if (ok && sortMode === 'most-played') render();
    }

    window[callbackName] = response => {
      if (!response || response.ok !== true || !Array.isArray(response.sounds)) {
        finish(false);
        return;
      }
      const counts = {};
      for (const entry of response.sounds) {
        if (typeof entry.name === 'string' && Number.isSafeInteger(entry.plays) && entry.plays >= 0) {
          counts[entry.name] = entry.plays;
        }
      }
      sharedPlayCounts = counts;
      statsLoaded = true;
      finish(true);
    };

    script.onerror = () => finish(false);
    timeout = setTimeout(() => finish(false), 15000);
    script.src = url.href;
    document.head.appendChild(script);
  }

  function initStats() {
    if (statsConfigured) loadSharedStats();
    const panel = $('archives-stats');
    if (!panel) return;
    panel.hidden = new URLSearchParams(location.search).get('stats') !== '1';
    if (panel.hidden) return;
    $('stats-sort')?.addEventListener('change', renderStats);
    $('stats-export')?.addEventListener('click', exportStatsCSV);
    $('stats-refresh')?.addEventListener('click', loadSharedStats);
    $('stats-close')?.addEventListener('click', () => {
      panel.hidden = true;
      const url = new URL(location.href);
      url.searchParams.delete('stats');
      history.replaceState(null, '', url.href);
    });
  }

  /*
    SOUND DISCOVERY
  */

  function buildSound(filename) {
    const name = filename.replace(/\.mp3$/i, '');

    return {
      name,
      artist: 'Office',
      url: new URL(
        `public/sounds/${encodeURIComponent(filename)}`,
        root
      ).href
    };
  }

  function getSavedSounds() {
    try {
      const saved = JSON.parse(
        localStorage.getItem(SOUND_CACHE_KEY)
      );

      if (!Array.isArray(saved)) {
        return [];
      }

      return saved
        .filter(filename =>
          typeof filename === 'string' &&
          /\.mp3$/i.test(filename)
        )
        .map(buildSound);

    } catch (error) {
      console.warn(
        'Unable to read saved sound list:',
        error
      );

      return [];
    }
  }

  function saveSounds(filenames) {
    try {
      localStorage.setItem(
        SOUND_CACHE_KEY,
        JSON.stringify(filenames)
      );

    } catch (error) {
      console.warn(
        'Unable to save sound list:',
        error
      );
    }
  }

  async function discoverSounds() {
    try {
      const manifestUrl = new URL('public/api/sounds.json', root);
      manifestUrl.searchParams.set('_t', String(Date.now()));
      const manifestRes = await fetch(manifestUrl.href, { cache: 'no-store' });
      if (manifestRes.ok) {
        const manifest = await manifestRes.json();
        if (manifest && Array.isArray(manifest.files) && manifest.files.length > 0) {
          const filenames = manifest.files
            .map(item => {
              const raw = typeof item.mp3 === 'string' ? item.mp3.split('/').pop() : '';
              try { return decodeURIComponent(raw); } catch (_) { return raw; }
            })
            .filter(name => typeof name === 'string' && /\.mp3$/i.test(name));
          if (filenames.length > 0) {
            filenames.sort((a, b) =>
              a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
            );
            return filenames;
          }
        }
      }
    } catch (error) {
      console.warn('Static sound manifest unavailable, falling back to GitHub API:', error);
    }

    const response = await fetch(API_URL, {
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json'
      }
    });

    if (!response.ok) {
      throw new Error(
        `GitHub API returned HTTP ${response.status}`
      );
    }

    const data = await response.json();

    if (!Array.isArray(data)) {
      throw new Error(
        'GitHub returned an unexpected folder listing'
      );
    }

    const filenames = data
      .filter(item =>
        item.type === 'file' &&
        typeof item.name === 'string' &&
        /\.mp3$/i.test(item.name)
      )
      .map(item => item.name);

    filenames.sort((a, b) =>
      a.localeCompare(b, undefined, {
        numeric: true,
        sensitivity: 'base'
      })
    );

    return filenames;
  }

  async function loadSoundList() {
    // Show the saved collection immediately
    // while checking GitHub for current files.
    sounds = getSavedSounds();

    window.OFFICE_SOUNDS = sounds;

    render();

    try {
      const filenames = await discoverSounds();

      sounds = filenames.map(buildSound);

      window.OFFICE_SOUNDS = sounds;

      const discoveredNames = sounds.map(s => s.name);
      if (seenSounds.size === 0) {
        seenSounds = new Set(discoveredNames);
      } else {
        let added = false;
        for (const name of discoveredNames) {
          if (!seenSounds.has(name)) {
            seenSounds.add(name);
            newSounds.add(name);
            added = true;
          }
        }
        if (added) {
          try { localStorage.setItem(NEW_SOUNDS_KEY, JSON.stringify([...newSounds])); } catch (_) {}
        }
      }
      try { localStorage.setItem(SEEN_SOUNDS_KEY, JSON.stringify([...seenSounds])); } catch (_) {}

      // Replace the saved list only after
      // successful discovery.
      saveSounds(filenames);

      render();
      renderStats();

      console.info(
        `The Archives: loaded ${sounds.length} sounds`
      );

    } catch (error) {
      console.warn(
        'Automatic sound discovery failed:',
        error
      );

      if (sounds.length === 0) {
        showStatus(
          'Could not load sound list. Check connection.'
        );
      } else {
        console.info(
          'Using previously saved sound list.'
        );
      }
    }
  }

  /*
    STATUS MESSAGES
  */

  function showStatus(message) {
    const el = $('status');

    if (!el) return;

    el.textContent = message;
    el.className = 'status show';

    clearTimeout(statusTimer);

    statusTimer = setTimeout(() => {
      el.className = 'status';
    }, 5000);
  }

  /*
    PITCH SETTINGS
  */

  function rateFromPosition(p) {
    return p <= 0
      ? 1 + (p / 100) * 0.75
      : 1 + (p / 100) * 2;
  }

  function semitonesFromPosition(p) {
    return Math.round(p * 12 / 100);
  }

  /*
    AUDIO OUTPUT DEVICE SELECTION (Speakers / Headphones / Virtual Mic Cable)
  */

  const OUTPUT_SINK_STORAGE_KEY = 'archives-audio-sink-v1';
  let selectedSinkId = '';
  try {
    selectedSinkId = localStorage.getItem(OUTPUT_SINK_STORAGE_KEY) || '';
  } catch (_) {}

  let sinkStreamDest = null;
  let sinkBridgeAudio = null;
  let sinkAppliedContext = null;

  function getAudioDestination(context) {
    if (selectedSinkId && typeof context.setSinkId !== 'function' && sinkStreamDest && sinkAppliedContext === context) {
      return sinkStreamDest;
    }
    return context.destination;
  }

  async function applyAudioOutputSink(sinkId, persist = true) {
    selectedSinkId = sinkId || '';
    if (persist) {
      try { localStorage.setItem(OUTPUT_SINK_STORAGE_KEY, selectedSinkId); } catch (_) {}
    }

    for (const inst of activeInstances) {
      if (inst.audio && !inst.routing && typeof inst.audio.setSinkId === 'function') {
        try { await inst.audio.setSinkId(selectedSinkId); } catch (_) {}
      }
    }

    const context = window.Tone && Tone.getContext ? Tone.getContext().rawContext : null;
    if (!context) return;

    if (typeof context.setSinkId === 'function') {
      try {
        await context.setSinkId(selectedSinkId);
      } catch (err) {
        console.warn('AudioContext.setSinkId failed:', err);
        showStatus('Selected audio output device is unavailable; using system default.');
        selectedSinkId = '';
        const sel = $('audio-output-select');
        if (sel) sel.value = '';
      }
      return;
    }

    // Fallback for browsers with HTMLMediaElement.setSinkId but not AudioContext.setSinkId
    if (typeof HTMLMediaElement !== 'undefined' && typeof HTMLMediaElement.prototype.setSinkId === 'function') {
      if (!selectedSinkId) {
        if (sinkBridgeAudio) {
          try { sinkBridgeAudio.pause(); sinkBridgeAudio.srcObject = null; } catch (_) {}
        }
        return;
      }
      try {
        if (!sinkStreamDest || sinkAppliedContext !== context) {
          sinkStreamDest = context.createMediaStreamDestination();
          sinkAppliedContext = context;
        }
        if (!sinkBridgeAudio) {
          sinkBridgeAudio = new Audio();
          sinkBridgeAudio.autoplay = true;
        }
        if (sinkBridgeAudio.srcObject !== sinkStreamDest.stream) {
          sinkBridgeAudio.srcObject = sinkStreamDest.stream;
        }
        await sinkBridgeAudio.setSinkId(selectedSinkId);
        await sinkBridgeAudio.play().catch(() => {});
      } catch (err) {
        console.warn('MediaStream sink bridge failed:', err);
        showStatus('Could not switch output device in this browser.');
      }
    }
  }

  async function refreshAudioOutputDevices(requestPermission = false) {
    const sel = $('audio-output-select');
    const refreshBtn = $('audio-output-refresh');
    if (!sel) return;

    const sinkSupported = Boolean(
      navigator.mediaDevices?.enumerateDevices &&
      ((window.AudioContext && typeof AudioContext.prototype.setSinkId === 'function') ||
       (typeof HTMLMediaElement !== 'undefined' && typeof HTMLMediaElement.prototype.setSinkId === 'function'))
    );

    if (!sinkSupported) {
      sel.hidden = true;
      if (refreshBtn) refreshBtn.hidden = true;
      return;
    }

    try {
      if (requestPermission && navigator.mediaDevices.getUserMedia) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          stream.getTracks().forEach(t => t.stop());
        } catch (_) {
          showStatus('Allow microphone/audio permission to list all output devices (headphones, speakers, virtual cables).');
        }
      }

      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs = devices.filter(d => d.kind === 'audiooutput');

      sel.replaceChildren();
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = '🔊 Output: System Default';
      sel.appendChild(defOpt);

      let idx = 1;
      let hasUnlockedLabels = false;
      for (const d of outputs) {
        if (!d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') continue;
        if (d.label) hasUnlockedLabels = true;
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = `🔊 ${d.label || `Audio Output ${idx}`}`;
        sel.appendChild(opt);
        idx++;
      }

      if (selectedSinkId && [...sel.options].some(o => o.value === selectedSinkId)) {
        sel.value = selectedSinkId;
      } else if (selectedSinkId && hasUnlockedLabels) {
        selectedSinkId = '';
        sel.value = '';
      }

      if (refreshBtn) {
        refreshBtn.textContent = hasUnlockedLabels ? '↻ Outputs' : '🔓 List Outputs';
        refreshBtn.title = hasUnlockedLabels
          ? 'Refresh audio output devices (Speakers, Headphones, Virtual Mic Cable)'
          : 'Click to unlock and list all Speakers, Headphones, and Virtual Mic outputs';
      }
    } catch (err) {
      console.warn('Unable to enumerate audio outputs:', err);
    }
  }

  /*
    SHARED REVERB PROCESSING
    Uses the browser's native ConvolverNode after optional pitch shifting.
    Neither playback mode uses MP3 decodeAudioData().
  */

  let cachedImpulse = null;
  let cachedImpulseContext = null;

  function getReverbImpulse(context) {
    if (cachedImpulse && cachedImpulseContext === context) return cachedImpulse;
    const length = Math.ceil(context.sampleRate * 4.5);
    const buffer = context.createBuffer(2, length, context.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < length; i++) {
        const t = i / length;
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 1.6);
      }
    }
    cachedImpulse = buffer;
    cachedImpulseContext = context;
    return buffer;
  }

  function applyReverbLevel(routing) {
    if (!routing) return;
    const level = reverbLevel / 100;
    const now = routing.context.currentTime;
    routing.dry.gain.setTargetAtTime(1 - 0.78 * level, now, .015);
    routing.wet.gain.setTargetAtTime(Math.pow(level, 0.85), now, .015);
  }

  function applyEchoLevel(routing) {
    if (!routing) return;
    const level = echoLevel / 100;
    const now = routing.context.currentTime;
    // Bounded feedback: even at 100%, less than half the delayed signal
    // returns to the delay. The compressor also helps tame overlapping tails.
    routing.echoWet.gain.setTargetAtTime(0.65 * level, now, .015);
    routing.echoFeedback.gain.setTargetAtTime(0.38 * level, now, .015);
  }

  function effectiveVolume() {
    return muted ? 0 : volumeLevel / 100;
  }

  function applyVolumeLevel(routing) {
    if (!routing || !routing.output) return;
    const now = routing.context.currentTime;
    routing.output.gain.setTargetAtTime(0.83 * effectiveVolume(), now, .015);
  }

  function updateVolumeUI() {
    const shown = muted ? 0 : volumeLevel;
    if ($('volume-slider')) $('volume-slider').value = String(shown);
    const volInput = $('volume-value');
    if (volInput && document.activeElement !== volInput) volInput.value = `${shown}%`;
    if ($('volume-mute')) $('volume-mute').textContent = muted || volumeLevel === 0 ? 'Unmute' : 'Mute';
  }

  function setVolume(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return;
    volumeLevel = Math.max(0, Math.min(100, Math.round(parsed)));
    muted = volumeLevel === 0;
    updateVolumeUI();
    for (const inst of activeInstances) {
      if (inst.routing) applyVolumeLevel(inst.routing);
      else if (inst.audio) inst.audio.volume = effectiveVolume();
    }
    if (midiMasterGain && window.Tone && Tone.getContext) {
      const ctx = Tone.getContext().rawContext;
      midiMasterGain.gain.setTargetAtTime(0.65 * effectiveVolume(), ctx.currentTime, 0.015);
    }
    try { localStorage.setItem(VOLUME_STORAGE_KEY, String(volumeLevel)); }
    catch (_) { /* Settings still work without storage. */ }
  }

  function toggleMute() {
    if (muted || volumeLevel === 0) {
      muted = false;
      if (volumeLevel === 0) volumeLevel = 50;
    } else {
      muted = true;
    }
    updateVolumeUI();
    for (const inst of activeInstances) {
      if (inst.routing) applyVolumeLevel(inst.routing);
      else if (inst.audio) inst.audio.volume = effectiveVolume();
    }
    if (midiMasterGain && window.Tone && Tone.getContext) {
      const ctx = Tone.getContext().rawContext;
      midiMasterGain.gain.setTargetAtTime(0.65 * effectiveVolume(), ctx.currentTime, 0.015);
    }
  }

  function setReverb(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return;
    reverbLevel = Math.max(0, Math.min(100, Math.round(parsed)));
    if ($('reverb-slider')) $('reverb-slider').value = String(reverbLevel);
    const revInput = $('reverb-value');
    if (revInput && document.activeElement !== revInput) revInput.value = `${reverbLevel}%`;
    for (const inst of activeInstances) {
      if (inst.routing) applyReverbLevel(inst.routing);
    }
    try { localStorage.setItem(REVERB_STORAGE_KEY, String(reverbLevel)); }
    catch (_) { /* Settings still work without storage. */ }
  }

  function setEcho(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return;
    echoLevel = Math.max(0, Math.min(100, Math.round(parsed)));
    if ($('echo-slider')) $('echo-slider').value = String(echoLevel);
    const echoInput = $('echo-value');
    if (echoInput && document.activeElement !== echoInput) echoInput.value = `${echoLevel}%`;
    for (const inst of activeInstances) {
      if (inst.routing) applyEchoLevel(inst.routing);
    }
  }

  function setVoiceFilter(value) {
    if (!['off', 'wobble', 'chorus', 'underwater', 'tremolo', 'demon', 'funky', 'icecream'].includes(value)) return;
    voiceFilter = value;
    if ($('voice-filter')) $('voice-filter').value = value;
    // Rebuild the routing at the next play; avoids unsafe graph rewiring.
    // Changing the dropdown during playback restarts that clip with the new filter.
    if ((activeAudio || activePlayer) && activeSound && activeInstances.size <= 1) {
      play(activeSound, { reverse: activeReverse });
    }
  }

  function setOverlap(enabled) {
    overlapEnabled = Boolean(enabled);
    const btn = $('overlap-toggle');
    if (btn) btn.setAttribute('aria-pressed', String(overlapEnabled));
    if (overlapEnabled && queueEnabled) setQueue(false);
  }

  function setQueue(enabled) {
    queueEnabled = Boolean(enabled);
    const btn = $('queue-toggle');
    if (btn) btn.setAttribute('aria-pressed', String(queueEnabled));
    if (queueEnabled && overlapEnabled) setOverlap(false);
    if (!queueEnabled) {
      soundQueue.length = 0;
      updatePlayingUI();
    }
  }

  function setPlaybackLabel(name = 'Stopped') {
    if ($('playing-label')) $('playing-label').textContent = name;
  }

  function updatePlayingUI() {
    const playingNames = new Set();
    for (const inst of activeInstances) {
      if (inst.sound) playingNames.add(inst.sound.name);
    }
    const queueSuffix = soundQueue.length > 0 ? ` (+${soundQueue.length} queued)` : '';
    if (activeInstances.size === 0) {
      setPlaybackLabel('Stopped');
    } else if (activeInstances.size === 1) {
      const [only] = activeInstances;
      setPlaybackLabel((only.sound ? only.sound.name : 'Playing') + queueSuffix);
    } else {
      setPlaybackLabel(`${activeInstances.size} sounds playing${queueSuffix}`);
    }
    document.querySelectorAll('.sound-button[data-sound-name]').forEach(btn => {
      btn.classList.toggle('playing', playingNames.has(btn.dataset.soundName));
    });
  }

  function resetAllEffects() {
    setPosition(0);
    setReverb(0);
    setEcho(0);
    setVoiceFilter('off');
  }

  // Each audio instance has exactly one effects chain. Repeats reuse it.
  function makeAudioRouting(audio, pitchEffect = null, providedSource = null) {
    const context = Tone.getContext().rawContext;
    const nodes = [];
    const oscillators = [];
    const disposables = [];
    const node = (value) => { nodes.push(value); return value; };
    const toneNode = (value) => { disposables.push(value); return value; };
    const source = node(providedSource || context.createMediaElementSource(audio));
    let input = source;

    if (pitchEffect) {
      Tone.connect(source, pitchEffect);
      input = pitchEffect;
    }

    function connect(a, b) { Tone.connect(a, b); }

    // Gentle Wobble is the only optional voice filter in v1.0.
    // The original sound remains audible for clarity.
    if (voiceFilter === 'wobble') {
      // Gentle wow/flutter: ~2 ms delay modulation, blended with clean.
      const clean = node(context.createGain());
      clean.gain.value = 0.45;
      const vibrato = node(context.createDelay(0.05));
      vibrato.delayTime.value = 0.009;
      const lfo = context.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 4.1;
      const depth = node(context.createGain());
      depth.gain.value = 0.002;
      lfo.connect(depth); depth.connect(vibrato.delayTime);
      lfo.start(); oscillators.push(lfo);
      const warped = node(context.createGain());
      warped.gain.value = 0.55;
      const mix = node(context.createGain());
      connect(input, clean); clean.connect(mix);
      connect(input, vibrato); vibrato.connect(warped); warped.connect(mix);
      input = mix;
    } else if (voiceFilter === 'chorus') {
      const mix = node(context.createGain());
      const clean = node(context.createGain());
      clean.gain.value = 0.36;
      connect(input, clean); clean.connect(mix);

      const voices = [
        { delay: 0.014, rate: 0.65, depth: 0.0045, gain: 0.36, pan: -0.75 },
        { delay: 0.021, rate: 1.15, depth: 0.0055, gain: 0.36, pan: 0.75 },
        { delay: 0.029, rate: 0.85, depth: 0.006,  gain: 0.34, pan: -0.4 },
        { delay: 0.037, rate: 1.45, depth: 0.0065, gain: 0.34, pan: 0.4 },
        { delay: 0.046, rate: 0.52, depth: 0.007,  gain: 0.30, pan: 0.0 }
      ];
      for (const v of voices) {
        const d = node(context.createDelay(0.12));
        d.delayTime.value = v.delay;
        const lfo = context.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = v.rate;
        const depth = node(context.createGain());
        depth.gain.value = v.depth;
        lfo.connect(depth); depth.connect(d.delayTime);
        lfo.start(); oscillators.push(lfo);
        const vg = node(context.createGain());
        vg.gain.value = v.gain;
        connect(input, d); d.connect(vg);
        if (context.createStereoPanner) {
          const panner = node(context.createStereoPanner());
          panner.pan.value = v.pan;
          vg.connect(panner); panner.connect(mix);
        } else {
          vg.connect(mix);
        }
      }

      if (Tone.PitchShift) {
        const harmonies = [
          { pitch: 12,  delay: 0.024, gain: 0.28, pan: -0.55 },
          { pitch: -12, delay: 0.032, gain: 0.32, pan: 0.55 },
          { pitch: 7,   delay: 0.040, gain: 0.22, pan: 0.25 }
        ];
        for (const h of harmonies) {
          const ps = toneNode(new Tone.PitchShift({ pitch: h.pitch, wet: 1 }));
          const hd = node(context.createDelay(0.1));
          hd.delayTime.value = h.delay;
          const hg = node(context.createGain());
          hg.gain.value = h.gain;
          connect(input, ps); connect(ps, hd); hd.connect(hg);
          if (context.createStereoPanner) {
            const panner = node(context.createStereoPanner());
            panner.pan.value = h.pan;
            hg.connect(panner); panner.connect(mix);
          } else {
            hg.connect(mix);
          }
        }
      }
      input = mix;
    } else if (voiceFilter === 'underwater') {
      const lp1 = node(context.createBiquadFilter());
      lp1.type = 'lowpass';
      lp1.frequency.value = 420;
      lp1.Q.value = 2.4;
      const lp2 = node(context.createBiquadFilter());
      lp2.type = 'lowpass';
      lp2.frequency.value = 480;
      lp2.Q.value = 1.2;
      const lfo = context.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.65;
      const depth = node(context.createGain());
      depth.gain.value = 120;
      lfo.connect(depth); depth.connect(lp1.frequency);
      lfo.start(); oscillators.push(lfo);
      const boost = node(context.createGain());
      boost.gain.value = 1.35;
      connect(input, lp1);
      lp1.connect(lp2);
      lp2.connect(boost);
      input = boost;
    } else if (voiceFilter === 'tremolo') {
      const tremGain = node(context.createGain());
      tremGain.gain.value = 0.55;
      const lfo = context.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 9.5;
      const depth = node(context.createGain());
      depth.gain.value = 0.45;
      lfo.connect(depth); depth.connect(tremGain.gain);
      lfo.start(); oscillators.push(lfo);
      connect(input, tremGain);
      input = tremGain;
    } else if (voiceFilter === 'demon' && Tone.PitchShift) {
      const mix = node(context.createGain());
      const clean = node(context.createGain());
      clean.gain.value = 0.55;
      connect(input, clean);
      clean.connect(mix);

      const octDown = toneNode(new Tone.PitchShift({ pitch: -12, wet: 1 }));
      const octGain = node(context.createGain());
      octGain.gain.value = 0.85;
      connect(input, octDown);
      connect(octDown, octGain);
      octGain.connect(mix);

      const fifthDown = toneNode(new Tone.PitchShift({ pitch: -7, wet: 1 }));
      const fifthGain = node(context.createGain());
      fifthGain.gain.value = 0.4;
      connect(input, fifthDown);
      connect(fifthDown, fifthGain);
      fifthGain.connect(mix);

      const lowBoost = node(context.createBiquadFilter());
      lowBoost.type = 'lowshelf';
      lowBoost.frequency.value = 180;
      lowBoost.gain.value = 6;
      mix.connect(lowBoost);
      input = lowBoost;
    } else if (voiceFilter === 'funky' && Tone.AutoWah) {
      const wah = toneNode(new Tone.AutoWah({
        baseFrequency: 180,
        octaves: 5,
        sensitivity: -18,
        Q: 4,
        gain: 3,
        follower: 0.12
      }));
      connect(input, wah);
      input = wah;
    } else if (voiceFilter === 'icecream') {
      const hp = node(context.createBiquadFilter());
      hp.type = 'highpass';
      hp.frequency.value = 250;

      const horn = node(context.createBiquadFilter());
      horn.type = 'peaking';
      horn.frequency.value = 1900;
      horn.Q.value = 1.4;
      horn.gain.value = 4.5;

      const lp = node(context.createBiquadFilter());
      lp.type = 'lowpass';
      lp.Q.value = 0.85;

      const doppler = node(context.createDelay(0.4));
      const swell = node(context.createGain());
      const panner = context.createStereoPanner ? node(context.createStereoPanner()) : null;

      const schedulePassBy = (clipDur) => {
        const dur = Math.max(1.4, Math.min(clipDur || 3.4, 8.0));
        const t0 = context.currentTime + 0.005;
        const steps = 64;
        const d0 = 0.24;
        const maxR = Math.hypot(1, d0);

        const lpCurve = new Float32Array(steps);
        const delayCurve = new Float32Array(steps);
        const gainCurve = new Float32Array(steps);
        const panCurve = new Float32Array(steps);

        for (let i = 0; i < steps; i++) {
          const p = i / (steps - 1);
          const x = (p - 0.5) * 2; // -1 (left) -> 0 (front) -> +1 (right)
          const r = Math.hypot(x, d0);
          const proximity = d0 / r; // smooth bell: ~0.23 at ends, 1.0 at center
          const normDist = (r - d0) / (maxR - d0); // 1 at ends -> 0 at center -> 1 at ends

          lpCurve[i] = 380 + (9000 - 380) * Math.pow(proximity, 1.45);
          delayCurve[i] = 0.004 + 0.115 * normDist;
          gainCurve[i] = 0.14 + 1.04 * Math.pow(proximity, 0.95);
          panCurve[i] = Math.max(-0.98, Math.min(0.98, x / r));
        }

        lp.frequency.cancelScheduledValues(context.currentTime);
        lp.frequency.setValueAtTime(lpCurve[0], context.currentTime);
        lp.frequency.setValueCurveAtTime(lpCurve, t0, dur);

        doppler.delayTime.cancelScheduledValues(context.currentTime);
        doppler.delayTime.setValueAtTime(delayCurve[0], context.currentTime);
        doppler.delayTime.setValueCurveAtTime(delayCurve, t0, dur);

        swell.gain.cancelScheduledValues(context.currentTime);
        swell.gain.setValueAtTime(gainCurve[0], context.currentTime);
        swell.gain.setValueCurveAtTime(gainCurve, t0, dur);

        if (panner) {
          panner.pan.cancelScheduledValues(context.currentTime);
          panner.pan.setValueAtTime(panCurve[0], context.currentTime);
          panner.pan.setValueCurveAtTime(panCurve, t0, dur);
        }
      };

      const knownDur = (providedSource?.buffer?.duration) ||
        (audio && Number.isFinite(audio.duration) ? audio.duration : 0);
      schedulePassBy(knownDur);
      if (audio && (!Number.isFinite(audio.duration) || audio.duration <= 0)) {
        audio.addEventListener('loadedmetadata', () => {
          if (!disposed && Number.isFinite(audio.duration) && audio.duration > 0) {
            schedulePassBy(audio.duration);
          }
        }, { once: true });
      }

      connect(input, hp);
      hp.connect(horn);
      horn.connect(lp);
      lp.connect(doppler);
      doppler.connect(swell);
      if (panner) {
        swell.connect(panner);
        input = panner;
      } else {
        input = swell;
      }
    }

    const dry = node(context.createGain());
    const wet = node(context.createGain());
    const convolver = node(context.createConvolver());
    convolver.buffer = getReverbImpulse(context);
    const echoDelay = node(context.createDelay(1.0));
    echoDelay.delayTime.value = 0.29;
    const echoFeedback = node(context.createGain());
    const echoWet = node(context.createGain());
    const limiter = node(context.createDynamicsCompressor());
    limiter.threshold.value = -12;
    limiter.knee.value = 4;
    limiter.ratio.value = 18;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.20;
    const output = node(context.createGain());
    output.gain.value = 0.83 * effectiveVolume();

    connect(input, dry);
    connect(input, convolver);
    connect(input, echoDelay);
    dry.connect(limiter);
    convolver.connect(wet);
    wet.connect(limiter);
    echoDelay.connect(echoWet);
    echoWet.connect(limiter);
    echoDelay.connect(echoFeedback);
    echoFeedback.connect(echoDelay);
    limiter.connect(output);
    output.connect(getAudioDestination(context));

    let disposed = false;
    const routing = {
      context, dry, wet, echoWet, echoFeedback, output,
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const lfo of oscillators) {
          try { lfo.stop(); } catch (_) {}
          try { lfo.disconnect(); } catch (_) {}
        }
        for (const item of disposables) {
          try { item.dispose(); } catch (_) {}
        }
        for (const item of nodes) {
          try { item.disconnect(); } catch (_) {}
        }
        pendingTails.delete(routing);
      }
    };
    applyReverbLevel(routing);
    applyEchoLevel(routing);
    applyVolumeLevel(routing);
    return routing;
  }

  /*
    STOP PREVIOUS AUDIO
  */

  function stopInstance(inst) {
    activeInstances.delete(inst);
    if (inst.audio) {
      inst.audio.pause();
      inst.audio.removeAttribute('src');
      inst.audio.load();
    }
    if (inst.player) {
      inst.player.onended = null;
      try { inst.player.stop(); } catch (_) { /* Already ended. */ }
      try { inst.player.disconnect(); } catch (_) {}
    }
    if (inst.routing) inst.routing.dispose();
    if (inst.effect) inst.effect.dispose();
  }

  let parsedMidi = null;
  let midiPlaying = false;
  let midiEndTimer = null;
  let midiMasterGain = null;
  const activeMidiNodes = new Set();
  const decodedBufferCache = new Map();

  let pianoRollPlaying = false;
  let pianoRollTimer = null;
  let pianoLiveKeys = false;
  let studioStep = 0;

  function stopStudioVoices() {
    for (const node of [...activeMidiNodes]) {
      try { node.stop(); } catch (_) {}
      try { node.disconnect(); } catch (_) {}
    }
    activeMidiNodes.clear();
  }

  function stopPianoRoll(resetStep = true) {
    pianoRollPlaying = false;
    clearInterval(pianoRollTimer);
    pianoRollTimer = null;
    stopStudioVoices();
    if (resetStep) {
      studioStep = 0;
      document.querySelectorAll('.pr-cell.playhead').forEach(el => el.classList.remove('playhead'));
    }
    const playBtn = $('piano-play-btn');
    const pauseBtn = $('piano-pause-btn');
    const stopBtn = $('piano-stop-btn');
    if (playBtn) playBtn.textContent = (!resetStep && studioStep > 0) ? '▶ Resume' : '▶ Play';
    if (pauseBtn) pauseBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = resetStep;
  }

  let midiSchedulerTimer = null;
  let midiProgressTimer = null;
  let midiPaused = false;
  let midiOffsetSongSec = 0;
  let midiTotalRawSec = 0;
  let midiCurrentSpeed = 1;
  let midiPlayStartAudioTime = 0;
  let midiSeeking = false;

  function formatMidiTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${rem < 10 ? '0' : ''}${rem}`;
  }

  function updateMidiSeekUI(songSec = midiOffsetSongSec, totalRawSec = midiTotalRawSec, speed = midiCurrentSpeed) {
    const seekBar = $('midi-seek-bar');
    const timeLabel = $('midi-time-label');
    const safeSpeed = speed || 1;
    const totalWall = Math.max(0.1, totalRawSec / safeSpeed);
    const curWall = Math.max(0, Math.min(totalWall, songSec / safeSpeed));
    if (seekBar) {
      seekBar.max = totalWall.toFixed(2);
      if (!midiSeeking) seekBar.value = curWall.toFixed(2);
    }
    if (timeLabel) {
      timeLabel.textContent = `${formatMidiTime(curWall)} / ${formatMidiTime(totalWall)}`;
    }
  }

  function updateMidiTransportButtons() {
    const playBtn = $('midi-play-btn');
    const pauseBtn = $('midi-pause-btn');
    const stopBtn = $('midi-stop-btn');
    if (playBtn) {
      playBtn.disabled = !parsedMidi || midiPlaying;
      playBtn.textContent = midiPaused && midiOffsetSongSec > 0 ? '▶ Resume' : '▶ Play Song';
    }
    if (pauseBtn) pauseBtn.disabled = !midiPlaying;
    if (stopBtn) stopBtn.disabled = !midiPlaying && !midiPaused && midiOffsetSongSec <= 0;
  }

  function stopMidiAudioOnly() {
    clearInterval(midiSchedulerTimer);
    midiSchedulerTimer = null;
    clearInterval(midiProgressTimer);
    midiProgressTimer = null;
    clearTimeout(midiEndTimer);
    midiEndTimer = null;
    for (const node of [...activeMidiNodes]) {
      try { node.stop(); } catch (_) {}
      try { node.disconnect(); } catch (_) {}
    }
    activeMidiNodes.clear();
    if (midiMasterGain) {
      try { midiMasterGain.disconnect(); } catch (_) {}
      midiMasterGain = null;
    }
  }

  function pauseMidi() {
    if (!midiPlaying) return;
    const context = window.Tone && Tone.getContext ? Tone.getContext().rawContext : null;
    if (context) {
      const elapsedWall = Math.max(0, context.currentTime - midiPlayStartAudioTime);
      midiOffsetSongSec = Math.min(midiTotalRawSec, midiOffsetSongSec + elapsedWall * midiCurrentSpeed);
    }
    midiPlaying = false;
    midiPaused = true;
    stopMidiAudioOnly();
    updateMidiSeekUI();
    updateMidiTransportButtons();
    const statusEl = $('midi-status');
    if (statusEl) statusEl.textContent = `Paused at ${formatMidiTime(midiOffsetSongSec / (midiCurrentSpeed || 1))}`;
    updatePlayingUI();
  }

  function stopMidi(resetSeek = true) {
    midiPlaying = false;
    midiPaused = false;
    stopPianoRoll();
    stopMidiAudioOnly();
    if (resetSeek) {
      midiOffsetSongSec = 0;
      updateMidiSeekUI(0, midiTotalRawSec, Number($('midi-tempo')?.value) || 1);
    }
    updateMidiTransportButtons();
  }

  function stopCurrent() {
    sequence++;
    soundQueue.length = 0;
    stopMidi();
    activeSound = null;
    activeReverse = false;
    activeAudio = null;
    activePlayer = null;
    activeRouting = null;
    activeEffect = null;
    for (const inst of [...activeInstances]) {
      stopInstance(inst);
    }
    for (const tail of [...pendingTails]) tail.dispose();
    updatePlayingUI();
  }

  /*
    ADJUST THE SLIDER
  */

  function setPosition(value) {
    const parsed = Number(value);

    if (!Number.isFinite(parsed)) {
      return;
    }

    position = Math.max(
      -100,
      Math.min(100, Math.round(parsed))
    );

    const slider = $('pitch-slider');

    if (slider) {
      slider.value = String(position);
    }

    const display = $('pitch-value');

    if (display && document.activeElement !== display) {
      if (mode === 'pitch') {
        const semitones =
          semitonesFromPosition(position);

        display.value =
          `${semitones > 0 ? '+' : ''}${semitones} st`;

      } else {
        display.value =
          `${rateFromPosition(position).toFixed(2)}×`;
      }
    }

    // Change currently playing audio.
    for (const inst of activeInstances) {
      if (inst.audio && mode === 'speed') {
        inst.audio.playbackRate = rateFromPosition(position);
      }
      if (inst.player && mode === 'speed') {
        inst.player.playbackRate.value = rateFromPosition(position);
      }
      if (inst.effect) {
        inst.effect.pitch = semitonesFromPosition(position);
      }
    }
  }

  /*
    SWITCH PLAYBACK MODES
  */

  function setMode(nextMode) {
    if (
      nextMode !== 'pitch' &&
      nextMode !== 'speed'
    ) {
      return;
    }

    // Fall back to native playback
    // if Tone.js did not load.
    if (
      nextMode === 'pitch' &&
      (!window.Tone || !window.Tone.PitchShift)
    ) {
      nextMode = 'speed';

      showStatus(
        'Pitch-only processing unavailable. Using Pitch + Speed.'
      );
    }

    if (mode !== nextMode) {
      stopCurrent();
    }

    mode = nextMode;

    document.querySelectorAll(
      '[data-playback-mode]'
    ).forEach(button => {
      const selected =
        button.dataset.playbackMode === mode;

      button.classList.toggle(
        'selected',
        selected
      );

      button.setAttribute(
        'aria-pressed',
        String(selected)
      );
    });

    const labels = $('pitch-labels');

    if (labels && labels.children.length >= 3) {
      labels.children[0].textContent =
        mode === 'pitch'
          ? '-12 st'
          : '0.25×';

      labels.children[1].textContent =
        'Normal';

      labels.children[2].textContent =
        mode === 'pitch'
          ? '+12 st'
          : '3.00×';
    }

    setPosition(0);
  }

  /*
    PERSONAL NUMPAD BINDINGS
    Drag from the sound list, click or press numpad to play.
    Each visitor's assignments stay in their own browser.
  */

  const NUMPAD_KEY = 'archives-numpad-bindings-v1';
  const NUMPAD_SOUND_TYPE = 'application/x-archives-sound';
  const NUMPAD_SLOT_TYPE = 'application/x-archives-slot';
  let numpadBindings = {};
  let activeDraggedSoundName = '';
  let activeDraggedSlotKey = '';

  function readNumpadBindings() {
    try {
      const stored = JSON.parse(localStorage.getItem(NUMPAD_KEY) || '{}');
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return;
      for (let n = 1; n <= 9; n++) {
        if (typeof stored[n] === 'string') numpadBindings[n] = stored[n];
      }
    } catch (error) {
      console.warn('Unable to read numpad assignments:', error);
    }
  }

  function saveNumpadBindings() {
    try {
      localStorage.setItem(NUMPAD_KEY, JSON.stringify(numpadBindings));
    } catch (error) {
      console.warn('Unable to save numpad assignments:', error);
    }
  }

  function getNumpadSound(key) {
    return sounds.find(sound => sound.name === numpadBindings[key]);
  }

  function renderNumpad() {
    document.querySelectorAll('.numpad-slot').forEach(slot => {
      const key = slot.dataset.numpad;
      const assignedName = numpadBindings[key];
      const sound = getNumpadSound(key);

      const number = document.createElement('span');
      number.className = 'slot-number';
      number.textContent = 'NUM ' + key;

      const label = document.createElement('span');
      label.className = 'slot-name';
      label.textContent = sound
        ? sound.name
        : assignedName ? 'Unavailable: ' + assignedName : 'Empty';

      slot.replaceChildren(number, label);
      slot.classList.toggle('assigned', Boolean(assignedName));
      slot.draggable = Boolean(sound);
      slot.title = sound
        ? sound.name + ' (click to play; right-click to clear)'
        : 'Drop a sound here to assign Numpad ' + key;
      slot.setAttribute('aria-label',
        'Numpad ' + key + ': ' + (assignedName || 'empty'));
    });
  }

  function bindSoundToNumpad(key, name) {
    const sound = sounds.find(item => item.name === name);
    if (!sound) return;
    numpadBindings[key] = sound.name;
    saveNumpadBindings();
    renderNumpad();
  }

  let assignmentMenu = null;
  let assignmentTrigger = null;

  function closeNumpadAssignment() {
    if (!assignmentMenu) return;
    assignmentMenu.remove();
    assignmentMenu = null;
    assignmentTrigger?.focus({ preventScroll: true });
    assignmentTrigger = null;
  }

  function askNumpadAssignment(sound, event) {
    closeNumpadAssignment();
    assignmentTrigger = event.currentTarget;

    const menu = document.createElement('div');
    menu.className = 'numpad-assignment-menu';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', `Assign ${sound.name} to numpad`);

    const heading = document.createElement('div');
    heading.className = 'numpad-assignment-title';
    heading.textContent = `Assign “${sound.name}” to…`;

    const grid = document.createElement('div');
    grid.className = 'numpad-assignment-grid';
    for (const key of ['7', '8', '9', '4', '5', '6', '1', '2', '3']) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'numpad-assignment-option';
      const number = document.createElement('strong');
      number.textContent = key;
      const existing = document.createElement('small');
      existing.textContent = numpadBindings[key] || 'Empty';
      option.append(number, existing);
      option.title = numpadBindings[key]
        ? `Replace ${numpadBindings[key]} on Numpad ${key}`
        : `Assign to empty Numpad ${key}`;
      option.addEventListener('click', () => {
        bindSoundToNumpad(key, sound.name);
        closeNumpadAssignment();
      });
      grid.appendChild(option);
    }
    menu.append(heading, grid);
    document.body.appendChild(menu);
    assignmentMenu = menu;

    const rect = menu.getBoundingClientRect();
    const x = event.clientX || assignmentTrigger.getBoundingClientRect().left;
    const y = event.clientY || assignmentTrigger.getBoundingClientRect().bottom;
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
    grid.querySelector('button')?.focus({ preventScroll: true });
  }

  document.addEventListener('pointerdown', event => {
    if (assignmentMenu && !assignmentMenu.contains(event.target)) {
      closeNumpadAssignment();
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && assignmentMenu) {
      event.preventDefault();
      closeNumpadAssignment();
    }
  });

  function initNumpad() {
    readNumpadBindings();

    // Windows temporarily releases Shift in keyboard events when it
    // overrides Num Lock. The following Numpad keydown can report
    // shiftKey=false even while Shift is physically held down.
    let shiftHeld = false;
    let lastShiftRelease = -Infinity;
    document.addEventListener('keydown', event => {
      if (event.key === 'Shift') shiftHeld = true;
    });
    document.addEventListener('keyup', event => {
      if (event.key === 'Shift') {
        shiftHeld = false;
        lastShiftRelease = event.timeStamp;
      }
    });
    window.addEventListener('blur', () => {
      shiftHeld = false;
      lastShiftRelease = -Infinity;
    });

    document.querySelectorAll('.numpad-slot').forEach(slot => {
      const key = slot.dataset.numpad;

      slot.addEventListener('click', event => {
        const sound = getNumpadSound(key);
        if (sound) play(sound, { reverse: event.shiftKey });
      });

      slot.addEventListener('contextmenu', event => {
        event.preventDefault();
        delete numpadBindings[key];
        saveNumpadBindings();
        renderNumpad();
      });

      slot.addEventListener('dragstart', event => {
        const sound = getNumpadSound(key);
        if (!sound || !event.dataTransfer) {
          event.preventDefault();
          return;
        }
        activeDraggedSlotKey = key;
        activeDraggedSoundName = sound.name;
        event.dataTransfer.effectAllowed = 'copyMove';
        try { event.dataTransfer.setData(NUMPAD_SLOT_TYPE, key); } catch (_) {}
        event.dataTransfer.setData('text/plain', sound.name);
      });

      slot.addEventListener('dragover', event => {
        if (!event.dataTransfer && !activeDraggedSoundName && !activeDraggedSlotKey) return;
        const types = event.dataTransfer ? Array.from(event.dataTransfer.types) : [];
        if (!activeDraggedSoundName &&
            !activeDraggedSlotKey &&
            !types.includes(NUMPAD_SLOT_TYPE) &&
            !types.includes(NUMPAD_SOUND_TYPE) &&
            !types.includes('text/plain')) return;
        event.preventDefault();
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = (activeDraggedSlotKey || types.includes(NUMPAD_SLOT_TYPE))
            ? 'move' : 'copy';
        }
        slot.classList.add('drag-over');
      });

      slot.addEventListener('dragleave', () => {
        slot.classList.remove('drag-over');
      });

      slot.addEventListener('drop', event => {
        event.preventDefault();
        slot.classList.remove('drag-over');
        const transfer = event.dataTransfer;

        const fromKey = (transfer && transfer.getData(NUMPAD_SLOT_TYPE)) || activeDraggedSlotKey;
        if (fromKey && /^[1-9]$/.test(fromKey)) {
          activeDraggedSlotKey = '';
          activeDraggedSoundName = '';
          if (fromKey === key || !numpadBindings[fromKey]) return;
          const oldTarget = numpadBindings[key];
          numpadBindings[key] = numpadBindings[fromKey];
          if (oldTarget) numpadBindings[fromKey] = oldTarget;
          else delete numpadBindings[fromKey];
          saveNumpadBindings();
          renderNumpad();
          return;
        }

        const name = (transfer && (transfer.getData(NUMPAD_SOUND_TYPE) || transfer.getData('text/plain'))) || activeDraggedSoundName;
        activeDraggedSlotKey = '';
        activeDraggedSoundName = '';
        if (name) bindSoundToNumpad(key, name);
      });

      slot.addEventListener('dragend', () => {
        activeDraggedSlotKey = '';
        activeDraggedSoundName = '';
        document.querySelectorAll('.numpad-slot').forEach(item =>
          item.classList.remove('drag-over'));
      });
    });

    $('numpad-clear-all')?.addEventListener('click', () => {
      if (!Object.keys(numpadBindings).length) return;
      if (!window.confirm('Clear all numpad assignments?')) return;
      numpadBindings = {};
      saveNumpadBindings();
      renderNumpad();
    });

    let lastGlobalHotkeyAt = 0;
    let globalHotkeysEnabled = true;

    window.__archivesGlobalNumpad = (key, reverse = false) => {
      if (!globalHotkeysEnabled) return;
      const sound = getNumpadSound(String(key));
      if (!sound) return;
      lastGlobalHotkeyAt = performance.now();
      play(sound, { reverse: Boolean(reverse) });
    };

    window.__archivesGlobalStop = () => {
      if (!globalHotkeysEnabled) return;
      lastGlobalHotkeyAt = performance.now();
      stopCurrent();
    };

    const isDesktopApp = Boolean(window.__ARCHIVES_DESKTOP__ || window.__TAURI_INTERNALS__ || window.__TAURI__);
    if (isDesktopApp) {
      const dlLink = $('desktop-app-link');
      if (dlLink) dlLink.hidden = true;
      const globalBtn = $('global-hotkeys-toggle');
      if (globalBtn) {
        globalBtn.hidden = false;
        const storedGlobal = localStorage.getItem('archives-global-hotkeys-v1');
        if (storedGlobal === '0') globalHotkeysEnabled = false;
        const syncGlobalBtn = () => {
          globalBtn.classList.toggle('selected', globalHotkeysEnabled);
          globalBtn.setAttribute('aria-pressed', String(globalHotkeysEnabled));
          const invoke = window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke;
          if (invoke) {
            invoke('set_global_hotkeys_enabled', { enabled: globalHotkeysEnabled }).catch(() => {});
          }
        };
        syncGlobalBtn();
        globalBtn.addEventListener('click', () => {
          globalHotkeysEnabled = !globalHotkeysEnabled;
          try {
            localStorage.setItem('archives-global-hotkeys-v1', globalHotkeysEnabled ? '1' : '0');
          } catch (_) {}
          syncGlobalBtn();
        });
      }
    }

    document.addEventListener('keydown', event => {
      if (event.repeat || !event.ctrlKey || event.altKey || event.metaKey) return;
      if (performance.now() - lastGlobalHotkeyAt < 150) return;
      if (event.code === 'Numpad0' || event.code === 'Digit0') {
        event.preventDefault();
        stopCurrent();
        return;
      }
      if (!/^(?:Numpad|Digit)[1-9]$/.test(event.code)) return;
      const key = event.code.slice(-1);
      const sound = getNumpadSound(key);
      if (!sound) return;
      event.preventDefault();
      const recentShiftRelease = event.timeStamp - lastShiftRelease >= 0 &&
        event.timeStamp - lastShiftRelease < 200;
      play(sound, {
        reverse: event.shiftKey || shiftHeld || recentShiftRelease
      });
    });

    renderNumpad();
  }

  /*
    FAVORITES, FILTERING, AND SORTING
  */

  function saveFavorites() {
    try {
      localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify([...favorites]));
    } catch (error) {
      console.warn('Unable to save favorites:', error);
    }
  }

  function toggleFavorite(name) {
    if (favorites.has(name)) favorites.delete(name);
    else favorites.add(name);
    saveFavorites();
    render();
  }

  function getFilteredSortedSounds() {
    const search = $('search-input');
    const query = (search?.value || '').trim().toLowerCase();

    let list = sounds.filter(sound => {
      if (filterMode === 'favorites' && !favorites.has(sound.name)) return false;
      if (query && !sound.name.toLowerCase().includes(query)) return false;
      return true;
    });

    if (sortMode === 'most-played') {
      list = [...list].sort((a, b) => {
        const diff = (sharedPlayCounts[b.name] || 0) - (sharedPlayCounts[a.name] || 0);
        return diff || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      });
    } else if (sortMode === 'favorites') {
      list = [...list].sort((a, b) => {
        const diff = Number(favorites.has(b.name)) - Number(favorites.has(a.name));
        return diff || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      });
    }

    return list;
  }

  function playRandomSound() {
    const pool = getFilteredSortedSounds();
    const source = pool.length > 0 ? pool : sounds;
    if (source.length === 0) return;
    const pick = source[Math.floor(Math.random() * source.length)];
    play(pick);
  }

  /*
    CREATE SOUND BUTTONS
  */

  function render() {
    const container = $('sounds-container');

    if (!container) return;

    const filtered = getFilteredSortedSounds();

    const count = $('sound-count');
    if (count) {
      count.textContent = String(sounds.length);
    }

    const favCount = $('favorites-count');
    if (favCount) {
      const validFavs = sounds.filter(s => favorites.has(s.name)).length;
      favCount.textContent = String(sounds.length ? validFavs : favorites.size);
    }

    container.replaceChildren();
    renderNumpad();
    renderStats();

    const midiSel = $('midi-sound-select');
    if (midiSel && sounds.length > 0) {
      const prev = midiSel.value;
      if (midiSel.options.length !== sounds.length) {
        midiSel.replaceChildren();
        for (const s of sounds) {
          const opt = document.createElement('option');
          opt.value = s.name;
          opt.textContent = s.name;
          midiSel.appendChild(opt);
        }
        if (prev && sounds.some(s => s.name === prev)) {
          midiSel.value = prev;
        }
      }
    }

    if (sounds.length === 0) {
      const loading = document.createElement('div');

      loading.className = 'loading';
      loading.textContent = 'Loading sounds...';

      container.appendChild(loading);
      return;
    }

    if (filtered.length === 0) {
      const empty = document.createElement('div');

      empty.className = 'loading';
      empty.textContent = filterMode === 'favorites'
        ? 'No favorite sounds yet — click ☆ on any sound to star it'
        : 'No sounds found';

      container.appendChild(empty);
      return;
    }

    const playingNames = new Set();
    for (const inst of activeInstances) {
      if (inst.sound) playingNames.add(inst.sound.name);
    }

    for (const sound of filtered) {
      const button = document.createElement('button');

      button.type = 'button';
      button.draggable = true;
      button.dataset.soundName = sound.name;
      button.title = 'Click to play · Shift+click to reverse · Right-click to assign to numpad';
      button.addEventListener('dragstart', event => {
        activeDraggedSlotKey = '';
        activeDraggedSoundName = sound.name;
        if (!event.dataTransfer) return;
        event.dataTransfer.effectAllowed = 'copy';
        try { event.dataTransfer.setData(NUMPAD_SOUND_TYPE, sound.name); } catch (_) {}
        event.dataTransfer.setData('text/plain', sound.name);
      });
      button.addEventListener('dragend', () => {
        activeDraggedSoundName = '';
        activeDraggedSlotKey = '';
      });
      button.className = 'sound-button';
      if (playingNames.has(sound.name)) {
        button.classList.add('playing');
      }

      const favBtn = document.createElement('button');
      favBtn.type = 'button';
      const isFav = favorites.has(sound.name);
      favBtn.className = 'sound-fav' + (isFav ? ' is-favorite' : '');
      favBtn.textContent = isFav ? '★' : '☆';
      favBtn.title = isFav ? 'Remove from favorites' : 'Add to favorites';
      favBtn.setAttribute('aria-label', isFav ? `Unfavorite ${sound.name}` : `Favorite ${sound.name}`);
      favBtn.setAttribute('aria-pressed', String(isFav));
      favBtn.addEventListener('click', event => {
        event.stopPropagation();
        toggleFavorite(sound.name);
      });

      const row = document.createElement('div');
      row.className = 'sound-card-row';

      const name = document.createElement('div');

      name.className = 'sound-name';
      name.textContent = sound.name;

      row.append(favBtn, name);
      if (newSounds.has(sound.name)) {
        const badge = document.createElement('span');
        badge.className = 'sound-new-badge';
        badge.textContent = 'NEW';
        row.append(badge);
      }
      button.append(row);

      if (sound.artist && sound.artist !== 'Office') {
        const artist = document.createElement('div');
        artist.className = 'sound-artist';
        artist.textContent = sound.artist;
        button.append(artist);
      }

      button.addEventListener(
        'click',
        event => {
          if (!overlapEnabled && !queueEnabled && !event.shiftKey &&
              activeInstances.size === 1 &&
              [...activeInstances][0].sound?.name === sound.name) {
            stopCurrent();
            return;
          }
          play(sound, { reverse: event.shiftKey });
        }
      );

      button.addEventListener('contextmenu', event => {
        event.preventDefault();
        askNumpadAssignment(sound, event);
      });

      container.appendChild(button);
    }
  }

  /*
    PLAY AUDIO
  */

  // True reverse: reverse the PCM samples, not pitch or echo.
  // The browser's decodeAudioData API cannot decode every MP3 that
  // an HTMLAudioElement can play. If a file fails, explain it rather
  // than quietly playing the wrong direction.
  const reversedBufferCache = new Map();

  async function getReversedBuffer(sound, context) {
    if (reversedBufferCache.has(sound.url)) {
      return reversedBufferCache.get(sound.url);
    }
    const response = await fetch(sound.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    const original = await context.decodeAudioData(bytes);
    const backwards = context.createBuffer(
      original.numberOfChannels,
      original.length,
      original.sampleRate
    );
    for (let channel = 0; channel < original.numberOfChannels; channel++) {
      const from = original.getChannelData(channel);
      const to = backwards.getChannelData(channel);
      for (let i = 0, j = from.length - 1; i < from.length; i++, j--) {
        to[i] = from[j];
      }
    }
    reversedBufferCache.set(sound.url, backwards);
    return backwards;
  }

  function retainEffectTail(routing, effect) {
    const tail = {
      dispose() {
        routing?.dispose();
        effect?.dispose();
        pendingTails.delete(tail);
      }
    };
    pendingTails.add(tail);
    setTimeout(() => tail.dispose(), 6000);
  }

  async function play(sound, { reverse = false, fromQueue = false } = {}) {
    if (newSounds.has(sound.name)) {
      newSounds.delete(sound.name);
      try { localStorage.setItem(NEW_SOUNDS_KEY, JSON.stringify([...newSounds])); } catch (_) {}
      document.querySelectorAll('.sound-button[data-sound-name]').forEach(btn => {
        if (btn.dataset.soundName === sound.name) {
          btn.querySelector('.sound-new-badge')?.remove();
        }
      });
    }
    if (queueEnabled && !fromQueue && activeInstances.size > 0) {
      soundQueue.push({ sound, reverse });
      updatePlayingUI();
      return;
    }
    if (!overlapEnabled) {
      stopCurrent();
    }
    activeReverse = reverse;
    const thisSequence = sequence;
    let audio = null;
    let player = null;
    let routing = null;
    let effect = null;
    let inst = null;
    try {
      const toneAvailable = Boolean(window.Tone && Tone.getContext);

      if (!toneAvailable) {
        if (reverse) {
          throw new Error('Reverse requires Web Audio / Tone.js.');
        }
        if (!toneWarned && mode === 'pitch') {
          toneWarned = true;
          showStatus('Effects library unavailable; playing standard audio.');
        }
        audio = new Audio();
        audio.preload = 'auto';
        audio.src = sound.url;
        audio.volume = effectiveVolume();
        audio.playbackRate = mode === 'speed' ? rateFromPosition(position) : 1;
        if (selectedSinkId && typeof audio.setSinkId === 'function') {
          await audio.setSinkId(selectedSinkId).catch(() => {});
        }
        inst = { sound, audio, player: null, routing: null, effect: null };
        activeAudio = audio;
        activeSound = sound;
        activeInstances.add(inst);

        audio.addEventListener('ended', () => {
          activeInstances.delete(inst);
          if (activeAudio === audio) {
            activeAudio = null;
            activeSound = null;
            activeReverse = false;
          }
          updatePlayingUI();
          if (queueEnabled && soundQueue.length > 0 && activeInstances.size === 0) {
            const next = soundQueue.shift();
            play(next.sound, { reverse: next.reverse, fromQueue: true });
          }
        }, { once: true });

        await audio.play();
        if (thisSequence === sequence) {
          updatePlayingUI();
          recordPlay(sound);
        }
        return;
      }

      await Tone.start();
      if (selectedSinkId) await applyAudioOutputSink(selectedSinkId, false);
      if (thisSequence !== sequence) return;

      const reversed = reverse;
      const context = Tone.getContext().rawContext;

      if (reversed) {
        // Decode only for Reverse; normal/Wobble audio keeps the
        // native browser playback path that works with unusual MP3s.
        const buffer = await getReversedBuffer(sound, context);
        if (thisSequence !== sequence) return;
        player = context.createBufferSource();
        player.buffer = buffer;
        player.playbackRate.value = mode === 'speed'
          ? rateFromPosition(position) : 1;
        activePlayer = player;
        activeSound = sound;
      } else {
        audio = new Audio();
        audio.preload = 'auto';
        audio.crossOrigin = 'anonymous';
        audio.src = sound.url;
        audio.playbackRate = mode === 'speed' ? rateFromPosition(position) : 1;
        audio.preservesPitch = mode === 'pitch';
        if ('mozPreservesPitch' in audio) audio.mozPreservesPitch = mode === 'pitch';
        if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = mode === 'pitch';
        activeAudio = audio;
        activeSound = sound;
      }

      if (mode === 'pitch') {
        if (!Tone.PitchShift) throw new Error('Pitch-only processing unavailable.');
        effect = new Tone.PitchShift({
          pitch: semitonesFromPosition(position), wet: 1
        });
        activeEffect = effect;
      }
      routing = makeAudioRouting(audio, effect, player);
      activeRouting = routing;

      inst = { sound, audio, player, routing, effect };
      activeInstances.add(inst);

      const finish = () => {
        activeInstances.delete(inst);
        if (activeAudio === audio) activeAudio = null;
        if (activePlayer === player) activePlayer = null;
        if (activeInstances.size === 0) {
          activeSound = null;
          activeReverse = false;
          activeRouting = null;
          activeEffect = null;
        }
        updatePlayingUI();
        retainEffectTail(routing, effect);
        if (queueEnabled && soundQueue.length > 0 && activeInstances.size === 0) {
          const next = soundQueue.shift();
          play(next.sound, { reverse: next.reverse, fromQueue: true });
        }
      };

      if (reversed) {
        player.onended = finish;
        player.start(0);
      } else {
        audio.addEventListener('ended', finish, { once: true });
        await audio.play();
      }
      if (thisSequence === sequence) {
        updatePlayingUI();
        // Only count the initial start, never each loop iteration.
        recordPlay(sound);
      }
    } catch (error) {
      if (inst) activeInstances.delete(inst);
      if (thisSequence !== sequence) {
        if (audio && activeAudio !== audio || player && activePlayer !== player) {
          routing?.dispose();
          effect?.dispose();
        }
        updatePlayingUI();
        return;
      }
      console.error('Sound playback error:', sound.url, error);
      showStatus(reverse
        ? `Reverse couldn't decode ${sound.name}. Try re-exporting that MP3.`
        : `Could not play: ${sound.name}`);
      if (inst) stopInstance(inst);
      else stopCurrent();
      updatePlayingUI();
    }
  }

  /*
    INITIALIZE THE ARCHIVES
  */

  function init() {
    document.title = 'The Archives';
    initStats();
    initNumpad();
    refreshAudioOutputDevices(false);
    $('audio-output-select')?.addEventListener('change', event => {
      applyAudioOutputSink(event.target.value, true);
    });
    $('audio-output-refresh')?.addEventListener('click', () => {
      refreshAudioOutputDevices(true);
    });
    if (navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', () => refreshAudioOutputDevices(false));
    }
    setReverb(reverbLevel);
    $('reverb-slider')?.addEventListener('input', event => setReverb(event.target.value));
    $('reverb-reset')?.addEventListener('click', () => setReverb(0));
    updateVolumeUI();
    $('volume-slider')?.addEventListener('input', event => setVolume(event.target.value));
    $('volume-mute')?.addEventListener('click', toggleMute);
    setEcho(0);
    setVoiceFilter('off');
    setOverlap(false);
    setQueue(false);
    setPlaybackLabel();
    $('echo-slider')?.addEventListener('input', event => setEcho(event.target.value));
    $('echo-reset')?.addEventListener('click', () => setEcho(0));
    $('voice-filter')?.addEventListener('change', event => setVoiceFilter(event.target.value));
    $('effects-reset-all')?.addEventListener('click', resetAllEffects);
    $('overlap-toggle')?.addEventListener('click', () => setOverlap(!overlapEnabled));
    $('queue-toggle')?.addEventListener('click', () => setQueue(!queueEnabled));
    $('sound-stop')?.addEventListener('click', stopCurrent);

    const setFilter = nextFilter => {
      filterMode = nextFilter === 'favorites' ? 'favorites' : 'all';
      const allBtn = $('filter-all');
      const favBtn = $('filter-favorites');
      if (allBtn) {
        allBtn.classList.toggle('selected', filterMode === 'all');
        allBtn.setAttribute('aria-pressed', String(filterMode === 'all'));
      }
      if (favBtn) {
        favBtn.classList.toggle('selected', filterMode === 'favorites');
        favBtn.setAttribute('aria-pressed', String(filterMode === 'favorites'));
      }
      render();
    };
    $('filter-all')?.addEventListener('click', () => setFilter('all'));
    $('filter-favorites')?.addEventListener('click', () => setFilter('favorites'));
    $('sound-sort')?.addEventListener('change', event => {
      sortMode = event.target.value;
      render();
    });
    $('random-sound-btn')?.addEventListener('click', playRandomSound);

    const trimLeadingSilence = (context, buffer) => {
      const threshold = 0.015;
      let startSample = 0;
      const len = buffer.length;
      const chCount = buffer.numberOfChannels;
      const channels = Array.from({ length: chCount }, (_, c) => buffer.getChannelData(c));
      for (let i = 0; i < len; i++) {
        let loud = false;
        for (let c = 0; c < chCount; c++) {
          if (Math.abs(channels[c][i]) > threshold) {
            loud = true;
            break;
          }
        }
        if (loud) {
          startSample = Math.max(0, i - Math.floor(context.sampleRate * 0.005));
          break;
        }
      }
      if (startSample === 0) return buffer;
      const newLen = Math.max(1, len - startSample);
      const trimmed = context.createBuffer(chCount, newLen, buffer.sampleRate);
      for (let c = 0; c < chCount; c++) {
        trimmed.copyToChannel(channels[c].subarray(startSample), c);
      }
      return trimmed;
    };

    const getMidiSoundBuffer = async (sound, context) => {
      if (decodedBufferCache.has(sound.url)) {
        return decodedBufferCache.get(sound.url);
      }
      const res = await fetch(sound.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      const decoded = await context.decodeAudioData(bytes);
      const trimmed = trimLeadingSilence(context, decoded);
      decodedBufferCache.set(sound.url, trimmed);
      return trimmed;
    };

    const midiTrackSettings = new Map();

    const renderMidiTrackSounds = () => {
      const box = $('midi-track-sounds');
      if (!box) return;
      if (!parsedMidi) {
        box.hidden = true;
        box.replaceChildren();
        return;
      }
      const nonEmpty = parsedMidi.tracks
        .map((track, idx) => ({ track, idx }))
        .filter(item => item.track.notes && item.track.notes.length > 0);
      if (nonEmpty.length <= 1) {
        box.hidden = true;
        box.replaceChildren();
        return;
      }

      box.hidden = false;
      box.replaceChildren();
      for (const { track, idx } of nonEmpty) {
        const setting = midiTrackSettings.get(idx) || { enabled: track.channel !== 9, soundName: '' };
        midiTrackSettings.set(idx, setting);

        const row = document.createElement('div');
        row.className = `midi-track-row${setting.enabled ? '' : ' is-muted'}`;

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = setting.enabled;
        cb.title = 'Include this track when playing All tracks';
        cb.addEventListener('change', () => {
          setting.enabled = cb.checked;
          row.classList.toggle('is-muted', !setting.enabled);
        });

        const nameEl = document.createElement('span');
        nameEl.className = 'midi-track-name';
        const label = track.name || track.instrument?.name || `Track ${idx + 1}`;
        const drumTag = track.channel === 9 ? ' [Drums]' : '';
        nameEl.textContent = `${label}${drumTag} (${track.notes.length})`;
        nameEl.title = nameEl.textContent;

        const sel = document.createElement('select');
        sel.className = 'filter-select midi-track-sound-select';
        sel.setAttribute('aria-label', `Sound for ${label}`);
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = 'Default sound';
        sel.appendChild(defOpt);
        for (const s of sounds) {
          const opt = document.createElement('option');
          opt.value = s.name;
          opt.textContent = s.name;
          sel.appendChild(opt);
        }
        sel.value = setting.soundName || '';
        sel.addEventListener('change', () => {
          setting.soundName = sel.value;
        });

        row.addEventListener('dragover', event => {
          const types = event.dataTransfer ? Array.from(event.dataTransfer.types) : [];
          if (!activeDraggedSoundName && !types.includes(NUMPAD_SOUND_TYPE) && !types.includes('text/plain')) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
          row.classList.add('drag-over');
        });
        row.addEventListener('dragleave', event => {
          if (!row.contains(event.relatedTarget)) {
            row.classList.remove('drag-over');
          }
        });
        row.addEventListener('drop', event => {
          const transfer = event.dataTransfer;
          const droppedName = (transfer && (transfer.getData(NUMPAD_SOUND_TYPE) || transfer.getData('text/plain'))) || activeDraggedSoundName;
          activeDraggedSoundName = '';
          activeDraggedSlotKey = '';
          if (!droppedName || !sounds.some(s => s.name === droppedName)) return;
          event.preventDefault();
          event.stopPropagation();
          row.classList.remove('drag-over');
          setting.soundName = droppedName;
          sel.value = droppedName;
          if (!setting.enabled) {
            setting.enabled = true;
            cb.checked = true;
            row.classList.remove('is-muted');
          }
        });

        row.append(cb, nameEl, sel);
        box.appendChild(row);
      }
    };

    const playMidiSong = async (seekStartSec = null) => {
      const isSeekRestart = typeof seekStartSec === 'number' && Number.isFinite(seekStartSec);
      if (!isSeekRestart && midiPlaying) return;
      if (!parsedMidi) return;
      const defaultSoundName = $('midi-sound-select')?.value;
      const defaultSound = sounds.find(s => s.name === defaultSoundName) || sounds[0];
      if (!defaultSound) return;

      const statusEl = $('midi-status');
      const playBtn = $('midi-play-btn');
      if (!window.Tone || !Tone.getContext) {
        showStatus('Web Audio / Tone.js is unavailable for MIDI Upload.');
        return;
      }

      const trackChoice = $('midi-track-select')?.value || 'all';
      let selectedTracks = [];
      if (trackChoice === 'all') {
        selectedTracks = parsedMidi.tracks
          .map((track, idx) => ({ track, idx }))
          .filter(item => item.track.notes?.length > 0 && (midiTrackSettings.get(item.idx)?.enabled !== false));
        if (selectedTracks.length === 0) {
          selectedTracks = parsedMidi.tracks
            .map((track, idx) => ({ track, idx }))
            .filter(item => item.track.notes?.length > 0);
        }
      } else {
        const idx = Number(trackChoice);
        if (parsedMidi.tracks[idx]?.notes?.length > 0) {
          selectedTracks = [{ track: parsedMidi.tracks[idx], idx }];
        }
      }

      if (selectedTracks.length === 0) {
        if (statusEl) statusEl.textContent = 'No notes found in selected track(s).';
        return;
      }

      const startOffset = isSeekRestart ? Math.max(0, seekStartSec) : midiOffsetSongSec;
      if (isSeekRestart) {
        stopMidiAudioOnly();
      } else {
        stopCurrent();
      }
      midiOffsetSongSec = startOffset;
      midiPaused = false;
      if (statusEl) statusEl.textContent = 'Decoding track sounds…';
      if (playBtn) playBtn.disabled = true;

      try {
        await Tone.start();
        if (selectedSinkId) await applyAudioOutputSink(selectedSinkId, false);
        const context = Tone.getContext().rawContext;

        const trackEntries = [];
        const uniqueSounds = new Map();
        for (const { track, idx } of selectedTracks) {
          const assignedName = midiTrackSettings.get(idx)?.soundName;
          const sound = (assignedName && sounds.find(s => s.name === assignedName)) || defaultSound;
          uniqueSounds.set(sound.name, sound);
          trackEntries.push({ track, idx, sound });
        }

        const decodedBuffers = new Map();
        await Promise.all([...uniqueSounds.values()].map(async s => {
          decodedBuffers.set(s.name, await getMidiSoundBuffer(s, context));
        }));

        const MAX_NOTE_DURATION = 1.8;
        const speed = Number($('midi-tempo')?.value) || 1;
        const octaveOffset = Number($('midi-octave')?.value) || 0;
        const events = [];

        for (const { track, idx, sound } of trackEntries) {
          const buffer = decodedBuffers.get(sound.name);
          if (!buffer) continue;
          const rawNotes = [...track.notes].sort((a, b) => a.time - b.time);

          // Collapse simultaneous chord notes (within 25ms) per track to highest melody note
          // so each track stays clear and recognizable instead of garbled mud.
          const trackNotes = [];
          for (const n of rawNotes) {
            const prev = trackNotes[trackNotes.length - 1];
            if (prev && Math.abs(n.time - prev.time) < 0.025) {
              if (n.midi > prev.midi) trackNotes[trackNotes.length - 1] = n;
            } else {
              trackNotes.push(n);
            }
          }
          if (trackNotes.length === 0) continue;

          // Auto-center pitch around this track's median note (snapped to octaves)
          const sortedMidis = trackNotes.map(n => n.midi).sort((a, b) => a - b);
          const medianMidi = sortedMidis[Math.floor(sortedMidis.length / 2)] || 60;
          const autoOctaveShift = Math.round((medianMidi - 60) / 12) * 12;
          const baseMidi = 60 + autoOctaveShift;

          for (let i = 0; i < trackNotes.length; i++) {
            const note = trackNotes[i];
            const nextNote = trackNotes[i + 1];
            const gapToNext = nextNote
              ? Math.max(0.05, (nextNote.time - note.time) / speed - 0.015)
              : MAX_NOTE_DURATION;
            events.push({
              time: note.time,
              duration: note.duration,
              midi: note.midi,
              velocity: note.velocity,
              trackIdx: idx,
              buffer,
              baseMidi,
              gapToNext
            });
          }
        }

        if (events.length === 0) {
          if (statusEl) statusEl.textContent = 'No playable notes found.';
          updateMidiTransportButtons();
          return;
        }

        events.sort((a, b) => a.time - b.time);
        const lastEv = events[events.length - 1];
        const totalRawSec = lastEv.time + Math.min(lastEv.duration, MAX_NOTE_DURATION);
        midiTotalRawSec = totalRawSec;
        midiCurrentSpeed = speed;

        const clampedOffset = Math.max(0, Math.min(totalRawSec, startOffset));
        midiOffsetSongSec = clampedOffset;

        const limiter = context.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.ratio.value = 12;
        midiMasterGain = context.createGain();
        midiMasterGain.gain.value = (0.7 / Math.sqrt(trackEntries.length)) * effectiveVolume();
        midiMasterGain.connect(limiter);
        limiter.connect(getAudioDestination(context));

        const startAt = context.currentTime + 0.05;
        midiPlayStartAudioTime = startAt;

        let eventIdx = 0;
        while (eventIdx < events.length && events[eventIdx].time < clampedOffset - 0.02) {
          eventIdx++;
        }
        const prevStopByTrack = new Map();

        const scheduleWindow = () => {
          if (!midiPlaying) return;
          const horizon = context.currentTime + 0.9;
          while (eventIdx < events.length) {
            const ev = events[eventIdx];
            const when = startAt + (ev.time - clampedOffset) / speed;
            if (when > horizon) break;
            eventIdx++;
            if (when < context.currentTime - 0.05) continue;

            const dur = Math.max(
              0.05,
              Math.min(ev.duration / speed, ev.buffer.duration, MAX_NOTE_DURATION, ev.gapToNext)
            );

            const prevStop = prevStopByTrack.get(ev.trackIdx);
            if (prevStop) prevStop(when);

            const semitones = ev.midi - ev.baseMidi + octaveOffset * 12;
            const rate = Math.max(0.25, Math.min(4, Math.pow(2, semitones / 12)));

            const src = context.createBufferSource();
            src.buffer = ev.buffer;
            src.playbackRate.value = rate;

            const env = context.createGain();
            const vel = Math.max(0.2, Math.min(1, ev.velocity || 0.85));
            env.gain.setValueAtTime(0.001, when);
            env.gain.linearRampToValueAtTime(vel, when + 0.008);
            env.gain.setValueAtTime(vel, when + Math.max(0.01, dur - 0.03));
            env.gain.exponentialRampToValueAtTime(0.001, when + dur + 0.015);

            src.connect(env);
            env.connect(midiMasterGain);
            src.start(when);
            src.stop(when + dur + 0.025);
            activeMidiNodes.add(src);
            src.onended = () => {
              activeMidiNodes.delete(src);
              try { env.disconnect(); } catch (_) {}
            };

            prevStopByTrack.set(ev.trackIdx, (cutAt) => {
              if (cutAt < when + dur) {
                env.gain.cancelScheduledValues(cutAt);
                env.gain.setValueAtTime(vel, cutAt);
                env.gain.exponentialRampToValueAtTime(0.001, cutAt + 0.02);
                try { src.stop(cutAt + 0.025); } catch (_) {}
              }
            });
          }

          if (eventIdx >= events.length) {
            clearInterval(midiSchedulerTimer);
            midiSchedulerTimer = null;
          }
        };

        midiPlaying = true;
        updateMidiTransportButtons();
        updateMidiSeekUI(clampedOffset, totalRawSec, speed);

        const totalWallSec = totalRawSec / speed;
        const remainingWallSec = Math.max(0.05, (totalRawSec - clampedOffset) / speed);
        const soundLabel = uniqueSounds.size === 1
          ? `"${[...uniqueSounds.values()][0].name}"`
          : `${uniqueSounds.size} sounds across ${trackEntries.length} tracks`;
        if (statusEl) statusEl.textContent = `Playing ${events.length} notes (${formatMidiTime(totalWallSec)}) with ${soundLabel}`;
        setPlaybackLabel(uniqueSounds.size === 1 ? `🎹 ${[...uniqueSounds.values()][0].name}` : `🎹 ${trackEntries.length} MIDI tracks`);

        scheduleWindow();
        midiSchedulerTimer = setInterval(scheduleWindow, 200);
        midiProgressTimer = setInterval(() => {
          if (!midiPlaying) return;
          const curSongSec = Math.min(
            totalRawSec,
            clampedOffset + Math.max(0, context.currentTime - startAt) * speed
          );
          updateMidiSeekUI(curSongSec, totalRawSec, speed);
        }, 100);

        midiEndTimer = setTimeout(() => {
          stopMidi(true);
          if (statusEl) statusEl.textContent = `Finished (${events.length} notes)`;
          updatePlayingUI();
        }, remainingWallSec * 1000 + 250);
      } catch (error) {
        console.error('MIDI playback error:', error);
        stopMidi(true);
        if (statusEl) statusEl.textContent = 'Could not decode sound(s) for MIDI Upload.';
      }
    };

    $('midi-toggle-btn')?.addEventListener('click', () => {
      const panel = $('midi-panel');
      const btn = $('midi-toggle-btn');
      if (!panel) return;
      panel.hidden = !panel.hidden;
      if (btn) {
        btn.classList.toggle('selected', !panel.hidden);
        btn.setAttribute('aria-pressed', String(!panel.hidden));
      }
    });

    $('midi-file-input')?.addEventListener('change', async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      const statusEl = $('midi-status');
      const trackSelect = $('midi-track-select');
      const seekRow = $('midi-seek-row');
      if (!window.Midi) {
        if (statusEl) statusEl.textContent = 'MIDI parser library failed to load.';
        return;
      }
      try {
        stopMidi(true);
        const bytes = await file.arrayBuffer();
        parsedMidi = new window.Midi(bytes);
        midiTrackSettings.clear();
        if (trackSelect) {
          trackSelect.replaceChildren();
          const allOpt = document.createElement('option');
          allOpt.value = 'all';
          allOpt.textContent = 'All enabled tracks';
          trackSelect.appendChild(allOpt);
          let nonEmptyCount = 0;
          let firstNonDrum = 'all';
          parsedMidi.tracks.forEach((track, idx) => {
            if (!track.notes || track.notes.length === 0) return;
            nonEmptyCount++;
            midiTrackSettings.set(idx, { enabled: track.channel !== 9, soundName: '' });
            const opt = document.createElement('option');
            opt.value = String(idx);
            const label = track.name || track.instrument?.name || `Track ${idx + 1}`;
            opt.textContent = `${label} (${track.notes.length} notes)`;
            trackSelect.appendChild(opt);
            if (firstNonDrum === 'all' && track.channel !== 9) {
              firstNonDrum = String(idx);
            }
          });
          trackSelect.value = nonEmptyCount > 1 ? 'all' : firstNonDrum;
          trackSelect.disabled = false;
        }
        renderMidiTrackSounds();
        const totalNotes = parsedMidi.tracks.reduce((sum, t) => sum + t.notes.length, 0);
        midiTotalRawSec = parsedMidi.duration || 0;
        midiCurrentSpeed = Number($('midi-tempo')?.value) || 1;
        midiOffsetSongSec = 0;
        if (seekRow) seekRow.hidden = totalNotes === 0;
        updateMidiSeekUI(0, midiTotalRawSec, midiCurrentSpeed);
        updateMidiTransportButtons();
        if (statusEl) statusEl.textContent = `Loaded "${file.name}" (${totalNotes} notes)`;
      } catch (error) {
        console.error('Failed to parse MIDI:', error);
        parsedMidi = null;
        midiTotalRawSec = 0;
        midiOffsetSongSec = 0;
        midiTrackSettings.clear();
        renderMidiTrackSounds();
        if (seekRow) seekRow.hidden = true;
        updateMidiTransportButtons();
        if (statusEl) statusEl.textContent = 'Invalid MIDI file.';
      }
    });

    $('midi-play-btn')?.addEventListener('click', () => playMidiSong());
    $('midi-pause-btn')?.addEventListener('click', pauseMidi);
    $('midi-stop-btn')?.addEventListener('click', () => {
      stopMidi(true);
      const statusEl = $('midi-status');
      if (statusEl && parsedMidi) statusEl.textContent = 'Stopped at 0:00';
      updatePlayingUI();
    });

    $('midi-seek-bar')?.addEventListener('input', event => {
      midiSeeking = true;
      const speed = Number($('midi-tempo')?.value) || midiCurrentSpeed || 1;
      const totalWall = Math.max(0.1, midiTotalRawSec / speed);
      const curWall = Math.max(0, Math.min(totalWall, Number(event.target.value) || 0));
      const timeLabel = $('midi-time-label');
      if (timeLabel) timeLabel.textContent = `${formatMidiTime(curWall)} / ${formatMidiTime(totalWall)}`;
    });

    $('midi-seek-bar')?.addEventListener('change', event => {
      midiSeeking = false;
      const speed = Number($('midi-tempo')?.value) || midiCurrentSpeed || 1;
      const targetWall = Math.max(0, Number(event.target.value) || 0);
      const targetSongSec = Math.min(midiTotalRawSec, targetWall * speed);
      midiOffsetSongSec = targetSongSec;
      if (midiPlaying) {
        playMidiSong(targetSongSec);
      } else {
        updateMidiSeekUI(targetSongSec, midiTotalRawSec, speed);
        updateMidiTransportButtons();
        const statusEl = $('midi-status');
        if (statusEl && parsedMidi) {
          statusEl.textContent = `${midiPaused ? 'Paused' : 'Ready'} at ${formatMidiTime(targetWall)}`;
        }
      }
    });

    $('midi-tempo')?.addEventListener('change', () => {
      const speed = Number($('midi-tempo')?.value) || 1;
      midiCurrentSpeed = speed;
      if (midiPlaying) {
        const context = window.Tone && Tone.getContext ? Tone.getContext().rawContext : null;
        const curSongSec = context
          ? Math.min(midiTotalRawSec, midiOffsetSongSec + Math.max(0, context.currentTime - midiPlayStartAudioTime) * speed)
          : midiOffsetSongSec;
        playMidiSong(curSongSec);
      } else {
        updateMidiSeekUI(midiOffsetSongSec, midiTotalRawSec, speed);
      }
    });

    const studioTracksEl = $('studio-tracks');
    const studioDropzone = $('studio-dropzone');
    const STUDIO_STORAGE_KEY = 'archives-studio-v1';
    const STEPS = 64;
    const prRows = [
      { name: 'C5', midi: 72, key: 'K', sharp: false },
      { name: 'B4', midi: 71, key: 'J', sharp: false },
      { name: 'A#4', midi: 70, key: 'U', sharp: true },
      { name: 'A4', midi: 69, key: 'H', sharp: false },
      { name: 'G#4', midi: 68, key: 'Y', sharp: true },
      { name: 'G4', midi: 67, key: 'G', sharp: false },
      { name: 'F#4', midi: 66, key: 'T', sharp: true },
      { name: 'F4', midi: 65, key: 'F', sharp: false },
      { name: 'E4', midi: 64, key: 'D', sharp: false },
      { name: 'D#4', midi: 63, key: 'E', sharp: true },
      { name: 'D4', midi: 62, key: 'S', sharp: false },
      { name: 'C#4', midi: 61, key: 'W', sharp: true },
      { name: 'C4', midi: 60, key: 'A', sharp: false }
    ];

    const studioTracks = [];
    let nextTrackId = 1;
    let liveTrackId = null;
    const heldLiveVoices = new Map();

    const getPianoBpm = () => {
      const input = $('piano-bpm');
      const raw = Number(input?.value);
      const clamped = Number.isFinite(raw) ? Math.max(40, Math.min(240, Math.round(raw))) : 120;
      if (input && document.activeElement !== input) input.value = String(clamped);
      return clamped;
    };

    // Snap to eighth notes (1/2 of a quarter-note beat)
    const getStepSec = () => 60 / getPianoBpm() / 2;

    let studioSaveTimer = null;
    const saveStudioState = () => {
      clearTimeout(studioSaveTimer);
      studioSaveTimer = setTimeout(() => {
        try {
          localStorage.setItem(STUDIO_STORAGE_KEY, JSON.stringify({
            bpm: getPianoBpm(),
            tracks: studioTracks.map(t => ({
              soundName: t.soundName,
              octave: t.octave,
              muted: t.muted,
              pattern: t.pattern
            }))
          }));
        } catch (_) {}
      }, 150);
    };

    const scheduleStudioBuffer = (context, buffer, octaveShift, midi, durationSec, holdControl) => {
      const semitones = midi - 60 + octaveShift * 12;
      const rate = Math.max(0.125, Math.min(8, Math.pow(2, semitones / 12)));

      const src = context.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = rate;
      const env = context.createGain();
      const now = context.currentTime;
      const vol = Math.max(0.001, 0.65 * effectiveVolume());
      const targetDur = durationSec ?? getStepSec() * 1.05;
      const dur = Math.min(buffer.duration, targetDur);
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(vol, now + 0.008);
      env.gain.setValueAtTime(vol, now + Math.max(0.01, dur - 0.05));
      env.gain.exponentialRampToValueAtTime(0.001, now + dur + 0.03);
      src.connect(env);
      env.connect(getAudioDestination(context));
      src.start(now);
      src.stop(now + dur + 0.04);
      activeMidiNodes.add(src);
      src.onended = () => {
        activeMidiNodes.delete(src);
        try { env.disconnect(); } catch (_) {}
      };
      if (holdControl) {
        holdControl.stop = () => {
          const t = context.currentTime;
          env.gain.cancelScheduledValues(t);
          env.gain.setValueAtTime(Math.max(0.001, env.gain.value), t);
          env.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
          try { src.stop(t + 0.09); } catch (_) {}
        };
      }
    };

    const playStudioNote = async (soundName, octaveShift, midi, durationSec = null, holdControl = null) => {
      const sound = sounds.find(s => s.name === soundName);
      if (!sound || !window.Tone || !Tone.getContext) return;
      const context = Tone.getContext().rawContext;
      const cached = decodedBufferCache.get(sound.url);
      if (cached && context.state === 'running') {
        if (!holdControl?.released) {
          scheduleStudioBuffer(context, cached, octaveShift, midi, durationSec, holdControl);
        }
        return;
      }
      try {
        if (context.state !== 'running') {
          await Tone.start();
          if (selectedSinkId) await applyAudioOutputSink(selectedSinkId, false);
        }
        if (holdControl?.released) return;
        const buffer = cached || await getMidiSoundBuffer(sound, context);
        if (holdControl?.released) return;
        scheduleStudioBuffer(context, buffer, octaveShift, midi, durationSec, holdControl);
      } catch (error) {
        console.warn('Studio note error:', error);
      }
    };

    const syncLiveButtons = () => {
      pianoLiveKeys = liveTrackId !== null;
      for (const t of studioTracks) {
        if (t.liveBtn) {
          t.liveBtn.setAttribute('aria-pressed', String(t.id === liveTrackId));
        }
      }
    };

    const addStudioTrack = (soundName, savedData = null) => {
      if (!studioTracksEl) return null;
      const track = {
        id: nextTrackId++,
        soundName,
        octave: Number.isFinite(savedData?.octave) ? savedData.octave : 0,
        muted: Boolean(savedData?.muted),
        pattern: prRows.map(() => Array(STEPS).fill(0)),
        rowCells: Array.from({ length: prRows.length }, () => []),
        stepCells: Array.from({ length: STEPS }, () => []),
        keyButtonsByLetter: new Map(),
        liveBtn: null,
        el: null
      };

      if (Array.isArray(savedData?.pattern)) {
        for (let r = 0; r < prRows.length; r++) {
          if (!Array.isArray(savedData.pattern[r])) continue;
          const cols = Math.min(STEPS, savedData.pattern[r].length);
          for (let c = 0; c < cols; c++) {
            const val = Number(savedData.pattern[r][c]);
            if (Number.isInteger(val) && val > 0 && c + val <= STEPS) {
              track.pattern[r][c] = val;
            }
          }
        }
      }

      const card = document.createElement('div');
      card.className = 'studio-track';
      track.el = card;

      const header = document.createElement('div');
      header.className = 'studio-track-header';

      const title = document.createElement('div');
      title.className = 'studio-track-title';
      title.textContent = soundName;

      const actions = document.createElement('div');
      actions.className = 'studio-track-actions';

      const octSelect = document.createElement('select');
      octSelect.className = 'filter-select';
      octSelect.setAttribute('aria-label', `${soundName} octave`);
      for (const oct of [-1, 0, 1]) {
        const opt = document.createElement('option');
        opt.value = String(oct);
        opt.textContent = `Oct ${oct > 0 ? '+' + oct : oct}`;
        octSelect.appendChild(opt);
      }
      octSelect.value = String(track.octave);
      octSelect.addEventListener('change', () => {
        track.octave = Number(octSelect.value) || 0;
        saveStudioState();
      });

      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'overlap-toggle';
      muteBtn.setAttribute('aria-pressed', String(track.muted));
      muteBtn.innerHTML = '<span class="toggle-dot" aria-hidden="true"></span>Mute';
      muteBtn.addEventListener('click', () => {
        track.muted = !track.muted;
        muteBtn.setAttribute('aria-pressed', String(track.muted));
        saveStudioState();
      });

      const liveBtn = document.createElement('button');
      liveBtn.type = 'button';
      liveBtn.className = 'overlap-toggle';
      liveBtn.setAttribute('aria-pressed', 'false');
      liveBtn.innerHTML = '<span class="toggle-dot" aria-hidden="true"></span>Live Keys';
      liveBtn.title = 'Play this track live with keyboard (A–K & W,E,T,Y,U)';
      liveBtn.addEventListener('click', () => {
        liveTrackId = liveTrackId === track.id ? null : track.id;
        syncLiveButtons();
      });
      track.liveBtn = liveBtn;

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'pitch-reset';
      clearBtn.textContent = 'Clear';

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'pitch-reset';
      removeBtn.textContent = '×';
      removeBtn.title = 'Remove track';
      removeBtn.setAttribute('aria-label', `Remove ${soundName} track`);
      removeBtn.addEventListener('click', () => {
        const idx = studioTracks.indexOf(track);
        if (idx !== -1) studioTracks.splice(idx, 1);
        if (liveTrackId === track.id) {
          liveTrackId = studioTracks[0]?.id ?? null;
          syncLiveButtons();
        }
        card.remove();
        saveStudioState();
      });

      actions.append(octSelect, muteBtn, liveBtn, clearBtn, removeBtn);
      header.append(title, actions);
      card.appendChild(header);

      const wrap = document.createElement('div');
      wrap.className = 'pr-wrap';
      const grid = document.createElement('div');
      grid.className = 'pr-grid';
      grid.setAttribute('role', 'grid');
      grid.setAttribute('aria-label', `${soundName} piano roll`);
      wrap.appendChild(grid);
      card.appendChild(wrap);

      let justResized = false;

      const renderNoteInCell = (rIdx, c) => {
        const cell = track.rowCells[rIdx][c];
        cell.querySelector('.pr-note')?.remove();
        const len = track.pattern[rIdx][c];
        cell.setAttribute('aria-pressed', String(len > 0));
        if (!len) return;

        const noteEl = document.createElement('div');
        noteEl.className = 'pr-note';
        noteEl.style.width = `calc(${len} * 100% + ${len - 2}px)`;

        const leftHandle = document.createElement('span');
        leftHandle.className = 'pr-note-handle left';
        leftHandle.title = 'Drag left edge to resize';

        const rightHandle = document.createElement('span');
        rightHandle.className = 'pr-note-handle right';
        rightHandle.title = 'Drag right edge to resize';

        // Left-edge drag: shifts start column while keeping end column anchored
        leftHandle.addEventListener('pointerdown', event => {
          event.preventDefault();
          event.stopPropagation();
          let startCol = c;
          let currentLen = track.pattern[rIdx][startCol];
          const endCol = startCol + currentLen;
          const cellWidth = Math.max(12, cell.getBoundingClientRect().width);

          let minStart = 0;
          for (let k = startCol - 1; k >= 0; k--) {
            if (track.pattern[rIdx][k] > 0) {
              minStart = k + track.pattern[rIdx][k];
              break;
            }
          }
          const origLeft = track.rowCells[rIdx][startCol].getBoundingClientRect().left;
          const origStart = startCol;

          const onMove = moveEvent => {
            const deltaCols = Math.round((moveEvent.clientX - origLeft) / cellWidth);
            const nextStart = Math.max(minStart, Math.min(endCol - 1, origStart + deltaCols));
            if (nextStart !== startCol) {
              track.pattern[rIdx][startCol] = 0;
              renderNoteInCell(rIdx, startCol);
              startCol = nextStart;
              currentLen = endCol - startCol;
              track.pattern[rIdx][startCol] = currentLen;
              renderNoteInCell(rIdx, startCol);
            }
          };

          const onUp = () => {
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            document.removeEventListener('pointercancel', onUp);
            justResized = true;
            setTimeout(() => { justResized = false; }, 50);
            saveStudioState();
            playStudioNote(track.soundName, track.octave, prRows[rIdx].midi, currentLen * getStepSec() * 1.05);
          };

          document.addEventListener('pointermove', onMove);
          document.addEventListener('pointerup', onUp);
          document.addEventListener('pointercancel', onUp);
        });

        // Right-edge drag: stretches or shrinks length
        rightHandle.addEventListener('pointerdown', event => {
          event.preventDefault();
          event.stopPropagation();
          const cellRect = cell.getBoundingClientRect();
          const cellWidth = Math.max(12, cellRect.width);
          let maxLen = STEPS - c;
          for (let k = c + 1; k < STEPS; k++) {
            if (track.pattern[rIdx][k] > 0) {
              maxLen = k - c;
              break;
            }
          }
          let currentLen = track.pattern[rIdx][c];

          const onMove = moveEvent => {
            const dx = moveEvent.clientX - cellRect.left;
            const nextLen = Math.max(1, Math.min(maxLen, Math.ceil(dx / cellWidth)));
            if (nextLen !== currentLen) {
              currentLen = nextLen;
              track.pattern[rIdx][c] = currentLen;
              noteEl.style.width = `calc(${currentLen} * 100% + ${currentLen - 2}px)`;
            }
          };

          const onUp = () => {
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            document.removeEventListener('pointercancel', onUp);
            justResized = true;
            setTimeout(() => { justResized = false; }, 50);
            saveStudioState();
            playStudioNote(track.soundName, track.octave, prRows[rIdx].midi, currentLen * getStepSec() * 1.05);
          };

          document.addEventListener('pointermove', onMove);
          document.addEventListener('pointerup', onUp);
          document.addEventListener('pointercancel', onUp);
        });

        noteEl.addEventListener('click', event => {
          event.stopPropagation();
          if (justResized) return;
          track.pattern[rIdx][c] = 0;
          renderNoteInCell(rIdx, c);
          saveStudioState();
        });

        noteEl.append(leftHandle, rightHandle);
        cell.appendChild(noteEl);
      };

      const isCoveredByNote = (rIdx, c) => {
        for (let k = 0; k < c; k++) {
          const len = track.pattern[rIdx][k];
          if (len > 0 && k + len > c) return k;
        }
        return -1;
      };

      const corner = document.createElement('div');
      corner.className = 'pr-header-cell pr-corner';
      corner.textContent = '1/8';
      grid.appendChild(corner);

      for (let c = 0; c < STEPS; c++) {
        const hCell = document.createElement('div');
        const barNum = Math.floor(c / 8) + 1;
        const beatNum = Math.floor((c % 8) / 2) + 1;
        const isBarStart = c % 8 === 0;
        hCell.className = 'pr-header-cell' +
          (c % 2 === 0 ? ' beat-start' : '') +
          (c > 0 && isBarStart ? ' measure-start' : '');
        hCell.textContent = isBarStart ? `B${barNum}` : (c % 2 === 0 ? String(beatNum) : '&');
        grid.appendChild(hCell);
      }

      let syncingScroll = false;
      wrap.addEventListener('scroll', () => {
        if (syncingScroll) return;
        const left = wrap.scrollLeft;
        studioTracksEl.querySelectorAll('.pr-wrap').forEach(other => {
          if (other !== wrap) {
            syncingScroll = true;
            other.scrollLeft = left;
            syncingScroll = false;
          }
        });
      });

      prRows.forEach((row, rIdx) => {
        const keyBtn = document.createElement('button');
        keyBtn.type = 'button';
        keyBtn.className = 'pr-key' + (row.sharp ? ' is-sharp' : '');
        const label = document.createElement('span');
        label.textContent = row.name;
        const kbd = document.createElement('kbd');
        kbd.textContent = row.key;
        keyBtn.append(label, kbd);
        keyBtn.title = `${row.name} (Key: ${row.key})`;
        keyBtn.addEventListener('pointerdown', event => {
          event.preventDefault();
          keyBtn.classList.add('active');
          const hold = { released: false, stop: null };
          playStudioNote(track.soundName, track.octave, row.midi, 2.5, hold);
          const up = () => {
            if (hold.released) return;
            hold.released = true;
            keyBtn.classList.remove('active');
            if (hold.stop) hold.stop();
          };
          keyBtn.addEventListener('pointerup', up, { once: true });
          keyBtn.addEventListener('pointerleave', up, { once: true });
          keyBtn.addEventListener('pointercancel', up, { once: true });
        });
        track.keyButtonsByLetter.set(row.key.toLowerCase(), { btn: keyBtn, midi: row.midi });
        grid.appendChild(keyBtn);

        for (let c = 0; c < STEPS; c++) {
          const cell = document.createElement('div');
          cell.setAttribute('role', 'gridcell');
          cell.tabIndex = 0;
          cell.className = 'pr-cell' +
            (c % 2 === 0 ? ' beat-start' : '') +
            (c > 0 && c % 8 === 0 ? ' measure-start' : '') +
            (row.sharp ? ' is-sharp-row' : '');
          cell.setAttribute('aria-label', `${soundName} ${row.name} step ${c + 1}`);
          cell.setAttribute('aria-pressed', 'false');
          const toggleCell = () => {
            if (justResized) return;
            const owner = isCoveredByNote(rIdx, c);
            if (owner !== -1) {
              track.pattern[rIdx][owner] = 0;
              renderNoteInCell(rIdx, owner);
              saveStudioState();
              return;
            }
            if (track.pattern[rIdx][c] > 0) {
              track.pattern[rIdx][c] = 0;
              renderNoteInCell(rIdx, c);
            } else {
              track.pattern[rIdx][c] = 1;
              renderNoteInCell(rIdx, c);
              playStudioNote(track.soundName, track.octave, row.midi, getStepSec() * 1.05);
            }
            saveStudioState();
          };
          cell.addEventListener('click', toggleCell);
          cell.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              toggleCell();
            }
          });
          track.rowCells[rIdx].push(cell);
          track.stepCells[c].push(cell);
          grid.appendChild(cell);
        }
      });

      // Render any restored notes
      for (let r = 0; r < prRows.length; r++) {
        for (let c = 0; c < STEPS; c++) {
          if (track.pattern[r][c] > 0) renderNoteInCell(r, c);
        }
      }

      clearBtn.addEventListener('click', () => {
        for (let r = 0; r < prRows.length; r++) {
          for (let c = 0; c < STEPS; c++) {
            if (track.pattern[r][c] > 0) {
              track.pattern[r][c] = 0;
              renderNoteInCell(r, c);
            }
          }
        }
        saveStudioState();
      });

      studioTracks.push(track);
      studioTracksEl.appendChild(card);

      // Pre-decode sound after drop event finishes
      const sObj = sounds.find(s => s.name === soundName);
      if (sObj && window.Tone && Tone.getContext) {
        setTimeout(() => {
          getMidiSoundBuffer(sObj, Tone.getContext().rawContext).catch(() => {});
        }, 0);
      }
      return track;
    };

    const setStudioOpen = open => {
      const panel = $('piano-panel');
      const btn = $('piano-toggle-btn');
      if (!panel) return;
      const isOpen = Boolean(open);
      panel.hidden = !isOpen;
      document.body.classList.toggle('studio-open', isOpen);
      if (btn) {
        btn.classList.toggle('selected', isOpen);
        btn.setAttribute('aria-pressed', String(isOpen));
      }
      if (!isOpen) {
        liveTrackId = null;
        syncLiveButtons();
        stopCurrent();
      } else if (window.Tone && Tone.getContext) {
        for (const t of studioTracks) {
          const sObj = sounds.find(s => s.name === t.soundName);
          if (sObj) getMidiSoundBuffer(sObj, Tone.getContext().rawContext).catch(() => {});
        }
      }
    };

    $('piano-toggle-btn')?.addEventListener('click', () => {
      const panel = $('piano-panel');
      setStudioOpen(panel ? panel.hidden : false);
    });
    $('studio-close-btn')?.addEventListener('click', () => setStudioOpen(false));

    // Drag-and-drop onto Studio panel adds a new track; onto MIDI Upload selects instrument
    const pianoPanelEl = $('piano-panel');
    if (pianoPanelEl) {
      pianoPanelEl.addEventListener('dragover', event => {
        const types = event.dataTransfer ? Array.from(event.dataTransfer.types) : [];
        if (!activeDraggedSoundName && !types.includes(NUMPAD_SOUND_TYPE) && !types.includes('text/plain')) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        pianoPanelEl.classList.add('drag-over');
        studioDropzone?.classList.add('drag-over');
      });
      pianoPanelEl.addEventListener('dragleave', event => {
        if (!pianoPanelEl.contains(event.relatedTarget)) {
          pianoPanelEl.classList.remove('drag-over');
          studioDropzone?.classList.remove('drag-over');
        }
      });
      pianoPanelEl.addEventListener('drop', event => {
        const transfer = event.dataTransfer;
        const name = (transfer && (transfer.getData(NUMPAD_SOUND_TYPE) || transfer.getData('text/plain'))) || activeDraggedSoundName;
        activeDraggedSoundName = '';
        activeDraggedSlotKey = '';
        if (!name || !sounds.some(s => s.name === name)) return;
        event.preventDefault();
        pianoPanelEl.classList.remove('drag-over');
        studioDropzone?.classList.remove('drag-over');
        addStudioTrack(name);
        saveStudioState();
      });
    }

    const midiPanelEl = $('midi-panel');
    if (midiPanelEl) {
      midiPanelEl.addEventListener('dragover', event => {
        const types = event.dataTransfer ? Array.from(event.dataTransfer.types) : [];
        if (!activeDraggedSoundName && !types.includes(NUMPAD_SOUND_TYPE) && !types.includes('text/plain')) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        midiPanelEl.classList.add('drag-over');
      });
      midiPanelEl.addEventListener('dragleave', event => {
        if (!midiPanelEl.contains(event.relatedTarget)) {
          midiPanelEl.classList.remove('drag-over');
        }
      });
      midiPanelEl.addEventListener('drop', event => {
        const transfer = event.dataTransfer;
        const name = (transfer && (transfer.getData(NUMPAD_SOUND_TYPE) || transfer.getData('text/plain'))) || activeDraggedSoundName;
        activeDraggedSoundName = '';
        activeDraggedSlotKey = '';
        if (!name || !sounds.some(s => s.name === name)) return;
        event.preventDefault();
        midiPanelEl.classList.remove('drag-over');
        const sel = $('midi-sound-select');
        if (sel) sel.value = name;
      });
    }

    const startStudio = async () => {
      if (pianoRollPlaying || studioTracks.length === 0) return;
      stopMidi();
      const context = window.Tone && Tone.getContext ? Tone.getContext().rawContext : null;
      if (!context) return;
      await Tone.start();
      if (selectedSinkId) await applyAudioOutputSink(selectedSinkId, false);
      await Promise.all(studioTracks.map(t => {
        const sObj = sounds.find(s => s.name === t.soundName);
        return sObj ? getMidiSoundBuffer(sObj, context).catch(() => {}) : Promise.resolve();
      }));

      pianoRollPlaying = true;
      const playBtn = $('piano-play-btn');
      const pauseBtn = $('piano-pause-btn');
      const stopBtn = $('piano-stop-btn');
      if (playBtn) playBtn.textContent = '▶ Playing';
      if (pauseBtn) pauseBtn.disabled = false;
      if (stopBtn) stopBtn.disabled = false;

      const getLoopSteps = () => {
        let maxEnd = 16;
        for (const t of studioTracks) {
          if (t.muted) continue;
          for (let r = 0; r < prRows.length; r++) {
            for (let c = 0; c < STEPS; c++) {
              const len = t.pattern[r][c];
              if (len > 0 && c + len > maxEnd) maxEnd = c + len;
            }
          }
        }
        return Math.min(STEPS, Math.max(16, Math.ceil(maxEnd / 8) * 8));
      };

      const stepSec = getStepSec();
      let prevStep = null;
      const tick = () => {
        if (!pianoRollPlaying) return;
        const loopSteps = getLoopSteps();
        if (studioStep >= loopSteps) studioStep = 0;
        for (const track of studioTracks) {
          if (prevStep !== null) {
            for (const cell of track.stepCells[prevStep]) cell.classList.remove('playhead');
          }
          for (const cell of track.stepCells[studioStep]) cell.classList.add('playhead');
          if (track.muted) continue;
          for (let r = 0; r < prRows.length; r++) {
            const noteLen = track.pattern[r][studioStep];
            if (noteLen > 0) {
              playStudioNote(track.soundName, track.octave, prRows[r].midi, noteLen * stepSec * 1.05);
            }
          }
        }
        prevStep = studioStep;
        studioStep = (studioStep + 1) % loopSteps;
      };
      tick();
      pianoRollTimer = setInterval(tick, stepSec * 1000);
    };

    $('piano-play-btn')?.addEventListener('click', startStudio);
    $('piano-pause-btn')?.addEventListener('click', () => stopPianoRoll(false));
    $('piano-stop-btn')?.addEventListener('click', () => stopPianoRoll(true));
    $('piano-bpm')?.addEventListener('change', () => {
      getPianoBpm();
      saveStudioState();
      if (pianoRollPlaying) {
        const resumeStep = studioStep;
        stopPianoRoll(false);
        studioStep = resumeStep;
        startStudio();
      }
    });

    $('piano-clear-btn')?.addEventListener('click', () => {
      stopPianoRoll(true);
      for (const track of studioTracks) {
        track.el?.remove();
      }
      studioTracks.length = 0;
      liveTrackId = null;
      syncLiveButtons();
      saveStudioState();
    });

    document.addEventListener('keydown', event => {
      if (!pianoLiveKeys || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          target?.isContentEditable) return;
      const track = studioTracks.find(t => t.id === liveTrackId);
      if (!track) return;
      const letter = event.key.toLowerCase();
      const entry = track.keyButtonsByLetter.get(letter);
      if (!entry) return;
      event.preventDefault();
      entry.btn.classList.add('active');
      const hold = { released: false, stop: null };
      heldLiveVoices.set(letter, hold);
      playStudioNote(track.soundName, track.octave, entry.midi, 2.5, hold);
    });

    document.addEventListener('keyup', event => {
      const letter = event.key.toLowerCase();
      const track = studioTracks.find(t => t.id === liveTrackId);
      const entry = track?.keyButtonsByLetter.get(letter);
      if (entry) entry.btn.classList.remove('active');
      const hold = heldLiveVoices.get(letter);
      if (hold) {
        heldLiveVoices.delete(letter);
        hold.released = true;
        if (hold.stop) hold.stop();
      }
    });

    // Restore saved Studio tracks & BPM from localStorage
    try {
      const savedStudio = JSON.parse(localStorage.getItem(STUDIO_STORAGE_KEY) || 'null');
      if (savedStudio && typeof savedStudio === 'object') {
        if (Number.isFinite(savedStudio.bpm) && $('piano-bpm')) {
          $('piano-bpm').value = String(Math.max(40, Math.min(240, Math.round(savedStudio.bpm))));
        }
        if (Array.isArray(savedStudio.tracks)) {
          for (const t of savedStudio.tracks) {
            if (t && typeof t.soundName === 'string') {
              addStudioTrack(t.soundName, t);
            }
          }
        }
      }
    } catch (_) {}

    $('search-input')?.addEventListener(
      'input',
      render
    );

    const bindEffectInput = (id, commit, format) => {
      const input = $(id);
      if (!input) return;
      input.addEventListener('focus', () => input.select());
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit(input.value);
          input.value = format();
          input.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          input.value = format();
          input.blur();
        }
      });
      input.addEventListener('blur', () => {
        commit(input.value);
        input.value = format();
      });
    };

    bindEffectInput('pitch-value', raw => {
      const num = parseFloat(String(raw).replace(/[^\d.+-]/g, ''));
      if (!Number.isFinite(num)) return;
      if (mode === 'pitch') {
        const st = Math.max(-12, Math.min(12, Math.round(num)));
        setPosition(Math.round((st * 100) / 12));
      } else {
        const rate = Math.max(0.25, Math.min(3, num));
        const pos = rate <= 1
          ? ((rate - 1) / 0.75) * 100
          : ((rate - 1) / 2) * 100;
        setPosition(pos);
      }
    }, () => mode === 'pitch'
      ? `${semitonesFromPosition(position) > 0 ? '+' : ''}${semitonesFromPosition(position)} st`
      : `${rateFromPosition(position).toFixed(2)}×`);

    bindEffectInput('volume-value', raw => {
      const num = parseFloat(String(raw).replace(/[^\d.+-]/g, ''));
      if (Number.isFinite(num)) setVolume(num);
    }, () => `${muted ? 0 : volumeLevel}%`);

    bindEffectInput('reverb-value', raw => {
      const num = parseFloat(String(raw).replace(/[^\d.+-]/g, ''));
      if (Number.isFinite(num)) setReverb(num);
    }, () => `${reverbLevel}%`);

    bindEffectInput('echo-value', raw => {
      const num = parseFloat(String(raw).replace(/[^\d.+-]/g, ''));
      if (Number.isFinite(num)) setEcho(num);
    }, () => `${echoLevel}%`);

    $('pitch-slider')?.addEventListener(
      'input',
      event => setPosition(event.target.value)
    );

    $('pitch-reset')?.addEventListener(
      'click',
      () => setPosition(0)
    );

    const savePresetsStorage = () => {
      try { localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(fxPresets)); }
      catch (error) { console.warn('Unable to save presets:', error); }
    };

    const renderPresets = (selectedName = '') => {
      const select = $('preset-select');
      const delBtn = $('preset-delete');
      if (!select) return;
      const names = Object.keys(fxPresets).sort((a, b) => a.localeCompare(b));
      select.replaceChildren();
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = names.length ? 'Presets…' : 'No saved presets';
      select.appendChild(placeholder);
      for (const name of names) {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        select.appendChild(opt);
      }
      select.value = names.includes(selectedName) ? selectedName : '';
      if (delBtn) delBtn.disabled = !select.value;
    };

    const applyPreset = name => {
      const preset = fxPresets[name];
      if (!preset) return;
      if (preset.mode) setMode(preset.mode);
      if (Number.isFinite(preset.position)) setPosition(preset.position);
      if (Number.isFinite(preset.reverbLevel)) setReverb(preset.reverbLevel);
      if (Number.isFinite(preset.echoLevel)) setEcho(preset.echoLevel);
      if (preset.voiceFilter) setVoiceFilter(preset.voiceFilter);
      if (Number.isFinite(preset.volumeLevel)) setVolume(preset.volumeLevel);
    };

    $('preset-select')?.addEventListener('change', event => {
      const name = event.target.value;
      const delBtn = $('preset-delete');
      if (delBtn) delBtn.disabled = !name;
      if (name) applyPreset(name);
    });

    $('preset-save')?.addEventListener('click', () => {
      const raw = window.prompt('Save current effects as preset:');
      const name = raw ? raw.trim() : '';
      if (!name) return;
      fxPresets[name] = {
        mode,
        position,
        reverbLevel,
        echoLevel,
        voiceFilter,
        volumeLevel
      };
      savePresetsStorage();
      renderPresets(name);
    });

    $('preset-delete')?.addEventListener('click', () => {
      const select = $('preset-select');
      const name = select?.value;
      if (!name || !fxPresets[name]) return;
      delete fxPresets[name];
      savePresetsStorage();
      renderPresets('');
    });

    renderPresets();

    document.querySelectorAll(
      '[data-playback-mode]'
    ).forEach(button => {
      button.addEventListener(
        'click',
        () => setMode(
          button.dataset.playbackMode
        )
      );
    });

    // Keyboard shortcuts: S or / to search; Space or Esc to stop playback.
    document.addEventListener(
      'keydown',
      event => {
        const target = event.target;
        const inField = target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          target?.isContentEditable;

        if (event.key === 'Escape' && !assignmentMenu) {
          const searchInput = $('search-input');
          if (target === searchInput) {
            event.preventDefault();
            if (searchInput.value) {
              searchInput.value = '';
              render();
            }
            searchInput.blur();
            return;
          }
          if (activeInstances.size > 0 || midiPlaying || pianoRollPlaying) {
            event.preventDefault();
            stopCurrent();
          }
          return;
        }

        if (inField || event.ctrlKey || event.metaKey || event.altKey) return;

        if ((event.key.toLowerCase() === 's' && !pianoLiveKeys) || event.key === '/') {
          event.preventDefault();
          $('search-input')?.focus();
          return;
        }

        if (event.code === 'Space' && !(target instanceof HTMLButtonElement)) {
          if (activeInstances.size > 0 || midiPlaying || pianoRollPlaying) {
            event.preventDefault();
            stopCurrent();
          }
        }
      }
    );

    const syncConnection = () => {
      $('offline-indicator')?.classList.toggle(
        'show',
        !navigator.onLine
      );
    };

    window.addEventListener(
      'online',
      () => {
        syncConnection();
        loadSoundList();
      }
    );

    window.addEventListener(
      'offline',
      syncConnection
    );

    syncConnection();

    // Initialize the selected playback mode.
    setMode('pitch');

    // Discover MP3s automatically.
    loadSoundList();

    // Keep existing online-only behavior.
    // Offline caching will be handled later.
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations()
        .then(registrations => {
          for (const registration of registrations) {
            if (registration.scope.startsWith(root.href)) {
              registration.unregister();
            }
          }
        })
        .catch(error => {
          console.warn(
            'Service worker cleanup failed:',
            error
          );
        });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      init,
      { once: true }
    );
  } else {
    init();
  }
})();
