#!/usr/bin/env node
/**
 * Genera assets/42-badge.svg con las estadísticas públicas del perfil de 42.
 * Requiere los secrets FORTYTWO_UID y FORTYTWO_SECRET (OAuth client_credentials).
 * Si no están configurados, conserva el SVG de reserva y termina sin errores.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(ROOT, 'assets', '42-badge.svg');

// Opcional: credenciales locales en un fichero .env.42 (no versionado).
async function loadLocalEnv() {
  try {
    const content = await readFile(path.join(ROOT, '.env.42'), 'utf8');
    for (const line of content.split('\n')) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (match && !process.env[match[1]]) {
        process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
      }
    }
  } catch {
    // Sin fichero local: se usan las variables de entorno del workflow.
  }
}

await loadLocalEnv();

class CloudflareBlockError extends Error {}

const LOGIN = (process.env.FORTYTWO_LOGIN || 'alejhern').trim();
const UID = process.env.FORTYTWO_UID?.trim();
const SECRET = process.env.FORTYTWO_SECRET?.trim();

if (!UID || !SECRET) {
  console.warn('FORTYTWO_UID / FORTYTWO_SECRET no configurados: se conserva el badge de reserva.');
  process.exit(0);
}

console.log(`Credenciales de 42 cargadas: UID (${UID.length} caracteres), SECRET (${SECRET.length} caracteres).`);

const COLORS = {
  surface: '#1a1b26',
  panel: '#6ea8fe',
  border: '#313244',
  text: '#e6edf3',
  muted: '#a9b1d6',
  faint: '#6d7a9c',
  blue: '#6ea8fe',
  yellow: '#f2c14e',
  red: '#f7768e',
};

const escapeXml = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

const text = (x, y, value, { size = 14, fill = COLORS.text, weight = 'normal', anchor = 'start' } = {}) =>
  `<text x="${x}" y="${y}" font-family="Verdana,DejaVu Sans,Geneva,sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeXml(value)}</text>`;

function buildSvg({ level, projects, coalition, updated }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="190" viewBox="0 0 640 190" role="img" aria-label="Estadísticas de 42 de ${escapeXml(LOGIN)}">
  <rect x="1" y="1" width="638" height="188" rx="14" fill="${COLORS.surface}" stroke="${COLORS.border}"/>
  <rect x="18" y="20" width="104" height="150" rx="10" fill="${COLORS.panel}"/>
  ${text(70, 98, '42', { size: 58, weight: 'bold', fill: COLORS.surface, anchor: 'middle' })}
  ${text(70, 126, 'BARCELONA', { size: 11, weight: 'bold', fill: COLORS.surface, anchor: 'middle' })}
  ${text(146, 52, LOGIN, { size: 26, weight: 'bold', fill: COLORS.text })}
  ${text(146, 76, 'Estudiante en 42 Barcelona', { size: 12, fill: COLORS.muted })}
  <line x1="146" y1="92" x2="620" y2="92" stroke="${COLORS.border}"/>
  ${text(146, 120, 'NIVEL', { size: 11, fill: COLORS.muted })}
  ${text(146, 147, level, { size: 22, weight: 'bold', fill: COLORS.yellow })}
  ${text(288, 120, 'PROYECTOS', { size: 11, fill: COLORS.muted })}
  ${text(288, 147, projects, { size: 18, weight: 'bold', fill: COLORS.red })}
  ${text(476, 120, 'COALICIÓN', { size: 11, fill: COLORS.muted })}
  ${text(476, 147, coalition, { size: 16, weight: 'bold', fill: COLORS.blue })}
  ${text(146, 173, `Actualizado el ${updated} · vía API de 42`, { size: 10, fill: COLORS.faint })}
</svg>
`;
}

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

async function fetchWithRetry(url, options = {}, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const response = await fetch(url, {
      ...options,
      headers: { ...BROWSER_HEADERS, ...options.headers },
    });
    if (response.ok || [400, 401, 403, 404].includes(response.status)) {
      const body = await response.clone().text();
      const isChallenge = /just a moment|cf-challenge|cf-browser-verification/i.test(body);
      if (!isChallenge || attempt === attempts) return response;
    }
    console.warn(`Respuesta ${response.status} de la API de 42 (intento ${attempt}/${attempts}), reintentando...`);
    await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
  }
}

async function errorBody(response) {
  try {
    const raw = await response.text();
    let safe = raw.replace(/\s+/g, ' ').trim();
    for (const secret of [SECRET, UID]) {
      if (secret && secret.length > 3) safe = safe.replaceAll(secret, '[REDACTED]');
    }
    return safe.slice(0, 300) || '(cuerpo vacío)';
  } catch {
    return '(no se pudo leer el cuerpo)';
  }
}

async function requestToken(contentType, body) {
  return fetchWithRetry('https://api.intra.42.fr/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body,
  });
}

async function getAccessToken() {
  const params = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: UID,
    client_secret: SECRET,
  });

  let response = await requestToken('application/x-www-form-urlencoded', params.toString());
  if (!response.ok) {
    const detail = await errorBody(response);
    console.warn(`Token rechazado con form-urlencoded (HTTP ${response.status}): ${detail}`);
    response = await requestToken(
      'application/json',
      JSON.stringify({
        grant_type: 'client_credentials',
        client_id: UID,
        client_secret: SECRET,
      }),
    );
  }
  if (!response.ok) {
    const detail = await errorBody(response);
    if (/just a moment|cf-challenge/i.test(detail)) throw new CloudflareBlockError(detail);
    throw new Error(`No se pudo obtener el token de la API de 42 (HTTP ${response.status}): ${detail}`);
  }

  const data = await response.json();
  if (!data.access_token) throw new Error('La API de 42 no devolvió access_token');
  return data.access_token;
}

async function main() {
  const token = await getAccessToken();

  const headers = { Authorization: `Bearer ${token}` };
  const userRes = await fetchWithRetry(
    `https://api.intra.42.fr/v2/users/${encodeURIComponent(LOGIN)}`,
    { headers },
  );
  if (!userRes.ok) {
    const detail = await errorBody(userRes);
    if (/just a moment|cf-challenge/i.test(detail)) throw new CloudflareBlockError(detail);
    throw new Error(`No se pudo obtener el usuario ${LOGIN} (HTTP ${userRes.status}): ${detail}`);
  }
  const user = await userRes.json();

  const cursusUsers = user.cursus_users ?? [];
  const mainCursus =
    cursusUsers.find((c) => (c.cursus?.name ?? '').toLowerCase().includes('42cursus')) ??
    [...cursusUsers].sort((a, b) => (b.level ?? 0) - (a.level ?? 0))[0];

  const level = mainCursus ? Number(mainCursus.level ?? 0).toFixed(2) : '—';

  const allProjects = user.projects_users ?? [];
  const cursusProjects = mainCursus?.cursus?.id
    ? allProjects.filter((p) => (p.cursus_ids ?? []).includes(mainCursus.cursus.id))
    : allProjects;
  const validated = cursusProjects.filter((p) => p.status === 'validated').length;
  const projects = cursusProjects.length ? `${validated} / ${cursusProjects.length}` : '—';

  let coalition = '—';
  try {
    const coalitionRes = await fetchWithRetry(
      `https://api.intra.42.fr/v2/users/${encodeURIComponent(LOGIN)}/coalitions`,
      { headers },
    );
    if (coalitionRes.ok) {
      const coalitions = await coalitionRes.json();
      coalition = (coalitions[0]?.name ?? '—').slice(0, 14);
    }
  } catch {
    // La coalición es opcional: no invalidamos el badge si falla.
  }

  const svg = buildSvg({
    level,
    projects,
    coalition,
    updated: new Date().toISOString().slice(0, 10),
  });

  await mkdir(path.dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, svg, 'utf8');
  console.log(`Badge de 42 generado en ${OUTPUT} (nivel ${level}, proyectos ${projects}).`);
}

main().catch((error) => {
  if (error instanceof CloudflareBlockError) {
    console.warn(
      'Cloudflare bloqueó la API de 42 desde GitHub Actions. Se conserva el badge anterior.',
    );
    process.exit(0);
  }
  console.error(error.message);
  process.exit(1);
});
