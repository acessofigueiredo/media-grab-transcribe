import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { ensureYtDlp, resolveFfmpeg } from './ensure-ytdlp.js';

export function getDefaultDownloadsDir() {
  const dir = path.join(os.homedir(), 'Downloads', 'MediaGrab');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function sanitizeFilename(name) {
  return (name || 'media')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140) || 'media';
}

function buildHeaderArgs(headers = {}) {
  const args = [];
  if (headers.referer) args.push('--referer', headers.referer);
  if (headers.userAgent) args.push('--user-agent', headers.userAgent);
  if (headers.cookie) args.push('--add-header', `Cookie:${headers.cookie}`);
  return args;
}

function looksLikePlaylistUrl(url) {
  return /[?&]list=|\/playlist\b|\/sets\/|\/album\//i.test(url || '');
}

async function inspectPlaylistSummary(ytdlpPath, url, options = {}) {
  const args = [
    '--flat-playlist',
    '--dump-single-json',
    '--no-warnings',
    '--playlist-end', '200',
    ...buildHeaderArgs(options.headers),
  ];
  if (options.cookiesFromBrowser) {
    args.push('--cookies-from-browser', options.cookiesFromBrowser);
  }
  args.push(url);

  try {
    const raw = await new Promise((resolve, reject) => {
      execFile(
        ytdlpPath,
        args,
        { maxBuffer: 25 * 1024 * 1024, timeout: 30000, windowsHide: true },
        (err, stdout) => {
          if (err) return reject(err);
          resolve(stdout);
        }
      );
    });
    const data = JSON.parse(raw);
    const entries = Array.isArray(data.entries) ? data.entries : [];
    if (entries.length > 1 || data._type === 'playlist') {
      return {
        isPlaylist: true,
        playlistTitle: data.title || 'Playlist',
        playlistCount: data.playlist_count || entries.length,
        firstEntryUrl: entries[0]?.url || entries[0]?.webpage_url || null,
        thumbnail: data.thumbnails?.[0]?.url || entries[0]?.thumbnails?.[0]?.url || null,
      };
    }
  } catch {}
  return null;
}

/**
 * Inspeciona uma URL com yt-dlp --dump-single-json e retorna metadados + qualidades reais + info de playlist.
 */
export async function inspectMedia(url, options = {}) {
  const ytdlp = await ensureYtDlp();

  let playlistInfo = null;
  if (looksLikePlaylistUrl(url)) {
    playlistInfo = await inspectPlaylistSummary(ytdlp.path, url, options);
  }

  const targetInspectUrl =
    playlistInfo && /\/playlist\b/i.test(url) && playlistInfo.firstEntryUrl
      ? (playlistInfo.firstEntryUrl.startsWith('http')
          ? playlistInfo.firstEntryUrl
          : `https://www.youtube.com/watch?v=${playlistInfo.firstEntryUrl}`)
      : url;

  const args = [
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings',
    '--skip-download',
    ...buildHeaderArgs(options.headers),
  ];

  if (options.cookiesFromBrowser) {
    args.push('--cookies-from-browser', options.cookiesFromBrowser);
  }

  args.push(targetInspectUrl);

  const rawJson = await new Promise((resolve, reject) => {
    execFile(
      ytdlp.path,
      args,
      { maxBuffer: 25 * 1024 * 1024, timeout: 45000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message || 'Falha ao analisar URL').trim();
          return reject(new Error(msg.split(/\r?\n/).slice(-3).join(' | ')));
        }
        resolve(stdout);
      }
    );
  });

  const info = JSON.parse(rawJson);
  const formats = Array.isArray(info.formats) ? info.formats : [];

  const heightMap = new Map();
  for (const f of formats) {
    if (f.vcodec && f.vcodec !== 'none' && Number(f.height) > 0) {
      const h = Number(f.height);
      const prev = heightMap.get(h);
      const size = f.filesize || f.filesize_approx || 0;
      const fps = f.fps ? Math.round(f.fps) : null;
      if (!prev || size > (prev.filesize || 0)) {
        heightMap.set(h, {
          height: h,
          label: `${h}p${fps && fps >= 50 ? ` ${fps}fps` : ''}${h >= 2160 ? ' (4K)' : h >= 1440 ? ' (2K)' : h === 1080 ? ' (Full HD)' : h === 720 ? ' (HD)' : ''}`,
          fps,
          ext: f.ext || 'mp4',
          filesize: size || null,
        });
      }
    }
  }

  const videoQualities = Array.from(heightMap.values()).sort((a, b) => b.height - a.height);

  const audioBitrates = Array.from(
    new Set(
      formats
        .filter((f) => f.acodec && f.acodec !== 'none' && Number(f.abr) > 0)
        .map((f) => Math.round(Number(f.abr)))
    )
  ).sort((a, b) => b - a);

  return {
    id: info.id || null,
    title: info.title || playlistInfo?.playlistTitle || 'Midia sem titulo',
    uploader: info.uploader || info.channel || info.extractor_key || '',
    extractor: info.extractor_key || info.extractor || '',
    duration: Number(info.duration) || 0,
    thumbnail: info.thumbnail || playlistInfo?.thumbnail || null,
    webpageUrl: info.webpage_url || url,
    isLive: Boolean(info.is_live),
    isPlaylist: Boolean(playlistInfo?.isPlaylist),
    playlistTitle: playlistInfo?.playlistTitle || null,
    playlistCount: playlistInfo?.playlistCount || 0,
    videoQualities,
    audioBitrates,
    hasVideo: videoQualities.length > 0 || formats.some((f) => f.vcodec && f.vcodec !== 'none'),
    hasAudio: audioBitrates.length > 0 || formats.some((f) => f.acodec && f.acodec !== 'none'),
  };
}

