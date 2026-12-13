import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDesktopFile, mapDesktopCategory, convertParsedToPWAs } from './desktopParser';

test('parseDesktopFile correctly parses Chrome PWA with --app URL', () => {
  const content = `
[Desktop Entry]
Version=1.0
Terminal=false
Type=Application
Name=WhatsApp Web
Exec=/opt/google/chrome/google-chrome --profile-directory=Default --app=https://web.whatsapp.com/
Icon=chrome-hnpfjngllnobngcgfapefoaidbinmjnm-Default
StartupWMClass=crx_hnpfjngllnobngcgfapefoaidbinmjnm
Comment=Mensagens e chamadas no navegador
Categories=Network;Chat;
  `;

  const parsed = parseDesktopFile(content, 'chrome-whatsapp.desktop');
  assert.ok(parsed);
  assert.equal(parsed.name, 'WhatsApp Web');
  assert.equal(parsed.url, 'https://web.whatsapp.com/');
  assert.equal(parsed.hasExactUrl, true);
  assert.equal(parsed.category, 'Comunicação');
  assert.match(parsed.notes, /Mensagens e chamadas/);
});

test('parseDesktopFile resolves Chrome --app-id for known apps', () => {
  const content = `
[Desktop Entry]
Version=1.0
Terminal=false
Type=Application
Name=Notion
Exec=/opt/google/chrome/google-chrome --profile-directory=Default --app-id=cifhbcnohmdccbgoicgdjpfamggdegmo
Icon=chrome-cifhbcnohmdccbgoicgdjpfamggdegmo-Default
StartupWMClass=crx_cifhbcnohmdccbgoicgdjpfamggdegmo
Comment=Notion Workspace
Categories=Office;
  `;

  const parsed = parseDesktopFile(content, 'chrome-notion.desktop');
  assert.ok(parsed);
  assert.equal(parsed.name, 'Notion');
  assert.equal(parsed.url, 'https://notion.so');
  assert.equal(parsed.appId, 'cifhbcnohmdccbgoicgdjpfamggdegmo');
  assert.equal(parsed.hasExactUrl, true);
  assert.equal(parsed.category, 'Produtividade');
});

test('parseDesktopFile parses desktop file with URL field and localized name', () => {
  const content = `
[Desktop Entry]
Version=1.0
Type=Application
Name=GitHub Code
Name[pt_BR]=GitHub Repositórios
URL=https://github.com
Comment[pt_BR]=Acompanhamento de repositórios
Categories=Development;
  `;

  const parsed = parseDesktopFile(content, 'github.desktop');
  assert.ok(parsed);
  assert.equal(parsed.name, 'GitHub Repositórios');
  assert.equal(parsed.url, 'https://github.com');
  assert.equal(parsed.category, 'Dev & Código');
  assert.equal(parsed.hasExactUrl, true);
});

test('convertParsedToPWAs turns parsed items into valid PWAItems with daily pending state', () => {
  const parsed = parseDesktopFile(`
[Desktop Entry]
Name=Linear
Exec=google-chrome --app=https://linear.app
Categories=Office;
  `);

  assert.ok(parsed);
  const pwas = convertParsedToPWAs([parsed]);
  assert.equal(pwas.length, 1);
  assert.equal(pwas[0].name, 'Linear');
  assert.equal(pwas[0].url, 'https://linear.app');
  assert.equal(pwas[0].lastAccessedDate, null);
  assert.equal(pwas[0].accessCount, 0);
});

test('mapDesktopCategory maps XDG categories correctly', () => {
  assert.equal(mapDesktopCategory('Development;IDE;'), 'Dev & Código');
  assert.equal(mapDesktopCategory('Office;Finance;'), 'Produtividade');
  assert.equal(mapDesktopCategory('AudioVideo;Player;'), 'Design & Criatividade');
  assert.equal(mapDesktopCategory('Network;Chat;'), 'Comunicação');
});

test('parseDesktopFile upgrades Chrome shortcut monogram Icon=chrome-*-Profile_N to domain proxy matching edit modal', () => {
  const content = `
[Desktop Entry]
Version=1.0
Type=Application
Name=AA222.BET
Exec=/opt/google/chrome/google-chrome --profile-directory="Profile 5" --app=https://aa222.bet
Icon=chrome-abcdefabcdefabcdefabcdefabcdefab-Profile_5
Categories=Network;
  `;

  const parsed = parseDesktopFile(content, 'chrome-abcdef-Profile_5.desktop');
  assert.ok(parsed);
  assert.equal(parsed.profileDirectory, 'Profile 5');
  assert.equal(parsed.icon, '/api/icon?domain=aa222.bet&name=AA222.BET');
});

test('parseDesktopFile never truncates Profile 5 to phantom "Profile" across escaped, unquoted, or whole-quoted Exec flags', () => {
  const escaped = parseDesktopFile(
    `[Desktop Entry]
Name=Escaped P5
Exec=/opt/google/chrome/google-chrome --profile-directory=Profile\\ 5 --app-id=aaaabbbbccccdddd
Icon=chrome-aaaabbbbccccdddd-Profile_5`,
    'chrome-aaaabbbbccccdddd-Profile_5.desktop'
  );
  assert.ok(escaped);
  assert.equal(escaped.profileDirectory, 'Profile 5');

  const unquoted = parseDesktopFile(
    `[Desktop Entry]
Name=Unquoted P5
Exec=/opt/google/chrome/google-chrome --profile-directory=Profile 5 --app=https://p5unquoted.test
Icon=web-browser`,
    'custom-unquoted.desktop'
  );
  assert.ok(unquoted);
  assert.equal(unquoted.profileDirectory, 'Profile 5');

  const wholeQuoted = parseDesktopFile(
    `[Desktop Entry]
Name=Whole Quoted P5
Exec=/opt/google/chrome/google-chrome "--profile-directory=Profile 5" --app=https://p5whole.test`,
    'custom-whole.desktop'
  );
  assert.ok(wholeQuoted);
  assert.equal(wholeQuoted.profileDirectory, 'Profile 5');

  const truncatedWithIconFallback = parseDesktopFile(
    `[Desktop Entry]
Name=Icon Fallback P5
Exec=/opt/google/chrome/google-chrome --profile-directory=Profile --app=https://p5icon.test
Icon=chrome-zzzzzzzzzzzzzzzz-Profile_5`,
    'custom-launcher.desktop'
  );
  assert.ok(truncatedWithIconFallback);
  assert.equal(truncatedWithIconFallback.profileDirectory, 'Profile 5');
});

