import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { parseGitHubCommitResponse, isUpdateAvailable } from './src/utils/githubUpdater.ts';
import { copyUpdateDirectory, findExtractedRepoDirectory } from './src/utils/githubUpdaterFs.ts';

import os from 'os';
import crypto from 'crypto';
import { promisify } from 'util';
import { spawn, execFile, execSync } from 'child_process';
import { parseDesktopFile, type ParsedDesktopApp, convertParsedToPWAs } from './src/utils/desktopParser.ts';
import { deduplicateDesktopApps, type DeduplicationResult, normalizeAppUrl } from './src/utils/desktopDeduplicator.ts';
import {
  extractChromeProfileDirectory,
  extractHtmlIconCandidates,
  getTodayString,
  isAccessedToday,
  isAndroidOrRedroidApp,
  isChromeShortcutLocalCandidate,
  isPreservableIconUrl,
  markAsAccessed,
  normalizeChromeProfileInput,
  sanitizeLauncherMetadataForProfile,
  toggleAccessedToday,
} from './src/utils/pwaLogic.ts';
import type {
  AccessHistoryEntry,
  ExtensionConfig,
  PWAItem,
  PWATemperature,
  WorkSession,
} from './src/types/pwa.ts';
import {
  chromeWebkitTimeToLocalIso,
  collapseRapidChromeVisits,
  formatDateToLocalLogIso,
  matchesVisitUrlForPWA,
  mergeAccessHistoryRecords,
  resolveHistoryProfileDirectory,
} from './src/utils/historyLogic.ts';
import { getAutostartStatus, enableAutostartOnUbuntu, disableAutostartOnUbuntu } from './scripts/setup-autostart.ts';
import {
  PWA_WINDOW_WIDTH,
  PWA_WINDOW_HEIGHT,
  decodeBase64Url,
  decodeLaunchBridgePayload,
  extractExecFromDesktopContent,
  buildLinuxLaunchCandidates,
  buildWorkSessionChromeCommands,
  parseDirectSpawnCommand,
  normalizeLaunchUrl,
  shouldUseWaylandCloneBridge,
  resolveServerPort,
} from './src/utils/launchConfig.ts';
import {
  createWorkSessionState,
  endWorkSessionState,
  navigateWorkSession,
  recordWorkSessionNavigation,
  reorderWorkSessionByPwaIds,
  reorderWorkSessionItems,
  resolveItemProfileDirectory,
  syncItemEditsIntoSession,
  validateSessionSingleProfile,
} from './src/utils/workSessionLogic.ts';
import {
  createDefaultExtensionConfig,
  migrateExtensionConfig,
} from './src/utils/extensionConfigLogic.ts';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, 'data');
const STATE_FILE = process.env.HUBPWA_STATE_FILE
  ? path.resolve(process.env.HUBPWA_STATE_FILE)
  : path.join(DATA_DIR, 'hubpwa_state.json');
const EXTENSION_DIR = path.resolve(__dirname, 'extension');

interface ServerPWAFolder {
  id: string;
  name: string;
  color?: string;
  parentId?: string | null;
  createdAt: string;
}

interface ServerPWAState {
  id: string;
  name?: string;
  category?: string;
  notes?: string;
  url?: string;
  rawFileName?: string;
  appId?: string;
  execLine?: string;
  desktopPath?: string;
  profileDirectory?: string;
  rating?: number;
  pinned?: boolean;
  temperature?: PWATemperature | null;
  icon?: string;
  group?: string;
  folderId?: string | null;
  aliases?: string[];
  flags?: {
    moneyDate?: string;
    comDate?: string | null;
    comState?: 'check' | 'x' | null;
    rbDate?: string | null;
    rbState?: 'check' | 'x' | null;
    bonDate?: string | null;
    bonState?: 'check' | 'x' | null;
  };
  clonedFromId?: string;
  lastAccessedDate?: string | null;
  accessLogs?: string[];
  accessHistory?: AccessHistoryEntry[];
  accessCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

interface ServerDb {
  version: number;
  pwas: Record<string, ServerPWAState>;
  folders: ServerPWAFolder[];
  groups?: string[];
  groupColors?: Record<string, string>;
  deletedIds: string[];
  workSessions?: Record<string, WorkSession>;
  extensionConfig?: ExtensionConfig;
}

let inMemoryDb: ServerDb | null = null;

function resolveServerPwaProfileDirectory(candidate: {
  profileDirectory?: string | null;
  execLine?: string | null;
  rawFileName?: string | null;
  desktopPath?: string | null;
  icon?: string | null;
}): string | undefined {
  const explicit =
    typeof candidate.profileDirectory === 'string' && candidate.profileDirectory.trim()
      ? normalizeChromeProfileInput(candidate.profileDirectory)
      : '';
  if (explicit) return explicit;

  const fromLauncher = extractChromeProfileDirectory({
    execLine: candidate.execLine || undefined,
    rawFileName: candidate.rawFileName || undefined,
    desktopPath: candidate.desktopPath || undefined,
  });
  if (fromLauncher) return fromLauncher;

  if (typeof candidate.icon === 'string' && candidate.icon.trim()) {
    const iconMatch = candidate.icon.match(/chrome-[a-z0-9]+-(Default|Profile[_\s-]?\d+)/i);
    if (iconMatch) {
      const recovered = normalizeChromeProfileInput(iconMatch[1]);
      if (recovered) return recovered;
    }
  }

  return undefined;
}

function sanitizeStoredServerPwa(p: ServerPWAState): ServerPWAState {
  if (!p || typeof p !== 'object') return p;
  const resolvedProfile = resolveServerPwaProfileDirectory(p);
  if (resolvedProfile === p.profileDirectory) return p;
  const next: ServerPWAState = { ...p };
  if (resolvedProfile) {
    next.profileDirectory = resolvedProfile;
  } else {
    delete next.profileDirectory;
  }
  return next;
}

function loadServerDb(): ServerDb {
  try {
    const targetDir = path.dirname(STATE_FILE);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    if (fs.existsSync(STATE_FILE)) {
      const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
      if (data && typeof data === 'object') {
        const rawPwas = data.pwas || {};
        const cleanPwas: Record<string, ServerPWAState> = {};
        for (const [k, p] of Object.entries(rawPwas)) {
          if (!isAndroidOrRedroidApp(p as any)) {
            cleanPwas[k] = sanitizeStoredServerPwa(p as ServerPWAState);
          }
        }
        const rawSessions =
          data.workSessions && typeof data.workSessions === 'object' ? data.workSessions : {};
        const cleanSessions: Record<string, WorkSession> = {};
        for (const [sid, ws] of Object.entries(rawSessions)) {
          const sess = ws as WorkSession;
          if (!sess || typeof sess !== 'object') continue;
          const normSessProf = sess.profileDirectory
            ? normalizeChromeProfileInput(sess.profileDirectory)
            : '';
          const rawItems = Array.isArray(sess.items) ? sess.items : [];
          const fallbackItemProf = rawItems
            .map((it) => {
              const p = it?.profileDirectory ? normalizeChromeProfileInput(it.profileDirectory) : '';
              return p || cleanPwas[it?.pwaId]?.profileDirectory || '';
            })
            .find(Boolean);
          const resolvedSessProf = normSessProf || fallbackItemProf || 'Default';
          const sanitizedItems = rawItems.map((it) => {
            const normItemProf = it?.profileDirectory
              ? normalizeChromeProfileInput(it.profileDirectory)
              : '';
            const storedProf = cleanPwas[it?.pwaId]?.profileDirectory || '';
            return {
              ...it,
              profileDirectory: normItemProf || storedProf || resolvedSessProf,
            };
          });
          cleanSessions[sid] = {
            ...sess,
            profileDirectory: resolvedSessProf,
            items: sanitizedItems,
          };
        }
        return {
          version: data.version || 1,
          pwas: cleanPwas,
          folders: Array.isArray(data.folders) ? data.folders : [],
          groups: Array.isArray(data.groups) ? data.groups : [],
          groupColors: data.groupColors && typeof data.groupColors === 'object' ? data.groupColors : {},
          deletedIds: Array.isArray(data.deletedIds) ? data.deletedIds : [],
          workSessions: cleanSessions,
          extensionConfig: data.extensionConfig
            ? migrateExtensionConfig(data.extensionConfig)
            : createDefaultExtensionConfig(),
        };
      }
    }
  } catch (err) {
    console.warn('Aviso ao carregar hubpwa_state.json:', err);
  }
  return {
    version: 1,
    pwas: {},
    folders: [],
    groups: [],
    groupColors: {},
    deletedIds: [],
    workSessions: {},
    extensionConfig: createDefaultExtensionConfig(),
  };
}

function getDb(): ServerDb {
  if (!inMemoryDb) {
    inMemoryDb = loadServerDb();
  }
  if (!inMemoryDb.workSessions) inMemoryDb.workSessions = {};
  if (!inMemoryDb.extensionConfig) inMemoryDb.extensionConfig = createDefaultExtensionConfig();
  return inMemoryDb;
}

function saveServerDb(db: ServerDb) {
  try {
    const targetDir = path.dirname(STATE_FILE);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    const tempFile = `${STATE_FILE}.tmp.${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    fs.writeFileSync(tempFile, JSON.stringify(db, null, 2), 'utf-8');
    fs.renameSync(tempFile, STATE_FILE);
  } catch (err) {
    console.error('Erro ao salvar hubpwa_state.json:', err);
  }
}

function findStoredState(
  item: { id?: string; clonedFromId?: string; appId?: string; url?: string; rawFileName?: string; name?: string },
  db: ServerDb
): ServerPWAState | null {
  if (!db || !db.pwas) return null;

  // 1. Direct ID match
  if (item.id && db.pwas[item.id]) {
    return db.pwas[item.id];
  }

  // Cloned profile PWAs share URL with the original PWA, so never fall back to url/appId
  if (item.clonedFromId || item.id?.startsWith('pwa_clone_')) {
    return null;
  }

  const pickPreferredSaved = (candidates: ServerPWAState[]): ServerPWAState | null => {
    const valid = candidates.filter((c) => !c.clonedFromId && !c.id?.startsWith('pwa_clone_'));
    if (valid.length === 0) return null;
    valid.sort((a, b) => {
      const profA = a.profileDirectory ? normalizeChromeProfileInput(a.profileDirectory).toLowerCase() : '';
      const profB = b.profileDirectory ? normalizeChromeProfileInput(b.profileDirectory).toLowerCase() : '';
      const customA = profA && profA !== 'default' ? 2 : profA === 'default' ? 1 : 0;
      const customB = profB && profB !== 'default' ? 2 : profB === 'default' ? 1 : 0;
      if (customA !== customB) return customB - customA;
      const updA = a.updatedAt || '';
      const updB = b.updatedAt || '';
      return updB.localeCompare(updA);
    });
    return valid[0];
  };

  // 2. Exact appId match
  if (item.appId) {
    const targetAppId = item.appId.toLowerCase();
    const matches: ServerPWAState[] = [];
    for (const savedId in db.pwas) {
      const saved = db.pwas[savedId];
      if (saved.appId && saved.appId.toLowerCase() === targetAppId) {
        matches.push(saved);
      }
    }
    const preferred = pickPreferredSaved(matches);
    if (preferred) return preferred;
  }

  // 3. Exact rawFileName match
  if (item.rawFileName) {
    const matches: ServerPWAState[] = [];
    for (const savedId in db.pwas) {
      const saved = db.pwas[savedId];
      if (saved.rawFileName && saved.rawFileName === item.rawFileName) {
        matches.push(saved);
      }
    }
    const preferred = pickPreferredSaved(matches);
    if (preferred) return preferred;
  }

  // 4. Match by normalized URL (exact URL including path, never bare domain)
  const normUrl = item.url ? normalizeAppUrl(item.url) : '';
  if (normUrl) {
    const matches: ServerPWAState[] = [];
    for (const savedId in db.pwas) {
      const saved = db.pwas[savedId];
      if (saved.url && normalizeAppUrl(saved.url) === normUrl) {
        matches.push(saved);
      }
    }
    const preferred = pickPreferredSaved(matches);
    if (preferred) return preferred;
  }

  return null;
}

export const app = express();
const PORT = resolveServerPort(process.argv, process.env);
const GITHUB_REPO = 'pinguelanarosca/HubPWA';
const DEFAULT_BRANCH = 'main';

app.use(express.json({ limit: '25mb' }));

// SSE live sync clients for immediate updates between Hub, Work Page, and Extension
const sseClients = new Set<express.Response>();
function broadcastHubEvent(event: string, data: unknown) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, at: new Date().toISOString() })}\n\n`);
  sseClients.add(res);
  req.on('close', () => {
    sseClients.delete(res);
  });
});

// Memoize executable path lookups via fs.accessSync (0 shell forks, <0.05ms)
const commandPathCache = new Map<string, string | null>();
function resolveCommandPath(cmd: string): string | null {
  if (!cmd) return null;
  if (path.isAbsolute(cmd)) {
    try {
      fs.accessSync(cmd, fs.constants.X_OK);
      return cmd;
    } catch {
      return null;
    }
  }
  if (commandPathCache.has(cmd)) {
    return commandPathCache.get(cmd)!;
  }
  const homeDir = process.env.HOME || os.homedir();
  const searchDirs = [
    ...(process.env.PATH || '').split(path.delimiter).filter(Boolean),
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/opt/google/chrome',
    '/snap/bin',
    '/var/lib/flatpak/exports/bin',
    path.join(homeDir, '.local/share/flatpak/exports/bin'),
  ];
  let resolved: string | null = null;
  for (const dir of searchDirs) {
    try {
      const candidate = path.join(dir, cmd);
      fs.accessSync(candidate, fs.constants.X_OK);
      resolved = candidate;
      break;
    } catch {
      // continue searching PATH
    }
  }
  commandPathCache.set(cmd, resolved);
  return resolved;
}

function hasCommand(cmd: string): boolean {
  return Boolean(resolveCommandPath(cmd));
}

interface LinuxSessionEnvCache {
  expiresAt: number;
  vars: Record<string, string>;
}
let linuxSessionEnvCache: LinuxSessionEnvCache | null = null;

function resolveLinuxDesktopSessionEnv(): Record<string, string> {
  if (process.platform !== 'linux') return {};
  const hasAllCore =
    Boolean(process.env.DISPLAY) &&
    Boolean(process.env.XAUTHORITY) &&
    Boolean(process.env.DBUS_SESSION_BUS_ADDRESS);
  if (hasAllCore) return {};

  const now = Date.now();
  if (linuxSessionEnvCache && now < linuxSessionEnvCache.expiresAt) {
    return linuxSessionEnvCache.vars;
  }

  const resolved: Record<string, string> = {};
  const homeDir = process.env.HOME || os.homedir();
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;

  // 1. Read live systemd user environment when launched under systemctl --user
  try {
    const sysEnv = execSync('systemctl --user show-environment 2>/dev/null', {
      encoding: 'utf8',
      timeout: 300,
    });
    for (const line of sysEnv.split(/\r?\n/)) {
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();
      if (
        val &&
        (key === 'DISPLAY' ||
          key === 'WAYLAND_DISPLAY' ||
          key === 'XAUTHORITY' ||
          key === 'DBUS_SESSION_BUS_ADDRESS' ||
          key === 'XDG_RUNTIME_DIR' ||
          key === 'XDG_SESSION_TYPE')
      ) {
        resolved[key] = val;
      }
    }
  } catch {
    // systemctl --user unavailable or outside systemd user session
  }

  // 2. Inspect /run/user/<uid> runtime sockets
  if (uid !== null) {
    const runtimeDir = resolved.XDG_RUNTIME_DIR || process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
    if (fs.existsSync(runtimeDir)) {
      if (!resolved.XDG_RUNTIME_DIR && !process.env.XDG_RUNTIME_DIR) {
        resolved.XDG_RUNTIME_DIR = runtimeDir;
      }
      const busPath = path.join(runtimeDir, 'bus');
      if (!resolved.DBUS_SESSION_BUS_ADDRESS && !process.env.DBUS_SESSION_BUS_ADDRESS && fs.existsSync(busPath)) {
        resolved.DBUS_SESSION_BUS_ADDRESS = `unix:path=${busPath}`;
      }
      if (!resolved.WAYLAND_DISPLAY && !process.env.WAYLAND_DISPLAY) {
        for (const candidate of ['wayland-0', 'wayland-1']) {
          if (fs.existsSync(path.join(runtimeDir, candidate))) {
            resolved.WAYLAND_DISPLAY = candidate;
            break;
          }
        }
      }
      if (!resolved.XAUTHORITY && !process.env.XAUTHORITY) {
        try {
          const runtimeEntries = fs.readdirSync(runtimeDir);
          const xauthMatch = runtimeEntries.find((f) => f.startsWith('.mutter-Xwaylandauth.'));
          if (xauthMatch) {
            resolved.XAUTHORITY = path.join(runtimeDir, xauthMatch);
          } else if (fs.existsSync(path.join(runtimeDir, 'gdm', 'Xauthority'))) {
            resolved.XAUTHORITY = path.join(runtimeDir, 'gdm', 'Xauthority');
          }
        } catch {
          // ignore
        }
      }
    }
  }

  // 3. Fallback to ~/.Xauthority
  if (!resolved.XAUTHORITY && !process.env.XAUTHORITY) {
    const homeXauth = path.join(homeDir, '.Xauthority');
    if (fs.existsSync(homeXauth)) {
      resolved.XAUTHORITY = homeXauth;
    }
  }

  // 4. Inspect active X11 UNIX socket (/tmp/.X11-unix/X*) instead of blindly hardcoding :0
  if (!resolved.DISPLAY && !process.env.DISPLAY) {
    try {
      const x11Dir = '/tmp/.X11-unix';
      if (fs.existsSync(x11Dir)) {
        const sockets = fs
          .readdirSync(x11Dir)
          .filter((name) => /^X\d+$/.test(name))
          .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
        if (sockets.length > 0) {
          resolved.DISPLAY = `:${sockets[0].slice(1)}`;
        }
      }
    } catch {
      // ignore
    }
  }

  linuxSessionEnvCache = {
    expiresAt: now + 10_000,
    vars: resolved,
  };
  return resolved;
}

function buildDesktopEnv(): NodeJS.ProcessEnv {
  const homeDir = process.env.HOME || os.homedir();
  const extraPaths = [
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/opt/google/chrome',
    '/snap/bin',
    '/var/lib/flatpak/exports/bin',
    path.join(homeDir, '.local/share/flatpak/exports/bin'),
  ];
  const mergedPath = Array.from(
    new Set([...(process.env.PATH || '').split(path.delimiter).filter(Boolean), ...extraPaths])
  ).join(path.delimiter);
  const sessionVars = resolveLinuxDesktopSessionEnv();
  return {
    ...sessionVars,
    ...process.env,
    PATH: mergedPath,
    DISPLAY: process.env.DISPLAY || sessionVars.DISPLAY || ':0',
  };
}

function isChromeAppIdVerifiedForProfile(appId?: string, profileDirectory?: string): boolean {
  const cleanId = (appId || '').trim();
  if (!cleanId || process.platform !== 'linux') return Boolean(cleanId);
  const cleanProfile = (profileDirectory || '').trim() || 'Default';
  const profileSlug = cleanProfile.replace(/\s+/g, '_');
  const homeDir = process.env.HOME || os.homedir();

  // Check if a matching Chrome .desktop file explicitly exists for (appId, profileDirectory)
  const appsDir = path.join(homeDir, '.local', 'share', 'applications');
  const exactDesktop = path.join(appsDir, `chrome-${cleanId}-${profileSlug}.desktop`);
  if (fs.existsSync(exactDesktop)) {
    return true;
  }

  // Inspect Chrome/Chromium profile directories if present on disk
  const chromeRoots = [
    path.join(homeDir, '.config', 'google-chrome'),
    path.join(homeDir, '.config', 'chromium'),
    path.join(homeDir, '.config', 'google-chrome-beta'),
    path.join(homeDir, '.config', 'google-chrome-unstable'),
  ];

  let inspectedKnownProfile = false;
  for (const root of chromeRoots) {
    const profileDir = path.join(root, cleanProfile);
    if (!fs.existsSync(profileDir)) continue;

    if (
      fs.existsSync(path.join(profileDir, 'Web Applications', `_crx_${cleanId}`)) ||
      fs.existsSync(path.join(profileDir, 'Extensions', cleanId))
    ) {
      return true;
    }

    if (fs.existsSync(path.join(profileDir, 'Web Applications'))) {
      inspectedKnownProfile = true;
    }
  }

  // Only suppress --app-id when we positively inspected the profile's Web Applications folder and didn't find it
  return !inspectedKnownProfile;
}