/**
 * Executa download de video, audio ou playlist inteira com yt-dlp + ffmpeg e reporta progresso em tempo real.
 */
export async function runDownloadJob(job, onUpdate) {
  const ytdlp = await ensureYtDlp();
  const ffmpeg = await resolveFfmpeg();

  const outputDir = job.outputDir ? path.resolve(job.outputDir) : getDefaultDownloadsDir();
  fs.mkdirSync(outputDir, { recursive: true });

  const isPlaylist = Boolean(job.downloadPlaylist);
  const baseName = sanitizeFilename(job.customFilename || '%(title).120B');

  let outputTemplate;
  if (isPlaylist) {
    outputTemplate = path.join(
      outputDir,
      '%(playlist_title,title).80B',
      '%(playlist_index&{:02d} - |)s%(title).100B [%(id)s].%(ext)s'
    );
  } else if (job.customFilename) {
    outputTemplate = path.join(outputDir, `${baseName}.%(ext)s`);
  } else {
    outputTemplate = path.join(outputDir, '%(title).120B [%(id)s].%(ext)s');
  }

  const args = [
    isPlaylist ? '--yes-playlist' : '--no-playlist',
    '--newline',
    '--progress',
    '--progress-template',
    'download:PROGRESS|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--print',
    'after_move:FINAL_FILE:%(filepath)s',
    '-o',
    outputTemplate,
    ...buildHeaderArgs(job.headers),
  ];

  if (isPlaylist) {
    args.push('--ignore-errors');
  }

  if (ffmpeg && ffmpeg.source === 'local-bin') {
    args.push('--ffmpeg-location', path.dirname(ffmpeg.path));
  }

  if (job.cookiesFromBrowser) {
    args.push('--cookies-from-browser', job.cookiesFromBrowser);
  }

  const mode = job.mode === 'audio' ? 'audio' : 'video';
  const format = (job.format || (mode === 'audio' ? 'mp3' : 'mp4')).toLowerCase();

  if (mode === 'audio') {
    const allowedAudio = ['mp3', 'm4a', 'wav', 'opus', 'flac'];
    const audioFmt = allowedAudio.includes(format) ? format : 'mp3';
    const bitrate = job.audioBitrate || '192';
    args.push(
      '-f', 'bestaudio/best',
      '-x',
      '--audio-format', audioFmt,
      '--audio-quality', audioFmt === 'wav' || audioFmt === 'flac' ? '0' : `${bitrate}K`
    );
  } else {
    const allowedVideo = ['mp4', 'mkv', 'webm'];
    const videoFmt = allowedVideo.includes(format) ? format : 'mp4';
    const height = Number(job.quality) || 0;

    if (height > 0) {
      if (videoFmt === 'mp4') {
        args.push(
          '-f',
          `bestvideo[height<=${height}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${height}]+bestaudio/best[height<=${height}]/best`
        );
      } else {
        args.push(
          '-f',
          `bestvideo[height<=${height}]+bestaudio/best[height<=${height}]/best`
        );
      }
    } else {
      if (videoFmt === 'mp4') {
        args.push('-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best');
      } else {
        args.push('-f', 'bestvideo+bestaudio/best');
      }
    }

    args.push('--merge-output-format', videoFmt);
  }

  args.push(job.url);

  onUpdate({
    status: 'running',
    stage: 'downloading',
    progress: 2,
    message: isPlaylist
      ? `Iniciando download da playlist (${mode === 'audio' ? format.toUpperCase() : `${job.quality ? `${job.quality}p` : 'Melhor'} • ${format.toUpperCase()}`})...`
      : mode === 'audio'
        ? `Baixando e convertendo audio (${format.toUpperCase()})...`
        : `Baixando video (${job.quality ? `${job.quality}p` : 'Melhor'} • ${format.toUpperCase()})...`,
  });

  return new Promise((resolve, reject) => {
    const child = spawn(ytdlp.path, args, { windowsHide: true });
    let finalFilePath = null;
    const downloadedFiles = [];
    let stderrLines = [];
    let currentItem = 0;
    let totalItems = 0;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      const itemMatch = trimmed.match(/Downloading item (\d+) of (\d+)/i);
      if (itemMatch) {
        currentItem = Number(itemMatch[1]);
        totalItems = Number(itemMatch[2]);
        const overallPct = Math.min(95, Math.max(2, Math.round(((currentItem - 1) / Math.max(1, totalItems)) * 100)));
        onUpdate({
          progress: overallPct,
          playlistIndex: currentItem,
          playlistTotal: totalItems,
          stage: 'downloading',
          message: `Playlist: baixando item ${currentItem} de ${totalItems}...`,
        });
        return;
      }

      if (trimmed.startsWith('PROGRESS|')) {
        const [, pctRaw, speedRaw, etaRaw] = trimmed.split('|');
        const pct = parseFloat((pctRaw || '').replace('%', '').trim());
        if (!Number.isNaN(pct)) {
          let overallPct = Math.min(95, Math.max(2, Math.round(pct)));
          let prefix = 'Baixando...';
          if (isPlaylist && totalItems > 0) {
            overallPct = Math.min(
              98,
              Math.max(2, Math.round((((currentItem - 1) + pct / 100) / totalItems) * 100))
            );
            prefix = `Item ${currentItem}/${totalItems}:`;
          }
          onUpdate({
            progress: overallPct,
            speed: (speedRaw || '').trim(),
            eta: (etaRaw || '').trim(),
            stage: pct >= 99 ? 'processing' : 'downloading',
            message: pct >= 99
              ? `${isPlaylist && totalItems > 0 ? `Item ${currentItem}/${totalItems}: ` : ''}Processando com FFmpeg...`
              : `${prefix} ${pct.toFixed(1)}%${speedRaw && speedRaw !== 'N/A' ? ` (${speedRaw.trim()})` : ''}`,
          });
        }
        return;
      }

      if (trimmed.startsWith('FINAL_FILE:')) {
        const fpath = trimmed.slice('FINAL_FILE:'.length).trim();
        finalFilePath = fpath;
        downloadedFiles.push(fpath);
        return;
      }

      if (trimmed.startsWith('[ExtractAudio]') || trimmed.startsWith('[Merger]') || trimmed.startsWith('[ffmpeg]')) {
        onUpdate({
          stage: 'processing',
          progress: isPlaylist && totalItems > 0 ? undefined : 96,
          message: `${isPlaylist && totalItems > 0 ? `Item ${currentItem}/${totalItems}: ` : ''}Convertendo / mesclando com FFmpeg...`,
        });
      }
    };

    let stdoutBuf = '';
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      lines.forEach(handleLine);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrLines.push(...text.split(/\r?\n/).filter(Boolean));
      if (stderrLines.length > 20) stderrLines = stderrLines.slice(-20);
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (stdoutBuf) handleLine(stdoutBuf);
      if (code !== 0 && downloadedFiles.length === 0) {
        const reason = stderrLines.slice(-3).join(' | ') || `yt-dlp encerrou com codigo ${code}`;
        return reject(new Error(reason));
      }

      let fileSize = null;
      if (finalFilePath && fs.existsSync(finalFilePath)) {
        fileSize = fs.statSync(finalFilePath).size;
      }

      const resolvedFolder = finalFilePath ? path.dirname(finalFilePath) : outputDir;

      resolve({
        filePath: isPlaylist ? resolvedFolder : finalFilePath,
        fileName: isPlaylist
          ? `${downloadedFiles.length} arquivos na pasta ${path.basename(resolvedFolder)}`
          : (finalFilePath ? path.basename(finalFilePath) : null),
        filesCount: downloadedFiles.length,
        outputDir: resolvedFolder,
        fileSize,
      });
    });
  });
}

