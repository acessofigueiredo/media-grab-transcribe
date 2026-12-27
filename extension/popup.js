const DEFAULT_CONFIG = {
  serverUrl: 'http://127.0.0.1:8765',
  outputDir: '',
  cookiesBrowser: '',
  groqKey: '',
  openaiKey: '',
  geminiKey: '',
  localModel: 'onnx-community/whisper-base',
  lastProvider: 'groq',
  lastLanguage: 'auto',
  showFloatingButton: true,
};

let config = { ...DEFAULT_CONFIG };
let serverOnline = false;
let currentTab = null;
let currentMode = 'video';
let transcribeSource = 'url';
let selectedLocalFile = null;
let inspectedInfo = null;
let lastDownloadFilePath = null;
let lastTranscript = null;
let currentTranscriptView = 'text';
let pollTimers = new Map();

const $ = (id) => document.getElementById(id);

function formatDuration(sec) {
  const s = Math.floor(Number(sec) || 0);
  if (!s) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${m}:${String(r).padStart(2, '0')}`;
}

function formatBytes(bytes) {
  if (!bytes) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let val = bytes;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(1)} ${units[i]}`;
}

function looksLikePlaylistUrl(url) {
  return /[?&]list=|\/playlist\b|\/sets\/|\/album\//i.test(url || '');
}

function apiUrl(endpoint) {
  return `${config.serverUrl.replace(/\/+$/, '')}${endpoint}`;
}

async function loadConfig() {
  const saved = await chrome.storage.local.get(Object.keys(DEFAULT_CONFIG));
  config = { ...DEFAULT_CONFIG, ...saved };

  $('cfgShowFloatingButton').checked = Boolean(config.showFloatingButton);
  $('cfgServerUrl').value = config.serverUrl;
  $('cfgOutputDir').value = config.outputDir;
  $('cfgCookiesBrowser').value = config.cookiesBrowser;
  $('cfgGroqKey').value = config.groqKey;
  $('cfgOpenaiKey').value = config.openaiKey;
  $('cfgGeminiKey').value = config.geminiKey;
  $('cfgLocalModel').value = config.localModel;
  $('transcribeProvider').value = config.lastProvider || 'groq';
  $('transcribeLanguage').value = config.lastLanguage || 'auto';
  toggleGeminiSummaryOption();
}

async function saveConfig() {
  config = {
    ...config,
    showFloatingButton: $('cfgShowFloatingButton').checked,
    serverUrl: ($('cfgServerUrl').value || DEFAULT_CONFIG.serverUrl).trim(),
    outputDir: ($('cfgOutputDir').value || '').trim(),
    cookiesBrowser: $('cfgCookiesBrowser').value,
    groqKey: ($('cfgGroqKey').value || '').trim(),
    openaiKey: ($('cfgOpenaiKey').value || '').trim(),
    geminiKey: ($('cfgGeminiKey').value || '').trim(),
    localModel: $('cfgLocalModel').value,
  };
  await chrome.storage.local.set(config);

  if (currentTab?.id) {
    chrome.tabs.sendMessage(currentTab.id, {
      type: 'TOGGLE_FLOATING_BUTTON',
      enabled: config.showFloatingButton,
    }).catch(() => {});
  }

  showBanner('settingsFeedback', 'Configurações salvas com sucesso!', 'info');
  await checkServerHealth();
}

function showBanner(id, message, type = 'error') {
  const el = $(id);
  el.textContent = message;
  el.className = `banner ${type}`;
  el.classList.remove('hidden');
}

function hideBanner(id) {
  $(id).classList.add('hidden');
}

function updatePlaylistUI(url, info = null) {
  const box = $('playlistBox');
  const txt = $('playlistInfoText');
  const chk = $('chkDownloadPlaylist');

  const isPl = Boolean(info?.isPlaylist) || looksLikePlaylistUrl(url);
  if (!isPl) {
    box.classList.add('hidden');
    chk.checked = false;
    return;
  }

  box.classList.remove('hidden');
  if (info?.isPlaylist) {
    const countTxt = info.playlistCount ? ` (${info.playlistCount} itens)` : '';
    txt.textContent = `${info.playlistTitle || 'Playlist'}${countTxt} — salva em subpasta dedicada`;
    if (/\/playlist\b/i.test(url)) chk.checked = true;
  } else {
    txt.textContent = 'Playlist detectada na URL — salva todos os itens em subpasta dedicada';
    if (/\/playlist\b/i.test(url)) chk.checked = true;
  }
}

