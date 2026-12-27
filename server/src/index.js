import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { ensureYtDlp, resolveYtDlp, resolveFfmpeg } from './ensure-ytdlp.js';
import {
  getDefaultDownloadsDir,
  inspectMedia,
  runDownloadJob,
  extractAudioForTranscription,
  prepareLocalMediaForTranscription,
} from './downloader.js';
import { transcribeAudioFile } from './transcriber.js';

const PORT = Number(process.env.MEDIAGRAB_PORT) || 8765;
const HOST = '127.0.0.1';

const uploadTmpDir = path.join(os.tmpdir(), 'mediagrab-uploads');
fs.mkdirSync(uploadTmpDir, { recursive: true });
const upload = multer({
  dest: uploadTmpDir,
  limits: { fileSize: 1024 * 1024 * 1024 }, // ate 1GB
});

const app = express();
app.use(cors({ origin: true }));
app.use(express.json({ limit: '50mb' }));

// Estado em memoria dos jobs (downloads e transcricoes)
const jobs = new Map();

function createJob(type, meta = {}) {
  const id = crypto.randomUUID();
  const job = {
    id,
    type,
    status: 'queued',
    stage: 'queued',
    progress: 0,
    message: 'Na fila...',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...meta,
  };
  jobs.set(id, job);
  if (jobs.size > 50) {
    const oldestKey = jobs.keys().next().value;
    jobs.delete(oldestKey);
  }
  return job;
}

function updateJob(id, patch) {
  const job = jobs.get(id);
  if (!job) return null;
  const cleanPatch = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  Object.assign(job, cleanPatch, { updatedAt: new Date().toISOString() });
  return job;
}

async function checkLocalWhisperAvailable() {
  try {
    await import('@huggingface/transformers');
    return true;
  } catch {
    return false;
  }
}

let cachedHealthTools = {
  ytdlp: null,
  ffmpeg: null,
  localWhisper: false,
};

async function refreshHealthTools() {
  const [ytdlp, ffmpeg, localWhisper] = await Promise.all([
    resolveYtDlp(),
    resolveFfmpeg(),
    checkLocalWhisperAvailable(),
  ]);
  cachedHealthTools = { ytdlp, ffmpeg, localWhisper };
  return cachedHealthTools;
}

app.get('/api/health', async (req, res) => {
  if (req.query.refresh === '1' || (!cachedHealthTools.ytdlp && !cachedHealthTools.ffmpeg)) {
    await refreshHealthTools();
  }

  res.json({
    ok: true,
    version: '1.1.0',
    ...cachedHealthTools,
    downloadsDir: getDefaultDownloadsDir(),
  });
});

app.post('/api/inspect', async (req, res) => {
  const { url, headers, cookiesFromBrowser } = req.body || {};
  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'URL obrigatoria.' });
  }

  try {
    const info = await inspectMedia(url, { headers, cookiesFromBrowser });
    res.json({ ok: true, info });
  } catch (err) {
    res.status(422).json({ ok: false, error: err.message });
  }
});

app.post('/api/download', async (req, res) => {
  const {
    url,
    title,
    mode = 'video',
    quality = 'best',
    format = mode === 'audio' ? 'mp3' : 'mp4',
    audioBitrate = '192',
    downloadPlaylist = false,
    outputDir,
    customFilename,
    headers,
    cookiesFromBrowser,
  } = req.body || {};

  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'URL obrigatoria.' });
  }

  const job = createJob('download', {
    url,
    title: title || url,
    mode,
    quality,
    format,
    downloadPlaylist: Boolean(downloadPlaylist),
  });

  res.json({ ok: true, jobId: job.id, job });

  runDownloadJob(
    {
      url,
      mode,
      quality: quality === 'best' ? 0 : Number(quality) || 0,
      format,
      audioBitrate,
      downloadPlaylist: Boolean(downloadPlaylist),
      outputDir,
      customFilename,
      headers,
      cookiesFromBrowser,
    },
    (patch) => updateJob(job.id, patch)
  )
    .then((result) => {
      updateJob(job.id, {
        status: 'completed',
        stage: 'done',
        progress: 100,
        message: result.filesCount > 1 ? `Playlist concluida (${result.filesCount} arquivos)!` : 'Download concluido!',
        result,
      });
    })
    .catch((err) => {
      updateJob(job.id, {
        status: 'error',
        stage: 'error',
        message: err.message || 'Erro durante o download.',
        error: err.message,
      });
    });
});