/**
 * Extrai audio leve (MP3 64kbps mono) em pasta temporaria a partir de URL para transcricao.
 */
export async function extractAudioForTranscription(url, options = {}) {
  const ytdlp = await ensureYtDlp();
  const ffmpeg = await resolveFfmpeg();
  if (!ffmpeg) {
    throw new Error('FFmpeg nao encontrado no sistema. Necessario para extrair audio para transcricao.');
  }

  const tmpDir = path.join(os.tmpdir(), 'mediagrab-transcribe');
  fs.mkdirSync(tmpDir, { recursive: true });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const rawTemplate = path.join(tmpDir, `${stamp}.%(ext)s`);

  const args = [
    '--no-playlist',
    '--newline',
    '-f', 'bestaudio/best',
    '-x',
    '--audio-format', 'mp3',
    '--audio-quality', '64K',
    '--print', 'after_move:FINAL_FILE:%(filepath)s',
    '-o', rawTemplate,
    ...buildHeaderArgs(options.headers),
  ];

  if (ffmpeg.source === 'local-bin') {
    args.push('--ffmpeg-location', path.dirname(ffmpeg.path));
  }
  if (options.cookiesFromBrowser) {
    args.push('--cookies-from-browser', options.cookiesFromBrowser);
  }
  args.push(url);

  const mp3Path = await new Promise((resolve, reject) => {
    let finalFile = null;
    let stderrLines = [];
    const child = spawn(ytdlp.path, args, { windowsHide: true });

    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const l of lines) {
        if (l.startsWith('FINAL_FILE:')) {
          finalFile = l.slice('FINAL_FILE:'.length).trim();
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrLines.push(...chunk.toString().split(/\r?\n/).filter(Boolean));
    });

    child.on('error', reject);
    child.on('close', (code) => {
      if (buf.startsWith('FINAL_FILE:')) {
        finalFile = buf.slice('FINAL_FILE:'.length).trim();
      }
      if (code !== 0 || !finalFile || !fs.existsSync(finalFile)) {
        return reject(new Error(stderrLines.slice(-3).join(' | ') || 'Falha ao extrair audio da midia.'));
      }
      resolve(finalFile);
    });
  });

  return { audioPath: mp3Path, cleanupDir: tmpDir };
}

/**
 * Converte qualquer arquivo local (video ou audio) para MP3 64kbps mono para transcricao rapida.
 */
export async function prepareLocalMediaForTranscription(inputFilePath) {
  const ffmpeg = await resolveFfmpeg();
  if (!ffmpeg) {
    throw new Error('FFmpeg nao encontrado para converter o arquivo local.');
  }
  const outPath = `${inputFilePath}.audio.mp3`;
  await new Promise((resolve, reject) => {
    execFile(
      ffmpeg.path,
      ['-y', '-i', inputFilePath, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '64k', outPath],
      { windowsHide: true, timeout: 300000 },
      (err, _stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message).slice(-300)));
        resolve();
      }
    );
  });
  return outPath;
}
