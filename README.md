# MediaGrab & Transcribe

Extensão para **Google Chrome (Manifest V3)** acompanhada de um **servidor local leve em Node.js (`yt-dlp` + `ffmpeg`)** que permite baixar vídeos, áudios e playlists inteiras de praticamente qualquer site em poucos cliques — com seleção real de qualidade e formato — além de **transcrever áudio e vídeo** usando IA na nuvem ou **Whisper 100% offline**.

---

## Funcionalidades

### Download de Vídeos, Áudios e Playlists
- **Compatível com milhares de sites**: YouTube, Instagram, TikTok, Vimeo, X/Twitter, Twitch, SoundCloud, sites de cursos, streams **HLS (`.m3u8`)**, **DASH (`.mpd`)** e arquivos diretos.
- **Escolha real de qualidade e formato**:
  - **Vídeo**: detecta automaticamente as resoluções disponíveis (**4K / 2160p**, **2K / 1440p**, **Full HD / 1080p**, **HD / 720p**, **480p**, **360p**) nos formatos **MP4**, **MKV** ou **WEBM**.
  - **Somente Áudio**: extrai e converte para **MP3**, **M4A (AAC)**, **WAV**, **OPUS** ou **FLAC**, com escolha de bitrate (**320 kbps**, **192 kbps** ou **128 kbps**).
- **Playlists inteiras**: detecta automaticamente URLs de playlists (`?list=`, `/playlist`, `/sets/`, `/album/`), exibe a quantidade de itens e baixa todos numerados em uma subpasta dedicada.
- **Detecção automática na aba**: captura streams de rede e elementos `<video>`/`<audio>` da página atual, com **fallback de download direto pelo Chrome** caso o servidor local esteja desligado.
- **Suporte a vídeos privados/logados**: opção nas configurações para reaproveitar cookies do navegador (Chrome, Edge, Brave ou Firefox).

### Botão Flutuante sobre Vídeos
- Ao passar o mouse sobre qualquer vídeo em uma página web, surge um botão discreto **MediaGrab** isolado em Shadow DOM (sem interferir no layout do site).
- Menu rápido de 1 clique:
  - **Baixar Vídeo (MP4)**
  - **Baixar Áudio (MP3)**
  - **Transcrever Áudio** (exibe o progresso em um toast na página e permite copiar o texto assim que termina)
  - **Ocultar nesta aba** (também pode ser ligado/desligado globalmente em **Config.**)

### Transcrição Híbrida de Áudio e Vídeo
- **Links da web ou arquivos locais do PC**: transcreva diretamente da URL da página/vídeo ou arraste e solte arquivos locais (`MP4`, `MKV`, `WEBM`, `MOV`, `MP3`, `WAV`, `M4A`, `OGG`, `FLAC`, etc.) na aba **Transcrever**.
- **4 motores disponíveis**:
  1. **Groq Whisper (`whisper-large-v3-turbo`)** — extremamente rápido e com camada gratuita generosa.
  2. **OpenAI Whisper (`whisper-1`)** — alta precisão multilíngue.
  3. **Google Gemini (`gemini-2.5-flash`)** — ótimo para português e vídeos longos, com opção de **gerar resumo em tópicos**.
  4. **Whisper Local Offline (`@huggingface/transformers`)** — 100% gratuito e privado rodando localmente no seu computador (`whisper-tiny`, `whisper-base` ou `whisper-small`).
- **Visualização e exportação em 1 clique**:
  - Alterne entre **Texto corrido**, **Com Timestamps** e **Resumo** (Gemini).
  - Botões rápidos para **Copiar**, baixar **.TXT**, **.SRT** (legendas) e **.VTT**.

### Progresso em Tempo Real e Histórico
- Barra de progresso ao vivo durante downloads, conversões FFmpeg e transcrições.
- Notificações nativas do Chrome ao concluir tarefas.
- Aba **Histórico** com acesso rápido para abrir a pasta do arquivo ou visualizar transcrições anteriores.

---

## Estrutura do Projeto

```text
media-grab-transcribe/
├── extension/                        # Extensão Google Chrome (Manifest V3)
│   ├── manifest.json                 # Configuração e permissões da extensão
│   ├── background.js                 # Service Worker (captura de streams e ações rápidas)
│   ├── content.js                    # Scanner de DOM + botão flutuante em vídeos
│   ├── popup.html / popup.css / popup.js
│   └── icons/                        # Ícones 16x16, 48x48 e 128x128
├── server/                           # Servidor local Node.js (porta 8765)
│   ├── package.json
│   ├── start-silent.vbs              # Launcher silencioso em segundo plano (Windows)
│   └── src/
│       ├── index.js                  # API HTTP (Express + Multer)
│       ├── downloader.js             # Wrapper yt-dlp + ffmpeg (vídeos, áudios e playlists)
│       ├── transcriber.js            # Motor híbrido (Groq, OpenAI, Gemini e Whisper local)
│       └── ensure-ytdlp.js           # Download automático do binário oficial yt-dlp
├── start-server.bat                  # Inicia o servidor manualmente (Windows)
├── start-server.ps1                  # Inicia o servidor via PowerShell
├── instalar-inicio-automatico.bat    # Configura início automático oculto com o Windows
└── desinstalar-inicio-automatico.bat # Remove o início automático
```