async function checkServerHealth() {
  const pill = $('serverStatus');
  const text = $('serverStatusText');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(apiUrl('/api/health'), { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    serverOnline = Boolean(data.ok);
    pill.className = 'server-pill online';
    text.textContent = 'Servidor Online';
    $('serverOfflineBanner').classList.add('hidden');
    return data;
  } catch {
    serverOnline = false;
    pill.className = 'server-pill offline';
    text.textContent = 'Servidor Offline';
    $('serverOfflineBanner').classList.remove('hidden');
    return null;
  }
}

async function collectTabMedia() {
  if (!currentTab?.id) return;
  const combined = new Map();

  try {
    const netRes = await chrome.runtime.sendMessage({ type: 'GET_TAB_MEDIA', tabId: currentTab.id });
    for (const item of netRes?.items || []) {
      combined.set(item.url, item);
    }
  } catch {}

  try {
    const domRes = await chrome.tabs.sendMessage(currentTab.id, { type: 'SCAN_DOM_MEDIA' });
    for (const item of domRes?.items || []) {
      if (!combined.has(item.url)) {
        combined.set(item.url, item);
      }
    }
  } catch {}

  const items = Array.from(combined.values());
  const box = $('detectedBox');
  const list = $('detectedList');
  $('detectedCount').textContent = String(items.length);

  if (items.length === 0) {
    box.classList.add('hidden');
    return;
  }

  box.classList.remove('hidden');
  list.innerHTML = '';

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'detected-item';

    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = item.format;

    const urlSpan = document.createElement('span');
    urlSpan.className = 'url-short';
    urlSpan.title = item.url;
    urlSpan.textContent = item.size
      ? `${item.url.split('/').pop().split('?')[0] || item.url} (${formatBytes(item.size)})`
      : item.url;

    const btnUse = document.createElement('button');
    btnUse.className = 'btn btn-secondary btn-xs';
    btnUse.textContent = 'Usar';
    btnUse.onclick = () => {
      $('mediaUrl').value = item.url;
      $('transcribeUrl').value = item.url;
      updatePlaylistUI(item.url);
      if (serverOnline) inspectCurrentUrl();
    };

    row.append(tag, urlSpan, btnUse);

    if (item.directDownloadable) {
      const btnDirect = document.createElement('button');
      btnDirect.className = 'btn btn-primary btn-xs';
      btnDirect.textContent = 'Direto';
      btnDirect.title = 'Baixar diretamente pelo Chrome sem servidor';
      btnDirect.onclick = async () => {
        await chrome.runtime.sendMessage({ type: 'DIRECT_DOWNLOAD', url: item.url });
      };
      row.appendChild(btnDirect);
    }

    list.appendChild(row);
  }
}