app.post('/api/transcribe', async (req, res) => {
  const {
    url,
    title,
    provider = 'groq',
    apiKey = '',
    model = '',
    language = 'auto',
    includeSummary = false,
    headers,
    cookiesFromBrowser,
  } = req.body || {};

  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'URL obrigatoria.' });
  }

  const job = createJob('transcribe', {
    url,
    title: title || url,
    provider,
    language,
  });

  res.json({ ok: true, jobId: job.id, job });

  (async () => {
    let audioPath = null;
    try {
      updateJob(job.id, {
        status: 'running',
        stage: 'extracting',
        progress: 15,
        message: 'Extraindo audio da midia...',
      });

      const extracted = await extractAudioForTranscription(url, {
        headers,
        cookiesFromBrowser,
      });
      audioPath = extracted.audioPath;

      updateJob(job.id, {
        stage: 'transcribing',
        progress: 50,
        message: `Transcrevendo audio via ${provider.toUpperCase()}...`,
      });

      const transcription = await transcribeAudioFile({
        audioPath,
        provider,
        apiKey,
        model,
        language,
        includeSummary,
        onProgress: (message, progress) => updateJob(job.id, { message, progress }),
      });

      updateJob(job.id, {
        status: 'completed',
        stage: 'done',
        progress: 100,
        message: 'Transcricao concluida!',
        result: transcription,
      });
    } catch (err) {
      updateJob(job.id, {
        status: 'error',
        stage: 'error',
        message: err.message || 'Erro durante a transcricao.',
        error: err.message,
      });
    } finally {
      if (audioPath && fs.existsSync(audioPath)) {
        try { fs.unlinkSync(audioPath); } catch {}
      }
    }
  })();
});

app.post('/api/transcribe-file', upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Nenhum arquivo de audio/video enviado.' });
  }

  const {
    provider = 'groq',
    apiKey = '',
    model = '',
    language = 'auto',
    includeSummary = 'false',
  } = req.body || {};

  const originalName = Buffer.from(req.file.originalname || 'arquivo', 'latin1').toString('utf8');
  const uploadedPath = req.file.path;

  const job = createJob('transcribe', {
    url: `arquivo://${originalName}`,
    title: originalName,
    provider,
    language,
  });

  res.json({ ok: true, jobId: job.id, job });

  (async () => {
    let convertedAudioPath = null;
    try {
      updateJob(job.id, {
        status: 'running',
        stage: 'extracting',
        progress: 20,
        message: `Preparando audio de "${originalName}" com FFmpeg...`,
      });

      convertedAudioPath = await prepareLocalMediaForTranscription(uploadedPath);

      updateJob(job.id, {
        stage: 'transcribing',
        progress: 50,
        message: `Transcrevendo arquivo local via ${provider.toUpperCase()}...`,
      });

      const transcription = await transcribeAudioFile({
        audioPath: convertedAudioPath,
        provider,
        apiKey,
        model,
        language,
        includeSummary: includeSummary === 'true' || includeSummary === true,
        onProgress: (message, progress) => updateJob(job.id, { message, progress }),
      });

      updateJob(job.id, {
        status: 'completed',
        stage: 'done',
        progress: 100,
        message: 'Transcricao de arquivo local concluida!',
        result: transcription,
      });
    } catch (err) {
      updateJob(job.id, {
        status: 'error',
        stage: 'error',
        message: err.message || 'Erro durante a transcricao do arquivo.',
        error: err.message,
      });
    } finally {
      for (const p of [uploadedPath, convertedAudioPath]) {
        if (p && fs.existsSync(p)) {
          try { fs.unlinkSync(p); } catch {}
        }
      }
    }
  })();
});

app.get('/api/jobs', (_req, res) => {
  const list = Array.from(jobs.values()).reverse();
  res.json({ ok: true, jobs: list });
});

app.get('/api/jobs/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job nao encontrado.' });
  res.json({ ok: true, job });
});

app.get('/api/jobs/:id/file', (req, res) => {
  const job = jobs.get(req.params.id);
  const filePath = job?.result?.filePath;
  if (!filePath || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Arquivo nao encontrado.' });
  }
  res.download(filePath, path.basename(filePath));
});

app.post('/api/open-folder', (req, res) => {
  const target = req.body?.filePath || req.body?.folderPath || getDefaultDownloadsDir();
  if (!fs.existsSync(target)) {
    return res.status(404).json({ error: 'Caminho nao encontrado.' });
  }

  if (process.platform === 'win32') {
    const isFile = fs.statSync(target).isFile();
    const cmd = isFile ? `explorer /select,"${target}"` : `explorer "${target}"`;
    exec(cmd);
  } else if (process.platform === 'darwin') {
    exec(`open -R "${target}"`);
  } else {
    exec(`xdg-open "${fs.statSync(target).isFile() ? path.dirname(target) : target}"`);
  }

  res.json({ ok: true });
});

async function start() {
  try {
    await ensureYtDlp();
  } catch (err) {
    console.warn(`[aviso] Nao foi possivel baixar yt-dlp automaticamente: ${err.message}`);
  }

  const tools = await refreshHealthTools();
  if (!tools.ffmpeg) {
    console.warn('[aviso] FFmpeg nao encontrado no PATH. Conversoes e mesclagem de video/audio podem falhar.');
  }

  app.listen(PORT, HOST, () => {
    console.log('');
    console.log('======================================================');
    console.log(` MediaGrab & Transcribe Server rodando em http://${HOST}:${PORT}`);
    console.log(` Pasta padrao de downloads: ${getDefaultDownloadsDir()}`);
    console.log('======================================================');
    console.log('');
  });
}

start();
