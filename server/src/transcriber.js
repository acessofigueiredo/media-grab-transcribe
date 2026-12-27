import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { resolveFfmpeg } from './ensure-ytdlp.js';

function pad2(n) {
  return String(Math.floor(n)).padStart(2, '0');
}

function pad3(n) {
  return String(Math.floor(n)).padStart(3, '0');
}

export function formatSrtTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)},${pad3(ms === 1000 ? 999 : ms)}`;
}

export function formatVttTime(seconds) {
  return formatSrtTime(seconds).replace(',', '.');
}

export function segmentsToSrt(segments) {
  return segments
    .map((seg, i) => `${i + 1}\n${formatSrtTime(seg.start)} --> ${formatSrtTime(seg.end)}\n${(seg.text || '').trim()}\n`)
    .join('\n');
}

export function segmentsToVtt(segments) {
  const body = segments
    .map((seg) => `${formatVttTime(seg.start)} --> ${formatVttTime(seg.end)}\n${(seg.text || '').trim()}\n`)
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

async function convertToPcmFloat32(audioPath) {
  const ffmpeg = await resolveFfmpeg();
  if (!ffmpeg) {
    throw new Error('FFmpeg nao encontrado para decodificar audio para Whisper local.');
  }
  const pcmPath = `${audioPath}.f32.pcm`;
  await new Promise((resolve, reject) => {
    execFile(
      ffmpeg.path,
      ['-y', '-i', audioPath, '-ar', '16000', '-ac', '1', '-f', 'f32le', pcmPath],
      { windowsHide: true, timeout: 120000 },
      (err, _stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message).slice(-300)));
        resolve();
      }
    );
  });

  const buf = fs.readFileSync(pcmPath);
  try { fs.unlinkSync(pcmPath); } catch {}
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

async function compressAudioIfTooLarge(audioPath, maxBytes = 24 * 1024 * 1024) {
  const stat = fs.statSync(audioPath);
  if (stat.size <= maxBytes) return audioPath;

  const ffmpeg = await resolveFfmpeg();
  if (!ffmpeg) return audioPath;

  const smallPath = `${audioPath}.small.mp3`;
  await new Promise((resolve, reject) => {
    execFile(
      ffmpeg.path,
      ['-y', '-i', audioPath, '-ac', '1', '-ar', '16000', '-b:a', '32k', smallPath],
      { windowsHide: true, timeout: 180000 },
      (err, _stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message).slice(-300)));
        resolve();
      }
    );
  });
  return smallPath;
}

/**
 * Transcreve via API compativel com OpenAI Whisper (OpenAI ou Groq).
 */
async function transcribeOpenAICompatible({ audioPath, apiKey, endpoint, model, language }) {
  if (!apiKey) {
    throw new Error('Chave de API nao informada. Configure-a na aba Configuracoes da extensao.');
  }

  const readyPath = await compressAudioIfTooLarge(audioPath, 24 * 1024 * 1024);
  const fileBuf = fs.readFileSync(readyPath);
  const blob = new Blob([fileBuf], { type: 'audio/mpeg' });

  const form = new FormData();
  form.append('file', blob, path.basename(readyPath));
  form.append('model', model);
  form.append('response_format', 'verbose_json');
  if (language && language !== 'auto') {
    form.append('language', language);
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });

  if (readyPath !== audioPath) {
    try { fs.unlinkSync(readyPath); } catch {}
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Erro na API (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = await res.json();
  const segments = Array.isArray(data.segments)
    ? data.segments.map((s) => ({
        start: Number(s.start) || 0,
        end: Number(s.end) || 0,
        text: (s.text || '').trim(),
      }))
    : [{ start: 0, end: Number(data.duration) || 0, text: (data.text || '').trim() }];

  const fullText = (data.text || segments.map((s) => s.text).join(' ')).trim();
  return {
    text: fullText,
    language: data.language || language || 'auto',
    segments,
    srt: segmentsToSrt(segments),
    vtt: segmentsToVtt(segments),
  };
}

/**
 * Transcreve via Google Gemini API (suporta audio diretamente e opcionalmente resumo).
 */
async function transcribeGemini({ audioPath, apiKey, model = 'gemini-2.5-flash', language, includeSummary = false }) {
  if (!apiKey) {
    throw new Error('Chave da Gemini API nao informada. Configure-a na aba Configuracoes da extensao.');
  }

  const readyPath = await compressAudioIfTooLarge(audioPath, 18 * 1024 * 1024);
  const fileBuf = fs.readFileSync(readyPath);
  if (readyPath !== audioPath) {
    try { fs.unlinkSync(readyPath); } catch {}
  }

  const base64Audio = fileBuf.toString('base64');
  const langHint = language && language !== 'auto'
    ? `O idioma principal do audio e "${language}".`
    : 'Detecte automaticamente o idioma falado e mantenha a transcricao no idioma original.';

  const prompt = [
    'Transcreva fielmente o audio anexado.',
    langHint,
    'Retorne EXCLUSIVAMENTE um JSON valido (sem blocos markdown) no formato:',
    '{"language":"codigo_iso","text":"transcricao completa corrida","summary":"resumo curto em topicos ou string vazia","segments":[{"start":0.0,"end":5.2,"text":"trecho falado"}]}',
    includeSummary
      ? 'Preencha o campo "summary" com um resumo objetivo em portugues (3 a 5 topicos).'
      : 'Deixe o campo "summary" como string vazia "".',
  ].join('\n');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: 'audio/mp3', data: base64Audio } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Erro na Gemini API (${res.status}): ${errText.slice(0, 300)}`);
  }

  const payload = await res.json();
  const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      parsed = { text: rawText.trim(), language: language || 'auto', summary: '', segments: [] };
    }
  }

  const segments = Array.isArray(parsed.segments) && parsed.segments.length > 0
    ? parsed.segments.map((s) => ({
        start: Number(s.start) || 0,
        end: Number(s.end) || 0,
        text: (s.text || '').trim(),
      }))
    : [{ start: 0, end: 0, text: (parsed.text || '').trim() }];

  const fullText = (parsed.text || segments.map((s) => s.text).join(' ')).trim();
  return {
    text: fullText,
    summary: (parsed.summary || '').trim(),
    language: parsed.language || language || 'auto',
    segments,
    srt: segmentsToSrt(segments),
    vtt: segmentsToVtt(segments),
  };
}

