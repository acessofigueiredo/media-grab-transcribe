// Content script: escaneia <video>/<audio> no DOM e exibe botao flutuante discreto sobre videos

function scanDomMedia() {
  const results = [];
  const seen = new Set();

  const collect = (el, kind) => {
    const candidates = new Set();
    if (el.currentSrc && /^https?:\/\//i.test(el.currentSrc)) candidates.add(el.currentSrc);
    if (el.src && /^https?:\/\//i.test(el.src)) candidates.add(el.src);
    el.querySelectorAll('source').forEach((s) => {
      if (s.src && /^https?:\/\//i.test(s.src)) candidates.add(s.src);
    });

    for (const url of candidates) {
      if (seen.has(url)) continue;
      seen.add(url);
      results.push({
        url,
        kind,
        format: kind === 'audio' ? 'AUDIO (DOM)' : 'VIDEO (DOM)',
        directDownloadable: !/\.(m3u8|mpd)(\?|$)/i.test(url),
        width: el.videoWidth || null,
        height: el.videoHeight || null,
        duration: Number.isFinite(el.duration) ? Math.round(el.duration) : null,
        poster: el.poster || null,
        source: 'dom',
      });
    }
  };

  document.querySelectorAll('video').forEach((v) => collect(v, 'video'));
  document.querySelectorAll('audio').forEach((a) => collect(a, 'audio'));

  return {
    pageTitle: document.title || '',
    pageUrl: window.location.href,
    items: results,
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'SCAN_DOM_MEDIA') {
    sendResponse(scanDomMedia());
    return true;
  }
  if (msg?.type === 'TOGGLE_FLOATING_BUTTON') {
    floatingEnabled = Boolean(msg.enabled);
    if (!floatingEnabled) hideOverlay();
    sendResponse({ ok: true });
    return true;
  }
});

// ========================
// BOTAO FLUTUANTE EM VIDEOS
// ========================
let floatingEnabled = true;
let hiddenForThisPage = false;
let activeVideo = null;
let overlayHost = null;
let overlayShadow = null;
let overlayRoot = null;
let menuOpen = false;
let hideTimeout = null;

chrome.storage.local.get(['showFloatingButton'], (res) => {
  if (typeof res.showFloatingButton === 'boolean') {
    floatingEnabled = res.showFloatingButton;
  }
});

function ensureOverlay() {
  if (overlayHost) return;
  overlayHost = document.createElement('div');
  overlayHost.id = 'mediagrab-floating-host';
  overlayHost.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;top:0;left:0;display:none;';
  overlayShadow = overlayHost.attachShadow({ mode: 'open' });

  overlayShadow.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; }
      .wrap {
        position: relative;
        pointer-events: auto;
        display: inline-flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 6px;
      }
      .trigger {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        background: rgba(15, 17, 23, 0.88);
        color: #eef1f7;
        border: 1px solid rgba(99, 102, 241, 0.7);
        border-radius: 999px;
        padding: 5px 11px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        backdrop-filter: blur(8px);
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
        transition: transform 0.15s ease, background 0.15s ease;
      }
      .trigger:hover {
        background: rgba(99, 102, 241, 0.95);
        transform: translateY(-1px);
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: linear-gradient(135deg, #6366f1, #10b981);
      }
      .menu {
        display: none;
        flex-direction: column;
        gap: 4px;
        min-width: 195px;
        background: rgba(18, 21, 30, 0.96);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 10px;
        padding: 6px;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
        backdrop-filter: blur(10px);
      }
      .menu.open { display: flex; }
      .item {
        background: transparent;
        border: none;
        color: #eef1f7;
        text-align: left;
        padding: 7px 9px;
        border-radius: 7px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .item:hover { background: rgba(99, 102, 241, 0.25); }
      .item.accent:hover { background: rgba(16, 185, 129, 0.25); }
      .item.muted { color: #96a0b5; font-size: 11px; font-weight: 500; }
      .toast {
        display: none;
        max-width: 260px;
        background: rgba(18, 21, 30, 0.96);
        color: #eef1f7;
        border: 1px solid rgba(16, 185, 129, 0.55);
        border-radius: 9px;
        padding: 8px 10px;
        font-size: 11.5px;
        line-height: 1.35;
        box-shadow: 0 8px 24px rgba(0,0,0,0.5);
      }
      .toast.show { display: block; }
      .toast.err { border-color: rgba(239, 68, 68, 0.7); color: #fecaca; }
      .toast-btn {
        margin-top: 6px;
        background: #10b981;
        color: #062118;
        border: none;
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
      }
    </style>
    <div class="wrap" id="mgWrap">
      <button class="trigger" id="mgTrigger" title="MediaGrab & Transcribe">
        <span class="dot"></span>
        <span>MediaGrab</span>
      </button>
      <div class="menu" id="mgMenu">
        <button class="item" data-act="download_video">Baixar Vídeo (MP4)</button>
        <button class="item" data-act="download_audio">Baixar Áudio (MP3)</button>
        <button class="item accent" data-act="transcribe">Transcrever Áudio</button>
        <button class="item muted" data-act="hide_page">Ocultar nesta aba</button>
      </div>
      <div class="toast" id="mgToast"></div>
    </div>
  `;

  document.documentElement.appendChild(overlayHost);
  overlayRoot = overlayShadow.getElementById('mgWrap');

  const trigger = overlayShadow.getElementById('mgTrigger');
  const menu = overlayShadow.getElementById('mgMenu');

  overlayRoot.addEventListener('mouseenter', () => {
    if (hideTimeout) clearTimeout(hideTimeout);
  });
  overlayRoot.addEventListener('mouseleave', () => {
    if (!menuOpen) scheduleHide();
  });

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    menuOpen = !menuOpen;
    menu.classList.toggle('open', menuOpen);
  });

  menu.querySelectorAll('.item').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = btn.dataset.act;
      menuOpen = false;
      menu.classList.remove('open');
      if (act === 'hide_page') {
        hiddenForThisPage = true;
        hideOverlay();
        return;
      }
      runOverlayAction(act);
    });
  });

  document.addEventListener('click', () => {
    if (menuOpen) {
      menuOpen = false;
      menu.classList.remove('open');
    }
  });
}

function showToast(text, { isError = false, copyText = null, durationMs = 5000 } = {}) {
  ensureOverlay();
  const toast = overlayShadow.getElementById('mgToast');
  toast.className = `toast show${isError ? ' err' : ''}`;
  toast.textContent = text;

  if (copyText) {
    const btn = document.createElement('button');
    btn.className = 'toast-btn';
    btn.textContent = 'Copiar transcrição';
    btn.onclick = async (e) => {
      e.stopPropagation();
      await navigator.clipboard.writeText(copyText);
      btn.textContent = 'Copiado!';
    };
    toast.appendChild(document.createElement('br'));
    toast.appendChild(btn);
  }

  clearTimeout(toast._t);
  if (durationMs > 0) {
    toast._t = setTimeout(() => {
      toast.classList.remove('show');
    }, durationMs);
  }
}

async function runOverlayAction(action) {
  const directVideoSrc =
    activeVideo?.currentSrc && /^https?:\/\//i.test(activeVideo.currentSrc)
      ? activeVideo.currentSrc
      : null;

  // Em sites conhecidos (YouTube/Vimeo/etc) usa a URL da pagina; em players HTML5 diretos usa o src direto se existir
  const isKnownSite = /youtube\.com|youtu\.be|vimeo\.com|tiktok\.com|instagram\.com|x\.com|twitter\.com|twitch\.tv/i.test(
    window.location.hostname
  );
  const mediaUrl = !isKnownSite && directVideoSrc ? directVideoSrc : window.location.href;

  showToast(
    action === 'transcribe' ? 'Iniciando transcrição...' : 'Iniciando download...',
    { durationMs: 0 }
  );

  const res = await chrome.runtime.sendMessage({
    type: 'QUICK_ACTION',
    action,
    mediaUrl,
    directVideoSrc,
    pageUrl: window.location.href,
    title: document.title,
  });

  if (!res?.ok) {
    showToast(res?.error || 'Falha ao executar ação.', { isError: true, durationMs: 6000 });
    return;
  }

  if (res.direct) {
    showToast('Download iniciado pelo Chrome!', { durationMs: 4000 });
    return;
  }

  // Acompanha progresso do job no servidor
  const jobId = res.jobId;
  const poll = setInterval(async () => {
    const st = await chrome.runtime.sendMessage({ type: 'QUICK_ACTION', action: 'poll_job', jobId });
    const job = st?.job;
    if (!job) return;

    if (job.status === 'completed') {
      clearInterval(poll);
      if (action === 'transcribe') {
        const txt = job.result?.text || '';
        showToast(`Transcrição pronta! (${txt.length} caracteres)`, {
          copyText: txt,
          durationMs: 15000,
        });
      } else {
        showToast(`Concluído: ${job.result?.fileName || 'salvo em Downloads/MediaGrab'}`, {
          durationMs: 6000,
        });
      }
    } else if (job.status === 'error') {
      clearInterval(poll);
      showToast(job.error || 'Erro no processamento.', { isError: true, durationMs: 7000 });
    } else {
      showToast(`${job.message || 'Processando...'} (${job.progress || 0}%)`, { durationMs: 0 });
    }
  }, 1100);
}

function positionOverlayForVideo(video) {
  if (!video || !overlayHost) return;
  const rect = video.getBoundingClientRect();
  if (rect.width < 200 || rect.height < 120 || rect.bottom < 0 || rect.top > window.innerHeight) {
    hideOverlay();
    return;
  }
  overlayHost.style.display = 'block';
  overlayHost.style.top = `${Math.max(8, rect.top + 12)}px`;
  overlayHost.style.left = 'auto';
  overlayHost.style.right = `${Math.max(8, window.innerWidth - rect.right + 12)}px`;
}

function hideOverlay() {
  if (overlayHost) {
    overlayHost.style.display = 'none';
  }
  menuOpen = false;
  if (overlayShadow) {
    overlayShadow.getElementById('mgMenu')?.classList.remove('open');
  }
}

function scheduleHide() {
  if (hideTimeout) clearTimeout(hideTimeout);
  hideTimeout = setTimeout(() => {
    if (!menuOpen) hideOverlay();
  }, 900);
}

function attachVideoListeners(video) {
  if (video.dataset.mgBound) return;
  video.dataset.mgBound = '1';

  const onEnter = () => {
    if (!floatingEnabled || hiddenForThisPage) return;
    const rect = video.getBoundingClientRect();
    if (rect.width < 200 || rect.height < 120) return;
    if (hideTimeout) clearTimeout(hideTimeout);
    activeVideo = video;
    ensureOverlay();
    positionOverlayForVideo(video);
  };

  video.addEventListener('mouseenter', onEnter);
  video.addEventListener('mousemove', onEnter);
  video.addEventListener('mouseleave', () => {
    if (!menuOpen) scheduleHide();
  });
}

function scanAndBindVideos() {
  document.querySelectorAll('video').forEach(attachVideoListeners);
}

scanAndBindVideos();

const observer = new MutationObserver(() => scanAndBindVideos());
observer.observe(document.documentElement, { childList: true, subtree: true });

window.addEventListener('scroll', () => {
  if (activeVideo && overlayHost && overlayHost.style.display === 'block') {
    positionOverlayForVideo(activeVideo);
  }
}, { passive: true });

window.addEventListener('resize', () => {
  if (activeVideo && overlayHost && overlayHost.style.display === 'block') {
    positionOverlayForVideo(activeVideo);
  }
});
