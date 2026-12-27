// Service Worker: monitora streams/arquivos de midia por aba, coordena downloads diretos e acoes rapidas do botao flutuante

const MEDIA_EXT_REGEX = /\.(mp4|webm|mkv|mov|m3u8|mpd|mp3|m4a|wav|ogg|opus|flac)(\?|#|$)/i;
const MEDIA_MIME_PREFIXES = ['video/', 'audio/'];
const STREAM_MIMES = [
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'application/dash+xml',
];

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

// Mapa em memoria: tabId -> Map(url -> mediaEntry)
const tabMediaMap = new Map();

function isIgnoredUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return true;
  if (url.startsWith('http://127.0.0.1:8765') || url.startsWith('http://localhost:8765')) return true;
  if (/\.(ts|m4s|vtt)(\?|$)/i.test(url)) return true;
  if (/googlevideo\.com\/videoplayback/i.test(url)) return true;
  return false;
}

function classifyMedia(url, contentType = '') {
  const ct = (contentType || '').toLowerCase();
  const lowerUrl = url.toLowerCase();

  if (lowerUrl.includes('.m3u8') || ct.includes('mpegurl')) {
    return { kind: 'stream', format: 'HLS (m3u8)', directDownloadable: false };
  }
  if (lowerUrl.includes('.mpd') || ct.includes('dash+xml')) {
    return { kind: 'stream', format: 'DASH (mpd)', directDownloadable: false };
  }
  if (ct.startsWith('audio/') || /\.(mp3|m4a|wav|ogg|opus|flac)(\?|$)/i.test(lowerUrl)) {
    const ext = (lowerUrl.match(/\.(mp3|m4a|wav|ogg|opus|flac)/i)?.[1] || ct.split('/')[1] || 'audio').toUpperCase();
    return { kind: 'audio', format: ext, directDownloadable: true };
  }
  const ext = (lowerUrl.match(/\.(mp4|webm|mkv|mov)/i)?.[1] || ct.split('/')[1] || 'video').toUpperCase();
  return { kind: 'video', format: ext, directDownloadable: true };
}

function addDetectedMedia(tabId, url, meta = {}) {
  if (tabId < 0 || isIgnoredUrl(url)) return;
  if (!tabMediaMap.has(tabId)) {
    tabMediaMap.set(tabId, new Map());
  }
  const map = tabMediaMap.get(tabId);
  if (map.size >= 30 && !map.has(url)) return;

  const info = classifyMedia(url, meta.contentType);
  const existing = map.get(url);
  map.set(url, {
    url,
    kind: info.kind,
    format: info.format,
    directDownloadable: info.directDownloadable,
    size: meta.size || existing?.size || null,
    contentType: meta.contentType || existing?.contentType || '',
    source: meta.source || existing?.source || 'network',
    detectedAt: Date.now(),
  });

  updateBadge(tabId);
}

function updateBadge(tabId) {
  const count = tabMediaMap.get(tabId)?.size || 0;
  chrome.action.setBadgeText({ tabId, text: count > 0 ? String(count) : '' }).catch(() => {});
  if (count > 0) {
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#6366f1' }).catch(() => {});
  }
}

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || isIgnoredUrl(details.url)) return;
    const headers = details.responseHeaders || [];
    const ctHeader = headers.find((h) => h.name.toLowerCase() === 'content-type');
    const clHeader = headers.find((h) => h.name.toLowerCase() === 'content-length');
    const contentType = (ctHeader?.value || '').split(';')[0].trim().toLowerCase();
    const size = clHeader ? parseInt(clHeader.value, 10) || null : null;

    const matchesMime =
      MEDIA_MIME_PREFIXES.some((p) => contentType.startsWith(p)) ||
      STREAM_MIMES.some((m) => contentType.includes(m));
    const matchesExt = MEDIA_EXT_REGEX.test(details.url);

    if (matchesMime || matchesExt) {
      addDetectedMedia(details.tabId, details.url, { contentType, size, source: 'network' });
    }
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMediaMap.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading' && changeInfo.url) {
    tabMediaMap.delete(tabId);
    updateBadge(tabId);
  }
});

