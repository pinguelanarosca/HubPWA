import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveItemProfileDirectory,
  validateSessionSingleProfile,
  createWorkSessionState,
  navigateWorkSession,
  recordWorkSessionNavigation,
  endWorkSessionState,
  getWorkSessionProgress,
  getTemperatureDisplay,
  syncItemEditsIntoSession,
} from './workSessionLogic';
import { buildWorkSessionChromeCommands } from './launchConfig';
import { PWAItem } from '../types/pwa';

function makeItem(overrides: Partial<PWAItem> & { id: string; name: string }): PWAItem {
  return {
    url: overrides.url || `https://${overrides.id}.example.com`,
    category: overrides.category || 'Geral',
    group: overrides.group || 'Geral',
    notes: overrides.notes || '',
    lastAccessedDate: overrides.lastAccessedDate ?? null,
    accessCount: overrides.accessCount ?? 0,
    profileDirectory: overrides.profileDirectory,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('resolveItemProfileDirectory defaults to Default and normalizes Profile inputs', () => {
  assert.equal(resolveItemProfileDirectory({}), 'Default');
  assert.equal(resolveItemProfileDirectory({ profileDirectory: 'Profile 5' }), 'Profile 5');
  assert.equal(resolveItemProfileDirectory({ profileDirectory: '5' }), 'Profile 5');
});

test('validateSessionSingleProfile allows multiple PWAs from same Chrome profile and rejects mixed profiles', () => {
  const emptyRes = validateSessionSingleProfile([]);
  assert.equal(emptyRes.valid, false);

  const sameProfile = [
    makeItem({ id: 'a', name: 'A', profileDirectory: 'Profile 3' }),
    makeItem({ id: 'b', name: 'B', profileDirectory: 'Profile 3' }),
  ];
  const validRes = validateSessionSingleProfile(sameProfile);
  assert.equal(validRes.valid, true);
  assert.equal(validRes.profileDirectory, 'Profile 3');

  const mixedProfile = [
    makeItem({ id: 'a', name: 'A', profileDirectory: 'Profile 3' }),
    makeItem({ id: 'b', name: 'B', profileDirectory: 'Profile 5' }),
  ];
  const invalidRes = validateSessionSingleProfile(mixedProfile);
  assert.equal(invalidRes.valid, false);
  assert.deepEqual(invalidRes.profilesFound, ['Profile 3', 'Profile 5']);
  assert.match(invalidRes.error || '', /apenas um perfil/i);
});

test('WorkSession queue navigation transitions start, jump, next, prev, list without losing position', () => {
  const items = [
    makeItem({ id: 'p1', name: 'Site 1', profileDirectory: 'Profile 2' }),
    makeItem({ id: 'p2', name: 'Site 2', profileDirectory: 'Profile 2' }),
    makeItem({ id: 'p3', name: 'Site 3', profileDirectory: 'Profile 2' }),
  ];
  let ws = createWorkSessionState(items, { id: 'ws_test_1' });
  assert.equal(ws.viewMode, 'list');
  assert.equal(ws.currentIndex, -1);
  assert.equal(getWorkSessionProgress(ws).counterLabel, '0/3');

  // Jump directly to item 2 (index 1)
  let nav = navigateWorkSession(ws, 'jump', 1);
  ws = nav.session;
  assert.equal(ws.viewMode, 'navigating');
  assert.equal(ws.currentIndex, 1);
  assert.equal(nav.targetItem?.pwaId, 'p2');
  assert.equal(getWorkSessionProgress(ws).counterLabel, '2/3');

  // Next -> index 2
  nav = navigateWorkSession(ws, 'next');
  ws = nav.session;
  assert.equal(ws.currentIndex, 2);
  assert.equal(getWorkSessionProgress(ws).counterLabel, '3/3');

  // Next at end clamps at last item
  nav = navigateWorkSession(ws, 'next');
  ws = nav.session;
  assert.equal(ws.currentIndex, 2);

  // Return to list keeps currentIndex intact
  nav = navigateWorkSession(ws, 'list');
  ws = nav.session;
  assert.equal(ws.viewMode, 'list');
  assert.equal(ws.currentIndex, 2);

  // Resume with 'start' keeps position 2
  nav = navigateWorkSession(ws, 'start');
  ws = nav.session;
  assert.equal(ws.viewMode, 'navigating');
  assert.equal(ws.currentIndex, 2);

  // Prev -> index 1 -> index 0
  ws = navigateWorkSession(ws, 'prev').session;
  assert.equal(ws.currentIndex, 1);
  ws = navigateWorkSession(ws, 'prev').session;
  assert.equal(ws.currentIndex, 0);
});

test('recordWorkSessionNavigation marks accessed ONLY when ok === true and handles redirects', () => {
  const items = [
    makeItem({ id: 'p1', name: 'Site 1', url: 'https://orig1.example.com', profileDirectory: 'Profile 4' }),
    makeItem({ id: 'p2', name: 'Site 2', url: 'https://orig2.example.com', profileDirectory: 'Profile 4' }),
  ];
  let ws = createWorkSessionState(items, { id: 'ws_rec_1' });
  ws = navigateWorkSession(ws, 'start').session;

  // Failed navigation: must NOT set shouldMarkAccessed
  const failed = recordWorkSessionNavigation(ws, {
    pwaId: 'p1',
    ok: false,
    errorMessage: 'net::ERR_NAME_NOT_RESOLVED',
  });
  assert.equal(failed.shouldMarkAccessed, false);
  assert.equal(failed.matchedItem?.status, 'failed');
  assert.equal(getWorkSessionProgress(failed.session).accessedCount, 0);

  // Effective navigation with redirect URL preserves original PWA id and profile
  const succeeded = recordWorkSessionNavigation(failed.session, {
    pwaId: 'p1',
    ok: true,
    finalUrl: 'https://redirected.example.com/lobby',
  });
  assert.equal(succeeded.shouldMarkAccessed, true);
  assert.equal(succeeded.matchedItem?.pwaId, 'p1');
  assert.equal(succeeded.matchedItem?.profileDirectory, 'Profile 4');
  assert.equal(succeeded.matchedItem?.status, 'accessed');
  assert.equal(succeeded.matchedItem?.lastVisitedUrl, 'https://redirected.example.com/lobby');
  assert.equal(getWorkSessionProgress(succeeded.session).accessedCount, 1);
});

test('endWorkSessionState ends session and preserves currentIndex, syncItemEditsIntoSession never changes session profile', () => {
  const items = [makeItem({ id: 'p1', name: 'Old Name', profileDirectory: 'Profile 1' })];
  const ws = navigateWorkSession(createWorkSessionState(items, { id: 'ws_end' }), 'start').session;

  const synced = syncItemEditsIntoSession(ws, { id: 'p1', name: 'New Name', url: 'https://new.example.com' });
  assert.equal(synced.items[0].name, 'New Name');
  assert.equal(synced.items[0].url, 'https://new.example.com');
  assert.equal(synced.profileDirectory, 'Profile 1');

  const ended = endWorkSessionState(synced);
  assert.equal(ended.status, 'ended');
  assert.equal(ended.currentIndex, 0);
});

test('getTemperatureDisplay and buildWorkSessionChromeCommands generate expected values', () => {
  assert.equal(getTemperatureDisplay('hot')?.label, 'Quente');
  assert.equal(getTemperatureDisplay('warm')?.label, 'Morno');
  assert.equal(getTemperatureDisplay('cold')?.label, 'Frio');
  assert.equal(getTemperatureDisplay(null), null);

  const cmds = buildWorkSessionChromeCommands({
    workPageUrl: 'http://127.0.0.1:3030/?workSession=ws_123',
    profileDirectory: 'Profile 5',
    extensionDir: '/app/extension',
    chromeBinaries: ['/usr/bin/google-chrome'],
  });
  assert.equal(cmds.length, 2);
  assert.ok(cmds[0].startsWith('/usr/bin/google-chrome'));
  assert.ok(cmds[0].includes('--new-window'));
  assert.ok(cmds[0].includes('--profile-directory="Profile 5"'));
  assert.ok(cmds[0].includes('--load-extension="/app/extension"'));
  assert.ok(cmds[0].includes('http://127.0.0.1:3030/?workSession=ws_123'));
});

test('WorkSession failure preserves lastError without marking accessed and ended sessions block further navigation', () => {
  const items = [
    makeItem({ id: 'p1', name: 'Site 1', profileDirectory: 'Profile 2' }),
    makeItem({ id: 'p2', name: 'Site 2', profileDirectory: 'Profile 2' }),
  ];
  let ws = createWorkSessionState(items, { id: 'ws_err_clamp' });
  ws = navigateWorkSession(ws, 'start').session;
  assert.equal(ws.currentIndex, 0);

  // prev at 0 stays at 0 and reports start boundary
  const prevAtZero = navigateWorkSession(ws, 'prev');
  assert.equal(prevAtZero.session.currentIndex, 0);
  assert.equal(prevAtZero.changed, false);
  assert.equal(prevAtZero.boundary, 'start');
  assert.ok(prevAtZero.boundaryMessage);

  // advancing to end then calling next reports end boundary
  const atLast = navigateWorkSession(prevAtZero.session, 'next').session;
  const nextAtEnd = navigateWorkSession(atLast, 'next');
  assert.equal(nextAtEnd.session.currentIndex, 1);
  assert.equal(nextAtEnd.changed, false);
  assert.equal(nextAtEnd.boundary, 'end');
  assert.ok(nextAtEnd.boundaryMessage);

  // mismatched pwaId must NEVER fall back to index and alter another PWA
  const foreignRec = recordWorkSessionNavigation(atLast, {
    pwaId: 'foreign_other_profile_pwa',
    index: 0,
    ok: true,
  });
  assert.equal(foreignRec.matchedItem, null);
  assert.equal(foreignRec.shouldMarkAccessed, false);

  const failed = recordWorkSessionNavigation(prevAtZero.session, {
    pwaId: 'p1',
    ok: false,
    errorMessage: 'Pop-up bloqueado pelo navegador',
  });
  assert.equal(failed.shouldMarkAccessed, false);
  assert.equal(failed.matchedItem?.status, 'failed');
  assert.equal(failed.matchedItem?.lastError, 'Pop-up bloqueado pelo navegador');

  const ended = endWorkSessionState(failed.session);
  const afterEnd = navigateWorkSession(ended, 'next');
  assert.equal(afterEnd.changed, false);
  assert.equal(afterEnd.targetItem, null);
});
