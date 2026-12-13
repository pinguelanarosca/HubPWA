import type { PWAItem, ParsedDesktopApp } from '../types/pwa.ts';
import {
  extractProfileDirectoryFromExecLine,
  isAndroidOrRedroidApp,
  isChromeShortcutLocalCandidate,
  normalizeChromeProfileInput,
  resolveFaviconAtInsertion,
} from './pwaLogic.ts';

export type { ParsedDesktopApp };

// Known common web apps map for Chrome --app-id PWAs on Linux
const COMMON_APP_URLS: Record<string, { url: string; category: string }> = {
  gmail: { url: 'https://mail.google.com', category: 'Google Workspace' },
  'google agenda': { url: 'https://calendar.google.com', category: 'Google Workspace' },
  'google calendar': { url: 'https://calendar.google.com', category: 'Google Workspace' },
  'google drive': { url: 'https://drive.google.com', category: 'Google Workspace' },
  'google docs': { url: 'https://docs.google.com', category: 'Google Workspace' },
  'google sheets': { url: 'https://sheets.google.com', category: 'Google Workspace' },
  'google keep': { url: 'https://keep.google.com', category: 'Google Workspace' },
  'google meet': { url: 'https://meet.google.com', category: 'Google Workspace' },
  'google maps': { url: 'https://maps.google.com', category: 'Google Workspace' },
  'google fotos': { url: 'https://photos.google.com', category: 'Google Workspace' },
  'google photos': { url: 'https://photos.google.com', category: 'Google Workspace' },
  'google gemini': { url: 'https://gemini.google.com', category: 'IA & Assistentes' },
  gemini: { url: 'https://gemini.google.com', category: 'IA & Assistentes' },
  notion: { url: 'https://notion.so', category: 'Produtividade' },
  linear: { url: 'https://linear.app', category: 'Produtividade' },
  trello: { url: 'https://trello.com', category: 'Produtividade' },
  todoist: { url: 'https://todoist.com', category: 'Produtividade' },
  github: { url: 'https://github.com', category: 'Dev & Código' },
  vercel: { url: 'https://vercel.com', category: 'Dev & Código' },
  stackblitz: { url: 'https://stackblitz.com', category: 'Dev & Código' },
  excalidraw: { url: 'https://excalidraw.com', category: 'Dev & Código' },
  figma: { url: 'https://figma.com', category: 'Design & Criatividade' },
  canva: { url: 'https://canva.com', category: 'Design & Criatividade' },
  spotify: { url: 'https://open.spotify.com', category: 'Design & Criatividade' },
  youtube: { url: 'https://youtube.com', category: 'Design & Criatividade' },
  'youtube music': { url: 'https://music.youtube.com', category: 'Design & Criatividade' },
  slack: { url: 'https://slack.com', category: 'Comunicação' },
  discord: { url: 'https://discord.com', category: 'Comunicação' },
  'whatsapp web': { url: 'https://web.whatsapp.com', category: 'Comunicação' },
  whatsapp: { url: 'https://web.whatsapp.com', category: 'Comunicação' },
  'telegram web': { url: 'https://web.telegram.org', category: 'Comunicação' },
  telegram: { url: 'https://web.telegram.org', category: 'Comunicação' },
  chatgpt: { url: 'https://chatgpt.com', category: 'IA & Assistentes' },
  claude: { url: 'https://claude.ai', category: 'IA & Assistentes' },
  perplexity: { url: 'https://perplexity.ai', category: 'IA & Assistentes' },
  bitwarden: { url: 'https://vault.bitwarden.com', category: 'Ferramentas & Utilitários' },
  stripe: { url: 'https://dashboard.stripe.com', category: 'Finanças & Negócios' },
  'stripe dashboard': { url: 'https://dashboard.stripe.com', category: 'Finanças & Negócios' },
  wise: { url: 'https://wise.com', category: 'Finanças & Negócios' },
  nubank: { url: 'https://conta.nubank.com.br', category: 'Finanças & Negócios' },
};

/**
 * Maps standard XDG desktop entry categories to app categories
 */
