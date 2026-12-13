import {
  extractProfileDirectoryFromExecLine,
  normalizeChromeProfileInput,
  replaceProfileDirectoryFlag,
} from './pwaLogic.ts';

export const PWA_WINDOW_WIDTH = 539;
export const PWA_WINDOW_HEIGHT = 993;
export const DEFAULT_HUB_PORT = 3030;

export function resolveServerPort(
  argv: string[] = process.argv,
  env: Record<string, string | undefined> = process.env
): number {
  const portFlagIdx = argv.indexOf('--port');
  if (portFlagIdx !== -1 && argv[portFlagIdx + 1]) {
    const cliPort = Number(argv[portFlagIdx + 1]);
    if (Number.isInteger(cliPort) && cliPort > 0 && cliPort <= 65535) {
      return cliPort;
    }
  }
  const inlinePortArg = argv.find((arg) => /^--port=\d+$/i.test(arg));
  if (inlinePortArg) {
    const cliPort = Number(inlinePortArg.split('=')[1]);
    if (Number.isInteger(cliPort) && cliPort > 0 && cliPort <= 65535) {
      return cliPort;
    }
  }
  const envPort = Number(env.PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) {
    return envPort;
  }
  return DEFAULT_HUB_PORT;
}

/**
 * The Chrome process in an existing Wayland session can ignore --window-size
 * when opening an URL-based clone in the same profile. Installed PWAs with
 * app IDs must keep their original launch path.
 */
export function shouldUseWaylandCloneBridge(
  item: { clonedFromId?: string; appId?: string; url?: string },
  env: { XDG_SESSION_TYPE?: string; WAYLAND_DISPLAY?: string }
): boolean {
  const session = (env.XDG_SESSION_TYPE || '').toLowerCase();
  const onWayland = session === 'wayland' || (session !== 'x11' && Boolean(env.WAYLAND_DISPLAY));
  return Boolean(
    onWayland &&
    typeof item.clonedFromId === 'string' &&
    item.clonedFromId.trim() &&
    !item.appId &&
    typeof item.url === 'string' &&
    /^https?:\/\//i.test(item.url.trim())
  );
}

export function getPopupWindowFeatures(
  width: number = PWA_WINDOW_WIDTH,
  height: number = PWA_WINDOW_HEIGHT
): string {
  return `popup=yes,width=${width},height=${height},menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes`;
}

export function normalizeLaunchUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (/^(?:javascript|data|vbscript|file):/i.test(trimmed)) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    const encoded = /\s/.test(trimmed) ? trimmed.replace(/\s+/g, '%20') : trimmed;
    try {
      const parsed = new URL(encoded);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return encoded;
      }
      return '';
    } catch {
      return /^https?:\/\/[^\s/$.?#].\S*$/i.test(encoded) ? encoded : '';
    }
  }
  if (/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#].*)?$/i.test(trimmed)) {
    return `http://${trimmed.replace(/\s+/g, '%20')}`;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return '';
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#].*)?$/i.test(trimmed)) {
    return `https://${trimmed.replace(/\s+/g, '%20')}`;
  }
  return '';
}