async function inspectCurrentUrl() {
  const url = $('mediaUrl').value.trim();
  updatePlaylistUI(url);
  if (!url || !serverOnline) return;

  hideBanner('downloadError');
  const btn = $('btnInspect');
  btn.disabled = true;
  btn.textContent = 'Analisando...';

  try {
    const res = await fetch(apiUrl('/api/inspect'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        headers: { referer: currentTab?.url || url },
        cookiesFromBrowser: config.cookiesBrowser || undefined,
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Não foi possível analisar esta URL.');
    }

    inspectedInfo = data.info;
    renderMediaPreview(inspectedInfo);
    populateQualities(inspectedInfo);
    updatePlaylistUI(url, inspectedInfo);
  } catch (err) {
    $('mediaPreview').classList.add('hidden');
    showBanner('downloadError', err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Analisar';
  }
}

function renderMediaPreview(info) {
  const card = $('mediaPreview');
  const thumb = $('previewThumb');
  if (info.thumbnail) {
    thumb.src = info.thumbnail;
    thumb.classList.remove('hidden');
  } else {
    thumb.classList.add('hidden');
  }
  $('previewTitle').textContent = info.title || 'Mídia detectada';
  const parts = [info.uploader, info.extractor, formatDuration(info.duration)].filter(Boolean);
  $('previewSub').textContent = parts.join(' • ');
  card.classList.remove('hidden');
}

function populateQualities(info) {
  const select = $('videoQuality');
  const previous = select.value;
  select.innerHTML = '<option value="best">Melhor disponível</option>';

  const list = info?.videoQualities || [];
  if (list.length > 0) {
    for (const q of list) {
      const opt = document.createElement('option');
      opt.value = String(q.height);
      const sizeTxt = q.filesize ? ` (~${formatBytes(q.filesize)})` : '';
      opt.textContent = `${q.label}${sizeTxt}`;
      select.appendChild(opt);
    }
  } else {
    for (const [val, label] of [
      ['2160', '2160p (4K)'],
      ['1080', '1080p (Full HD)'],
      ['720', '720p (HD)'],
      ['480', '480p'],
      ['360', '360p'],
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      select.appendChild(opt);
    }
  }

  if (Array.from(select.options).some((o) => o.value === previous)) {
    select.value = previous;
  }
}

async function startDownload() {
  const url = $('mediaUrl').value.trim();
  if (!url) {
    showBanner('downloadError', 'Informe uma URL válida para baixar.', 'error');
    return;
  }
  hideBanner('downloadError');

  if (!serverOnline) {
    if (/\.(mp4|webm|mp3|m4a|wav|ogg|opus|flac)(\?|$)/i.test(url)) {
      const res = await chrome.runtime.sendMessage({ type: 'DIRECT_DOWNLOAD', url });
      if (!res?.ok) {
        showBanner('downloadError', res?.error || 'Falha no download direto.', 'error');
      }
      return;
    }
    showBanner('downloadError', 'Inicie o servidor local (start-server.bat) para baixar deste site.', 'warning');
    return;
  }

  const downloadPlaylist = $('chkDownloadPlaylist').checked;
  const btn = $('btnStartDownload');
  btn.disabled = true;
  $('downloadDoneActions').classList.add('hidden');
  $('downloadProgressBox').classList.remove('hidden');
  $('downloadStatusMsg').textContent = downloadPlaylist ? 'Iniciando download da playlist...' : 'Iniciando download...';
  $('downloadPercent').textContent = '0%';
  $('downloadBar').style.width = '5%';

  try {
    const payload = {
      url,
      title: downloadPlaylist
        ? (inspectedInfo?.playlistTitle || inspectedInfo?.title || currentTab?.title || url)
        : (inspectedInfo?.title || currentTab?.title || url),
      mode: currentMode,
      quality: $('videoQuality').value,
      format: currentMode === 'audio' ? $('audioFormat').value : $('videoFormat').value,
      audioBitrate: $('audioBitrate').value,
      downloadPlaylist,
      outputDir: config.outputDir || undefined,
      headers: { referer: currentTab?.url || url },
      cookiesFromBrowser: config.cookiesBrowser || undefined,
    };

    const res = await fetch(apiUrl('/api/download'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Erro ao iniciar download.');
    }

    pollJob(data.jobId, {
      onProgress: (job) => {
        $('downloadStatusMsg').textContent = job.message || 'Processando...';
        $('downloadPercent').textContent = `${job.progress || 0}%`;
        $('downloadBar').style.width = `${Math.max(4, job.progress || 0)}%`;
      },
      onDone: (job) => {
        btn.disabled = false;
        $('downloadStatusMsg').textContent = `Concluído: ${job.result?.fileName || 'arquivo salvo'}`;
        $('downloadPercent').textContent = '100%';
        $('downloadBar').style.width = '100%';
        lastDownloadFilePath = job.result?.filePath || job.result?.outputDir || null;
        $('downloadDoneActions').classList.remove('hidden');
        chrome.runtime.sendMessage({
          type: 'NOTIFY',
          title: downloadPlaylist ? 'Playlist baixada!' : 'Download concluído!',
          message: job.result?.fileName || 'Mídia salva na pasta de downloads.',
        });
      },
      onError: (msg) => {
        btn.disabled = false;
        $('downloadProgressBox').classList.add('hidden');
        showBanner('downloadError', msg, 'error');
      },
    });
  } catch (err) {
    btn.disabled = false;
    $('downloadProgressBox').classList.add('hidden');
    showBanner('downloadError', err.message, 'error');
  }
}

function getApiKeyForProvider(provider) {
  if (provider === 'groq') return config.groqKey;
  if (provider === 'openai') return config.openaiKey;
  if (provider === 'gemini') return config.geminiKey;
  return '';
}

async function startTranscription() {
  hideBanner('transcribeError');

  if (!serverOnline) {
    showBanner('transcribeError', 'O servidor local precisa estar rodando (start-server.bat) para transcrever.', 'warning');
    return;
  }

  const provider = $('transcribeProvider').value;
  const language = $('transcribeLanguage').value;
  const apiKey = getApiKeyForProvider(provider);

  if (provider !== 'local' && !apiKey) {
    showBanner('transcribeError', `Configure sua chave de API para ${provider.toUpperCase()} na aba Config.`, 'warning');
    return;
  }

  if (transcribeSource === 'file' && !selectedLocalFile) {
    showBanner('transcribeError', 'Selecione ou arraste um arquivo de áudio/vídeo do seu computador.', 'error');
    return;
  }

  const url = $('transcribeUrl').value.trim() || $('mediaUrl').value.trim();
  if (transcribeSource === 'url' && !url) {
    showBanner('transcribeError', 'Informe a URL do vídeo ou áudio.', 'error');
    return;
  }

  chrome.storage.local.set({ lastProvider: provider, lastLanguage: language });

  const btn = $('btnStartTranscribe');
  btn.disabled = true;
  $('transcribeResultBox').classList.add('hidden');
  $('transcribeProgressBox').classList.remove('hidden');
  $('transcribeStatusMsg').textContent =
    transcribeSource === 'file' ? `Enviando "${selectedLocalFile.name}"...` : 'Extraindo áudio da mídia...';
  $('transcribePercent').textContent = '10%';
  $('transcribeBar').style.width = '10%';

  try {
    let res;
    if (transcribeSource === 'file') {
      const form = new FormData();
      form.append('file', selectedLocalFile, selectedLocalFile.name);
      form.append('provider', provider);
      form.append('apiKey', apiKey);
      form.append('model', provider === 'local' ? config.localModel : '');
      form.append('language', language);
      form.append('includeSummary', String(provider === 'gemini' && $('includeSummary').checked));

      res = await fetch(apiUrl('/api/transcribe-file'), {
        method: 'POST',
        body: form,
      });
    } else {
      res = await fetch(apiUrl('/api/transcribe'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          title: inspectedInfo?.title || currentTab?.title || url,
          provider,
          apiKey,
          model: provider === 'local' ? config.localModel : '',
          language,
          includeSummary: provider === 'gemini' && $('includeSummary').checked,
          headers: { referer: currentTab?.url || url },
          cookiesFromBrowser: config.cookiesBrowser || undefined,
        }),
      });
    }

    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Erro ao iniciar transcrição.');
    }

    pollJob(data.jobId, {
      onProgress: (job) => {
        $('transcribeStatusMsg').textContent = job.message || 'Transcrevendo...';
        $('transcribePercent').textContent = `${job.progress || 0}%`;
        $('transcribeBar').style.width = `${Math.max(8, job.progress || 0)}%`;
      },
      onDone: (job) => {
        btn.disabled = false;
        $('transcribeProgressBox').classList.add('hidden');
        displayTranscript(job.result);
        chrome.runtime.sendMessage({
          type: 'NOTIFY',
          title: 'Transcrição concluída!',
          message: `Pronta para copiar ou exportar (${(job.result?.text || '').length} caracteres).`,
        });
      },
      onError: (msg) => {
        btn.disabled = false;
        $('transcribeProgressBox').classList.add('hidden');
        showBanner('transcribeError', msg, 'error');
      },
    });
  } catch (err) {
    btn.disabled = false;
    $('transcribeProgressBox').classList.add('hidden');
    showBanner('transcribeError', err.message, 'error');
  }
}

function displayTranscript(result) {
  lastTranscript = result;
  currentTranscriptView = 'text';
  $('transcribeResultBox').classList.remove('hidden');

  const hasSummary = Boolean(result?.summary);
  $('pillSummary').classList.toggle('hidden', !hasSummary);
  updateTranscriptView('text');
}

function updateTranscriptView(view) {
  currentTranscriptView = view;
  document.querySelectorAll('.pill[data-tview]').forEach((el) => {
    el.classList.toggle('active', el.dataset.tview === view);
  });

  if (!lastTranscript) return;
  if (view === 'summary') {
    $('transcriptOutput').value = lastTranscript.summary || '';
  } else if (view === 'timestamps') {
    const lines = (lastTranscript.segments || []).map(
      (s) => `[${formatDuration(s.start) || '0:00'} - ${formatDuration(s.end) || '0:00'}] ${s.text}`
    );
    $('transcriptOutput').value = lines.join('\n');
  } else {
    $('transcriptOutput').value = lastTranscript.text || '';
  }
}

function downloadTextFile(content, filename, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function pollJob(jobId, callbacks) {
  if (pollTimers.has(jobId)) clearInterval(pollTimers.get(jobId));

  const timer = setInterval(async () => {
    try {
      const res = await fetch(apiUrl(`/api/jobs/${jobId}`));
      const data = await res.json();
      if (!res.ok || !data.job) return;
      const job = data.job;

      if (job.status === 'completed') {
        clearInterval(timer);
        pollTimers.delete(jobId);
        callbacks.onDone?.(job);
      } else if (job.status === 'error') {
        clearInterval(timer);
        pollTimers.delete(jobId);
        callbacks.onError?.(job.error || job.message || 'Erro desconhecido.');
      } else {
        callbacks.onProgress?.(job);
      }
    } catch {}
  }, 900);

  pollTimers.set(jobId, timer);
}

async function loadHistory() {
  const list = $('historyList');
  if (!serverOnline) {
    list.innerHTML = '<div class="empty-state">Inicie o servidor local para ver o histórico de tarefas.</div>';
    return;
  }

  try {
    const res = await fetch(apiUrl('/api/jobs'));
    const data = await res.json();
    const items = data.jobs || [];

    if (items.length === 0) {
      list.innerHTML = '<div class="empty-state">Nenhuma tarefa registrada ainda.</div>';
      return;
    }

    list.innerHTML = '';
    for (const job of items) {
      const card = document.createElement('div');
      card.className = 'history-item';

      const top = document.createElement('div');
      top.className = 'history-top';

      const title = document.createElement('div');
      title.className = 'history-title';
      title.title = job.title || job.url;
      const prefix = job.type === 'transcribe' ? '[Transcrição]' : job.downloadPlaylist ? '[Playlist]' : '[Download]';
      title.textContent = `${prefix} ${job.title || job.url}`;

      const badge = document.createElement('span');
      badge.className = `badge ${job.status}`;
      badge.textContent =
        job.status === 'completed' ? 'Concluído' : job.status === 'error' ? 'Erro' : `${job.progress || 0}%`;

      top.append(title, badge);

      const sub = document.createElement('div');
      sub.className = 'history-sub';
      const infoText = document.createElement('span');
      infoText.textContent = job.message || '';
      sub.appendChild(infoText);

      if (job.status === 'completed' && job.type === 'download' && (job.result?.filePath || job.result?.outputDir)) {
        const btnOpen = document.createElement('button');
        btnOpen.className = 'link-btn';
        btnOpen.textContent = 'Abrir pasta';
        btnOpen.onclick = () => openFolder(job.result.filePath || job.result.outputDir);
        sub.appendChild(btnOpen);
      } else if (job.status === 'completed' && job.type === 'transcribe' && job.result) {
        const btnView = document.createElement('button');
        btnView.className = 'link-btn';
        btnView.textContent = 'Ver texto';
        btnView.onclick = () => {
          switchTab('transcribe');
          displayTranscript(job.result);
        };
        sub.appendChild(btnView);
      }

      card.append(top, sub);
      list.appendChild(card);
    }
  } catch {
    list.innerHTML = '<div class="empty-state">Erro ao carregar histórico.</div>';
  }
}

async function openFolder(filePath) {
  try {
    await fetch(apiUrl('/api/open-folder'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath }),
    });
  } catch {}
}