function getLinuxLaunchCapability() {
  if (process.platform !== 'linux') {
    return {
      canLaunchNative: false,
      hasGtkLaunch: false,
      hasGio: false,
      hasPython3: false,
      installedChromePaths: [] as string[],
      hasChrome: false,
    };
  }
  const hasGtkLaunch = hasCommand('gtk-launch');
  const hasGio = hasCommand('gio');
  const hasPython3 = hasCommand('python3');
  const chromeNames = [
    'google-chrome',
    'google-chrome-stable',
    'chromium-browser',
    'chromium',
    'chrome',
  ];
  const installedChromePaths = Array.from(
    new Set(
      chromeNames
        .map((bin) => resolveCommandPath(bin))
        .filter((resolved): resolved is string => Boolean(resolved))
    )
  );
  const hasChrome = installedChromePaths.length > 0;
  return {
    canLaunchNative: hasChrome || hasGtkLaunch || hasGio,
    hasGtkLaunch,
    hasGio,
    hasPython3,
    installedChromePaths,
    hasChrome,
  };
}

// In-memory cache, in-flight deduplication, and negative TTL cache for web-fetched icon buffers
const iconBufferCache = new Map<string, { buffer: Buffer; contentType: string }>();
const inFlightIconFetches = new Map<string, Promise<{ buffer: Buffer; contentType: string } | null>>();
const failedIconCache = new Map<string, number>();
const FAILED_ICON_TTL_MS = 10 * 60_000;

// Cache for local Ubuntu system icon path lookups
const localIconCache = new Map<string, string | null>();

// Real-time activity tracker for top-bar status indicators
const serverActivity = {
  activeIcons: 0,
  activeHistorySyncs: 0,
  activeUpdates: 0,
  activeScripts: new Map<string, { label: string; startedAt: number; expiresAt: number }>(),
};

function registerRunningScript(label: string, maxActiveMs: number = 4500): string {
  const id = `scr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const now = Date.now();
  serverActivity.activeScripts.set(id, {
    label,
    startedAt: now,
    expiresAt: now + maxActiveMs,
  });
  return id;
}

function getActiveScriptsSnapshot(): Array<{ id: string; label: string }> {
  const now = Date.now();
  const active: Array<{ id: string; label: string }> = [];
  for (const [id, entry] of serverActivity.activeScripts.entries()) {
    if (now > entry.expiresAt) {
      serverActivity.activeScripts.delete(id);
    } else {
      active.push({ id, label: entry.label });
    }
  }
  return active;
}

// Helper to validate whether a buffer contains a true image (PNG, JPG, GIF, WEBP, ICO, SVG)
function isValidImageBuffer(buf: Buffer, contentType?: string): boolean {
  if (!buf || buf.length < 100) return false;

  const ct = (contentType || '').toLowerCase();
  if (ct.includes('html') || ct.includes('text') || ct.includes('json') || ct.includes('javascript')) {
    return false;
  }

  // Filter out 1478B or 1232B DuckDuckGo gray circle placeholder PNGs
  if (buf.length === 1478 || buf.length === 1232) {
    const hex = buf.toString('hex');
    if (hex.includes('4475636b') || hex.includes('6475636b')) return false;
  }

  // Header magic bytes check
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isGif = buf.subarray(0, 3).toString('ascii') === 'GIF';
  const isIco = buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00;
  const isWebp = buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  const isSvg = buf.subarray(0, 200).toString('utf-8').toLowerCase().includes('<svg');

  return isPng || isJpg || isGif || isIco || isWebp || isSvg;
}

// Helper to find local icon file on Ubuntu/Linux
function findLocalIcon(iconNameOrPath: string): string | null {
  if (!iconNameOrPath) return null;

  // Direct absolute path check
  if (path.isAbsolute(iconNameOrPath) && fs.existsSync(iconNameOrPath)) {
    return iconNameOrPath;
  }

  const homeDir = process.env.HOME || os.homedir();
  const rawKey = iconNameOrPath.trim();
  const rawKeyLower = rawKey.toLowerCase();

  const searchKeyClean = rawKeyLower
    .replace(/^chrome-/, '')
    .replace(/-profile_\d+|-default/gi, '')
    .replace(/\.(png|ico|svg|xpm|desktop)$/i, '');

  const appIdMatch = rawKey.match(/[a-f0-9]{32}|[a-p]{32}/i);
  const appId = appIdMatch ? appIdMatch[0].toLowerCase() : null;

  // Include explicit Chrome PWA icon directories on Ubuntu
  const targetDirs = [
    path.join(homeDir, '.local/share/icons/hicolor/128x128/apps'),
    path.join(homeDir, '.local/share/icons/hicolor/256x256/apps'),
    path.join(homeDir, '.local/share/icons/hicolor/48x48/apps'),
    path.join(homeDir, '.local/share/icons/hicolor/512x512/apps'),
    path.join(homeDir, '.local/share/icons/hicolor/scalable/apps'),
    path.join(homeDir, '.local/share/icons'),
    path.join(homeDir, '.local/share/applications'),
    path.join(homeDir, '.config/google-chrome'),
    path.join(homeDir, '.config/chromium'),
    path.join(homeDir, 'Área de trabalho'),
    path.join(homeDir, 'Desktop'),
    '/usr/share/icons/hicolor/128x128/apps',
    '/usr/share/icons/hicolor/256x256/apps',
    '/usr/share/icons',
    '/usr/share/pixmaps',
    '/var/lib/snapd/desktop/icons',
  ];

  function searchDir(dir: string, depth = 0): string | null {
    if (depth > 6 || !fs.existsSync(dir)) return null;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const found = searchDir(fullPath, depth + 1);
          if (found) return found;
        } else if (entry.isFile()) {
          const lowerName = entry.name.toLowerCase();
          if (
            lowerName.endsWith('.png') ||
            lowerName.endsWith('.svg') ||
            lowerName.endsWith('.ico') ||
            lowerName.endsWith('.xpm')
          ) {
            if (lowerName.includes(rawKeyLower)) return fullPath;
            if (appId && lowerName.includes(appId)) return fullPath;
            if (searchKeyClean.length >= 3 && lowerName.includes(searchKeyClean)) return fullPath;
          }
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  for (const dir of targetDirs) {
    const res = searchDir(dir);
    if (res) return res;
  }

  return null;
}

function findLocalIconCached(iconNameOrPath: string): string | null {
  if (!iconNameOrPath) return null;
  if (localIconCache.has(iconNameOrPath)) {
    return localIconCache.get(iconNameOrPath)!;
  }
  const result = findLocalIcon(iconNameOrPath);
  localIconCache.set(iconNameOrPath, result);
  return result;
}

// Serve site favicon (SVG & ICO)
app.get(['/favicon.ico', '/favicon.svg'], (_req, res) => {
  const faviconSvg = path.join(__dirname, 'public', 'favicon.svg');
  if (fs.existsSync(faviconSvg)) {
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    return res.sendFile(faviconSvg);
  }
  return res.status(204).end();
});

async function fetchAuthenticWebIcon(
  domain: string,
  forceRefresh: boolean = false
): Promise<{ buffer: Buffer; contentType: string } | null> {
  if (!forceRefresh) {
    const failedAt = failedIconCache.get(domain);
    if (failedAt && Date.now() - failedAt < FAILED_ICON_TTL_MS) {
      return null;
    }
    const existingFlight = inFlightIconFetches.get(domain);
    if (existingFlight) {
      return existingFlight;
    }
  } else {
    failedIconCache.delete(domain);
  }

  const runFetch = async (): Promise<{ buffer: Buffer; contentType: string } | null> => {
    // Attempt 1: Fetch Icon Horse CDN high-resolution original app icon (reject generic fallback stand-in)
    try {
      const ihUrl = `https://icon.horse/icon/${domain}`;
      const response = await fetch(ihUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' },
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) {
        const isStandIn =
          response.headers.get('x-icon-fallback') === 'true' ||
          response.headers.get('x-icon-stand-in') === 'true';
        if (!isStandIn) {
          const arrayBuf = await response.arrayBuffer();
          const buf = Buffer.from(arrayBuf);
          const ct = response.headers.get('content-type') || 'image/png';
          if (isValidImageBuffer(buf, ct) && buf.length > 400) {
            return { buffer: buf, contentType: ct };
          }
        }
      }
    } catch {
      // ignore
    }

    // Attempt 2: HTML Scrape for exact original apple-touch-icon, link icon or og:image from homepage
    for (const originUrl of [`https://${domain}`, `https://www.${domain}`]) {
      try {
        const pageRes = await fetch(originUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
          signal: AbortSignal.timeout(2500),
        });
        if (pageRes.ok) {
          const html = await pageRes.text();
          const effectiveDomain = (() => {
            try {
              return new URL(pageRes.url || originUrl).hostname || domain;
            } catch {
              return domain;
            }
          })();
          const candidateHrefs = extractHtmlIconCandidates(html, effectiveDomain).slice(0, 4);
          for (const absIconUrl of candidateHrefs) {
            try {
              const imgRes = await fetch(absIconUrl, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
                signal: AbortSignal.timeout(2500),
              });
              if (imgRes.ok) {
                const arrayBuf = await imgRes.arrayBuffer();
                const buf = Buffer.from(arrayBuf);
                const ct = imgRes.headers.get('content-type') || 'image/png';
                if (isValidImageBuffer(buf, ct) && buf.length > 200) {
                  return { buffer: buf, contentType: ct };
                }
              }
            } catch {
              // try next candidate
            }
          }
          break;
        }
      } catch {
        // try next origin
      }
    }

    // Attempt 3: Fetch DuckDuckGo high-res original favicon
    try {
      const ddgUrl = `https://icons.duckduckgo.com/ip3/${domain}.ico`;
      const response = await fetch(ddgUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' },
        signal: AbortSignal.timeout(2500),
      });
      if (response.ok) {
        const arrayBuf = await response.arrayBuffer();
        const buf = Buffer.from(arrayBuf);
        const ct = response.headers.get('content-type') || 'image/png';
        if (isValidImageBuffer(buf, ct) && buf.length > 1500) {
          return { buffer: buf, contentType: ct };
        }
      }
    } catch {
      // ignore
    }

    // Attempt 4: Fetch Google GStatic favicon (strictly filter out tiny ~726B grey letter monograms)
    try {
      const gstaticUrl = `https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=http://${domain}&size=128`;
      const response = await fetch(gstaticUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' },
        signal: AbortSignal.timeout(2500),
      });
      if (response.ok) {
        const arrayBuf = await response.arrayBuffer();
        const buf = Buffer.from(arrayBuf);
        const ct = response.headers.get('content-type') || 'image/png';
        if (isValidImageBuffer(buf, ct) && buf.length > 1200) {
          return { buffer: buf, contentType: ct };
        }
      }
    } catch {
      // ignore
    }

    return null;
  };

  const flight = runFetch()
    .then((result) => {
      if (result) {
        failedIconCache.delete(domain);
      } else {
        failedIconCache.set(domain, Date.now());
      }
      return result;
    })
    .finally(() => {
      if (inFlightIconFetches.get(domain) === flight) {
        inFlightIconFetches.delete(domain);
      }
    });

  inFlightIconFetches.set(domain, flight);
  return flight;
}

// Route to serve local Linux icon image files or proxy original web favicons directly
app.get('/api/icon', async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  const iconParam = String(req.query.path || req.query.name || '');
  const urlParam = String(req.query.url || '');
  const domainParam = String(req.query.domain || '');
  const nameParam = String(req.query.name || '');
  const forceRefresh = req.query.refresh === '1';
  const preferWeb = forceRefresh || req.query.preferWeb === '1';

  // 1. Extract domain
  let domain = domainParam.trim().toLowerCase();
  if (!domain && urlParam) {
    try {
      const parsed = new URL(urlParam.startsWith('http') ? urlParam : `https://${urlParam}`);
      domain = parsed.hostname.replace(/^www\./, '');
    } catch {
      // ignore
    }
  }
  if (!domain && (iconParam || nameParam)) {
    const match = (iconParam || nameParam).match(/([a-zA-Z0-9-]+\.[a-zA-Z]{2,}(?:\.[a-zA-Z]{2,})?)/i);
    if (match) {
      domain = match[1].toLowerCase().replace(/^www\./, '');
    }
  }

  if (domain && domain.endsWith('com.com')) {
    domain = domain.slice(0, -7) + '.com';
  }

  const hasPublicDomain = Boolean(
    domain &&
      domain !== 'app.com' &&
      domain !== 'seu-app.com' &&
      !domain.includes('localhost') &&
      !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(domain)
  );

  // 2. Check local Ubuntu system icon files across candidates (cached)
  let localMatch: { resolved: string; isChromeShortcut: boolean } | null = null;
  const localCandidates = [iconParam, nameParam, domainParam, urlParam].filter(Boolean);
  for (const cand of localCandidates) {
    const resolved = findLocalIconCached(cand);
    if (resolved && fs.existsSync(resolved)) {
      const isChromeShortcut =
        isChromeShortcutLocalCandidate(cand) ||
        isChromeShortcutLocalCandidate(path.basename(resolved)) ||
        resolved.toLowerCase().includes('web applications');
      localMatch = { resolved, isChromeShortcut };
      break;
    }
  }

  // Serve explicit non-Chrome local icons immediately (unless refresh/preferWeb explicitly requested)
  if (localMatch && !localMatch.isChromeShortcut && !preferWeb) {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.sendFile(localMatch.resolved);
  }

  // 3. For web domains (even when Chrome wrote a local .desktop PNG, which is often a generic letter monogram),
  //    resolve authentic web favicon first and keep Chrome's local file as fallback.
  if (hasPublicDomain) {
    if (forceRefresh) {
      iconBufferCache.delete(domain);
    }

    if (!forceRefresh && iconBufferCache.has(domain)) {
      const cached = iconBufferCache.get(domain)!;
      if (isValidImageBuffer(cached.buffer, cached.contentType)) {
        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('Cache-Control', 'public, max-age=604800');
        return res.send(cached.buffer);
      } else {
        iconBufferCache.delete(domain);
      }
    }

    const webIcon = await fetchAuthenticWebIcon(domain, forceRefresh);
    if (webIcon) {
      iconBufferCache.set(domain, webIcon);
      res.setHeader('Content-Type', webIcon.contentType);
      res.setHeader('Cache-Control', forceRefresh ? 'no-cache' : 'public, max-age=604800');
      return res.send(webIcon.buffer);
    }
  }

  // Fallback to local icon file (e.g. Cloudflare-protected sites or local network apps)
  if (localMatch) {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.sendFile(localMatch.resolved);
  }

  return res.status(404).send('Icon not found');
});

// Explicit icon resolution endpoint to pre-warm and verify authentic PWA icons upon creation/edition
app.get('/api/icon/resolve', async (req, res) => {
  const urlParam = String(req.query.url || '');
  const nameParam = String(req.query.name || '');
  const forceRefresh = req.query.refresh === '1';
  let domain = String(req.query.domain || '').trim().toLowerCase();

  if (!domain && urlParam) {
    try {
      const parsed = new URL(urlParam.startsWith('http') ? urlParam : `https://${urlParam}`);
      domain = parsed.hostname.replace(/^www\./, '');
    } catch {}
  }
  if (!domain && nameParam) {
    const match = nameParam.match(/([a-zA-Z0-9-]+\.[a-zA-Z]{2,}(?:\.[a-zA-Z]{2,})?)/i);
    if (match) domain = match[1].toLowerCase().replace(/^www\./, '');
  }

  if (domain && domain.endsWith('com.com')) {
    domain = domain.slice(0, -7) + '.com';
  }

  if (!domain) {
    return res.status(400).json({ success: false, error: 'Domain or URL required' });
  }

  serverActivity.activeIcons += 1;
  try {
    if (forceRefresh) {
      iconBufferCache.delete(domain);
    }

    // Pre-warm web icon into cache cleanly
    if (!iconBufferCache.has(domain)) {
      const webIcon = await fetchAuthenticWebIcon(domain, forceRefresh);
      if (webIcon) {
        iconBufferCache.set(domain, webIcon);
      }
    }

    const local = findLocalIconCached(nameParam) || findLocalIconCached(domain);
    const iconUrl = `/api/icon?domain=${encodeURIComponent(domain)}&name=${encodeURIComponent(nameParam)}`;

    return res.json({
      success: true,
      domain,
      hasLocalIcon: Boolean(local),
      hasWebIcon: iconBufferCache.has(domain),
      iconUrl,
    });
  } finally {
    serverActivity.activeIcons = Math.max(0, serverActivity.activeIcons - 1);
  }
});

// Cached icon hashes + desktop scan results so GET /api/pwas & work-sessions respond in <5ms
const iconHashCache = new Map<string, string | null>();
let desktopScanCache: { result: DeduplicationResult; converted: PWAItem[]; expiresAt: number } | null = null;

function invalidateDesktopScanCache() {
  desktopScanCache = null;
}

// Helper to compute perceptual/content hash for local icon file (cached)
function getIconHash(iconNameOrPath: string): string | null {
  if (!iconNameOrPath) return null;
  if (iconHashCache.has(iconNameOrPath)) {
    return iconHashCache.get(iconNameOrPath)!;
  }
  const iconPath = findLocalIconCached(iconNameOrPath);
  if (!iconPath || !fs.existsSync(iconPath)) {
    iconHashCache.set(iconNameOrPath, null);
    return null;
  }

  try {
    const buffer = fs.readFileSync(iconPath);
    const contentHash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    let sampleSum = 0;
    const step = Math.max(1, Math.floor(buffer.length / 16));
    for (let i = 0; i < buffer.length; i += step) {
      sampleSum = (sampleSum * 31 + buffer[i]) >>> 0;
    }
    const val = `${contentHash}_${sampleSum.toString(16)}`;
    iconHashCache.set(iconNameOrPath, val);
    return val;
  } catch {
    iconHashCache.set(iconNameOrPath, null);
    return null;
  }
}