export function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeBase64Url(payload: string): string | null {
  if (!payload || !/^[A-Za-z0-9_-]+$/.test(payload)) return null;
  try {
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((payload.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function encodeLaunchBridgePayload(targetUrl: string): string | null {
  if (!/^https?:\/\//i.test((targetUrl || '').trim())) return null;
  return encodeBase64Url(targetUrl.trim());
}

export function decodeLaunchBridgePayload(payload: string): string | null {
  const decoded = decodeBase64Url(payload);
  if (!decoded) return null;
  const trimmed = decoded.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

export function buildLaunchBridgeUrl(
  targetUrl: string,
  origin: string,
  width: number = PWA_WINDOW_WIDTH,
  height: number = PWA_WINDOW_HEIGHT,
  windowTitle?: string
): string | null {
  const payload = encodeLaunchBridgePayload(targetUrl);
  if (!payload || !origin) return null;
  const cleanOrigin = origin.replace(/\/+$/g, '');
  const titleQuery =
    windowTitle && windowTitle.trim()
      ? `&t=${encodeBase64Url(windowTitle.trim())}`
      : '';
  return `${cleanOrigin}/api/launch-bridge/${payload}?w=${width}&h=${height}${titleQuery}`;
}

export function extractExecFromDesktopContent(content: string): string | null {
  if (!content) return null;
  const lines = content.split(/\r?\n/);
  let inDesktopEntry = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('[')) {
      inDesktopEntry = trimmed === '[Desktop Entry]';
      continue;
    }
    if (inDesktopEntry && /^Exec\s*=/i.test(trimmed)) {
      const value = trimmed.replace(/^Exec\s*=\s*/i, '').trim();
      return value || null;
    }
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^Exec\s*=/i.test(trimmed)) {
      const value = trimmed.replace(/^Exec\s*=\s*/i, '').trim();
      return value || null;
    }
  }

  return null;
}

export function isChromeExecCommand(execLine: string): boolean {
  return /(?:^|\/|\s|"|')(?:google-chrome(?:-stable|-beta|-unstable)?|chromium(?:-browser)?|chrome)(?:\s|"|'|$)/i.test(
    execLine
  );
}

export function extractProfileDirectoryArg(execLine?: string | null): string | null {
  return extractProfileDirectoryFromExecLine(execLine) ?? null;
}

export function sanitizeChromeExecForProfileAndApp(
  execLine: string,
  targetProfile?: string,
  fallbackUrl?: string,
  hasValidAppId: boolean = true
): string {
  const trimmed = (execLine || '').trim();
  if (!trimmed) return '';
  if (!isChromeExecCommand(trimmed)) {
    return trimmed;
  }

  const normalizedTarget = targetProfile ? normalizeChromeProfileInput(targetProfile) : '';
  const execProfile = extractProfileDirectoryArg(trimmed);
  const hasRawProfileFlag = /(?:^|\s)["']?--profile-directory=/i.test(trimmed);
  const profileMismatch = Boolean(
    normalizedTarget &&
    ((execProfile && normalizedTarget.toLowerCase() !== execProfile.toLowerCase()) ||
      (!execProfile && hasRawProfileFlag))
  );

  let updated = trimmed;

  if (
    hasRawProfileFlag &&
    normalizedTarget &&
    (profileMismatch ||
      /--profile-directory=(?:["'][^"']*["']|[^\s"']*\\|(?:profile|perfil)\s+\d+)/i.test(updated) ||
      /"--profile-directory=/i.test(updated))
  ) {
    updated = replaceProfileDirectoryFlag(updated, normalizedTarget);
  } else if (normalizedTarget && !hasRawProfileFlag) {
    updated = `${updated} --profile-directory="${normalizedTarget}"`;
  }

  const hasAppIdFlag = /--app-id=(?:"[^"]*"|'[^']*'|[^\s"']+)/i.test(updated);
  if (hasAppIdFlag && (profileMismatch || !hasValidAppId)) {
    const safeUrl = normalizeLaunchUrl(fallbackUrl) || (fallbackUrl || '').trim();
    if (!safeUrl) {
      return '';
    }
    updated = updated.replace(
      /--app-id=(?:"[^"]*"|'[^']*'|[^\s"']+)/i,
      `--app="${safeUrl}"`
    );
  }

  return updated.replace(/\s+/g, ' ').trim();
}

export function applyWindowSizeToChromeExec(
  execLine: string,
  width: number = PWA_WINDOW_WIDTH,
  height: number = PWA_WINDOW_HEIGHT,
  bridgeOrigin?: string,
  windowTitle?: string
): string {
  let sanitized = execLine
    .replace(/\s*%[uUfFdDnNickvm]/g, '')
    .replace(/\s*--window-size=(?:"[^"]*"|'[^']*'|\S+)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!sanitized) return '';
  if (!isChromeExecCommand(sanitized)) return sanitized;

  if (bridgeOrigin) {
    sanitized = sanitized.replace(
      /--app=(?:"([^"]+)"|'([^']+)'|([^\s"']+))/i,
      (full, q1, q2, q3) => {
        const rawUrl = q1 || q2 || q3 || '';
        const bridge = buildLaunchBridgeUrl(rawUrl, bridgeOrigin, width, height, windowTitle);
        return bridge ? `--app="${bridge}"` : full;
      }
    );
  }

  return `${sanitized} --window-size=${width},${height}`;
}

export interface LinuxLaunchCandidateOptions {
  desktopExecLine?: string | null;
  execLine?: string;
  desktopPath?: string;
  desktopPathExists?: boolean;
  rawFileName?: string;
  appId?: string;
  profileDirectory?: string;
  url?: string;
  windowTitle?: string;
  bridgeOrigin?: string;
  chromeBinaries?: string[];
  hasGtkLaunch: boolean;
  hasGio: boolean;
  hasChrome: boolean;
  homeApplicationsDir?: string;
  width?: number;
  height?: number;
}

export function buildLinuxLaunchCandidates(options: LinuxLaunchCandidateOptions): string[] {
  const {
    desktopExecLine,
    execLine,
    desktopPath,
    desktopPathExists = false,
    rawFileName,
    appId,
    profileDirectory,
    url,
    windowTitle,
    bridgeOrigin,
    chromeBinaries,
    hasGtkLaunch,
    hasGio,
    hasChrome,
    homeApplicationsDir = '$HOME/.local/share/applications',
    width = PWA_WINDOW_WIDTH,
    height = PWA_WINDOW_HEIGHT,
  } = options;

  const cleanProfile = profileDirectory ? normalizeChromeProfileInput(profileDirectory) : '';
  const profileArg = cleanProfile ? `--profile-directory="${cleanProfile}"` : '';
  const sizeArg = `--window-size=${width},${height}`;
  const normalizedUrl = normalizeLaunchUrl(url) || (typeof url === 'string' ? url.trim() : '');
  const candidates: string[] = [];
  const seen = new Set<string>();

  const bins =
    Array.isArray(chromeBinaries) && chromeBinaries.length > 0
      ? chromeBinaries
      : ['google-chrome', 'google-chrome-stable', 'chromium-browser', 'chromium', 'chrome'];

  const pushUnique = (cmd: string) => {
    const normalized = cmd.trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    candidates.push(normalized);
  };

  // Detect whether native .desktop belongs to a DIFFERENT Chrome profile than requested
  const desktopProfile = extractProfileDirectoryArg(desktopExecLine);
  const desktopProfileMatches =
    !cleanProfile || !desktopProfile || cleanProfile.toLowerCase() === desktopProfile.toLowerCase();

  // 1. Prefer Chrome Exec parsed from the .desktop file (repaired if profile/appId conflicts)
  if (desktopExecLine) {
    const preparedDesktopExec = sanitizeChromeExecForProfileAndApp(
      desktopExecLine,
      cleanProfile || undefined,
      normalizedUrl,
      Boolean(appId) && desktopProfileMatches
    );
    const sizedDesktopExec = preparedDesktopExec
      ? applyWindowSizeToChromeExec(preparedDesktopExec, width, height, bridgeOrigin, windowTitle)
      : '';
    if (sizedDesktopExec) {
      pushUnique(`${sizedDesktopExec} 2>/dev/null`);
    }
  }

  // 2. Direct saved execLine (repaired if profile/appId conflicts)
  if (execLine) {
    const preparedExec = sanitizeChromeExecForProfileAndApp(
      execLine,
      cleanProfile || undefined,
      normalizedUrl,
      Boolean(appId)
    );
    const sizedExec = preparedExec
      ? applyWindowSizeToChromeExec(preparedExec, width, height, bridgeOrigin, windowTitle)
      : '';
    if (sizedExec) {
      pushUnique(`${sizedExec} 2>/dev/null`);
    }
  }

  // 3. App-ID with Profile and explicit --window-size
  if (appId && hasChrome && desktopProfileMatches) {
    for (const bin of bins) {
      pushUnique(`${bin} ${profileArg} --app-id="${appId}" ${sizeArg} 2>/dev/null`.replace(/\s+/g, ' '));
    }
  }

  // 4. URL App Mode with Profile (clones, profile-reassigned PWAs & URL PWAs)
  if (normalizedUrl && hasChrome) {
    const appTarget =
      (bridgeOrigin && buildLaunchBridgeUrl(normalizedUrl, bridgeOrigin, width, height, windowTitle)) ||
      normalizedUrl;
    for (const bin of bins) {
      pushUnique(`${bin} ${profileArg} --app="${appTarget}" ${sizeArg} 2>/dev/null`.replace(/\s+/g, ' '));
    }
  }

  // 5. Fallback to native .desktop launchers only when .desktop profile does not conflict
  if (desktopProfileMatches) {
    if (desktopPath && desktopPathExists) {
      const baseName = desktopPath.replace(/^.*\//, '').replace(/\.desktop$/i, '');
      if (hasGio) pushUnique(`gio launch "${desktopPath}" 2>/dev/null`);
      if (hasGtkLaunch && baseName) pushUnique(`gtk-launch "${baseName}" 2>/dev/null`);
    }

    if (rawFileName) {
      const desktopName = rawFileName.replace(/\.desktop$/i, '');
      if (hasGtkLaunch) pushUnique(`gtk-launch "${desktopName}" 2>/dev/null`);
      if (hasGio) pushUnique(`gio launch "${homeApplicationsDir}/${rawFileName}" 2>/dev/null`);
    }
  }

  return candidates;
}

export const PWA_SAME_ITEM_COOLDOWN_MS = 1000;

/**
 * Prevents accidental double-clicks on the SAME PWA within `cooldownMs` while
 * never dropping intentional rapid clicks on DIFFERENT PWAs.
 */
export function tryAcquirePwaLaunchSlot(
  cooldownMap: Map<string, number>,
  itemKey: string,
  nowMs: number = Date.now(),
  cooldownMs: number = PWA_SAME_ITEM_COOLDOWN_MS
): boolean {
  if (!itemKey) return true;
  const lastItemTime = cooldownMap.get(itemKey) || 0;
  if (lastItemTime > 0 && nowMs - lastItemTime < cooldownMs) {
    return false;
  }
  cooldownMap.set(itemKey, nowMs);
  return true;
}

/**
 * Parses a simple launch command into `{ executable, args }` so Node.js can
 * `spawn(executable, args)` directly without paying for an intermediate `sh -c` fork.
 * Returns null if the command contains shell operators or variable expansions.
 */
export function parseDirectSpawnCommand(
  rawCommand: string
): { executable: string; args: string[] } | null {
  if (!rawCommand || typeof rawCommand !== 'string') return null;

  const cleaned = rawCommand
    .trim()
    .replace(/(?:\s+(?:\d*>\s*\/dev\/null|2>&1))+\s*$/g, '')
    .trim();
  if (!cleaned) return null;

  const tokens: string[] = [];
  let current = '';
  let hasToken = false;
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];

    if (escaped) {
      current += ch;
      hasToken = true;
      escaped = false;
      continue;
    }

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
        hasToken = true;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\') {
        const next = cleaned[i + 1];
        if (next === '"' || next === '\\') {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
        hasToken = true;
      } else if (ch === '$' || ch === '`') {
        return null;
      } else {
        current += ch;
        hasToken = true;
      }
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      hasToken = true;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }

    // Any unquoted shell operator/expansion falls back to sh -c
    if (ch === '|' || ch === '&' || ch === ';' || ch === '>' || ch === '<' || ch === '$' || ch === '`' || ch === '~') {
      return null;
    }

    current += ch;
    hasToken = true;
  }

  if (quote !== null || escaped) return null;
  if (hasToken) {
    tokens.push(current);
  }
  if (tokens.length === 0) return null;

  return {
    executable: tokens[0],
    args: tokens.slice(1),
  };
}

export interface WorkSessionChromeLaunchOptions {
  workPageUrl: string;
  profileDirectory?: string;
  extensionDir?: string;
  chromeBinaries?: string[];
  width?: number;
  height?: number;
}

/**
 * Builds direct Chrome command candidates for opening a dedicated Work Session browser window
 * in the exact Chrome profile, loading the unified HubPWA helper extension when present.
 */
export function buildWorkSessionChromeCommands(options: WorkSessionChromeLaunchOptions): string[] {
  const {
    workPageUrl,
    profileDirectory,
    extensionDir,
    chromeBinaries,
    width = 1120,
    height = 840,
  } = options;

  const cleanUrl = (workPageUrl || '').trim();
  if (!cleanUrl) return [];

  const bins =
    Array.isArray(chromeBinaries) && chromeBinaries.length > 0
      ? chromeBinaries
      : ['google-chrome', 'google-chrome-stable', 'chromium-browser', 'chromium', 'chrome'];

  const cleanProfile = (profileDirectory || '').trim();
  const profileArg = cleanProfile ? `--profile-directory="${cleanProfile}"` : '';
  const cleanExtDir = (extensionDir || '').trim();
  const extArg = cleanExtDir ? `--load-extension="${cleanExtDir}"` : '';
  const sizeArg = `--window-size=${width},${height}`;

  const candidates: string[] = [];
  const seen = new Set<string>();
  const push = (cmd: string) => {
    const normalized = cmd.replace(/\s+/g, ' ').trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    candidates.push(normalized);
  };

  for (const bin of bins) {
    if (extArg) {
      push(`${bin} ${profileArg} --new-window ${sizeArg} ${extArg} "${cleanUrl}" 2>/dev/null`);
    }
    push(`${bin} ${profileArg} --new-window ${sizeArg} "${cleanUrl}" 2>/dev/null`);
  }

  return candidates;
}