function switchTab(tabName) {
  document.querySelectorAll('.tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === tabName);
  });
  document.querySelectorAll('.panel').forEach((p) => {
    p.classList.toggle('active', p.id === `panel-${tabName}`);
  });
  if (tabName === 'history') loadHistory();
}

function toggleGeminiSummaryOption() {
  const isGemini = $('transcribeProvider').value === 'gemini';
  $('geminiSummaryRow').classList.toggle('hidden', !isGemini);
}

function setSelectedFile(file) {
  selectedLocalFile = file || null;
  if (selectedLocalFile) {
    $('selectedFileLabel').textContent = `${selectedLocalFile.name} (${formatBytes(selectedLocalFile.size)})`;
  } else {
    $('selectedFileLabel').textContent = 'MP4, MKV, WEBM, MP3, WAV, M4A, OGG, FLAC...';
  }
}

function bindEvents() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll('.mode-btn[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentMode = btn.dataset.mode;
      document.querySelectorAll('.mode-btn[data-mode]').forEach((b) => b.classList.toggle('active', b === btn));
      $('videoOptions').classList.toggle('hidden', currentMode !== 'video');
      $('audioOptions').classList.toggle('hidden', currentMode !== 'audio');
    });
  });

  document.querySelectorAll('.tsrc-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      transcribeSource = btn.dataset.tsrc;
      document.querySelectorAll('.tsrc-btn').forEach((b) => b.classList.toggle('active', b === btn));
      $('transcribeUrlWrap').classList.toggle('hidden', transcribeSource !== 'url');
      $('transcribeFileWrap').classList.toggle('hidden', transcribeSource !== 'file');
    });
  });

  const dropzone = $('transcribeFileWrap');
  const fileInput = $('localMediaFile');
  dropzone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => setSelectedFile(fileInput.files?.[0]));
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) setSelectedFile(file);
  });

  $('mediaUrl').addEventListener('input', () => updatePlaylistUI($('mediaUrl').value.trim()));
  $('btnInspect').addEventListener('click', inspectCurrentUrl);
  $('btnUsePageUrl').addEventListener('click', () => {
    if (currentTab?.url) {
      $('mediaUrl').value = currentTab.url;
      $('transcribeUrl').value = currentTab.url;
      updatePlaylistUI(currentTab.url);
      if (serverOnline) inspectCurrentUrl();
    }
  });

  $('btnStartDownload').addEventListener('click', startDownload);
  $('btnQuickTranscribe').addEventListener('click', () => {
    $('transcribeUrl').value = $('mediaUrl').value.trim();
    switchTab('transcribe');
  });

  $('btnOpenFolder').addEventListener('click', () => {
    if (lastDownloadFilePath) openFolder(lastDownloadFilePath);
  });

  $('transcribeProvider').addEventListener('change', toggleGeminiSummaryOption);
  $('btnStartTranscribe').addEventListener('click', startTranscription);

  document.querySelectorAll('.pill[data-tview]').forEach((pill) => {
    pill.addEventListener('click', () => updateTranscriptView(pill.dataset.tview));
  });

  $('btnCopyText').addEventListener('click', async () => {
    const val = $('transcriptOutput').value;
    if (!val) return;
    await navigator.clipboard.writeText(val);
    const btn = $('btnCopyText');
    btn.textContent = 'Copiado!';
    setTimeout(() => (btn.textContent = 'Copiar'), 1400);
  });

  $('btnExportTxt').addEventListener('click', () => {
    if (!lastTranscript) return;
    downloadTextFile(lastTranscript.text || '', 'transcricao.txt');
  });
  $('btnExportSrt').addEventListener('click', () => {
    if (!lastTranscript) return;
    downloadTextFile(lastTranscript.srt || '', 'legendas.srt');
  });
  $('btnExportVtt').addEventListener('click', () => {
    if (!lastTranscript) return;
    downloadTextFile(lastTranscript.vtt || '', 'legendas.vtt');
  });

  $('btnRefreshHistory').addEventListener('click', loadHistory);
  $('btnSaveSettings').addEventListener('click', saveConfig);
  $('btnTestServer').addEventListener('click', async () => {
    const health = await checkServerHealth();
    if (!health) {
      showBanner('settingsFeedback', 'Não foi possível conectar ao servidor local. Verifique se start-server.bat está rodando.', 'error');
      return;
    }
    const ytdlpTxt = health.ytdlp ? `yt-dlp ${health.ytdlp.version}` : 'yt-dlp ausente';
    const ffmpegTxt = health.ffmpeg ? 'FFmpeg OK' : 'FFmpeg ausente';
    const whisperTxt = health.localWhisper ? 'Whisper Local OK' : 'Whisper Local não instalado';
    showBanner('settingsFeedback', `Conectado! ${ytdlpTxt} • ${ffmpegTxt} • ${whisperTxt}`, 'info');
  });
}

async function init() {
  bindEvents();
  await loadConfig();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || null;
  if (currentTab?.url && /^https?:\/\//i.test(currentTab.url)) {
    $('mediaUrl').value = currentTab.url;
    $('transcribeUrl').value = currentTab.url;
    updatePlaylistUI(currentTab.url);
  }

  await Promise.all([checkServerHealth(), collectTabMedia()]);

  if (serverOnline && currentTab?.url && /youtube\.com\/(watch|playlist)|youtu\.be|vimeo\.com|tiktok\.com|instagram\.com\/(p|reel)|x\.com\/.+\/status|twitter\.com\/.+\/status|twitch\.tv|soundcloud\.com/i.test(currentTab.url)) {
    inspectCurrentUrl();
  }
}

init();