---

## Pré-requisitos

- **Google Chrome** (ou qualquer navegador baseado em Chromium: Edge, Brave, Opera, Vivaldi).
- **Node.js 18+** ([nodejs.org](https://nodejs.org/)).
- **FFmpeg** instalado no `PATH` do sistema (necessário para mesclar vídeo/áudio em alta resolução, converter formatos e extrair áudio para transcrição).
  - No Windows: `winget install Gyan.FFmpeg`
- O binário oficial do **`yt-dlp`** é baixado automaticamente pelo servidor na primeira execução em `server/bin/`.

---

## Como Instalar

### 1. Clonar ou baixar o repositório
```bash
git clone https://github.com/acessofigueiredo/media-grab-transcribe.git
cd media-grab-transcribe
```

### 2. Iniciar o servidor local

**Opção A — Início automático e invisível com o Windows (recomendado):**
1. Dê um duplo clique em `instalar-inicio-automatico.bat`.
2. Ele configura o servidor na inicialização do Windows em segundo plano (sem janela de terminal aberta) e já inicia o serviço na hora.
3. Para desativar no futuro, execute `desinstalar-inicio-automatico.bat`.

**Opção B — Início manual:**
- No Windows, dê um duplo clique em `start-server.bat` (ou rode `./start-server.ps1`).
- No Linux/macOS:
  ```bash
  cd server
  npm install --omit=optional
  npm start
  ```

> **Opcional — Ativar Whisper Local (100% offline):**
> Dentro da pasta `server/`, execute:
> ```bash
> npm install @huggingface/transformers
> ```
> Na primeira transcrição offline, o modelo escolhido (`whisper-tiny`, `whisper-base` ou `whisper-small`) será baixado automaticamente e mantido em cache.

### 3. Carregar a extensão no Google Chrome
1. Abra o Chrome e acesse `chrome://extensions`.
2. Ative o **Modo do desenvolvedor** (*Developer mode*) no canto superior direito.
3. Clique em **Carregar sem compactação** (*Load unpacked*).
4. Selecione a subpasta **`extension`** dentro do projeto (`media-grab-transcribe/extension`).
5. Fixe o ícone **MediaGrab & Transcribe** na barra de extensões do Chrome.

---

## Como Utilizar

### Baixar vídeo, áudio ou playlist
1. Abra qualquer página com vídeo ou áudio e clique no ícone **MediaGrab & Transcribe**.
2. Confirme que o indicador no topo está verde (**Servidor Online**).
3. Clique em **Analisar** (em sites como YouTube, Vimeo, Instagram e TikTok isso acontece automaticamente) para listar as qualidades reais disponíveis.
4. Escolha **Vídeo** ou **Somente Áudio**, selecione a qualidade/formato desejado e clique em **Baixar Agora**.
   - Se a URL for de uma playlist, marque **Baixar playlist inteira** para salvar todos os itens em uma subpasta dedicada.
   - Os arquivos são salvos por padrão em `Downloads/MediaGrab` (personalizável na aba **Config.**).

### Usar o botão flutuante
- Basta passar o mouse sobre qualquer vídeo na página e clicar no botão **MediaGrab** no canto superior direito do player para baixar em MP4, extrair MP3 ou transcrever com 1 clique.

### Transcrever áudio ou vídeo
1. Abra a aba **Config.** na extensão e insira sua chave de API do provedor escolhido (**Groq**, **OpenAI** ou **Gemini**) — ou pule esta etapa se for usar **Whisper Local (Offline)**.
2. Na aba **Transcrever**:
   - Escolha **Link / Página** para transcrever a URL atual, **ou**
   - Escolha **Arquivo Local (PC)** para enviar/arrastar um arquivo de áudio ou vídeo do seu computador.
3. Selecione o motor e o idioma (ou deixe em **Detectar automaticamente**) e clique em **Transcrever Áudio / Vídeo**.
4. Ao finalizar, copie o texto ou exporte em **.TXT**, **.SRT** ou **.VTT**.

---

## Licença

MIT