// Helper to scan local .desktop files from Ubuntu with smart deduplication & in-memory caching
function scanLocalPWAsWithStats(forceRefresh = false): DeduplicationResult {
  if (process.platform !== 'linux') {
    return {
      items: [],
      stats: {
        totalRawFound: 0,
        confirmedDuplicatesMerged: 0,
        activeCount: 0,
        possibleDuplicatesCount: 0,
      },
    };
  }

  const now = Date.now();
  if (!forceRefresh && desktopScanCache && now < desktopScanCache.expiresAt) {
    return desktopScanCache.result;
  }

  const homeDir = process.env.HOME || os.homedir();
  const targetFolders = [
    path.join(homeDir, '.local/share/applications'),
    path.join(homeDir, 'Área de trabalho/001'),
    path.join(homeDir, 'Desktop/001'),
    path.join(homeDir, 'Área de trabalho'),
    path.join(homeDir, 'Desktop'),
  ];

  const foundFiles: { filePath: string; fileName: string }[] = [];

  for (const folder of targetFolders) {
    if (!fs.existsSync(folder)) continue;
    try {
      const files = fs.readdirSync(folder);
      for (const file of files) {
        if (file.endsWith('.desktop')) {
          foundFiles.push({
            filePath: path.join(folder, file),
            fileName: file,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  const rawApps: ParsedDesktopApp[] = [];

  for (const item of foundFiles) {
    if (
      item.fileName.toLowerCase().includes('redroid') ||
      item.fileName.toLowerCase().includes('android')
    ) {
      continue;
    }

    try {
      const content = fs.readFileSync(item.filePath, 'utf-8');
      if (
        !content.includes('chrome') &&
        !content.includes('--app') &&
        !content.includes('URL=') &&
        !content.includes('Exec=')
      ) {
        continue;
      }

      const parsed = parseDesktopFile(content, item.fileName);
      if (!parsed || isAndroidOrRedroidApp(parsed)) continue;

      parsed.desktopPath = item.filePath;

      const iconMatch = content.match(/^Icon=(.+)$/m);
      const rawIconName = iconMatch ? iconMatch[1].trim() : parsed.icon || '';
      parsed.iconHash = getIconHash(rawIconName) || undefined;

      rawApps.push(parsed);
    } catch {
      // ignore
    }
  }

  const result = deduplicateDesktopApps(rawApps);
  desktopScanCache = {
    result,
    converted: convertParsedToPWAs(result.items),
    expiresAt: now + 5 * 60_000,
  };
  console.log(
    `[HubPWA] Scan concluído: ${result.stats.totalRawFound} encontrados, ${result.stats.confirmedDuplicatesMerged} duplicatas confirmadas consolidadas, ${result.stats.activeCount} ativos finais, ${result.stats.possibleDuplicatesCount} possíveis duplicatas sinalizadas.`
  );

  return result;
}

function getConvertedScannedPWAs(forceRefresh = false): { items: PWAItem[]; stats: DeduplicationResult['stats'] } {
  const result = scanLocalPWAsWithStats(forceRefresh);
  if (desktopScanCache && desktopScanCache.result === result) {
    return { items: desktopScanCache.converted, stats: result.stats };
  }
  return { items: convertParsedToPWAs(result.items), stats: result.stats };
}

function mergeScannedWithStored(pwa: PWAItem, stored: ServerPWAState): PWAItem {
  const workingIcon = isPreservableIconUrl(stored.icon) ? stored.icon! : pwa.icon;
  const nativeDesktopProfile = extractChromeProfileDirectory({
    execLine: pwa.execLine,
    rawFileName: pwa.rawFileName,
    desktopPath: pwa.desktopPath,
  });
  const storedProfileNorm =
    typeof stored.profileDirectory === 'string' && stored.profileDirectory.trim()
      ? normalizeChromeProfileInput(stored.profileDirectory)
      : '';
  const scannedProfileNorm = pwa.profileDirectory
    ? normalizeChromeProfileInput(pwa.profileDirectory) || pwa.profileDirectory
    : nativeDesktopProfile;
  const mergedProfile = storedProfileNorm || scannedProfileNorm;
  const mergedItem: PWAItem = {
    ...pwa,
    name: stored.name || pwa.name,
    url: stored.url || pwa.url,
    category: stored.category || pwa.category,
    group: stored.group || stored.category || pwa.category,
    folderId: stored.folderId !== undefined ? stored.folderId : pwa.folderId,
    icon: workingIcon || pwa.icon,
    profileDirectory: mergedProfile,
    aliases: Array.isArray(stored.aliases) ? stored.aliases : pwa.aliases,
    ...(stored.flags ? { flags: stored.flags } : {}),
    ...(stored.clonedFromId ? { clonedFromId: stored.clonedFromId } : {}),
    notes: stored.notes !== undefined ? stored.notes : pwa.notes,
    rating: typeof stored.rating === 'number' ? stored.rating : (stored.pinned ? 5 : 0),
    pinned: Boolean(stored.pinned || (stored.rating && stored.rating > 0)),
    temperature: stored.temperature !== undefined ? stored.temperature : pwa.temperature ?? null,
    lastAccessedDate:
      stored.lastAccessedDate !== undefined ? stored.lastAccessedDate : pwa.lastAccessedDate,
    accessLogs: Array.isArray(stored.accessLogs) ? stored.accessLogs : pwa.accessLogs,
    accessHistory: Array.isArray(stored.accessHistory) ? stored.accessHistory : pwa.accessHistory,
    accessCount: typeof stored.accessCount === 'number' ? stored.accessCount : pwa.accessCount,
  };
  const profileOverridden =
    storedProfileNorm && nativeDesktopProfile
      ? storedProfileNorm.toLowerCase() !==
        normalizeChromeProfileInput(nativeDesktopProfile).toLowerCase()
      : false;
  return profileOverridden
    ? sanitizeLauncherMetadataForProfile(mergedItem, mergedProfile).item
    : mergedItem;
}

function buildUnifiedHubSnapshot(db: ServerDb, forceRefreshScan = false) {
  const activeMap = new Map<string, PWAItem>();
  const { items: pwaItems, stats } = getConvertedScannedPWAs(forceRefreshScan);

  pwaItems
    .filter((pwa) => !db.deletedIds.includes(pwa.id) && !isAndroidOrRedroidApp(pwa))
    .forEach((pwa) => {
      const stored = findStoredState(pwa, db);
      activeMap.set(pwa.id, stored ? mergeScannedWithStored(pwa, stored) : pwa);
    });

  for (const [id, stored] of Object.entries(db.pwas || {})) {
    if (db.deletedIds.includes(id) || !stored || isAndroidOrRedroidApp(stored as any)) continue;
    if (!activeMap.has(id)) {
      const resolvedProfile = resolveServerPwaProfileDirectory(stored) || 'Default';
      activeMap.set(id, {
        id: stored.id || id,
        name: stored.name || 'PWA',
        category: stored.category || 'Geral',
        group: stored.group || stored.category || 'Geral',
        folderId: stored.folderId ?? null,
        icon: stored.icon || `/api/icon?name=${encodeURIComponent(stored.name || 'PWA')}`,
        url: stored.url || '',
        rawFileName: stored.rawFileName,
        appId: stored.appId,
        execLine: stored.execLine,
        desktopPath: stored.desktopPath,
        profileDirectory: resolvedProfile,
        aliases: stored.aliases,
        flags: stored.flags,
        clonedFromId: stored.clonedFromId,
        notes: stored.notes || '',
        rating: typeof stored.rating === 'number' ? stored.rating : (stored.pinned ? 5 : 0),
        pinned: Boolean(stored.pinned || (stored.rating && stored.rating > 0)),
        temperature: stored.temperature ?? null,
        lastAccessedDate: stored.lastAccessedDate ?? null,
        accessLogs: stored.accessLogs || [],
        accessHistory: stored.accessHistory || [],
        accessCount: typeof stored.accessCount === 'number' ? stored.accessCount : 0,
        createdAt: stored.createdAt || new Date().toISOString(),
      });
    }
  }

  const activeItems = Array.from(activeMap.values());
  const groupsSet = new Set<string>(Array.isArray(db.groups) ? db.groups : []);
  activeItems.forEach((p) => groupsSet.add(p.group || p.category || 'Geral'));
  if (groupsSet.size === 0) groupsSet.add('Geral');
  const groups = Array.from(groupsSet);

  const profileSet = new Set<string>();
  const chromeProfilesRaw = getDiscoveredChromeProfiles();
  chromeProfilesRaw.forEach((p) => profileSet.add(p.directory));
  activeItems.forEach((p) => {
    const normalized = p.profileDirectory ? normalizeChromeProfileInput(p.profileDirectory) : '';
    if (normalized) profileSet.add(normalized);
  });
  if (profileSet.size === 0) profileSet.add('Default');

  const chromeProfiles = Array.from(profileSet).map((dir) => {
    const match = chromeProfilesRaw.find((p) => p.directory === dir);
    return {
      name: match?.displayName || (dir === 'Default' ? 'Default (Principal)' : dir),
      directory: dir,
    };
  });

  return {
    pwas: activeItems,
    folders: db.folders || [],
    groups,
    groupColors: db.groupColors || {},
    chromeProfiles,
    stats,
  };
}

function ensureServerPwa(
  db: ServerDb,
  id: string,
  cachedSnapshot?: ReturnType<typeof buildUnifiedHubSnapshot>
): ServerPWAState | null {
  if (!id) return null;
  if (db.pwas[id]) {
    db.pwas[id] = sanitizeStoredServerPwa(db.pwas[id]);
    return db.pwas[id];
  }
  const snapshot = cachedSnapshot || buildUnifiedHubSnapshot(db);
  const found = snapshot.pwas.find((p) => p.id === id);
  if (!found) return null;
  const created: ServerPWAState = {
    id: found.id,
    name: found.name,
    url: found.url,
    category: found.category || 'Geral',
    group: found.group || found.category || 'Geral',
    folderId: found.folderId ?? null,
    icon: found.icon,
    rawFileName: found.rawFileName,
    appId: found.appId,
    execLine: found.execLine,
    desktopPath: found.desktopPath,
    profileDirectory: resolveServerPwaProfileDirectory(found),
    aliases: found.aliases,
    flags: found.flags,
    clonedFromId: found.clonedFromId,
    notes: found.notes || '',
    rating: typeof found.rating === 'number' ? found.rating : 0,
    pinned: Boolean(found.pinned),
    temperature: found.temperature ?? null,
    lastAccessedDate: found.lastAccessedDate ?? null,
    accessLogs: found.accessLogs || [],
    accessHistory: found.accessHistory || [],
    accessCount: typeof found.accessCount === 'number' ? found.accessCount : 0,
    createdAt: found.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  db.pwas[id] = created;
  return created;
}

// Endpoint to automatically discover local PWAs on Ubuntu with deduplication metrics and state persistence
app.get('/api/pwas/scan', (_req, res) => {
  try {
    const db = getDb();
    const { items: pwaItems, stats } = getConvertedScannedPWAs();
    const activeItems = pwaItems
      .filter((pwa) => !db.deletedIds.includes(pwa.id) && !isAndroidOrRedroidApp(pwa))
      .map((pwa) => {
        const stored = findStoredState(pwa, db);
        return stored ? mergeScannedWithStored(pwa, stored) : pwa;
      });

    return res.json({
      success: true,
      items: activeItems,
      count: activeItems.length,
      stats: {
        ...stats,
        activeCount: activeItems.length,
      },
    });
  } catch (err) {
    console.error('Erro ao escanear PWAs locais:', err);
    return res.status(500).json({
      success: false,
      items: [],
      count: 0,
      stats: {
        totalRawFound: 0,
        confirmedDuplicatesMerged: 0,
        activeCount: 0,
        possibleDuplicatesCount: 0,
      },
      error: (err as Error).message,
    });
  }
});

// GET /api/launch-capability.js - Synchronous pre-boot flag so frontend preserves user click gesture when Chrome is unavailable
app.get('/api/launch-capability.js', (_req, res) => {
  const { canLaunchNative } = getLinuxLaunchCapability();
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.send(`window.__HUB_CAN_LAUNCH_NATIVE__ = ${canLaunchNative ? 'true' : 'false'};\n`);
});

// GET /api/pwas and GET /api/state - Unified endpoints for Hub frontend & Extension loading
app.get(['/api/pwas', '/api/state'], (_req, res) => {
  try {
    const db = getDb();
    const snapshot = buildUnifiedHubSnapshot(db);
    return res.json({
      success: true,
      pwas: snapshot.pwas,
      folders: snapshot.folders,
      groups: snapshot.groups,
      groupColors: snapshot.groupColors,
      chromeProfiles: snapshot.chromeProfiles,
    });
  } catch (err) {
    console.error('Erro em GET /api/pwas:', err);
    return res.status(500).json({
      success: false,
      pwas: [],
      folders: [],
      groups: ['Geral'],
      groupColors: {},
      chromeProfiles: [],
      error: (err as Error).message,
    });
  }
});

// POST /api/pwas - Create new PWA
app.post('/api/pwas', (req, res) => {
  try {
    const db = getDb();
    const body = req.body || {};
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Nova PWA';
    const url = typeof body.url === 'string' && body.url.trim() ? body.url.trim() : '';
    if (!url) {
      return res.status(400).json({ success: false, error: 'URL é obrigatória' });
    }
    const id = body.id || `pwa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const newPwa: ServerPWAState = {
      id,
      name,
      url,
      category: body.category || body.group || 'Geral',
      group: body.group || body.category || 'Geral',
      folderId: body.folderId ?? null,
      icon: body.icon || `/api/icon?domain=${encodeURIComponent(new URL(url).hostname)}&name=${encodeURIComponent(name)}`,
      profileDirectory:
        (typeof body.profileDirectory === 'string' && normalizeChromeProfileInput(body.profileDirectory)) ||
        'Default',
      notes: body.notes || '',
      rating: typeof body.rating === 'number' ? body.rating : 0,
      pinned: Boolean(body.pinned || (body.rating && body.rating > 0)),
      temperature: body.temperature ?? null,
      lastAccessedDate: body.lastAccessedDate || null,
      accessLogs: [],
      accessHistory: [],
      accessCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    db.pwas[id] = newPwa;
    saveServerDb(db);
    broadcastHubEvent('pwa_created', { pwa: newPwa });
    return res.json({ success: true, pwa: newPwa });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// DELETE /api/pwas/:id - Delete single PWA
app.delete('/api/pwas/:id', (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ success: false, error: 'ID obrigatório' });
    const db = getDb();
    if (!db.deletedIds.includes(id)) {
      db.deletedIds.push(id);
    }
    delete db.pwas[id];
    saveServerDb(db);
    broadcastHubEvent('pwa_deleted', { id });
    return res.json({ success: true, deletedId: id });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/bulk-delete - Delete multiple PWAs
app.post('/api/pwas/bulk-delete', (req, res) => {
  try {
    const { ids } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: 'Nenhum ID fornecido' });
    }
    const db = getDb();
    ids.forEach((id: string) => {
      if (id) {
        if (!db.deletedIds.includes(id)) db.deletedIds.push(id);
        delete db.pwas[id];
      }
    });
    saveServerDb(db);
    broadcastHubEvent('pwas_bulk_deleted', { ids });
    return res.json({ success: true, count: ids.length });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/bulk-profile - Update profile for multiple PWAs
app.post('/api/pwas/bulk-profile', (req, res) => {
  try {
    const { ids, profileDirectory } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: 'Nenhum ID fornecido' });
    }
    const db = getDb();
    const prof = profileDirectory ? normalizeChromeProfileInput(String(profileDirectory)) : '';
    const nextProf = prof || undefined;
    ids.forEach((id: string) => {
      const item = ensureServerPwa(db, id);
      if (item) {
        db.pwas[id] = { ...item, profileDirectory: nextProf, updatedAt: new Date().toISOString() };
      }
    });
    saveServerDb(db);
    broadcastHubEvent('pwas_bulk_profile_updated', { ids, profileDirectory: nextProf });
    return res.json({ success: true, count: ids.length });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/bulk-folder and /api/pwas/batch-folder
app.post(['/api/pwas/bulk-folder', '/api/pwas/batch-folder'], (req, res) => {
  try {
    const { ids, folderId } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: 'Nenhum ID fornecido' });
    }
    const db = getDb();
    const fid = folderId ? String(folderId) : null;
    ids.forEach((id: string) => {
      const item = ensureServerPwa(db, id);
      if (item) {
        db.pwas[id] = { ...item, folderId: fid, updatedAt: new Date().toISOString() };
      }
    });
    saveServerDb(db);
    broadcastHubEvent('pwas_bulk_folder_updated', { ids, folderId: fid });
    return res.json({ success: true, count: ids.length });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/batch-status
app.post('/api/pwas/batch-status', (req, res) => {
  try {
    const { ids, mode } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: 'Nenhum ID fornecido' });
    }
    const db = getDb();
    const now = new Date();
    const today = getTodayString(now);
    const localIso = formatDateToLocalLogIso(now);
    ids.forEach((id: string) => {
      const item = ensureServerPwa(db, id);
      if (item) {
        const isToday = isAccessedToday(item.lastAccessedDate, today);
        if (mode === 'accessed' || (mode === 'toggle' && !isToday)) {
          item.lastAccessedDate = localIso;
          item.accessCount = (item.accessCount || 0) + 1;
          item.accessLogs = [localIso, ...(item.accessLogs || []).filter((l) => l !== localIso)].slice(0, 60);
          item.accessHistory = [
            {
              timestamp: localIso,
              source: 'hub' as const,
              profileDirectory: item.profileDirectory,
              visitedUrl: item.url,
            },
            ...(item.accessHistory || []).filter((h) => h && h.timestamp !== localIso),
          ].slice(0, 80);
        } else if (mode === 'pending' || (mode === 'toggle' && isToday)) {
          item.lastAccessedDate = null;
        }
        item.updatedAt = now.toISOString();
      }
    });
    saveServerDb(db);
    broadcastHubEvent('pwas_batch_status_updated', { ids, mode });
    return res.json({ success: true, count: ids.length });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/batch-rating
app.post('/api/pwas/batch-rating', (req, res) => {
  try {
    const { ids, rating } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: 'Nenhum ID fornecido' });
    }
    const db = getDb();
    const r = typeof rating === 'number' ? Math.max(0, Math.min(5, Math.round(rating))) : 0;
    ids.forEach((id: string) => {
      const item = ensureServerPwa(db, id);
      if (item) {
        db.pwas[id] = { ...item, rating: r, pinned: r > 0, updatedAt: new Date().toISOString() };
      }
    });
    saveServerDb(db);
    broadcastHubEvent('pwas_batch_rating_updated', { ids, rating: r });
    return res.json({ success: true, count: ids.length });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/batch-group
app.post('/api/pwas/batch-group', (req, res) => {
  try {
    const { ids, group } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: 'Nenhum ID fornecido' });
    }
    const db = getDb();
    const g = group ? String(group).trim() : 'Geral';
    if (!Array.isArray(db.groups)) db.groups = [];
    if (g && !db.groups.includes(g)) db.groups.push(g);
    ids.forEach((id: string) => {
      const item = ensureServerPwa(db, id);
      if (item) {
        db.pwas[id] = { ...item, group: g, category: g, updatedAt: new Date().toISOString() };
      }
    });
    saveServerDb(db);
    broadcastHubEvent('pwas_batch_group_updated', { ids, group: g });
    return res.json({ success: true, count: ids.length });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/batch-flags
app.post('/api/pwas/batch-flags', (req, res) => {
  try {
    const { ids, flag, state, clearDaily, clearMoneyDate } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: 'Nenhum ID fornecido' });
    }
    const db = getDb();
    const today = getTodayString();
    const nowIso = new Date().toISOString();
    let cachedSnap: ReturnType<typeof buildUnifiedHubSnapshot> | undefined;

    ids.forEach((id: string) => {
      if (!db.pwas[id] && !cachedSnap) cachedSnap = buildUnifiedHubSnapshot(db);
      const item = ensureServerPwa(db, id, cachedSnap);
      if (!item) return;
      const nextFlags: NonNullable<ServerPWAState['flags']> = { ...(item.flags || {}) };

      if (clearDaily) {
        nextFlags.comDate = null;
        nextFlags.comState = null;
        nextFlags.rbDate = null;
        nextFlags.rbState = null;
        nextFlags.bonDate = null;
        nextFlags.bonState = null;
      }
      if (clearMoneyDate) {
        delete nextFlags.moneyDate;
      }
      if (flag === 'com' || flag === 'rb' || flag === 'bon') {
        const dateField = flag === 'com' ? 'comDate' : flag === 'rb' ? 'rbDate' : 'bonDate';
        const stateField = flag === 'com' ? 'comState' : flag === 'rb' ? 'rbState' : 'bonState';
        if (state === 'check' || state === 'x' || state === true) {
          nextFlags[dateField] = today;
          nextFlags[stateField] = state === 'x' ? 'x' : 'check';
        } else {
          nextFlags[dateField] = null;
          nextFlags[stateField] = null;
        }
      }

      db.pwas[id] = { ...item, flags: nextFlags, updatedAt: nowIso };
    });

    saveServerDb(db);
    broadcastHubEvent('state_updated', { source: 'batch_flags', ids });
    return res.json({ success: true, count: ids.length });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/batch-update
app.post('/api/pwas/batch-update', (req, res) => {
  try {
    const { ids, patch } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: 'Nenhum ID fornecido' });
    }
    const db = getDb();
    let cachedSnap: ReturnType<typeof buildUnifiedHubSnapshot> | undefined;
    ids.forEach((id: string) => {
      if (!db.pwas[id] && !cachedSnap) cachedSnap = buildUnifiedHubSnapshot(db);
      const item = ensureServerPwa(db, id, cachedSnap);
      if (item && patch && typeof patch === 'object') {
        if (patch.group) {
          item.group = String(patch.group).trim();
          item.category = item.group;
        }
        if (patch.folderId !== undefined) {
          item.folderId = patch.folderId ? String(patch.folderId) : null;
        }
        if (patch.profileDirectory !== undefined) {
          const normalizedProf = patch.profileDirectory
            ? normalizeChromeProfileInput(String(patch.profileDirectory))
            : '';
          item.profileDirectory = normalizedProf || undefined;
        }
        if (typeof patch.rating === 'number') {
          item.rating = Math.max(0, Math.min(5, Math.round(patch.rating)));
          item.pinned = item.rating > 0;
        }
        if (patch.temperature === 'hot' || patch.temperature === 'warm' || patch.temperature === 'cold') {
          item.temperature = patch.temperature;
        } else if (patch.temperature === null) {
          item.temperature = null;
        }
        if (typeof patch.notes === 'string') {
          item.notes = patch.notesMode === 'append' ? `${item.notes || ''}\n${patch.notes}`.trim() : patch.notes;
        }
        item.updatedAt = new Date().toISOString();
      }
    });
    saveServerDb(db);
    broadcastHubEvent('pwas_batch_updated', { ids });
    return res.json({ success: true, count: ids.length });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/mark-all-today
app.post('/api/pwas/mark-all-today', (_req, res) => {
  try {
    const db = getDb();
    const now = new Date();
    const localIso = formatDateToLocalLogIso(now);
    const snapshot = buildUnifiedHubSnapshot(db);
    snapshot.pwas.forEach((p) => {
      const item = ensureServerPwa(db, p.id);
      if (item && !db.deletedIds.includes(item.id)) {
        item.lastAccessedDate = localIso;
        item.accessCount = (item.accessCount || 0) + 1;
        item.accessLogs = [localIso, ...(item.accessLogs || []).filter((l) => l !== localIso)].slice(0, 60);
        item.accessHistory = [
          {
            timestamp: localIso,
            source: 'hub' as const,
            profileDirectory: item.profileDirectory,
            visitedUrl: item.url,
          },
          ...(item.accessHistory || []).filter((h) => h && h.timestamp !== localIso),
        ].slice(0, 80);
        item.updatedAt = now.toISOString();
      }
    });
    saveServerDb(db);
    broadcastHubEvent('pwas_marked_all_today', {});
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/reset-today
app.post('/api/pwas/reset-today', (_req, res) => {
  try {
    const db = getDb();
    const nowIso = new Date().toISOString();
    const snapshot = buildUnifiedHubSnapshot(db);
    snapshot.pwas.forEach((p) => {
      const item = ensureServerPwa(db, p.id);
      if (item) {
        item.lastAccessedDate = null;
        item.updatedAt = nowIso;
      }
    });
    saveServerDb(db);
    broadcastHubEvent('pwas_reset_today', {});
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/refresh-icons
app.post('/api/pwas/refresh-icons', async (req, res) => {
  serverActivity.activeIcons += 1;
  try {
    const db = getDb();
    const reqIds = Array.isArray(req.body?.ids) ? (req.body.ids as string[]) : null;
    const snapshot = buildUnifiedHubSnapshot(db);
    const targets = reqIds && reqIds.length > 0
      ? snapshot.pwas.filter((p) => reqIds.includes(p.id))
      : snapshot.pwas;

    const stamp = Date.now();
    let updatedCount = 0;

    for (const pwa of targets.slice(0, 60)) {
      let domain = '';
      try {
        domain = new URL(pwa.url.startsWith('http') ? pwa.url : `https://${pwa.url}`).hostname.replace(/^www\./, '');
      } catch {}
      if (domain) {
        iconBufferCache.delete(domain);
        const item = ensureServerPwa(db, pwa.id);
        if (item) {
          item.icon = `/api/icon?domain=${encodeURIComponent(domain)}&name=${encodeURIComponent(pwa.name)}&v=${stamp}`;
          item.updatedAt = new Date().toISOString();
          updatedCount++;
        }
      }
    }

    if (updatedCount > 0) {
      saveServerDb(db);
      broadcastHubEvent('state_updated', { source: 'refresh_icons' });
    }
    return res.json({ success: true, updatedCount });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  } finally {
    serverActivity.activeIcons = Math.max(0, serverActivity.activeIcons - 1);
  }
});

// POST /api/pwas/clone
app.post('/api/pwas/clone', (req, res) => {
  try {
    const { sourceId, profileDirectory, name } = req.body || {};
    const db = getDb();
    const source = ensureServerPwa(db, String(sourceId || ''));
    if (!source) {
      return res.status(404).json({ success: false, error: 'PWA de origem não encontrada' });
    }
    const clonedId = `pwa_clone_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const normalizedCloneProfile =
      (profileDirectory ? normalizeChromeProfileInput(String(profileDirectory)) : '') || 'Default';
    const clonedPwa: ServerPWAState = {
      ...source,
      id: clonedId,
      clonedFromId: sourceId,
      name: name || `${source.name} (${normalizedCloneProfile})`,
      profileDirectory: normalizedCloneProfile,
      lastAccessedDate: null,
      accessLogs: [],
      accessHistory: [],
      accessCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    db.pwas[clonedId] = clonedPwa;
    saveServerDb(db);
    broadcastHubEvent('pwa_cloned', { pwa: clonedPwa });
    return res.json({ success: true, pwa: clonedPwa });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/import
app.post('/api/pwas/import', (req, res) => {
  try {
    const { items, mode } = req.body || {};
    if (!Array.isArray(items)) {
      return res.status(400).json({ success: false, error: 'Formato inválido' });
    }
    const db = getDb();
    if (mode === 'replace') {
      db.pwas = {};
    }
    items.forEach((p: any) => {
      if (p && p.name && p.url) {
        const id = p.id || `pwa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        db.pwas[id] = {
          id,
          name: p.name,
          url: p.url,
          category: p.category || p.group || 'Geral',
          group: p.group || p.category || 'Geral',
          folderId: p.folderId ?? null,
          icon: p.icon || `/api/icon?domain=${encodeURIComponent(new URL(p.url).hostname)}&name=${encodeURIComponent(p.name)}`,
          profileDirectory:
            resolveServerPwaProfileDirectory({
              profileDirectory: p.profileDirectory ? String(p.profileDirectory) : undefined,
              execLine: p.execLine,
              rawFileName: p.rawFileName,
              desktopPath: p.desktopPath,
              icon: p.icon,
            }) || 'Default',
          notes: p.notes || '',
          rating: typeof p.rating === 'number' ? p.rating : 0,
          pinned: Boolean(p.pinned || (p.rating && p.rating > 0)),
          temperature: p.temperature ?? null,
          lastAccessedDate: p.lastAccessedDate || null,
          accessLogs: Array.isArray(p.accessLogs) ? p.accessLogs : [],
          accessHistory: Array.isArray(p.accessHistory) ? p.accessHistory : [],
          accessCount: typeof p.accessCount === 'number' ? p.accessCount : 0,
          createdAt: p.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      }
    });
    saveServerDb(db);
    broadcastHubEvent('state_updated', { source: 'import' });
    return res.json({ success: true, count: Object.keys(db.pwas).length });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/clear
app.post('/api/pwas/clear', (_req, res) => {
  try {
    const db = getDb();
    db.pwas = {};
    saveServerDb(db);
    broadcastHubEvent('state_updated', { source: 'clear' });
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/:id/launch - Launch single PWA
app.post('/api/pwas/:id/launch', async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const db = getDb();
    const item = ensureServerPwa(db, id);
    if (!item) {
      return res.status(404).json({ success: false, error: 'PWA não encontrada' });
    }

    const { desktopPathExists, desktopExecLine } = resolveCachedDesktopExec(item.desktopPath, item.rawFileName);
    const requestedProfile = resolveServerPwaProfileDirectory({
      profileDirectory: item.profileDirectory,
      execLine: desktopExecLine || item.execLine,
      rawFileName: item.rawFileName,
      desktopPath: item.desktopPath,
      icon: item.icon,
    });
    const effectiveProfileDirectory =
      process.platform === 'linux'
        ? resolveInstalledChromeProfileDirectory(requestedProfile)
        : requestedProfile;
    const effectiveUrl = normalizeLaunchUrl(item.url || '') || item.url;
    if (effectiveProfileDirectory && effectiveProfileDirectory !== item.profileDirectory) {
      item.profileDirectory = effectiveProfileDirectory;
    }

    const now = new Date();
    const localIso = formatDateToLocalLogIso(now);
    item.lastAccessedDate = localIso;
    item.accessCount = (item.accessCount || 0) + 1;
    item.accessLogs = [localIso, ...(item.accessLogs || []).filter((l) => l !== localIso)].slice(0, 60);
    item.accessHistory = [
      {
        timestamp: localIso,
        source: 'hub' as const,
        profileDirectory: effectiveProfileDirectory || item.profileDirectory,
        visitedUrl: effectiveUrl || item.url,
      },
      ...(item.accessHistory || []).filter((h) => h && h.timestamp !== localIso),
    ].slice(0, 80);
    item.updatedAt = now.toISOString();

    let launchedNative = false;
    if (process.platform === 'linux' && getLinuxLaunchCapability().canLaunchNative) {
      const desktopEnv = buildDesktopEnv();
      const { hasGtkLaunch, hasGio, hasPython3, installedChromePaths, hasChrome } = getLinuxLaunchCapability();
      const isWaylandClone = shouldUseWaylandCloneBridge(
        { clonedFromId: item.clonedFromId, appId: item.appId, url: effectiveUrl },
        desktopEnv
      );
      const canUsePythonX11 =
        !isWaylandClone &&
        hasPython3 &&
        Date.now() >= x11UnavailableUntil &&
        fs.existsSync(X11_SCRIPT_PATH);
      const useBridge =
        isWaylandClone ||
        (!canUsePythonX11 && !desktopEnv.DISPLAY && Boolean(desktopEnv.WAYLAND_DISPLAY));
      const localPort = req.socket?.localPort || PORT;
      const bridgeOrigin = useBridge ? `http://127.0.0.1:${localPort}` : undefined;

      const effectiveAppId =
        item.appId &&
        (!effectiveUrl || isChromeAppIdVerifiedForProfile(item.appId, effectiveProfileDirectory))
          ? item.appId
          : undefined;

      const cmds = buildLinuxLaunchCandidates({
        desktopExecLine,
        execLine: item.execLine,
        desktopPath: item.desktopPath,
        desktopPathExists,
        rawFileName: item.rawFileName,
        appId: effectiveAppId,
        profileDirectory: effectiveProfileDirectory,
        url: effectiveUrl,
        bridgeOrigin,
        windowTitle: item.name,
        chromeBinaries: installedChromePaths.slice(0, 2),
        hasGtkLaunch,
        hasGio,
        hasChrome,
        width: PWA_WINDOW_WIDTH,
        height: PWA_WINDOW_HEIGHT,
      });
      if (cmds.length > 0) {
        launchedNative = await spawnLaunchCandidatesDirect(cmds.slice(0, 5), desktopEnv);
      }
    }

    scheduleServerDbSave(db);
    broadcastHubEvent('pwa_launched', { id, pwa: item });
    return res.json({ success: true, launched: true, launchedNative, fallbackUrl: effectiveUrl || item.url, pwa: item });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/:id/sync-history - Sync Chrome profile history for a single PWA
app.post('/api/pwas/:id/sync-history', async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const profileOverride = req.body?.profileOverride ? String(req.body.profileOverride) : '';
    const db = getDb();
    const item = ensureServerPwa(db, id);
    if (!item) {
      return res.status(404).json({ success: false, error: 'PWA não encontrada' });
    }
    const profileDirectory = resolveHistoryProfileDirectory({
      profileDirectory: profileOverride || item.profileDirectory,
    });
    const historyFile = resolveChromeHistoryFile(profileDirectory);
    let chromeVisits: AccessHistoryEntry[] = [];
    if (historyFile && item.url) {
      const rows = await queryChromeProfileHistoryRows(historyFile);
      chromeVisits = buildChromeVisitsForPWA(rows, item.url, profileDirectory);
    }
    const merged = mergeAccessHistoryRecords(
      {
        lastAccessedDate: item.lastAccessedDate || null,
        accessLogs: item.accessLogs,
        accessHistory: item.accessHistory,
        profileDirectory,
      },
      chromeVisits
    );
    if (chromeVisits.length > 0) {
      item.lastAccessedDate = merged.lastAccessedDate;
      item.accessLogs = merged.accessLogs;
      item.accessHistory = merged.accessHistory;
      item.accessCount = Math.max(item.accessCount || 0, merged.accessHistory.length);
      item.updatedAt = new Date().toISOString();
      saveServerDb(db);
      broadcastHubEvent('pwa_updated', { id, item });
    }
    return res.json({
      success: true,
      historyFound: Boolean(historyFile),
      chromeVisitsCount: chromeVisits.length,
      profileDirectory,
      lastAccessedDate: merged.lastAccessedDate,
      accessHistory: merged.accessHistory,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Groups management endpoints
app.post('/api/groups', (req, res) => {
  try {
    const { name, colorKey } = req.body || {};
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName) return res.status(400).json({ success: false, error: 'Nome obrigatório' });
    const db = getDb();
    if (!Array.isArray(db.groups)) db.groups = [];
    if (!db.groups.includes(cleanName)) db.groups.push(cleanName);
    if (typeof colorKey === 'string' && colorKey.trim()) {
      if (!db.groupColors) db.groupColors = {};
      db.groupColors[cleanName] = colorKey.trim();
    }
    saveServerDb(db);
    broadcastHubEvent('state_updated', { source: 'groups' });
    return res.json({ success: true, groups: db.groups, groupColors: db.groupColors });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

app.post('/api/groups/rename', (req, res) => {
  try {
    const { oldName, newName, colorKey } = req.body || {};
    const cleanOld = typeof oldName === 'string' ? oldName.trim() : '';
    const cleanNew = typeof newName === 'string' ? newName.trim() : '';
    if (!cleanOld || !cleanNew) return res.status(400).json({ success: false, error: 'Nomes obrigatórios' });
    const db = getDb();
    if (!Array.isArray(db.groups)) db.groups = [];
    db.groups = Array.from(new Set(db.groups.map((g) => (g === cleanOld ? cleanNew : g))));
    if (!db.groups.includes(cleanNew)) db.groups.push(cleanNew);
    if (!db.groupColors) db.groupColors = {};
    if (db.groupColors[cleanOld] && !db.groupColors[cleanNew]) {
      db.groupColors[cleanNew] = db.groupColors[cleanOld];
    }
    if (cleanOld !== cleanNew) delete db.groupColors[cleanOld];
    if (typeof colorKey === 'string' && colorKey.trim()) {
      db.groupColors[cleanNew] = colorKey.trim();
    }
    for (const item of Object.values(db.pwas || {})) {
      if (item && (item.group === cleanOld || item.category === cleanOld)) {
        item.group = cleanNew;
        item.category = cleanNew;
        item.updatedAt = new Date().toISOString();
      }
    }
    saveServerDb(db);
    broadcastHubEvent('state_updated', { source: 'groups_rename' });
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

app.post('/api/groups/color', (req, res) => {
  try {
    const { groupName, colorKey } = req.body || {};
    const cleanGroup = typeof groupName === 'string' ? groupName.trim() : '';
    if (!cleanGroup || !colorKey) return res.status(400).json({ success: false, error: 'Dados obrigatórios' });
    const db = getDb();
    if (!db.groupColors) db.groupColors = {};
    db.groupColors[cleanGroup] = String(colorKey).trim();
    saveServerDb(db);
    broadcastHubEvent('state_updated', { source: 'groups_color' });
    return res.json({ success: true, groupColors: db.groupColors });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

app.delete('/api/groups/:name', (req, res) => {
  try {
    const name = decodeURIComponent(String(req.params.name || '')).trim();
    const db = getDb();
    db.groups = (db.groups || []).filter((g) => g !== name);
    if (db.groupColors) delete db.groupColors[name];
    for (const item of Object.values(db.pwas || {})) {
      if (item && (item.group === name || item.category === name)) {
        item.group = 'Geral';
        item.category = 'Geral';
        item.updatedAt = new Date().toISOString();
      }
    }
    saveServerDb(db);
    broadcastHubEvent('state_updated', { source: 'groups_delete' });
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Desktop rescan & .desktop upload endpoints
app.post('/api/desktop/rescan', (_req, res) => {
  try {
    invalidateDesktopScanCache();
    chromeProfilesCache = null;
    const { stats } = getConvertedScannedPWAs(true);
    broadcastHubEvent('state_updated', { source: 'desktop_rescan' });
    return res.json({ success: true, stats });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

app.post('/api/desktop/upload', express.raw({ type: 'multipart/form-data', limit: '15mb' }), (req, res) => {
  try {
    const db = getDb();
    const parsedEntries: ParsedDesktopApp[] = [];

    if (Buffer.isBuffer(req.body)) {
      const ct = String(req.headers['content-type'] || '');
      const boundaryMatch = ct.match(/boundary=([^\s;]+)/i);
      if (boundaryMatch) {
        const boundary = `--${boundaryMatch[1].replace(/^"|"$/g, '')}`;
        const rawText = req.body.toString('utf8');
        const parts = rawText.split(boundary);
        for (const part of parts) {
          const splitIdx = part.indexOf('\r\n\r\n');
          if (splitIdx === -1) continue;
          const headers = part.slice(0, splitIdx);
          const body = part.slice(splitIdx + 4).replace(/\r\n$/, '');
          const fnMatch = headers.match(/filename="([^"]+)"/i);
          const fileName = fnMatch ? fnMatch[1] : `uploaded_${Date.now()}.desktop`;
          if (!body.trim()) continue;
          const parsed = parseDesktopFile(body, fileName);
          if (parsed && !isAndroidOrRedroidApp(parsed)) parsedEntries.push(parsed);
        }
      }
    } else if (Array.isArray(req.body?.files)) {
      for (const f of req.body.files) {
        if (f?.content && f?.fileName) {
          const parsed = parseDesktopFile(String(f.content), String(f.fileName));
          if (parsed && !isAndroidOrRedroidApp(parsed)) parsedEntries.push(parsed);
        }
      }
    }

    const converted = convertParsedToPWAs(parsedEntries);
    for (const p of converted) {
      db.deletedIds = db.deletedIds.filter((d) => d !== p.id);
      db.pwas[p.id] = {
        ...(db.pwas[p.id] || {}),
        ...p,
        updatedAt: new Date().toISOString(),
      };
    }
    invalidateDesktopScanCache();
    saveServerDb(db);
    broadcastHubEvent('state_updated', { source: 'desktop_upload', count: converted.length });
    return res.json({ success: true, count: converted.length });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// PATCH /api/folders/:id - Rename / update folder
app.patch('/api/folders/:id', (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const { name, color } = req.body || {};
    const db = getDb();
    const folder = db.folders.find((f) => f.id === id);
    if (!folder) return res.status(404).json({ success: false, error: 'Pasta não encontrada' });
    if (name) folder.name = String(name).trim();
    if (color) folder.color = String(color).trim();
    saveServerDb(db);
    broadcastHubEvent('folders_updated', { folders: db.folders });
    return res.json({ success: true, folder, folders: db.folders });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Aliases for work-session endpoints so both singular and plural work seamlessly
app.get('/api/work-session', (_req, res) => {
  const db = getDb();
  const sessions = Object.values(db.workSessions || {}).filter((s) => s && s.status === 'active');
  sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return res.json({ success: true, session: sessions[0] || null });
});

app.post('/api/work-session/start', async (req, res) => {
  try {
    const db = getDb();
    const { pwaIds } = req.body || {};
    const selectedItems = (Array.isArray(pwaIds) ? pwaIds : [])
      .map((id: string) => db.pwas[id])
      .filter(Boolean) as unknown as PWAItem[];
    const validation = validateSessionSingleProfile(selectedItems);
    if (!validation.valid) {
      return res.status(400).json({ success: false, error: validation.error, profilesFound: validation.profilesFound });
    }
    const session = createWorkSessionState(selectedItems, { profileOverride: validation.profileDirectory });
    if (!db.workSessions) db.workSessions = {};
    db.workSessions[session.id] = session;
    saveServerDb(db);
    broadcastHubEvent('work_session_started', { session });
    return res.json({ success: true, session });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

app.post('/api/work-session/navigate', (req, res) => {
  try {
    const db = getDb();
    if (!db.workSessions) db.workSessions = {};
    const active = Object.values(db.workSessions).find((s) => s && s.status === 'active');
    if (!active) return res.status(404).json({ success: false, error: 'Nenhuma sessão ativa' });
    const { action, targetIndex, index } = req.body || {};
    const nav = navigateWorkSession(active, action || 'start', typeof targetIndex === 'number' ? targetIndex : index);
    db.workSessions[active.id] = nav.session;
    saveServerDb(db);
    broadcastHubEvent('work_session_updated', { session: nav.session });
    return res.json({ success: true, session: nav.session, targetItem: nav.targetItem, changed: nav.changed });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

app.post('/api/work-session/end', (_req, res) => {
  try {
    const db = getDb();
    if (!db.workSessions) db.workSessions = {};
    const active = Object.values(db.workSessions).find((s) => s && s.status === 'active');
    if (active) {
      const ended = endWorkSessionState(active);
      db.workSessions[active.id] = ended;
      saveServerDb(db);
      broadcastHubEvent('work_session_ended', { session: ended });
      return res.json({ success: true, session: ended });
    }
    return res.json({ success: true, session: null });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// GET /api/pwas/state - Retrieve server-persisted user state
app.get('/api/pwas/state', (_req, res) => {
  try {
    const db = getDb();
    const { canLaunchNative } = getLinuxLaunchCapability();
    return res.json({ success: true, canLaunchNative, db });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});

// POST /api/pwas/state - Save / update user state to disk
app.post('/api/pwas/state', (req, res) => {
  try {
    const { items, folders, deletedIds, supersededIds, replaceAll, allowRestore } = req.body || {};
    const db = getDb();

    if (Array.isArray(deletedIds)) {
      deletedIds.forEach((id: string) => {
        if (id && !db.deletedIds.includes(id)) {
          db.deletedIds.push(id);
        }
        if (id) {
          delete db.pwas[id];
        }
      });
    }

    if (Array.isArray(supersededIds)) {
      supersededIds.forEach((id: string) => {
        if (id) {
          delete db.pwas[id];
        }
      });
    }

    if (Array.isArray(folders)) {
      db.folders = folders;
    }

    if (Array.isArray(items)) {
      if (replaceAll === true) {
        db.pwas = {};
      }
      for (const item of items) {
        if (!item || !item.id || isAndroidOrRedroidApp(item)) continue;
        if (db.deletedIds.includes(item.id) && !allowRestore) continue;
        db.pwas[item.id] = {
          id: item.id,
          name: item.name,
          category: item.category,
          group: item.group || item.category,
          folderId: item.folderId !== undefined ? item.folderId : (db.pwas[item.id]?.folderId ?? null),
          icon: item.icon,
          url: item.url,
          rawFileName: item.rawFileName,
          appId: item.appId,
          execLine: item.execLine,
          desktopPath: item.desktopPath,
          profileDirectory: resolveServerPwaProfileDirectory({
            profileDirectory: item.profileDirectory,
            execLine: item.execLine,
            rawFileName: item.rawFileName,
            desktopPath: item.desktopPath,
            icon: item.icon,
          }),
          aliases: Array.isArray(item.aliases) ? item.aliases : undefined,
          flags:
            item.flags && typeof item.flags === 'object'
              ? {
                  ...(typeof item.flags.moneyDate === 'string'
                    ? { moneyDate: item.flags.moneyDate.slice(0, 10) }
                    : {}),
                  ...(item.flags.comDate !== undefined
                    ? { comDate: item.flags.comDate ? String(item.flags.comDate) : null }
                    : {}),
                  ...(item.flags.comState !== undefined
                    ? {
                        comState:
                          item.flags.comState === 'check' || item.flags.comState === 'x'
                            ? item.flags.comState
                            : null,
                      }
                    : {}),
                  ...((item.flags.rbDate !== undefined || item.flags.rdDate !== undefined)
                    ? {
                        rbDate: (item.flags.rbDate ?? item.flags.rdDate)
                          ? String(item.flags.rbDate ?? item.flags.rdDate)
                          : null,
                      }
                    : {}),
                  ...(item.flags.rbState !== undefined
                    ? {
                        rbState:
                          item.flags.rbState === 'check' || item.flags.rbState === 'x'
                            ? item.flags.rbState
                            : null,
                      }
                    : {}),
                  ...((item.flags.bonDate !== undefined || item.flags.irbDate !== undefined)
                    ? {
                        bonDate: (item.flags.bonDate ?? item.flags.irbDate)
                          ? String(item.flags.bonDate ?? item.flags.irbDate)
                          : null,
                      }
                    : {}),
                  ...(item.flags.bonState !== undefined
                    ? {
                        bonState:
                          item.flags.bonState === 'check' || item.flags.bonState === 'x'
                            ? item.flags.bonState
                            : null,
                      }
                    : {}),
                }
              : db.pwas[item.id]?.flags,
          clonedFromId: item.clonedFromId || db.pwas[item.id]?.clonedFromId,
          notes: item.notes || '',
          rating: typeof item.rating === 'number' ? item.rating : (item.pinned ? 5 : 0),
          pinned: Boolean(item.pinned || (item.rating && item.rating > 0)),
          temperature:
            item.temperature === 'hot' || item.temperature === 'warm' || item.temperature === 'cold'
              ? item.temperature
              : item.temperature === null
              ? null
              : db.pwas[item.id]?.temperature ?? null,
          lastAccessedDate: item.lastAccessedDate || null,
          accessLogs: Array.isArray(item.accessLogs)
            ? item.accessLogs.slice(0, 80)
            : db.pwas[item.id]?.accessLogs,
          accessHistory: Array.isArray(item.accessHistory)
            ? item.accessHistory.slice(0, 100)
            : db.pwas[item.id]?.accessHistory,
          accessCount: typeof item.accessCount === 'number' ? item.accessCount : 0,
          updatedAt: new Date().toISOString(),
        };
      }
    }

    saveServerDb(db);
    broadcastHubEvent('state_updated', { source: 'batch_state' });
    return res.json({ success: true, count: Object.keys(db.pwas).length, folderCount: db.folders.length });
  } catch (err) {
    console.error('Erro ao salvar estado:', err);
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/delete - Permanently mark single or batch PWAs as deleted so they do not reappear on re-scan
app.post('/api/pwas/delete', (req, res) => {
  try {
    const { id, ids } = req.body || {};
    const targetIds: string[] = [];
    if (Array.isArray(ids)) {
      for (const entry of ids) {
        if (typeof entry === 'string' && entry.trim()) targetIds.push(entry.trim());
      }
    }
    if (typeof id === 'string' && id.trim() && !targetIds.includes(id.trim())) {
      targetIds.push(id.trim());
    }
    if (targetIds.length === 0) {
      return res.status(400).json({ error: 'ID obrigatório' });
    }
    const db = getDb();
    for (const targetId of targetIds) {
      if (!db.deletedIds.includes(targetId)) {
        db.deletedIds.push(targetId);
      }
      delete db.pwas[targetId];
    }
    saveServerDb(db);
    broadcastHubEvent('state_updated', { source: 'delete', deletedIds: targetIds });
    return res.json({ success: true, deletedId: targetIds[0], deletedIds: targetIds });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});

// PATCH /api/pwas/:id - Single PWA update (used by Hub, Work Page, Floating Menu, and Extension)
app.patch('/api/pwas/:id', (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ success: false, error: 'ID obrigatório' });
    const db = getDb();
    const existing = ensureServerPwa(db, id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'PWA não encontrada' });
    }

    const patch = req.body || {};
    let next: ServerPWAState = { ...existing };

    if (typeof patch.name === 'string' && patch.name.trim()) {
      next.name = patch.name.trim();
    }
    if (typeof patch.url === 'string' && patch.url.trim()) {
      next.url = patch.url.trim();
    }
    if (typeof patch.icon === 'string' && patch.icon.trim()) {
      next.icon = patch.icon.trim();
    }
    if (typeof patch.notes === 'string') {
      next.notes = patch.notes;
    }
    if (typeof patch.group === 'string' && patch.group.trim()) {
      const cleanGroup = patch.group.trim();
      next.group = cleanGroup;
      if (typeof patch.category !== 'string' && !next.category) {
        next.category = cleanGroup;
      }
      if (Array.isArray(db.groups) && !db.groups.includes(cleanGroup)) {
        db.groups.push(cleanGroup);
      }
    }
    if (typeof patch.category === 'string' && patch.category.trim()) {
      const cleanCat = patch.category.trim();
      next.category = cleanCat;
      if (!next.group) {
        next.group = cleanCat;
      }
      if (Array.isArray(db.groups) && !db.groups.includes(cleanCat)) {
        db.groups.push(cleanCat);
      }
    }
    if (patch.folderId !== undefined) {
      next.folderId = patch.folderId ? String(patch.folderId) : null;
    }
    if (typeof patch.rating === 'number') {
      const clamped = Math.max(0, Math.min(5, Math.round(patch.rating)));
      next.rating = clamped;
      next.pinned = clamped > 0;
    } else if (typeof patch.pinned === 'boolean') {
      next.pinned = patch.pinned;
      next.rating = patch.pinned ? Math.max(1, next.rating || 5) : 0;
    }
    if (patch.temperature === 'hot' || patch.temperature === 'warm' || patch.temperature === 'cold') {
      next.temperature = patch.temperature;
    } else if (patch.temperature === null || patch.temperature === '') {
      next.temperature = null;
    }
    if (patch.flags && typeof patch.flags === 'object') {
      const mergedFlags: NonNullable<ServerPWAState['flags']> = { ...(next.flags || {}), ...patch.flags };
      if (patch.flags.moneyDate === undefined || patch.flags.moneyDate === null || patch.flags.moneyDate === '') {
        if ('moneyDate' in patch.flags) delete mergedFlags.moneyDate;
      }
      next.flags = mergedFlags;
    }
    if (patch.profileDirectory !== undefined) {
      const normalizedProf = patch.profileDirectory
        ? normalizeChromeProfileInput(String(patch.profileDirectory))
        : '';
      next.profileDirectory = normalizedProf || undefined;
    }

    const baseAsItem: PWAItem = {
      id: next.id,
      name: next.name || 'PWA',
      url: next.url || '',
      category: next.category || 'Geral',
      notes: next.notes || '',
      lastAccessedDate: next.lastAccessedDate || null,
      accessLogs: next.accessLogs,
      accessHistory: next.accessHistory,
      accessCount: next.accessCount || 0,
      profileDirectory: next.profileDirectory,
      createdAt: next.createdAt || new Date().toISOString(),
    };

    if (patch.toggleAccessedToday === true) {
      const toggled = toggleAccessedToday(baseAsItem, getTodayString());
      next.lastAccessedDate = toggled.lastAccessedDate;
      next.accessLogs = toggled.accessLogs;
      next.accessHistory = toggled.accessHistory;
      next.accessCount = toggled.accessCount;
    } else if (patch.markAccessedToday === true) {
      const marked = markAsAccessed(baseAsItem, new Date(), getTodayString());
      next.lastAccessedDate = marked.lastAccessedDate;
      next.accessLogs = marked.accessLogs;
      next.accessHistory = marked.accessHistory;
      next.accessCount = marked.accessCount;
    } else if (patch.markAccessedToday === false) {
      next.lastAccessedDate = null;
    } else if (patch.lastAccessedDate !== undefined) {
      if (patch.lastAccessedDate === null || patch.lastAccessedDate === '') {
        next.lastAccessedDate = null;
      } else {
        const marked = markAsAccessed(baseAsItem, new Date(), getTodayString());
        next.lastAccessedDate = marked.lastAccessedDate;
        next.accessLogs = marked.accessLogs;
        next.accessHistory = marked.accessHistory;
        next.accessCount = marked.accessCount;
      }
    }

    next.updatedAt = new Date().toISOString();
    db.pwas[id] = next;

    // Reflect metadata & status edits into active sessions WITHOUT changing session profileDirectory
    if (db.workSessions) {
      const patchTouchedAccess =
        patch.toggleAccessedToday === true ||
        typeof patch.markAccessedToday === 'boolean' ||
        patch.lastAccessedDate !== undefined;
      const nowAccessedToday = isAccessedToday(next.lastAccessedDate, getTodayString());

      for (const sid of Object.keys(db.workSessions)) {
        const ws = db.workSessions[sid];
        if (ws && ws.status === 'active') {
          let updatedWs = syncItemEditsIntoSession(ws, {
            id,
            name: next.name,
            url: next.url,
            icon: next.icon,
          });
          if (patchTouchedAccess) {
            updatedWs = {
              ...updatedWs,
              items: updatedWs.items.map((it) =>
                it.pwaId === id
                  ? {
                      ...it,
                      status: nowAccessedToday ? 'accessed' : 'pending',
                      lastVisitedAt: next.lastAccessedDate || undefined,
                    }
                  : it
              ),
            };
          }
          db.workSessions[sid] = updatedWs;
        }
      }
    }

    saveServerDb(db);
    broadcastHubEvent('pwa_updated', { id, item: next });
    return res.json({ success: true, item: next });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/folders & DELETE /api/folders/:id - Folder CRUD for Work Page / Floating Menu sync
app.post('/api/folders', (req, res) => {
  try {
    const { name, parentId, color } = req.body || {};
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName) {
      return res.status(400).json({ success: false, error: 'Nome da pasta obrigatório' });
    }
    const db = getDb();
    const folder: ServerPWAFolder = {
      id: `folder_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      color: typeof color === 'string' ? color : 'emerald',
      parentId: parentId ? String(parentId) : null,
      createdAt: new Date().toISOString(),
    };
    db.folders.push(folder);
    saveServerDb(db);
    broadcastHubEvent('folders_updated', { folders: db.folders });
    return res.json({ success: true, folder, folders: db.folders });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

app.delete('/api/folders/:id', (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const db = getDb();
    db.folders = db.folders.filter((f) => f.id !== id);
    for (const pwaId of Object.keys(db.pwas)) {
      if (db.pwas[pwaId].folderId === id) {
        db.pwas[pwaId] = { ...db.pwas[pwaId], folderId: null, updatedAt: new Date().toISOString() };
      }
    }
    saveServerDb(db);
    broadcastHubEvent('folders_updated', { folders: db.folders });
    return res.json({ success: true, folders: db.folders });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Helper to read local version.json
function getLocalVersion() {
  const versionPath = path.resolve(__dirname, 'version.json');
  try {
    if (fs.existsSync(versionPath)) {
      return JSON.parse(fs.readFileSync(versionPath, 'utf-8'));
    }
  } catch (err) {
    console.error('Erro ao ler version.json:', err);
  }
  return {
    repo: GITHUB_REPO,
    branch: DEFAULT_BRANCH,
    commitSha: '92ba6d88bd06e2d6350d78c55ab4698c6568a595',
    commitShort: '92ba6d8',
    commitDate: '2026-10-29T12:58:32Z',
    commitMessage: 'feat: initialize Chrome PWA Hub project',
    version: '1.1.0',
  };
}

// 0a. GET /api/launch-bridge/:payload - Instant bridge fallback when running pure Wayland without X11
app.get('/api/launch-bridge/:payload', (req, res) => {
  const targetUrl = decodeLaunchBridgePayload(String(req.params.payload || ''));
  if (!targetUrl) {
    return res.status(400).send('URL inválida.');
  }

  const rawW = Number(req.query.w);
  const rawH = Number(req.query.h);
  const width = Number.isFinite(rawW) && rawW >= 240 && rawW <= 3840 ? Math.round(rawW) : PWA_WINDOW_WIDTH;
  const height = Number.isFinite(rawH) && rawH >= 320 && rawH <= 2160 ? Math.round(rawH) : PWA_WINDOW_HEIGHT;
  const decodedTitle = (decodeBase64Url(String(req.query.t || '')) || '').trim();
  const bridgeTitle = decodedTitle || 'Abrindo PWA...';
  const safeHtmlTitle = bridgeTitle
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const serializedTitle = JSON.stringify(bridgeTitle);
  const serializedUrl = JSON.stringify(targetUrl);
  const safeMetaUrl = targetUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.send(`<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="refresh" content="0;url=${safeMetaUrl}" />
  <title>${safeHtmlTitle}</title>
  <script>
    (function () {
      try {
        document.title = ${serializedTitle};
        window.resizeTo(${width}, ${height});
      } catch (e) {}
      window.location.replace(${serializedUrl});
    })();
  </script>
</head>
<body style="margin:0;background:#0d0e12;color:#a3a3a3;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;font-size:12px;">
  Abrindo ${safeHtmlTitle} (${width}x${height})...
</body>
</html>`);
});

// Coalesce background DB writes from rapid PWA launches
let pendingDbFlushTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleServerDbSave(db: ServerDb) {
  if (pendingDbFlushTimer) return;
  pendingDbFlushTimer = setTimeout(() => {
    pendingDbFlushTimer = null;
    saveServerDb(db);
  }, 150);
}

// Memoized .desktop Exec= parser cache keyed by path + mtime
const desktopExecCache = new Map<string, { mtimeMs: number; execLine: string | null }>();
function resolveCachedDesktopExec(desktopPath?: string, rawFileName?: string): {
  resolvedDesktopFile?: string;
  desktopPathExists: boolean;
  desktopExecLine: string | null;
} {
  const homeDir = process.env.HOME || os.homedir();
  let resolvedDesktopFile: string | undefined;
  let desktopPathExists = false;

  if (desktopPath) {
    try {
      fs.accessSync(desktopPath, fs.constants.R_OK);
      resolvedDesktopFile = desktopPath;
      desktopPathExists = true;
    } catch {
      desktopPathExists = false;
    }
  }

  if (!resolvedDesktopFile && rawFileName) {
    const fallbackPath = path.join(homeDir, '.local/share/applications', rawFileName);
    try {
      fs.accessSync(fallbackPath, fs.constants.R_OK);
      resolvedDesktopFile = fallbackPath;
    } catch {
      // ignore missing fallback
    }
  }

  if (!resolvedDesktopFile) {
    return { resolvedDesktopFile: undefined, desktopPathExists, desktopExecLine: null };
  }

  try {
    const stat = fs.statSync(resolvedDesktopFile);
    const cached = desktopExecCache.get(resolvedDesktopFile);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return { resolvedDesktopFile, desktopPathExists, desktopExecLine: cached.execLine };
    }

    const content = fs.readFileSync(resolvedDesktopFile, 'utf8');
    const extracted = extractExecFromDesktopContent(content);
    let verifiedExec: string | null = null;
    if (extracted) {
      const firstToken = extracted.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/);
      const exePath = firstToken ? firstToken[1] || firstToken[2] || firstToken[3] : '';
      if (!exePath.startsWith('/') || fs.existsSync(exePath)) {
        verifiedExec = extracted;
      }
    }
    desktopExecCache.set(resolvedDesktopFile, { mtimeMs: stat.mtimeMs, execLine: verifiedExec });
    return { resolvedDesktopFile, desktopPathExists, desktopExecLine: verifiedExec };
  } catch {
    return { resolvedDesktopFile, desktopPathExists, desktopExecLine: null };
  }
}

// Persistent lightweight X11 window snapshot daemon so clicks never pay Python/libX11 startup latency
const X11_SCRIPT_PATH = path.resolve(__dirname, 'scripts', 'x11_resize_chrome.py');
let x11DaemonProc: ReturnType<typeof spawn> | null = null;
let x11DaemonState: 'idle' | 'starting' | 'ready' | 'unavailable' = 'idle';
let x11UnavailableUntil = 0;
let x11LineBuffer = '';
let x11PendingSnapshotResolver: ((ids: string | null) => void) | null = null;
let x11SnapshotQueue: Promise<string | null> = Promise.resolve(null);

function ensureX11SnapshotDaemon() {
  if (process.platform !== 'linux') return;
  if (!hasCommand('python3') || !fs.existsSync(X11_SCRIPT_PATH)) {
    x11DaemonState = 'unavailable';
    return;
  }
  if (Date.now() < x11UnavailableUntil) return;
  if (x11DaemonProc && (x11DaemonState === 'starting' || x11DaemonState === 'ready')) return;

  x11DaemonState = 'starting';
  x11LineBuffer = '';
  const desktopEnv = buildDesktopEnv();

  try {
    const proc = spawn('python3', [X11_SCRIPT_PATH, '--snapshot-daemon'], {
      env: desktopEnv,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    x11DaemonProc = proc;

    proc.stdout?.on('data', (chunk: Buffer) => {
      x11LineBuffer += chunk.toString('utf8');
      let nlIdx = x11LineBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = x11LineBuffer.slice(0, nlIdx).trim();
        x11LineBuffer = x11LineBuffer.slice(nlIdx + 1);
        nlIdx = x11LineBuffer.indexOf('\n');

        if (line === 'READY') {
          x11DaemonState = 'ready';
        } else if (line === 'NO_X11') {
          x11DaemonState = 'unavailable';
          x11UnavailableUntil = Date.now() + 60_000;
        } else if (line.startsWith('[') && x11PendingSnapshotResolver) {
          const resolve = x11PendingSnapshotResolver;
          x11PendingSnapshotResolver = null;
          try {
            const parsed = JSON.parse(line);
            resolve(Array.isArray(parsed) ? parsed.join(',') : '');
          } catch {
            resolve(null);
          }
        }
      }
    });

    const handleDown = () => {
      if (x11DaemonProc === proc) {
        x11DaemonProc = null;
        if (x11DaemonState === 'starting') {
          x11UnavailableUntil = Date.now() + 30_000;
        }
        x11DaemonState = 'idle';
      }
      if (x11PendingSnapshotResolver) {
        const resolve = x11PendingSnapshotResolver;
        x11PendingSnapshotResolver = null;
        resolve(null);
      }
    };
    proc.on('exit', handleDown);
    proc.on('error', handleDown);
  } catch {
    x11DaemonState = 'unavailable';
    x11UnavailableUntil = Date.now() + 30_000;
  }
}

function getQuickX11PreIds(timeoutMs: number = 35): Promise<string | null> {
  if (Date.now() < x11UnavailableUntil) return Promise.resolve(null);
  ensureX11SnapshotDaemon();
  if (x11DaemonState !== 'ready' || !x11DaemonProc?.stdin?.writable) {
    return Promise.resolve(null);
  }

  x11SnapshotQueue = x11SnapshotQueue.then(
    () =>
      new Promise<string | null>((resolve) => {
        if (x11DaemonState !== 'ready' || !x11DaemonProc?.stdin?.writable) {
          resolve(null);
          return;
        }
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            if (x11PendingSnapshotResolver === done) {
              x11PendingSnapshotResolver = null;
            }
            resolve(null);
          }
        }, timeoutMs);

        const done = (val: string | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val);
        };

        x11PendingSnapshotResolver = done;
        try {
          x11DaemonProc.stdin.write('SNAP\n');
        } catch {
          x11PendingSnapshotResolver = null;
          done(null);
        }
      })
  );

  return x11SnapshotQueue;
}

function spawnLaunchCandidatesDirect(
  candidates: string[],
  desktopEnv: NodeJS.ProcessEnv,
  graceMs = 50
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    const overallTimer = setTimeout(() => finish(false), 1200);

    const tryCandidate = (index: number) => {
      if (settled) return;
      if (index >= candidates.length) {
        clearTimeout(overallTimer);
        finish(false);
        return;
      }

      const cmd = candidates[index];
      const parsed = parseDirectSpawnCommand(cmd);
      const startedAt = Date.now();
      let fellBack = false;
      let spawnGraceTimer: ReturnType<typeof setTimeout> | null = null;

      const fallbackNext = () => {
        if (fellBack) return;
        fellBack = true;
        if (spawnGraceTimer) {
          clearTimeout(spawnGraceTimer);
          spawnGraceTimer = null;
        }
        tryCandidate(index + 1);
      };

      if (parsed) {
        const resolvedBin = resolveCommandPath(parsed.executable);
        if (!resolvedBin) {
          fallbackNext();
          return;
        }
        parsed.executable = resolvedBin;
      }

      try {
        const child = parsed
          ? spawn(parsed.executable, parsed.args, {
              env: desktopEnv,
              stdio: 'ignore',
              detached: true,
            })
          : spawn('sh', ['-c', cmd], {
              env: desktopEnv,
              stdio: 'ignore',
              detached: true,
            });

        child.on('spawn', () => {
          spawnGraceTimer = setTimeout(() => {
            clearTimeout(overallTimer);
            finish(true);
          }, graceMs);
        });

        child.on('error', (err) => {
          console.warn(`[HubPWA] Falha ao iniciar candidato #${index + 1}:`, (err as Error).message);
          fallbackNext();
        });
        child.on('exit', (code) => {
          if (code === 0) {
            if (spawnGraceTimer) {
              clearTimeout(spawnGraceTimer);
              spawnGraceTimer = null;
            }
            clearTimeout(overallTimer);
            finish(true);
            return;
          }
          if (code !== null && code !== 0 && Date.now() - startedAt < 2000) {
            console.warn(`[HubPWA] Candidato #${index + 1} encerrou com código ${code}, tentando próximo...`);
            fallbackNext();
          }
        });
        child.unref();
      } catch {
        fallbackNext();
      }
    };

    tryCandidate(0);
  });
}

// 0. POST /api/launch-pwa - Launches PWA immediately on Ubuntu/Linux without blocking Node's event loop
app.post('/api/launch-pwa', async (req, res) => {
  const { id, name, url, rawFileName, appId, profileDirectory, execLine, desktopPath, todayStr, recordOnly, accessedAt } =
    req.body || {};
  if (!url && !rawFileName && !execLine && !desktopPath && !id) {
    return res.status(400).json({ error: 'URL ou atalho é obrigatório para lançar a PWA.' });
  }

  let resolvedTitle = typeof name === 'string' ? name.trim() : '';
  let effectiveUrl = normalizeLaunchUrl(url) || (typeof url === 'string' ? url.trim() : '');

  // Record access immediately in memory and coalesce disk flush so Chrome launch has 0ms I/O delay
  let localTimeStr = '';
  try {
    const db = getDb();
    const effectiveToday = todayStr || getTodayString();
    const now = new Date();
    if (
      typeof accessedAt === 'string' &&
      accessedAt.startsWith(effectiveToday) &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(accessedAt)
    ) {
      localTimeStr = accessedAt;
    } else {
      const hours = String(now.getHours()).padStart(2, '0');
      const minutes = String(now.getMinutes()).padStart(2, '0');
      const seconds = String(now.getSeconds()).padStart(2, '0');
      localTimeStr = `${effectiveToday}T${hours}:${minutes}:${seconds}.000Z`;
    }

    const matched = findStoredState({ id, clonedFromId: req.body?.clonedFromId, appId, url, rawFileName }, db);
    if (!resolvedTitle && matched?.name) {
      resolvedTitle = String(matched.name).trim();
    }
    if (!effectiveUrl && matched?.url) {
      effectiveUrl = normalizeLaunchUrl(matched.url) || String(matched.url).trim();
    }
    const key =
      id ||
      (matched
        ? matched.id
        : `pwa_${(appId || (rawFileName ? rawFileName.replace(/\.desktop$/i, '') : Date.now().toString()))
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '_')}`);

    const normalizedReqProfile = resolveServerPwaProfileDirectory({
      profileDirectory: typeof profileDirectory === 'string' ? profileDirectory : undefined,
      execLine,
      rawFileName,
      desktopPath,
      icon: matched?.icon,
    });
    const resolvedStoredProfile =
      normalizedReqProfile ||
      (matched ? resolveServerPwaProfileDirectory(matched) : undefined);

    const prevLogs = Array.isArray(matched?.accessLogs) ? matched.accessLogs : [];
    const nextLogs = [localTimeStr, ...prevLogs.filter((l) => l !== localTimeStr)].slice(0, 60);
    const prevHistory = Array.isArray(matched?.accessHistory) ? matched.accessHistory : [];
    const nextHistory: AccessHistoryEntry[] = [
      {
        timestamp: localTimeStr,
        source: 'hub' as const,
        profileDirectory: resolvedStoredProfile,
        visitedUrl: effectiveUrl || url || matched?.url,
      },
      ...prevHistory.filter((h) => h && h.timestamp !== localTimeStr),
    ].slice(0, 80);

    db.pwas[key] = {
      ...(matched || {}),
      id: key,
      name: resolvedTitle || (matched ? matched.name : undefined),
      url: effectiveUrl || url || (matched ? matched.url : ''),
      appId: appId || (matched ? matched.appId : undefined),
      rawFileName: rawFileName || (matched ? matched.rawFileName : undefined),
      execLine: execLine || (matched ? matched.execLine : undefined),
      desktopPath: desktopPath || (matched ? matched.desktopPath : undefined),
      profileDirectory: resolvedStoredProfile,
      lastAccessedDate: localTimeStr,
      accessLogs: nextLogs,
      accessHistory: nextHistory,
      accessCount: ((matched && matched.accessCount) || 0) + 1,
      updatedAt: now.toISOString(),
    };
    scheduleServerDbSave(db);
  } catch (err) {
    console.warn('Aviso ao registrar acesso no servidor:', err);
  }

  if (recordOnly) {
    return res.json({
      success: true,
      launchedNative: false,
      fallbackUrl: effectiveUrl,
      windowSize: { width: PWA_WINDOW_WIDTH, height: PWA_WINDOW_HEIGHT },
      lastAccessedDate: localTimeStr,
    });
  }

  // Only execute native desktop launch on Linux/Ubuntu when a browser/launcher exists
  if (process.platform === 'linux') {
    const {
      canLaunchNative,
      hasGtkLaunch,
      hasGio,
      hasPython3,
      installedChromePaths,
      hasChrome,
    } = getLinuxLaunchCapability();

    if (!canLaunchNative) {
      return res.json({
        success: true,
        launchedNative: false,
        fallbackUrl: effectiveUrl,
        windowSize: { width: PWA_WINDOW_WIDTH, height: PWA_WINDOW_HEIGHT },
        lastAccessedDate: localTimeStr,
      });
    }

    const { desktopPathExists, desktopExecLine } = resolveCachedDesktopExec(desktopPath, rawFileName);
    const desktopEnv = buildDesktopEnv();
    const isWaylandClone = shouldUseWaylandCloneBridge(
      { clonedFromId: req.body?.clonedFromId, appId, url: effectiveUrl },
      desktopEnv
    );
    const canUsePythonX11 =
      !isWaylandClone &&
      hasPython3 &&
      Date.now() >= x11UnavailableUntil &&
      fs.existsSync(X11_SCRIPT_PATH);

    const useBridge =
      isWaylandClone ||
      (!canUsePythonX11 && !desktopEnv.DISPLAY && Boolean(desktopEnv.WAYLAND_DISPLAY));
    const localPort = req.socket?.localPort || PORT;
    const bridgeOrigin = useBridge ? `http://127.0.0.1:${localPort}` : undefined;

    const requestedProfile = resolveServerPwaProfileDirectory({
      profileDirectory: typeof profileDirectory === 'string' ? profileDirectory : undefined,
      execLine: desktopExecLine || execLine,
      rawFileName,
      desktopPath,
    });
    const effectiveProfileDirectory = resolveInstalledChromeProfileDirectory(requestedProfile);

    const effectiveAppId =
      appId &&
      (!effectiveUrl || isChromeAppIdVerifiedForProfile(appId, effectiveProfileDirectory))
        ? appId
        : undefined;

    const commandCandidates = buildLinuxLaunchCandidates({
      desktopExecLine,
      execLine,
      desktopPath,
      desktopPathExists,
      rawFileName,
      appId: effectiveAppId,
      profileDirectory: effectiveProfileDirectory,
      url: effectiveUrl,
      bridgeOrigin,
      windowTitle: resolvedTitle || undefined,
      chromeBinaries: installedChromePaths.slice(0, 2),
      hasGtkLaunch,
      hasGio,
      hasChrome,
      width: PWA_WINDOW_WIDTH,
      height: PWA_WINDOW_HEIGHT,
    });

    if (commandCandidates.length === 0) {
      return res.json({
        success: true,
        launchedNative: false,
        fallbackUrl: effectiveUrl,
        windowSize: { width: PWA_WINDOW_WIDTH, height: PWA_WINDOW_HEIGHT },
        lastAccessedDate: localTimeStr,
      });
    }

    const activeCandidates = commandCandidates.slice(0, 5);
    let preIds: string | null = null;
    if (canUsePythonX11) {
      // Grab instant (<1ms) snapshot from persistent X11 daemon if ready so Node launches Chrome immediately
      preIds = await getQuickX11PreIds(35);
    }

    const spawnedOk = await spawnLaunchCandidatesDirect(activeCandidates, desktopEnv);

    if (spawnedOk && canUsePythonX11 && preIds !== null) {
      const watcher = spawn(
        'python3',
        [
          X11_SCRIPT_PATH,
          '--watch-new',
          String(PWA_WINDOW_WIDTH),
          String(PWA_WINDOW_HEIGHT),
          preIds,
          resolvedTitle,
        ],
        { env: desktopEnv, stdio: 'ignore', detached: true }
      );
      watcher.on('error', () => {});
      watcher.unref();
    }

    if (!spawnedOk) {
      return res.json({
        success: true,
        launchedNative: false,
        fallbackUrl: effectiveUrl,
        windowSize: { width: PWA_WINDOW_WIDTH, height: PWA_WINDOW_HEIGHT },
        lastAccessedDate: localTimeStr,
      });
    }

    return res.json({
      success: true,
      launchedNative: true,
      windowSize: { width: PWA_WINDOW_WIDTH, height: PWA_WINDOW_HEIGHT },
      lastAccessedDate: localTimeStr,
      message: `PWA lançada no perfil '${profileDirectory || 'padrão'}' em ${PWA_WINDOW_WIDTH}x${PWA_WINDOW_HEIGHT}!`,
    });
  }

  return res.json({
    success: true,
    launchedNative: false,
    fallbackUrl: effectiveUrl,
    windowSize: { width: PWA_WINDOW_WIDTH, height: PWA_WINDOW_HEIGHT },
    lastAccessedDate: localTimeStr,
  });
});

// Live server activity endpoint for TopBar status indicators
app.get('/api/activity/status', (_req, res) => {
  const scripts = getActiveScriptsSnapshot();
  const updatingIcons = serverActivity.activeIcons > 0;
  const runningScript = scripts.length > 0;
  const executing =
    serverActivity.activeHistorySyncs > 0 || serverActivity.activeUpdates > 0 || runningScript;

  let executingLabel: string | null = null;
  if (serverActivity.activeUpdates > 0) executingLabel = 'Atualizando via GitHub...';
  else if (serverActivity.activeHistorySyncs > 0) executingLabel = 'Sincronizando histórico...';
  else if (runningScript) executingLabel = scripts[scripts.length - 1].label;

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    executing,
    executingLabel,
    updatingIcons,
    updatingIconsCount: serverActivity.activeIcons,
    runningScript,
    runningScriptLabel: runningScript ? scripts[scripts.length - 1].label : null,
    canLaunchNative: getLinuxLaunchCapability().canLaunchNative,
  });
});

// Ubuntu Autostart Management Endpoints
app.get('/api/autostart/status', (_req, res) => {
  res.json(getAutostartStatus());
});

app.post('/api/autostart/enable', (_req, res) => {
  const sid = registerRunningScript('Autostart Ubuntu', 1500);
  try {
    const result = enableAutostartOnUbuntu();
    res.json(result);
  } finally {
    setTimeout(() => serverActivity.activeScripts.delete(sid), 400);
  }
});

app.post('/api/autostart/disable', (_req, res) => {
  const sid = registerRunningScript('Remover Autostart', 1500);
  try {
    const result = disableAutostartOnUbuntu();
    res.json(result);
  } finally {
    setTimeout(() => serverActivity.activeScripts.delete(sid), 400);
  }
});

let chromeProfilesCache: { profiles: { directory: string; displayName?: string }[]; expiresAt: number } | null = null;

function getDiscoveredChromeProfiles(forceRefresh = false): { directory: string; displayName?: string }[] {
  const discovered = new Map<string, { directory: string; displayName?: string }>();
  if (process.platform !== 'linux') return [];

  const now = Date.now();
  if (!forceRefresh && chromeProfilesCache && now < chromeProfilesCache.expiresAt) {
    return chromeProfilesCache.profiles;
  }

  const homeDir = process.env.HOME || os.homedir();
  const configRoots = [
    path.join(homeDir, '.config/google-chrome'),
    path.join(homeDir, '.config/google-chrome-beta'),
    path.join(homeDir, '.config/chromium'),
  ];

  const isValidProfileFolder = (root: string, dirName: string): boolean => {
    if (!dirName || /^(?:System Profile|Guest Profile|Snapshots|Avatars)$/i.test(dirName)) {
      return false;
    }
    const fullDir = path.join(root, dirName);
    if (!fs.existsSync(fullDir)) return false;
    return (
      fs.existsSync(path.join(fullDir, 'Preferences')) ||
      fs.existsSync(path.join(fullDir, 'History')) ||
      fs.existsSync(path.join(fullDir, 'Secure Preferences'))
    );
  };

  for (const root of configRoots) {
    if (!fs.existsSync(root)) continue;
    const localStatePath = path.join(root, 'Local State');
    if (fs.existsSync(localStatePath)) {
      try {
        const stateJson = JSON.parse(fs.readFileSync(localStatePath, 'utf-8'));
        const infoCache = stateJson?.profile?.info_cache;
        if (infoCache && typeof infoCache === 'object') {
          for (const [dirName, meta] of Object.entries(infoCache)) {
            if (!dirName || /^(?:System Profile|Guest Profile)$/i.test(dirName)) continue;
            if (!fs.existsSync(path.join(root, dirName))) continue;
            const m = meta as { name?: string; gaia_name?: string; user_name?: string } | null;
            const label = m?.name || m?.gaia_name || m?.user_name || '';
            const key = dirName.toLowerCase();
            if (!discovered.has(key)) {
              discovered.set(key, {
                directory: dirName,
                displayName: label ? String(label).trim() : undefined,
              });
            }
          }
        }
      } catch {
        // ignore malformed Local State
      }
    }

    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if ((entry.name === 'Default' || /^Profile\s+\d+$/i.test(entry.name)) && isValidProfileFolder(root, entry.name)) {
          const key = entry.name.toLowerCase();
          if (!discovered.has(key)) {
            discovered.set(key, { directory: entry.name });
          }
        }
      }
    } catch {
      // ignore unreadable dir
    }
  }

  const sorted = Array.from(discovered.values()).sort((a, b) => {
    const aDef = a.directory.toLowerCase() === 'default';
    const bDef = b.directory.toLowerCase() === 'default';
    if (aDef !== bDef) return aDef ? -1 : 1;

    const aNum = a.directory.match(/^profile\s+(\d+)$/i);
    const bNum = b.directory.match(/^profile\s+(\d+)$/i);
    if (aNum && bNum) return Number(aNum[1]) - Number(bNum[1]);
    if (aNum) return -1;
    if (bNum) return 1;

    return a.directory.localeCompare(b.directory, 'pt-BR', { sensitivity: 'base' });
  });
  chromeProfilesCache = { profiles: sorted, expiresAt: Date.now() + 30_000 };
  return sorted;
}

/**
 * Resolves a requested Chrome profile directory strictly against profiles actually installed on disk
 * so `--profile-directory` never forces Chrome to create a brand new empty profile.
 */
function resolveInstalledChromeProfileDirectory(requestedProfile?: string | null): string | undefined {
  const clean = requestedProfile ? normalizeChromeProfileInput(requestedProfile) : '';
  const installed = getDiscoveredChromeProfiles();
  if (installed.length === 0) {
    return clean || undefined;
  }

  if (clean) {
    const lower = clean.toLowerCase();
    const numMatch = clean.match(/^(?:profile|perfil)?[_\s-]*(\d+)$/i);
    const normalizedLower = /^padr[aã]o$|^default$/i.test(clean)
      ? 'default'
      : numMatch
      ? `profile ${numMatch[1]}`
      : lower;

    const matched = installed.find((p) => p.directory.toLowerCase() === normalizedLower);
    if (matched) return matched.directory;
  }

  const defaultProfile = installed.find((p) => p.directory.toLowerCase() === 'default');
  return defaultProfile ? defaultProfile.directory : installed[0].directory;
}

// GET /api/chrome-profiles - Discover Chrome/Chromium profile directories and display names on Linux/Ubuntu
app.get('/api/chrome-profiles', (_req, res) => {
  try {
    return res.json({
      success: true,
      profiles: getDiscoveredChromeProfiles(),
    });
  } catch (err) {
    return res.json({ success: false, profiles: [], error: (err as Error).message });
  }
});

interface RawChromeHistoryRow {
  visitTime: number;
  url: string;
  title: string;
}

function getChromeConfigRoots(): string[] {
  const homeDir = process.env.HOME || os.homedir();
  return [
    path.join(homeDir, '.config/google-chrome'),
    path.join(homeDir, '.config/google-chrome-beta'),
    path.join(homeDir, '.config/chromium'),
  ];
}

function resolveChromeHistoryFile(profileDirectory: string): string | null {
  if (process.platform !== 'linux') return null;
  const target = (profileDirectory || 'Default').trim();
  const targetLower = target.toLowerCase();

  for (const root of getChromeConfigRoots()) {
    if (!fs.existsSync(root)) continue;

    // Direct exact match
    const direct = path.join(root, target, 'History');
    if (fs.existsSync(direct)) return direct;

    // Case-insensitive match across subdirectories (e.g. profile 5 vs Profile 5)
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name.toLowerCase() === targetLower) {
          const candidate = path.join(root, entry.name, 'History');
          if (fs.existsSync(candidate)) return candidate;
        }
      }
    } catch {
      // ignore unreadable root
    }
  }

  return null;
}

const CHROME_HISTORY_PY_SCRIPT = `
import sqlite3, json, sys
db_path = sys.argv[1]
conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
cur = conn.cursor()
cur.execute("""
  SELECT v.visit_time, u.url, COALESCE(u.title, '')
  FROM visits v
  JOIN urls u ON v.url = u.id
  ORDER BY v.visit_time DESC
  LIMIT 6000
""")
rows = [{"visitTime": r[0], "url": r[1] or "", "title": r[2] or ""} for r in cur.fetchall()]
conn.close()
print(json.dumps(rows))
`.trim();

async function queryChromeProfileHistoryRows(historyPath: string): Promise<RawChromeHistoryRow[]> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpwa-hist-'));
  const tmpHistoryPath = path.join(tmpDir, 'History');
  try {
    fs.copyFileSync(historyPath, tmpHistoryPath);
    for (const suffix of ['-wal', '-shm']) {
      const auxSrc = `${historyPath}${suffix}`;
      if (fs.existsSync(auxSrc)) {
        try {
          fs.copyFileSync(auxSrc, `${tmpHistoryPath}${suffix}`);
        } catch {
          // ignore optional wal/shm copy errors
        }
      }
    }

    const { stdout } = await execFileAsync(
      'python3',
      ['-c', CHROME_HISTORY_PY_SCRIPT, tmpHistoryPath],
      { timeout: 6000, maxBuffer: 12 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.warn('Aviso ao ler banco History do Chrome:', (err as Error).message);
    return [];
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
}

function buildChromeVisitsForPWA(
  rows: RawChromeHistoryRow[],
  targetUrl: string,
  profileDirectory: string
): AccessHistoryEntry[] {
  if (!targetUrl || rows.length === 0) return [];
  const matched: AccessHistoryEntry[] = [];

  for (const row of rows) {
    if (!row || !row.url || !matchesVisitUrlForPWA(row.url, targetUrl)) continue;
    const timestamp = chromeWebkitTimeToLocalIso(Number(row.visitTime));
    if (!timestamp) continue;
    matched.push({
      timestamp,
      source: 'chrome',
      profileDirectory,
      visitedUrl: row.url,
      title: row.title || undefined,
    });
  }

  return collapseRapidChromeVisits(matched, 60, 80);
}

// GET /api/pwas/profile-history - Read a single PWA's Chrome profile SQLite History + Hub history
app.get('/api/pwas/profile-history', async (req, res) => {
  try {
    const pwaId = String(req.query.pwaId || '').trim();
    const url = String(req.query.url || '').trim();
    const rawProfile = String(req.query.profileDirectory || '').trim();
    const profileDirectory = resolveHistoryProfileDirectory({ profileDirectory: rawProfile });

    const db = getDb();
    const stored = pwaId ? db.pwas[pwaId] : undefined;
    const effectiveUrl = url || stored?.url || '';
    const historyFile = resolveChromeHistoryFile(profileDirectory);

    let chromeVisits: AccessHistoryEntry[] = [];
    if (historyFile && effectiveUrl) {
      const rows = await queryChromeProfileHistoryRows(historyFile);
      chromeVisits = buildChromeVisitsForPWA(rows, effectiveUrl, profileDirectory);
    }

    const merged = mergeAccessHistoryRecords(
      {
        lastAccessedDate: stored?.lastAccessedDate || null,
        accessLogs: stored?.accessLogs,
        accessHistory: stored?.accessHistory,
        profileDirectory,
      },
      chromeVisits
    );

    if (stored && pwaId && chromeVisits.length > 0) {
      db.pwas[pwaId] = {
        ...stored,
        lastAccessedDate: merged.lastAccessedDate,
        accessLogs: merged.accessLogs,
        accessHistory: merged.accessHistory,
        accessCount: Math.max(stored.accessCount || 0, merged.accessHistory.length),
        updatedAt: new Date().toISOString(),
      };
      saveServerDb(db);
    }

    return res.json({
      success: true,
      profileDirectory,
      historyFound: Boolean(historyFile),
      chromeVisitsCount: chromeVisits.length,
      visits: chromeVisits,
      accessHistory: merged.accessHistory,
      accessLogs: merged.accessLogs,
      lastAccessedDate: merged.lastAccessedDate,
      reason: historyFile
        ? null
        : `Arquivo History do perfil "${profileDirectory}" não encontrado neste ambiente.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// POST /api/pwas/history/sync - Batch sync Chrome profile History SQLite across all configured PWAs
app.post('/api/pwas/history/sync', async (req, res) => {
  serverActivity.activeHistorySyncs += 1;
  try {
    const reqItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const db = getDb();

    // Cache SQLite queries per resolved Chrome History file during this sync pass
    const rowsByHistoryPath = new Map<string, RawChromeHistoryRow[]>();
    const results: Record<
      string,
      {
        profileDirectory: string;
        historyFound: boolean;
        accessHistory: AccessHistoryEntry[];
        accessLogs: string[];
        lastAccessedDate: string | null;
      }
    > = {};

    let updatedCount = 0;

    for (const item of reqItems) {
      if (!item || !item.id || !item.url) continue;
      const profileDirectory = resolveHistoryProfileDirectory(item);
      const historyFile = resolveChromeHistoryFile(profileDirectory);

      let rows: RawChromeHistoryRow[] = [];
      if (historyFile) {
        if (rowsByHistoryPath.has(historyFile)) {
          rows = rowsByHistoryPath.get(historyFile)!;
        } else {
          rows = await queryChromeProfileHistoryRows(historyFile);
          rowsByHistoryPath.set(historyFile, rows);
        }
      }

      const chromeVisits = historyFile
        ? buildChromeVisitsForPWA(rows, item.url, profileDirectory)
        : [];

      const stored = db.pwas[item.id];
      const merged = mergeAccessHistoryRecords(
        {
          lastAccessedDate: stored?.lastAccessedDate ?? item.lastAccessedDate ?? null,
          accessLogs: stored?.accessLogs ?? item.accessLogs,
          accessHistory: stored?.accessHistory ?? item.accessHistory,
          profileDirectory,
        },
        chromeVisits
      );

      results[item.id] = {
        profileDirectory,
        historyFound: Boolean(historyFile),
        accessHistory: merged.accessHistory,
        accessLogs: merged.accessLogs,
        lastAccessedDate: merged.lastAccessedDate,
      };

      if (chromeVisits.length > 0 && stored) {
        db.pwas[item.id] = {
          ...stored,
          lastAccessedDate: merged.lastAccessedDate,
          accessLogs: merged.accessLogs,
          accessHistory: merged.accessHistory,
          accessCount: Math.max(stored.accessCount || 0, merged.accessHistory.length),
          updatedAt: new Date().toISOString(),
        };
        updatedCount++;
      }
    }

    if (updatedCount > 0) {
      saveServerDb(db);
    }

    return res.json({
      success: true,
      syncedAt: new Date().toISOString(),
      profilesScanned: rowsByHistoryPath.size,
      results,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  } finally {
    serverActivity.activeHistorySyncs = Math.max(0, serverActivity.activeHistorySyncs - 1);
  }
});

// 1. GET /api/updater/status - Check local vs remote GitHub repository
app.get('/api/updater/status', async (_req, res) => {
  try {
    const localVersion = getLocalVersion();

    // Fetch latest commit from GitHub API
    const ghRes = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO}/commits/${DEFAULT_BRANCH}`,
      {
        headers: {
          'User-Agent': 'Chrome-PWA-Hub-Updater',
          Accept: 'application/vnd.github.v3+json',
        },
      }
    );

    if (!ghRes.ok) {
      const errText = await ghRes.text();
      return res.status(ghRes.status).json({
        error: `GitHub API respondeu com status ${ghRes.status}`,
        details: errText,
        localVersion,
      });
    }

    const ghData = await ghRes.json();
    const remoteCommit = parseGitHubCommitResponse(ghData);
    const hasUpdate = isUpdateAvailable(localVersion.commitSha, remoteCommit.sha);

    return res.json({
      hasUpdate,
      localVersion,
      remoteCommit,
      repo: GITHUB_REPO,
      branch: DEFAULT_BRANCH,
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('Erro ao verificar atualização no GitHub:', err);
    return res.status(500).json({
      error: 'Não foi possível verificar atualizações no GitHub.',
      details: (err as Error).message,
      localVersion: getLocalVersion(),
    });
  }
});

// 2. POST /api/updater/apply - Download and apply files from GitHub
app.post('/api/updater/apply', async (_req, res) => {
  serverActivity.activeUpdates += 1;
  const updateScriptId = registerRunningScript('Atualização GitHub', 60000);
  const stamp = Date.now();
  const tmpArchive = path.resolve('/tmp', `hubpwa-update-${stamp}.tar.gz`);
  const tmpExtractDir = path.resolve('/tmp', `hubpwa-extracted-${stamp}`);
  try {
    const localVersion = getLocalVersion();

    // Fetch latest commit to know target SHA
    const ghRes = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO}/commits/${DEFAULT_BRANCH}`,
      {
        headers: {
          'User-Agent': 'Chrome-PWA-Hub-Updater',
          Accept: 'application/vnd.github.v3+json',
        },
      }
    );

    if (!ghRes.ok) {
      throw new Error(`Falha ao obter commit mais recente do GitHub (${ghRes.status})`);
    }

    const ghData = await ghRes.json();
    const remoteCommit = parseGitHubCommitResponse(ghData);

    // Download tarball of the repository
    const tarballRes = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO}/tarball/${DEFAULT_BRANCH}`,
      {
        headers: {
          'User-Agent': 'Chrome-PWA-Hub-Updater',
        },
      }
    );

    if (!tarballRes.ok) {
      throw new Error(`Falha ao baixar pacote de atualização do GitHub (${tarballRes.status})`);
    }

    // Save temporary archive and extract safely without relying on rsync
    const buffer = Buffer.from(await tarballRes.arrayBuffer());
    fs.writeFileSync(tmpArchive, buffer);
    fs.mkdirSync(tmpExtractDir, { recursive: true });

    await execFileAsync('tar', ['-xzf', tmpArchive, '-C', tmpExtractDir]);

    const innerDir = findExtractedRepoDirectory(tmpExtractDir);
    if (!innerDir) {
      throw new Error('Pacote baixado do GitHub não contém diretório de código válido.');
    }

    const pkgBeforePath = path.resolve(__dirname, 'package.json');
    const pkgBefore = fs.existsSync(pkgBeforePath) ? fs.readFileSync(pkgBeforePath, 'utf-8') : '';

    // Copy updated files cleanly via Node FS, preserving node_modules, .git, .env, and data/
    copyUpdateDirectory(innerDir, __dirname);

    const pkgAfter = fs.existsSync(pkgBeforePath) ? fs.readFileSync(pkgBeforePath, 'utf-8') : '';
    if (pkgAfter && pkgAfter !== pkgBefore) {
      try {
        await execFileAsync('npm', ['install', '--legacy-peer-deps'], { cwd: __dirname });
      } catch (npmErr) {
        console.warn('Aviso durante npm install:', npmErr);
      }
    }

    // Update local version.json
    const updatedVersion = {
      ...localVersion,
      commitSha: remoteCommit.sha,
      commitShort: remoteCommit.shortSha,
      commitDate: remoteCommit.date,
      commitMessage: remoteCommit.message,
      updatedAt: new Date().toISOString(),
    };

    fs.writeFileSync(
      path.resolve(__dirname, 'version.json'),
      JSON.stringify(updatedVersion, null, 2),
      'utf-8'
    );

    res.json({
      success: true,
      message: 'Aplicativo atualizado com sucesso diretamente do GitHub!',
      updatedCommit: remoteCommit,
    });

    // Seamlessly close server sockets/Vite and spawn detached background process on the same PORT
    setTimeout(async () => {
      const currentPort = String(PORT);
      try {
        await shutdownServerResources();
      } catch (closeErr) {
        console.warn('Aviso ao encerrar servidor anterior antes de reiniciar:', closeErr);
      }

      try {
        const child = spawn('npm', ['run', 'dev'], {
          cwd: __dirname,
          env: { ...process.env, PORT: currentPort },
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
      } catch (spawnErr) {
        console.error('Erro ao relançar processo do servidor:', spawnErr);
      }

      setTimeout(() => {
        process.exit(0);
      }, 300);
    }, 600);

    return;
  } catch (err) {
    console.error('Erro ao aplicar atualização do GitHub:', err);
    return res.status(500).json({
      error: 'Falha durante o download e instalação da atualização.',
      details: (err as Error).message,
    });
  } finally {
    try {
      if (fs.existsSync(tmpArchive)) fs.unlinkSync(tmpArchive);
      if (fs.existsSync(tmpExtractDir)) fs.rmSync(tmpExtractDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
    serverActivity.activeUpdates = Math.max(0, serverActivity.activeUpdates - 1);
    serverActivity.activeScripts.delete(updateScriptId);
  }
});

// =============================================================================
// Sequential Navigation Work Sessions & Extension Config / Helper API
// =============================================================================

app.get('/api/extension/status', (_req, res) => {
  const hasExtensionFiles =
    fs.existsSync(path.join(EXTENSION_DIR, 'manifest.json')) &&
    fs.existsSync(path.join(EXTENSION_DIR, 'background.js'));
  return res.json({
    success: true,
    hasExtensionFiles,
    extensionPath: EXTENSION_DIR,
    canLaunchNative: getLinuxLaunchCapability().canLaunchNative,
  });
});

app.get('/api/extension/config', (_req, res) => {
  const db = getDb();
  const config = migrateExtensionConfig(db.extensionConfig);
  db.extensionConfig = config;
  return res.json({ success: true, config });
});

app.put('/api/extension/config', (req, res) => {
  try {
    const db = getDb();
    const incoming = req.body?.config || req.body || {};
    const merged = migrateExtensionConfig({
      ...(db.extensionConfig || {}),
      ...incoming,
      orientation: {
        ...(db.extensionConfig?.orientation || {}),
        ...(incoming.orientation || {}),
      },
      antipopup: {
        ...(db.extensionConfig?.antipopup || {}),
        ...(incoming.antipopup || {}),
      },
    });
    db.extensionConfig = merged;
    saveServerDb(db);
    broadcastHubEvent('extension_config_updated', { config: merged });
    return res.json({ success: true, config: merged });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

app.get('/api/work-sessions/active', (_req, res) => {
  const db = getDb();
  const sessions = Object.values(db.workSessions || {}).filter((s) => s && s.status === 'active');
  sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return res.json({ success: true, session: sessions[0] || null, sessions });
});

app.get('/api/work-sessions/:id', (req, res) => {
  const db = getDb();
  const id = String(req.params.id || '').trim();
  const session = db.workSessions?.[id];
  if (!session) {
    return res.status(404).json({ success: false, error: 'Sessão de trabalho não encontrada.' });
  }
  if (req.query.includeMeta === '1') {
    let fallbackSnapshot: ReturnType<typeof buildUnifiedHubSnapshot> | null = null;
    const itemsMeta: Record<string, PWAItem> = {};
    const groupSet = new Set<string>(Array.isArray(db.groups) ? db.groups : ['Geral']);
    const profileSet = new Set<string>();
    const rawProfiles = getDiscoveredChromeProfiles();
    rawProfiles.forEach((p) => profileSet.add(p.directory));
    if (session.profileDirectory) {
      const normSessProf = normalizeChromeProfileInput(session.profileDirectory);
      if (normSessProf) profileSet.add(normSessProf);
    }

    const syncedItems = session.items.map((entry) => {
      let stored = db.pwas?.[entry.pwaId];
      if (!stored) {
        if (!fallbackSnapshot) fallbackSnapshot = buildUnifiedHubSnapshot(db);
        const snapFound = fallbackSnapshot.pwas.find((p) => p.id === entry.pwaId);
        if (snapFound) {
          itemsMeta[entry.pwaId] = snapFound;
          if (snapFound.group || snapFound.category) groupSet.add(snapFound.group || snapFound.category);
          const normSnapProf = snapFound.profileDirectory
            ? normalizeChromeProfileInput(snapFound.profileDirectory)
            : '';
          if (normSnapProf) profileSet.add(normSnapProf);
          return {
            ...entry,
            name: snapFound.name || entry.name,
            url: snapFound.url || entry.url,
            icon: snapFound.icon || entry.icon,
          };
        }
        return entry;
      }

      const resolvedStoredProf = resolveServerPwaProfileDirectory({
        profileDirectory: stored.profileDirectory ?? entry.profileDirectory,
        execLine: stored.execLine,
        rawFileName: stored.rawFileName,
        desktopPath: stored.desktopPath,
        icon: stored.icon,
      });
      const itemObj: PWAItem = {
        id: stored.id || entry.pwaId,
        name: stored.name || entry.name,
        url: stored.url || entry.url,
        icon: stored.icon || entry.icon,
        category: stored.category || 'Geral',
        group: stored.group || stored.category || 'Geral',
        folderId: stored.folderId ?? null,
        notes: stored.notes || '',
        rating: typeof stored.rating === 'number' ? stored.rating : stored.pinned ? 5 : 0,
        pinned: Boolean(stored.pinned || (stored.rating && stored.rating > 0)),
        temperature: stored.temperature ?? null,
        flags: stored.flags,
        profileDirectory: resolvedStoredProf,
        lastAccessedDate: stored.lastAccessedDate ?? null,
        accessLogs: stored.accessLogs || [],
        accessHistory: stored.accessHistory || [],
        accessCount: typeof stored.accessCount === 'number' ? stored.accessCount : 0,
        createdAt: stored.createdAt || session.createdAt,
      };
      itemsMeta[entry.pwaId] = itemObj;
      if (itemObj.group || itemObj.category) groupSet.add(itemObj.group || itemObj.category);
      if (itemObj.profileDirectory) profileSet.add(itemObj.profileDirectory);
      return {
        ...entry,
        name: itemObj.name,
        url: itemObj.url,
        icon: itemObj.icon,
      };
    });

    if (profileSet.size === 0) profileSet.add('Default');
    const chromeProfiles = Array.from(profileSet).map((dir) => {
      const match = rawProfiles.find((p) => p.directory === dir);
      return {
        name: match?.displayName || (dir === 'Default' ? 'Default (Principal)' : dir),
        directory: dir,
      };
    });

    return res.json({
      success: true,
      session: { ...session, items: syncedItems },
      itemsMeta,
      folders: db.folders || [],
      groups: Array.from(groupSet),
      chromeProfiles,
    });
  }
  return res.json({ success: true, session });
});

app.post('/api/work-sessions', async (req, res) => {
  try {
    const db = getDb();
    const { items: rawItems, pwaIds, openWindow = true } = req.body || {};

    let selectedItems: PWAItem[] = [];
    if (Array.isArray(rawItems) && rawItems.length > 0) {
      selectedItems = rawItems as PWAItem[];
    } else if (Array.isArray(pwaIds) && pwaIds.length > 0) {
      let cachedSnap: ReturnType<typeof buildUnifiedHubSnapshot> | undefined;
      selectedItems = pwaIds
        .map((id: string) => {
          if (db.pwas[id]) return db.pwas[id];
          if (!cachedSnap) cachedSnap = buildUnifiedHubSnapshot(db);
          return ensureServerPwa(db, id, cachedSnap);
        })
        .filter(Boolean) as unknown as PWAItem[];
    }

    const validation = validateSessionSingleProfile(selectedItems);
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        error: validation.error,
        profilesFound: validation.profilesFound,
      });
    }

    for (const it of selectedItems) {
      if (it?.id && !db.pwas[it.id]) {
        db.pwas[it.id] = {
          id: it.id,
          name: it.name,
          url: it.url,
          icon: it.icon,
          category: it.category || 'Geral',
          group: it.group || it.category || 'Geral',
          folderId: it.folderId ?? null,
          notes: it.notes || '',
          rating: it.rating ?? 0,
          pinned: Boolean(it.pinned),
          temperature: it.temperature ?? null,
          profileDirectory: it.profileDirectory || validation.profileDirectory,
          lastAccessedDate: it.lastAccessedDate ?? null,
          accessLogs: it.accessLogs,
          accessHistory: it.accessHistory,
          accessCount: it.accessCount || 0,
          createdAt: it.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      }
    }

    const resolvedProfile =
      process.platform === 'linux'
        ? resolveInstalledChromeProfileDirectory(validation.profileDirectory) || validation.profileDirectory
        : validation.profileDirectory;

    const session = createWorkSessionState(selectedItems, {
      profileOverride: resolvedProfile,
      startImmediately: selectedItems.length > 0,
    });
    if (!db.workSessions) db.workSessions = {};
    db.workSessions[session.id] = session;
    saveServerDb(db);

    const localPort = req.socket?.localPort || PORT;
    const workPagePath = `/?workSession=${encodeURIComponent(session.id)}&autostart=1`;
    const workPageUrl = `http://127.0.0.1:${localPort}${workPagePath}`;

    let launchedNative = false;
    if (openWindow && process.platform === 'linux') {
      const { hasChrome, installedChromePaths } = getLinuxLaunchCapability();
      if (hasChrome) {
        const hasExt = fs.existsSync(path.join(EXTENSION_DIR, 'manifest.json'));
        const cmds = buildWorkSessionChromeCommands({
          workPageUrl,
          profileDirectory: session.profileDirectory,
          extensionDir: hasExt ? EXTENSION_DIR : undefined,
          chromeBinaries: installedChromePaths.slice(0, 1),
        });
        if (cmds.length > 0) {
          launchedNative = await spawnLaunchCandidatesDirect(cmds.slice(0, 2), buildDesktopEnv(), 40);
        }
      }
    }

    broadcastHubEvent('work_session_updated', { session });
    return res.json({
      success: true,
      session,
      workPagePath,
      workPageUrl,
      launchedNative,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: (err as Error).message });
  }
});

app.post('/api/work-sessions/:id/bind-window', (req, res) => {
  const db = getDb();
  const id = String(req.params.id || '').trim();
  const existing = db.workSessions?.[id];
  if (!existing) {
    return res.status(404).json({ success: false, error: 'Sessão não encontrada.' });
  }
  const updated: WorkSession = {
    ...existing,
    windowId: typeof req.body?.windowId === 'number' ? req.body.windowId : existing.windowId,
    tabId: typeof req.body?.tabId === 'number' ? req.body.tabId : existing.tabId,
    updatedAt: new Date().toISOString(),
  };
  db.workSessions![id] = updated;
  saveServerDb(db);
  return res.json({ success: true, session: updated });
});

app.post('/api/work-sessions/:id/navigate', (req, res) => {
  const db = getDb();
  const id = String(req.params.id || '').trim();
  const existing = db.workSessions?.[id];
  if (!existing) {
    return res.status(404).json({ success: false, error: 'Sessão não encontrada.' });
  }
  const action = req.body?.action as 'start' | 'next' | 'prev' | 'jump' | 'list';
  const index = typeof req.body?.index === 'number' ? req.body.index : undefined;
  const nav = navigateWorkSession(existing, action || 'start', index);

  if (nav.targetItem) {
    const live = db.pwas[nav.targetItem.pwaId];
    if (live) {
      nav.targetItem = {
        ...nav.targetItem,
        name: live.name || nav.targetItem.name,
        url: live.url || nav.targetItem.url,
        icon: live.icon || nav.targetItem.icon,
      };
    }
  }

  db.workSessions![id] = nav.session;
  scheduleServerDbSave(db);
  broadcastHubEvent('work_session_updated', { session: nav.session });
  return res.json({
    success: true,
    session: nav.session,
    targetItem: nav.targetItem,
    changed: nav.changed,
    boundary: nav.boundary || null,
    boundaryMessage: nav.boundaryMessage || null,
  });
});

app.post('/api/work-sessions/:id/reorder', (req, res) => {
  const db = getDb();
  const id = String(req.params.id || '').trim();
  const existing = db.workSessions?.[id];
  if (!existing) {
    return res.status(404).json({ success: false, error: 'Sessão não encontrada.' });
  }
  if (existing.status === 'ended') {
    return res.status(409).json({ success: false, error: 'Sessão já encerrada.' });
  }

  const { fromIndex, toIndex, orderedPwaIds } = req.body || {};
  let result: { session: WorkSession; changed: boolean };
  if (Array.isArray(orderedPwaIds)) {
    result = reorderWorkSessionByPwaIds(existing, orderedPwaIds);
  } else if (typeof fromIndex === 'number' && typeof toIndex === 'number') {
    result = reorderWorkSessionItems(existing, fromIndex, toIndex);
  } else {
    return res.status(400).json({ success: false, error: 'Parâmetros de reordenação inválidos.' });
  }

  if (result.changed) {
    db.workSessions![id] = result.session;
    saveServerDb(db);
    broadcastHubEvent('work_session_updated', { session: result.session });
  }

  return res.json({
    success: true,
    changed: result.changed,
    session: result.session,
  });
});

app.post('/api/work-sessions/:id/record-navigation', (req, res) => {
  const db = getDb();
  const id = String(req.params.id || '').trim();
  const existing = db.workSessions?.[id];
  if (!existing) {
    return res.status(404).json({ success: false, error: 'Sessão não encontrada.' });
  }

  const { pwaId, index, ok, finalUrl, errorMessage, navToken, profileDirectory, forceFailure } = req.body || {};
  if (typeof profileDirectory === 'string' && profileDirectory.trim()) {
    const reqProf = resolveItemProfileDirectory({ profileDirectory });
    const sessionProf = resolveItemProfileDirectory({ profileDirectory: existing.profileDirectory });
    if (reqProf.toLowerCase() !== sessionProf.toLowerCase()) {
      return res.status(409).json({
        success: false,
        error: `Perfil incompatível com a sessão ativa (${sessionProf}).`,
      });
    }
  }

  const cleanNavToken = typeof navToken === 'string' && navToken.trim() ? navToken.trim() : undefined;
  if (cleanNavToken && existing.lastRecordedNavToken === cleanNavToken) {
    const matchedExisting =
      existing.items.find((it) => (pwaId ? it.pwaId === pwaId : false)) ||
      (typeof index === 'number' ? existing.items[index] : null) ||
      null;
    const existingItemState = matchedExisting ? db.pwas[matchedExisting.pwaId] || null : null;
    return res.json({
      success: true,
      deduped: true,
      session: existing,
      matchedItem: matchedExisting,
      markedAccessed: false,
      item: existingItemState,
    });
  }

  const now = new Date();
  const recorded = recordWorkSessionNavigation(existing, {
    pwaId,
    index: typeof index === 'number' ? index : undefined,
    ok: Boolean(ok),
    finalUrl: typeof finalUrl === 'string' ? finalUrl : undefined,
    errorMessage: typeof errorMessage === 'string' ? errorMessage : undefined,
    forceFailureStatus: Boolean(forceFailure),
    now,
  });
  if (!recorded.matchedItem) {
    return res.status(404).json({
      success: false,
      error: 'PWA informada não pertence a esta sessão.',
    });
  }

  db.workSessions![id] = {
    ...recorded.session,
    ...(cleanNavToken ? { lastRecordedNavToken: cleanNavToken } : {}),
  };

  let updatedPwa: ServerPWAState | null = null;
  if (recorded.shouldMarkAccessed && recorded.matchedItem) {
    const targetPwaId = recorded.matchedItem.pwaId;
    const stored = ensureServerPwa(db, targetPwaId);
    const today = getTodayString(now);
    const baseItem: PWAItem = {
      id: targetPwaId,
      name: stored?.name || recorded.matchedItem.name,
      url: stored?.url || recorded.matchedItem.url,
      category: stored?.category || 'Geral',
      group: stored?.group || stored?.category || 'Geral',
      notes: stored?.notes || '',
      lastAccessedDate: stored?.lastAccessedDate || null,
      accessLogs: stored?.accessLogs,
      accessHistory: stored?.accessHistory,
      accessCount: stored?.accessCount || 0,
      profileDirectory: stored?.profileDirectory || existing.profileDirectory,
      createdAt: stored?.createdAt || now.toISOString(),
    };

    const marked = markAsAccessed(baseItem, now, today);
    if (marked.lastAccessedDate) {
      recorded.matchedItem.lastVisitedAt = marked.lastAccessedDate;
    }
    if (marked.accessHistory && marked.accessHistory[0]) {
      marked.accessHistory[0] = {
        ...marked.accessHistory[0],
        visitedUrl: finalUrl || baseItem.url,
        profileDirectory: existing.profileDirectory,
      };
    }

    updatedPwa = {
      ...(stored || {}),
      id: targetPwaId,
      name: baseItem.name,
      url: baseItem.url,
      category: stored?.category || 'Geral',
      group: stored?.group || stored?.category || 'Geral',
      folderId: stored?.folderId ?? null,
      notes: stored?.notes || '',
      rating: stored?.rating ?? 0,
      pinned: Boolean(stored?.pinned),
      temperature: stored?.temperature ?? null,
      flags: stored?.flags,
      profileDirectory: stored?.profileDirectory || existing.profileDirectory,
      lastAccessedDate: marked.lastAccessedDate,
      accessLogs: marked.accessLogs,
      accessHistory: marked.accessHistory,
      accessCount: marked.accessCount,
      updatedAt: now.toISOString(),
    };
    db.pwas[targetPwaId] = updatedPwa;
  }

  saveServerDb(db);
  broadcastHubEvent('work_session_updated', { session: recorded.session, updatedPwa });
  if (updatedPwa) {
    broadcastHubEvent('pwa_updated', { id: updatedPwa.id, item: updatedPwa });
  }

  return res.json({
    success: true,
    session: recorded.session,
    matchedItem: recorded.matchedItem,
    markedAccessed: recorded.shouldMarkAccessed,
    item: updatedPwa,
  });
});

app.post('/api/work-sessions/:id/end', (req, res) => {
  const db = getDb();
  const id = String(req.params.id || '').trim();
  const existing = db.workSessions?.[id];
  if (!existing) {
    return res.status(404).json({ success: false, error: 'Sessão não encontrada.' });
  }
  const ended = endWorkSessionState(existing);
  db.workSessions![id] = ended;
  saveServerDb(db);
  broadcastHubEvent('work_session_updated', { session: ended });
  return res.json({ success: true, session: ended, keepPageOpen: true });
});

let activeHttpServer: http.Server | null = null;
let activeViteServer: ViteDevServer | null = null;
let serverStartPromise: Promise<http.Server> | null = null;
let isShuttingDown = false;

async function shutdownServerResources(): Promise<void> {
  if (pendingDbFlushTimer) {
    clearTimeout(pendingDbFlushTimer);
    pendingDbFlushTimer = null;
    if (inMemoryDb) {
      saveServerDb(inMemoryDb);
    }
  }

  for (const client of sseClients) {
    try {
      client.end();
    } catch {
      // ignore closed SSE streams
    }
  }
  sseClients.clear();

  // Release the TCP listening port immediately before tearing down Vite/daemons
  if (activeHttpServer) {
    const srv = activeHttpServer;
    activeHttpServer = null;
    try {
      srv.closeIdleConnections?.();
    } catch {
      // ignore
    }
    if (srv.listening) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => resolve(), 1000);
        try {
          srv.closeAllConnections?.();
          srv.close(() => {
            clearTimeout(timer);
            resolve();
          });
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }
  }

  if (x11DaemonProc) {
    const proc = x11DaemonProc;
    x11DaemonProc = null;
    x11DaemonState = 'idle';
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }

  if (activeViteServer) {
    const vite = activeViteServer;
    activeViteServer = null;
    try {
      await Promise.race([
        vite.close(),
        new Promise<void>((resolve) => setTimeout(resolve, 1000)),
      ]);
    } catch {
      // ignore close errors
    }
  }
}

let shutdownSignalsRegistered = false;
function registerGracefulShutdownSignals() {
  if (shutdownSignalsRegistered) return;
  shutdownSignalsRegistered = true;

  const handleSignal = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`Encerrando HubPWA (${signal})...`);
    if (activeHttpServer) {
      try {
        activeHttpServer.closeAllConnections?.();
      } catch {
        // ignore
      }
    }
    shutdownServerResources()
      .catch(() => {})
      .finally(() => {
        process.exit(0);
      });
  };

  process.once('SIGINT', () => handleSignal('SIGINT'));
  process.once('SIGTERM', () => handleSignal('SIGTERM'));
  process.once('SIGHUP', () => handleSignal('SIGHUP'));
  process.once('SIGQUIT', () => handleSignal('SIGQUIT'));
  process.once('SIGUSR2', () => handleSignal('SIGUSR2'));
  process.on('exit', () => {
    if (activeHttpServer) {
      try {
        activeHttpServer.closeAllConnections?.();
        activeHttpServer.close();
      } catch {
        // ignore
      }
    }
    if (x11DaemonProc) {
      try {
        x11DaemonProc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  });
}

function findListeningPidsOnPort(port: number): number[] {
  if (process.platform !== 'linux') return [];
  const pids = new Set<number>();
  try {
    const out = execSync(`ss -ltnp 'sport = :${port}' 2>/dev/null || true`, {
      encoding: 'utf-8',
      timeout: 1500,
    });
    for (const match of out.matchAll(/pid=(\d+)/g)) {
      const pid = Number(match[1]);
      if (Number.isInteger(pid) && pid > 1) pids.add(pid);
    }
  } catch {
    // ignore ss failure
  }
  if (pids.size === 0) {
    try {
      const out = execSync(`lsof -t -iTCP:${port} -sTCP:LISTEN 2>/dev/null || true`, {
        encoding: 'utf-8',
        timeout: 1500,
      });
      for (const line of out.split(/\s+/)) {
        const pid = Number(line.trim());
        if (Number.isInteger(pid) && pid > 1) pids.add(pid);
      }
    } catch {
      // ignore lsof failure
    }
  }
  return Array.from(pids);
}

function isSameWorkspaceHubServerPid(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) {
    return false;
  }
  try {
    const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0+/g, ' ');
    const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
    return cmdline.includes('server.ts') && path.resolve(cwd) === path.resolve(__dirname);
  } catch {
    return false;
  }
}

async function reclaimStaleHubServerOnPort(port: number): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  const listeningPids = findListeningPidsOnPort(port).filter(isSameWorkspaceHubServerPid);
  if (listeningPids.length === 0) return false;

  console.warn(
    `Detectado processo anterior do HubPWA ocupando a porta ${port} (PID: ${listeningPids.join(', ')}). Solicitando encerramento...`
  );
  for (const pid of listeningPids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // ignore ESRCH
    }
  }

  // Wait up to 1400ms for graceful socket release, then force-kill if still stuck
  for (let i = 0; i < 14; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const alive = listeningPids.some((pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
    if (!alive) return true;
    if (i === 10) {
      for (const pid of listeningPids) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // ignore
        }
      }
    }
  }
  return true;
}

async function listenWithRetry(
  httpServer: http.Server,
  port: number,
  maxAttempts: number = 6
): Promise<void> {
  let reclaimed = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          httpServer.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          httpServer.off('error', onError);
          resolve();
        };
        httpServer.once('error', onError);
        httpServer.once('listening', onListening);
        httpServer.listen(port, '0.0.0.0');
      });
      return;
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e.code === 'EADDRINUSE' && attempt < maxAttempts) {
        if (attempt >= 3 && !reclaimed) {
          reclaimed = await reclaimStaleHubServerOnPort(port);
          if (reclaimed) continue;
        }
        const delayMs = 200 * attempt;
        console.warn(
          `Porta ${port} ocupada durante reinicialização (tentativa ${attempt}/${maxAttempts}), aguardando ${delayMs}ms...`
        );
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
}

// Setup Vite middleware in dev or static files in production
async function startServer(): Promise<http.Server> {
  if (activeHttpServer?.listening) return activeHttpServer;
  if (serverStartPromise) return serverStartPromise;

  serverStartPromise = (async () => {
    registerGracefulShutdownSignals();
    const httpServer = http.createServer(app);
    activeHttpServer = httpServer;

    if (process.env.NODE_ENV === 'production') {
      app.use(express.static(path.resolve(__dirname, 'dist')));
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(__dirname, 'dist/index.html'));
      });
    } else {
      const hmrDisabled = process.env.DISABLE_HMR === 'true';
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: !hmrDisabled,
          ws: hmrDisabled ? false : { server: httpServer },
        },
        appType: 'spa',
      });
      activeViteServer = vite;
      app.use(vite.middlewares);
    }

    await listenWithRetry(httpServer, PORT);
    console.log(`Server running at http://0.0.0.0:${PORT}`);

    if (process.platform === 'linux') {
      ensureX11SnapshotDaemon();
      setTimeout(() => {
        try {
          scanLocalPWAsWithStats();
          getDiscoveredChromeProfiles();
        } catch {}
      }, 50);
    }

    return httpServer;
  })();

  try {
    return await serverStartPromise;
  } catch (err) {
    serverStartPromise = null;
    await shutdownServerResources();
    throw err;
  }
}

if (process.env.HUBPWA_NO_LISTEN !== '1') {
  startServer().catch((err) => {
    console.error('Falha crítica ao iniciar servidor HubPWA:', err);
    process.exit(1);
  });
}