export function mapDesktopCategory(categoriesStr: string): string {
  if (!categoriesStr) return 'Geral';
  const tokens = categoriesStr
    .toLowerCase()
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean);

  // Check high-specificity categories first
  if (tokens.some((t) => t === 'chat' || t === 'instantmessaging' || t === 'telephony' || t === 'email')) {
    return 'Comunicação';
  }
  if (tokens.some((t) => t === 'development' || t === 'programming' || t === 'ide' || t === 'texteditor')) {
    return 'Dev & Código';
  }
  if (tokens.some((t) => t === 'audiovideo' || t === 'audio' || t === 'video' || t === 'graphics' || t === 'player')) {
    return 'Design & Criatividade';
  }
  if (tokens.some((t) => t === 'office' || t === 'projectmanagement')) {
    return 'Produtividade';
  }
  if (tokens.some((t) => t === 'finance' || t === 'business')) {
    return 'Finanças & Negócios';
  }
  if (tokens.some((t) => t === 'utility' || t === 'settings' || t === 'security')) {
    return 'Ferramentas & Utilitários';
  }
  if (tokens.some((t) => t === 'network' || t === 'webbrowser')) {
    return 'Web';
  }

  return 'Produtividade';
}

/**
 * Parses the raw text content of an Ubuntu .desktop file
 */
