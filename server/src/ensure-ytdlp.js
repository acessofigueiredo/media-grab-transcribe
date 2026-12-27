import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_DIR = path.resolve(__dirname, '..', 'bin');
const IS_WIN = process.platform === 'win32';
const YTDLP_FILENAME = IS_WIN ? 'yt-dlp.exe' : 'yt-dlp';
const LOCAL_YTDLP = path.join(BIN_DIR, YTDLP_FILENAME);
const YTDLP_RELEASE_URL = IS_WIN
  ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
  : process.platform === 'darwin'
    ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos'
    : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

function checkCommand(cmd, args = ['--version']) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      resolve((stdout || '').trim().split(/\r?\n/)[0] || 'ok');
    });
  });
}

export async function resolveYtDlp() {
  if (fs.existsSync(LOCAL_YTDLP)) {
    const ver = await checkCommand(LOCAL_YTDLP);
    if (ver) return { path: LOCAL_YTDLP, version: ver, source: 'local-bin' };
  }
  const sysVer = await checkCommand('yt-dlp');
  if (sysVer) return { path: 'yt-dlp', version: sysVer, source: 'system-path' };
  return null;
}

export async function resolveFfmpeg() {
  const localFfmpeg = path.join(BIN_DIR, IS_WIN ? 'ffmpeg.exe' : 'ffmpeg');
  if (fs.existsSync(localFfmpeg)) {
    const ver = await checkCommand(localFfmpeg, ['-version']);
    if (ver) return { path: localFfmpeg, version: ver, source: 'local-bin' };
  }
  const sysVer = await checkCommand('ffmpeg', ['-version']);
  if (sysVer) return { path: 'ffmpeg', version: sysVer, source: 'system-path' };
  return null;
}

export async function ensureYtDlp(forceDownload = false) {
  if (!forceDownload) {
    const existing = await resolveYtDlp();
    if (existing) return existing;
  }

  fs.mkdirSync(BIN_DIR, { recursive: true });
  console.log(`[setup] Baixando yt-dlp oficial de ${YTDLP_RELEASE_URL}...`);
  const res = await fetch(YTDLP_RELEASE_URL, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Falha ao baixar yt-dlp (HTTP ${res.status})`);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  const tmpPath = `${LOCAL_YTDLP}.tmp`;
  fs.writeFileSync(tmpPath, buffer);
  if (!IS_WIN) {
    fs.chmodSync(tmpPath, 0o755);
  }
  fs.renameSync(tmpPath, LOCAL_YTDLP);

  const ver = await checkCommand(LOCAL_YTDLP);
  console.log(`[setup] yt-dlp pronto: ${ver || 'instalado'} (${LOCAL_YTDLP})`);
  return { path: LOCAL_YTDLP, version: ver || 'instalado', source: 'local-bin' };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureYtDlp()
    .then((info) => {
      console.log(`yt-dlp disponivel: ${info.path} (${info.version})`);
    })
    .catch((err) => {
      console.error('Erro ao preparar yt-dlp:', err.message);
      process.exit(1);
    });
}