// Cache de pipeline do Whisper local para nao recarregar o modelo a cada transcricao
const localPipelineCache = new Map();

/**
 * Transcreve 100% offline usando @huggingface/transformers (ONNX Whisper em Node.js).
 */
async function transcribeLocalWhisper({ audioPath, localModel = 'onnx-community/whisper-base', language, onProgress }) {
  let transformers;
  try {
    transformers = await import('@huggingface/transformers');
  } catch {
    throw new Error(
      'Pacote @huggingface/transformers nao esta instalado. Rode "npm install @huggingface/transformers" na pasta server/ para usar o Whisper local offline.'
    );
  }

  onProgress?.('Carregando modelo Whisper local (primeira vez faz download do modelo)...', 45);
  let transcriber = localPipelineCache.get(localModel);
  if (!transcriber) {
    transcriber = await transformers.pipeline('automatic-speech-recognition', localModel, {
      dtype: 'q8',
    });
    localPipelineCache.set(localModel, transcriber);
  }

  onProgress?.('Decodificando audio para 16kHz PCM...', 55);
  const audioData = await convertToPcmFloat32(audioPath);

  onProgress?.('Transcrevendo localmente com Whisper...', 65);
  const opts = {
    return_timestamps: true,
    chunk_length_s: 30,
    stride_length_s: 5,
  };
  if (language && language !== 'auto') {
    opts.language = language;
    opts.task = 'transcribe';
  }

  const out = await transcriber(audioData, opts);
  const chunks = Array.isArray(out.chunks) ? out.chunks : [];
  const segments = chunks.length > 0
    ? chunks.map((c) => ({
        start: Number(c.timestamp?.[0]) || 0,
        end: Number(c.timestamp?.[1]) || Number(c.timestamp?.[0]) || 0,
        text: (c.text || '').trim(),
      }))
    : [{ start: 0, end: 0, text: (out.text || '').trim() }];

  const fullText = (out.text || segments.map((s) => s.text).join(' ')).trim();
  return {
    text: fullText,
    language: language || 'auto',
    segments,
    srt: segmentsToSrt(segments),
    vtt: segmentsToVtt(segments),
  };
}

export async function transcribeAudioFile({
  audioPath,
  provider = 'groq',
  apiKey = '',
  model = '',
  language = 'auto',
  includeSummary = false,
  onProgress,
}) {
  switch (provider) {
    case 'groq':
      return transcribeOpenAICompatible({
        audioPath,
        apiKey,
        endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
        model: model || 'whisper-large-v3-turbo',
        language,
      });

    case 'openai':
      return transcribeOpenAICompatible({
        audioPath,
        apiKey,
        endpoint: 'https://api.openai.com/v1/audio/transcriptions',
        model: model || 'whisper-1',
        language,
      });

    case 'gemini':
      return transcribeGemini({
        audioPath,
        apiKey,
        model: model || 'gemini-2.5-flash',
        language,
        includeSummary,
      });

    case 'local':
      return transcribeLocalWhisper({
        audioPath,
        localModel: model || 'onnx-community/whisper-base',
        language,
        onProgress,
      });

    default:
      throw new Error(`Provedor de transcricao desconhecido: ${provider}`);
  }
}