async function handleQuickAction(msg) {
  const saved = await chrome.storage.local.get(Object.keys(DEFAULT_CONFIG));
  const cfg = { ...DEFAULT_CONFIG, ...saved };
  const baseUrl = (cfg.serverUrl || DEFAULT_CONFIG.serverUrl).replace(/\/+$/, '');

  const targetUrl = msg.mediaUrl || msg.pageUrl;
  const referer = msg.pageUrl || targetUrl;

  if (msg.action === 'download_video' || msg.action === 'download_audio') {
    const mode = msg.action === 'download_audio' ? 'audio' : 'video';
    try {
      const res = await fetch(`${baseUrl}/api/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: targetUrl,
          title: msg.title || targetUrl,
          mode,
          quality: 'best',
          format: mode === 'audio' ? 'mp3' : 'mp4',
          audioBitrate: '192',
          outputDir: cfg.outputDir || undefined,
          headers: { referer },
          cookiesFromBrowser: cfg.cookiesBrowser || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Erro ao iniciar download.');
      return { ok: true, jobId: data.jobId, serverUrl: baseUrl };
    } catch (err) {
      // Fallback para download direto caso servidor esteja offline e seja arquivo direto
      if (msg.directVideoSrc && /\.(mp4|webm|mp3|m4a|wav|ogg)(\?|$)/i.test(msg.directVideoSrc)) {
        return new Promise((resolve) => {
          chrome.downloads.download({ url: msg.directVideoSrc }, (downloadId) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
            } else {
              resolve({ ok: true, direct: true, downloadId });
            }
          });
        });
      }
      return {
        ok: false,
        error: 'Servidor local offline. Inicie start-server.bat para baixar deste site.',
      };
    }
  }

  if (msg.action === 'transcribe') {
    const provider = cfg.lastProvider || 'groq';
    const apiKey =
      provider === 'groq' ? cfg.groqKey : provider === 'openai' ? cfg.openaiKey : provider === 'gemini' ? cfg.geminiKey : '';

    if (provider !== 'local' && !apiKey) {
      return {
        ok: false,
        error: `Configure sua chave de API (${provider.toUpperCase()}) no popup da extensao > Config.`,
      };
    }

    try {
      const res = await fetch(`${baseUrl}/api/transcribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: targetUrl,
          title: msg.title || targetUrl,
          provider,
          apiKey,
          model: provider === 'local' ? cfg.localModel : '',
          language: cfg.lastLanguage || 'auto',
          includeSummary: provider === 'gemini',
          headers: { referer },
          cookiesFromBrowser: cfg.cookiesBrowser || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Erro ao iniciar transcricao.');
      return { ok: true, jobId: data.jobId, serverUrl: baseUrl };
    } catch {
      return {
        ok: false,
        error: 'Servidor local offline. Inicie start-server.bat para transcrever.',
      };
    }
  }

  if (msg.action === 'poll_job') {
    try {
      const res = await fetch(`${baseUrl}/api/jobs/${msg.jobId}`);
      const data = await res.json();
      return { ok: res.ok, job: data.job || null };
    } catch {
      return { ok: false, job: null };
    }
  }

  return { ok: false, error: 'Acao desconhecida.' };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'GET_TAB_MEDIA') {
    const map = tabMediaMap.get(msg.tabId);
    const items = map ? Array.from(map.values()).sort((a, b) => b.detectedAt - a.detectedAt) : [];
    sendResponse({ items });
    return true;
  }

  if (msg?.type === 'DIRECT_DOWNLOAD') {
    chrome.downloads.download(
      {
        url: msg.url,
        filename: msg.filename || undefined,
        saveAs: Boolean(msg.saveAs),
      },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse({ ok: true, downloadId });
        }
      }
    );
    return true;
  }

  if (msg?.type === 'NOTIFY') {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: msg.title || 'MediaGrab & Transcribe',
      message: msg.message || '',
    });
    sendResponse({ ok: true });
    return true;
  }

  if (msg?.type === 'QUICK_ACTION') {
    handleQuickAction(msg).then(sendResponse);
    return true;
  }
});
