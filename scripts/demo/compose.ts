import { spawnSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Everything the raw compositor capture needs to become the README video: SVG artwork (card frame, intro, outro,
 * caption pills) rasterised with rsvg-convert, then one ffmpeg pass that overlays it and one that makes the GIF.
 * Palette comes from docs/assets: orange #FF7139, surfaces #0d1117 / #151b23, borders #30363d, text #f0f6fc / #F3F1EC.
 */
export type Rect = { x: number; y: number; width: number; height: number };
export type Caption = { at: number; text: string };
export type ComposeTools = { rsvg: string; ffmpeg: string; env: NodeJS.ProcessEnv };

const SANS = "Inter, 'Inter Variable', 'DejaVu Sans', sans-serif";
const RADIUS = 18;
const INTRO_SECONDS = 2.6;
const OUTRO_SECONDS = 3.4;
const CAPTION_FADE = 0.3;
const SCENE_FADE = 0.45;

const escapeXml = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

/** A dark canvas with transparent rounded windows cut out, soft shadows and hairline borders around them. */
function frameSvg(width: number, height: number, cards: Rect[]): string {
  const holes = cards.map((card) => `<rect x="${card.x}" y="${card.y}" width="${card.width}" height="${card.height}" rx="${RADIUS}" fill="#000"/>`).join('');
  const shadows = cards.map((card) => `<rect x="${card.x}" y="${card.y + 16}" width="${card.width}" height="${card.height}" rx="${RADIUS}" fill="#000" opacity=".6" filter="url(#blur)"/>`).join('');
  const borders = cards.map((card) => `<rect x="${card.x - 0.5}" y="${card.y - 0.5}" width="${card.width + 1}" height="${card.height + 1}" rx="${RADIUS + 0.5}" fill="none" stroke="#30363d" stroke-width="1.5"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#161c26"/><stop offset="1" stop-color="#0d1117"/></linearGradient>
<filter id="blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="22"/></filter>
<mask id="cut"><rect width="${width}" height="${height}" fill="#fff"/>${holes}</mask>
</defs>
<g mask="url(#cut)"><rect width="${width}" height="${height}" fill="url(#bg)"/>${shadows}</g>${borders}
</svg>`;
}

function logoImage(logoPath: string, x: number, y: number, width: number): string {
  const encoded = readFileSync(logoPath).toString('base64');
  return `<image x="${x}" y="${y}" width="${width}" height="${(width * 170) / 582}" href="data:image/svg+xml;base64,${encoded}"/>`;
}

/** A full-screen card: the logo and one line of text. `accent` paints the line orange. */
function cardSvg(width: number, height: number, logoPath: string, line: string, accent: boolean): string {
  const logoWidth = 880;
  const logoHeight = (logoWidth * 170) / 582;
  const top = height / 2 - logoHeight / 2 - 40;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<defs><radialGradient id="glow" cx="50%" cy="42%" r="60%"><stop offset="0" stop-color="#1a212c"/><stop offset="1" stop-color="#0d1117"/></radialGradient></defs>
<rect width="${width}" height="${height}" fill="url(#glow)"/>
${logoImage(logoPath, (width - logoWidth) / 2, top, logoWidth)}
<text x="${width / 2}" y="${top + logoHeight + 96}" text-anchor="middle" font-family="${SANS}" font-weight="500" font-size="44" fill="${accent ? '#FF7139' : '#9198a1'}">${escapeXml(line)}</text>
</svg>`;
}

/** A transparent full-frame layer with one lower-third pill centred on `centerX`, `centerY`. */
function captionSvg(width: number, height: number, text: string, centerX: number, centerY: number): string {
  const size = 32;
  const pillHeight = 68;
  const pillWidth = Math.round(text.length * size * 0.475 + 104);
  const x = Math.round(centerX - pillWidth / 2);
  const y = Math.round(centerY - pillHeight / 2);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<defs>
<clipPath id="pill"><rect x="${x}" y="${y}" width="${pillWidth}" height="${pillHeight}" rx="16"/></clipPath>
<filter id="drop" x="-20%" y="-60%" width="140%" height="240%"><feGaussianBlur stdDeviation="14"/></filter>
</defs>
<rect x="${x}" y="${y + 10}" width="${pillWidth}" height="${pillHeight}" rx="16" fill="#000" opacity=".55" filter="url(#drop)"/>
<rect x="${x}" y="${y}" width="${pillWidth}" height="${pillHeight}" rx="16" fill="#151b23"/>
<g clip-path="url(#pill)"><rect x="${x}" y="${y}" width="7" height="${pillHeight}" fill="#FF7139"/></g>
<rect x="${x + 0.75}" y="${y + 0.75}" width="${pillWidth - 1.5}" height="${pillHeight - 1.5}" rx="15.5" fill="none" stroke="#30363d" stroke-width="1.5"/>
<text x="${x + 7 + (pillWidth - 7) / 2}" y="${y + pillHeight / 2 + size * 0.36}" text-anchor="middle" font-family="${SANS}" font-weight="600" font-size="${size}" fill="#F3F1EC">${escapeXml(text)}</text>
</svg>`;
}

function run(command: string, argv: string[], env: NodeJS.ProcessEnv, input?: string): void {
  const done = spawnSync(command, argv, { env, encoding: 'utf8', input });
  if (done.status !== 0) throw new Error(`${command} ${argv.join(' ')}\n${done.stderr}`);
}

export type ComposeOptions = {
  tools: ComposeTools;
  dir: string;
  width: number;
  height: number;
  fps: number;
  rawVideo: string;
  /** Seconds of the raw capture to keep. */
  duration: number;
  cards: Rect[];
  captions: Caption[];
  /** Pill centre, below the cards. */
  captionCenter: { x: number; y: number };
  logo: string;
  tagline: string;
  outroLine: string;
  mp4: string;
  gif: string;
  poster: string;
  /** Seconds into the raw capture for the poster still. */
  posterAt: number;
  maxGifBytes: number;
};

export function compose(options: ComposeOptions): void {
  const { tools, dir, width, height, fps, duration } = options;
  const ffmpeg = (...argv: string[]) => run(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...argv], tools.env);
  const png = (name: string, svg: string): string => {
    const svgFile = join(dir, `${name}.svg`);
    const out = join(dir, `${name}.png`);
    writeFileSync(svgFile, svg);
    run(tools.rsvg, ['-w', String(width), '-h', String(height), '-o', out, svgFile], tools.env);
    return out;
  };
  const frame = png('frame', frameSvg(width, height, options.cards));
  const intro = png('intro', cardSvg(width, height, options.logo, options.tagline, false));
  const outro = png('outro', cardSvg(width, height, options.logo, options.outroLine, true));

  const spans = options.captions.flatMap((entry, index) => {
    if (!entry.text) return [];
    const end = options.captions[index + 1]?.at ?? duration;
    const file = png(`caption-${index}`, captionSvg(width, height, entry.text, options.captionCenter.x, options.captionCenter.y));
    return [{ file, start: entry.at, end }];
  });

  const loop = (file: string, seconds: number) => ['-loop', '1', '-framerate', String(fps), '-t', seconds.toFixed(2), '-i', file];
  const inputs = ['-i', options.rawVideo, ...loop(frame, duration), ...loop(intro, INTRO_SECONDS), ...loop(outro, OUTRO_SECONDS), ...spans.flatMap((span) => loop(span.file, duration))];
  const fade = (kind: 'in' | 'out', start: number, length: number) => `fade=t=${kind}:st=${start.toFixed(2)}:d=${length}:color=0x0d1117`;
  const chain: string[] = [
    `[0:v]fps=${fps},trim=duration=${duration.toFixed(2)},setpts=PTS-STARTPTS,format=rgba[raw]`,
    '[raw][1:v]overlay=0:0:format=auto[m0]',
  ];
  spans.forEach((span, index) => {
    const layer = 4 + index;
    const out = Math.max(span.start + CAPTION_FADE, span.end - CAPTION_FADE);
    chain.push(
      `[${layer}:v]format=rgba,fade=t=in:st=${(span.start + 0.1).toFixed(2)}:d=${CAPTION_FADE}:alpha=1,fade=t=out:st=${out.toFixed(2)}:d=${CAPTION_FADE}:alpha=1[c${index}]`,
      `[m${index}][c${index}]overlay=0:0:format=auto[m${index + 1}]`,
    );
  });
  chain.push(
    `[m${spans.length}]format=yuv420p,${fade('in', 0, SCENE_FADE)},${fade('out', duration - SCENE_FADE, SCENE_FADE)},setsar=1[main]`,
    `[2:v]format=yuv420p,${fade('in', 0, SCENE_FADE)},${fade('out', INTRO_SECONDS - SCENE_FADE, SCENE_FADE)},setsar=1[intro]`,
    `[3:v]format=yuv420p,${fade('in', 0, SCENE_FADE)},${fade('out', OUTRO_SECONDS - 0.6, 0.6)},setsar=1[outro]`,
    '[intro][main][outro]concat=n=3:v=1:a=0,scale=out_range=tv:out_color_matrix=bt709,format=yuv420p[out]',
  );
  ffmpeg(...inputs, '-filter_complex', chain.join(';'), '-map', '[out]', '-r', String(fps), '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', options.mp4);

  ffmpeg('-ss', (INTRO_SECONDS + options.posterAt).toFixed(2), '-i', options.mp4, '-frames:v', '1', options.poster);

  // GIF: smaller and slower until it fits.
  for (const [rate, gifWidth] of [[12, 1120], [12, 1000], [10, 960], [8, 880]] as const) {
    ffmpeg('-i', options.mp4, '-vf', `fps=${rate},scale=${gifWidth}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff:max_colors=128[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle`, '-loop', '0', options.gif);
    const size = statSync(options.gif).size;
    console.error(`gif ${rate} fps, ${gifWidth} px: ${(size / 1e6).toFixed(2)} MB`);
    if (size <= options.maxGifBytes) break;
  }
}