export function parseDesktopFile(content: string, fileName: string = ''): ParsedDesktopApp | null {
  const lines = content.split(/\r?\n/);
  const data: Record<string, string> = {};

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('[')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx !== -1) {
      const key = line.slice(0, eqIdx).trim();
      const value = line.slice(eqIdx + 1).trim();
      // Keep first or specific localized keys
      if (!data[key]) {
        data[key] = value;
      }
    }
  }

  // Name resolution
  let name = data['Name[pt_BR]'] || data['Name[pt]'] || data['Name'] || '';
  if (!name && fileName) {
    name = fileName.replace(/\.desktop$/i, '').replace(/^chrome-.*?-/, '');
  }
  name = name.trim();
  if (!name) return null;

  // Exec line resolution
  const execLine = data['Exec'] || '';
  const comment = data['Comment[pt_BR]'] || data['Comment'] || data['GenericName'] || '';
  const rawCategories = data['Categories'] || '';
  const icon = data['Icon'] || '';

  // Disregard Android and Redroid apps/shortcuts
  if (
    isAndroidOrRedroidApp({
      name,
      rawFileName: fileName,
      execLine,
      url: data['URL'] || '',
      notes: comment,
      category: rawCategories,
    })
  ) {
    return null;
  }

  let detectedUrl = '';
  let hasExactUrl = false;
  let appId: string | undefined = undefined;

  // 1. Direct URL= key in desktop entry
  if (data['URL']) {
    detectedUrl = data['URL'].trim();
    hasExactUrl = true;
  }

  // 2. Search for --app=https://... in Exec line
  if (!detectedUrl && execLine) {
    const appMatch = execLine.match(/--app=(?:["']([^"']+)["']|([^\s"']+))/i);
    if (appMatch) {
      detectedUrl = (appMatch[1] || appMatch[2] || '').trim();
      hasExactUrl = true;
    }
  }

  // 3. Search for direct https:// in Exec line
  if (!detectedUrl && execLine) {
    const httpMatch = execLine.match(/(https?:\/\/[^\s"']+)/i);
    if (httpMatch) {
      detectedUrl = httpMatch[1].trim();
      hasExactUrl = true;
    }
  }

  // 4. Extract --app-id=... and --profile-directory=... from Chrome Exec
  let profileDirectory: string | undefined = undefined;
  if (execLine) {
    const appIdMatch = execLine.match(/--app-id=([a-zA-Z0-9_-]+)/i);
    if (appIdMatch) {
      appId = appIdMatch[1];
    }
    profileDirectory = extractProfileDirectoryFromExecLine(execLine);
  }

  // Fallback: check filename and Chrome Icon key for Profile directory hint (e.g. chrome-f33...-Profile_5.desktop)
  if (!profileDirectory) {
    for (const hint of [fileName, icon]) {
      if (!hint) continue;
      const hintMatch = hint.match(/Profile[_\s-]?(\d+)|(Default)/i);
      if (hintMatch) {
        profileDirectory = hintMatch[2]
          ? 'Default'
          : normalizeChromeProfileInput(`Profile ${hintMatch[1]}`) || `Profile ${hintMatch[1]}`;
        break;
      }
    }
  }

  // 5. If no exact URL, look up in common apps map by name
  let category = mapDesktopCategory(rawCategories);
  const normalizedName = name.toLowerCase().replace(/[\-_]/g, ' ').trim();

  // 5. Check if name is already a valid domain (e.g. "03win.com", "13E.COM", "sub.domain.com")
  if (!detectedUrl) {
    const domainMatch = name.trim().match(/^[a-zA-Z0-9-]+\.[a-zA-Z0-9.-]+$/);
    if (domainMatch) {
      detectedUrl = `https://${name.trim().toLowerCase()}`;
      hasExactUrl = true;
    }
  }

  if (!detectedUrl) {
    for (const [key, known] of Object.entries(COMMON_APP_URLS)) {
      if (normalizedName === key || normalizedName.startsWith(key) || normalizedName.includes(key)) {
        detectedUrl = known.url;
        category = known.category;
        hasExactUrl = true;
        break;
      }
    }
  }

  // Fallback URL if still not detected: create clean domain suggestion
  if (!detectedUrl) {
    const sanitizedDomain = normalizedName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '');
    detectedUrl = `https://${sanitizedDomain || 'app'}.com`;
    hasExactUrl = false;
  }

  let resolvedIcon: string | undefined = undefined;
  if (icon && (icon.startsWith('http') || icon.startsWith('data:'))) {
    resolvedIcon = icon;
  } else if (icon) {
    if (isChromeShortcutLocalCandidate(icon) && hasExactUrl && detectedUrl) {
      resolvedIcon = resolveFaviconAtInsertion(detectedUrl, undefined, name);
    } else {
      const urlQuery = detectedUrl ? `&url=${encodeURIComponent(detectedUrl)}` : '';
      if (icon.startsWith('/')) {
        resolvedIcon = `/api/icon?path=${encodeURIComponent(icon)}${urlQuery}`;
      } else {
        resolvedIcon = `/api/icon?name=${encodeURIComponent(icon)}${urlQuery}`;
      }
    }
  } else if (detectedUrl) {
    resolvedIcon = resolveFaviconAtInsertion(detectedUrl, undefined, name);
  }

  // Generate stable ID based on appId, rawFileName or URL + Profile
  const stableSeed = appId || fileName || `${detectedUrl}_${profileDirectory || 'default'}`;
  const stableId = `pwa_${stableSeed.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  return {
    id: stableId,
    name,
    url: detectedUrl,
    category,
    notes: comment ? `${comment}` : '',
    icon: resolvedIcon,
    rawFileName: fileName,
    hasExactUrl,
    appId,
    profileDirectory,
    execLine,
  };
}

/**
 * Converts a list of ParsedDesktopApp into PWAItem objects
 */
export function convertParsedToPWAs(parsedList: ParsedDesktopApp[]): PWAItem[] {
  return parsedList
    .filter((parsed) => !isAndroidOrRedroidApp(parsed))
    .map((parsed) => ({
    id: parsed.id,
    name: parsed.name,
    url: parsed.url,
    category: parsed.category,
    notes: parsed.notes,
    icon: parsed.icon,
    rawFileName: parsed.rawFileName,
    appId: parsed.appId,
    profileDirectory: parsed.profileDirectory,
    execLine: parsed.execLine,
    desktopPath: parsed.desktopPath,
    aliases: parsed.aliases,
    mergedNames: parsed.mergedNames,
    mergedDesktopFiles: parsed.mergedDesktopFiles,
    alternateDesktopPaths: parsed.alternateDesktopPaths,
    isPossibleDuplicate: parsed.isPossibleDuplicate,
    possibleDuplicateReason: parsed.possibleDuplicateReason,
    duplicateCandidateId: parsed.duplicateCandidateId,
    iconHash: parsed.iconHash,
    lastAccessedDate: null,
    accessCount: 0,
    pinned: false,
    createdAt: new Date().toISOString(),
  }));
}
