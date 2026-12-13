import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { AddressInfo } from 'node:net';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpwa-int-'));
const tmpStateFile = path.join(tmpDir, 'hubpwa_state.json');

process.env.HUBPWA_NO_LISTEN = '1';
process.env.HUBPWA_STATE_FILE = tmpStateFile;

const { app } = await import('../server');

let server: ReturnType<typeof app.listen>;
let baseUrl = '';

test.before(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Integration: WorkSession lifecycle, access recording (ok vs fail), PATCH live sync, ExtensionConfig & SSE', async () => {
  const testItems = [
    {
      id: 'int_pwa_1',
      name: 'Cassino A',
      url: 'https://cassinoa.example.com',
      category: 'Jogos',
      group: 'Jogos',
      notes: '',
      profileDirectory: 'Profile 5',
      lastAccessedDate: null,
      accessCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'int_pwa_2',
      name: 'Cassino B',
      url: 'https://cassinob.example.com',
      category: 'Jogos',
      group: 'Jogos',
      notes: '',
      profileDirectory: 'Profile 5',
      lastAccessedDate: null,
      accessCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'int_pwa_other_prof',
      name: 'Cassino Outro Perfil',
      url: 'https://other.example.com',
      category: 'Jogos',
      group: 'Jogos',
      notes: '',
      profileDirectory: 'Profile 2',
      lastAccessedDate: null,
      accessCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];

  // 1. Seed initial state
  const stateRes = await fetch(`${baseUrl}/api/pwas/state`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: testItems }),
  });
  assert.equal(stateRes.status, 200);

  // 2. Mixed-profile work session MUST be rejected (single-profile enforcement)
  const badWsRes = await fetch(`${baseUrl}/api/work-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pwaIds: ['int_pwa_1', 'int_pwa_other_prof'], openWindow: false }),
  });
  assert.equal(badWsRes.status, 400);

  // 3. Connect SSE listener to verify live broadcast events
  const sseController = new AbortController();
  const sseEvents: string[] = [];
  const sseFetch = fetch(`${baseUrl}/api/events`, { signal: sseController.signal }).then(async (res) => {
    const reader = res.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseEvents.push(decoder.decode(value));
      if (sseEvents.join('').includes('pwa_updated')) break;
    }
  }).catch(() => {});

  // 4. Create valid single-profile WorkSession
  const wsRes = await fetch(`${baseUrl}/api/work-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pwaIds: ['int_pwa_1', 'int_pwa_2'], openWindow: false }),
  });
  assert.equal(wsRes.status, 200);
  const wsData = await wsRes.json();
  assert.equal(wsData.session.profileDirectory, 'Profile 5');
  assert.equal(wsData.session.items.length, 2);

  const sessionId = wsData.session.id;

  // 5. Navigate to index 1 (start from any PWA in list)
  const navRes = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(sessionId)}/navigate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'jump', index: 1 }),
  });
  assert.equal(navRes.status, 200);
  const navData = await navRes.json();
  assert.equal(navData.session.currentIndex, 1);
  assert.equal(navData.session.viewMode, 'navigating');

  // 6. Failed navigation must NOT mark PWA as accessed
  const failRecRes = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(sessionId)}/record-navigation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pwaId: 'int_pwa_2', ok: false, errorMessage: 'ERR_CONNECTION_TIMED_OUT' }),
  });
  assert.equal(failRecRes.status, 200);
  const failRecData = await failRecRes.json();
  assert.equal(failRecData.markedAccessed, false);

  // 7. Effective navigation with redirect marks PWA accessed with timestamp & preserves identity/profile
  const okRecRes = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(sessionId)}/record-navigation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pwaId: 'int_pwa_2',
      ok: true,
      finalUrl: 'https://cassinob.example.com/welcome?ref=1',
    }),
  });
  assert.equal(okRecRes.status, 200);
  const okRecData = await okRecRes.json();
  assert.equal(okRecData.markedAccessed, true);
  assert.equal(okRecData.item.accessCount, 1);
  assert.ok(okRecData.item.lastAccessedDate);
  assert.equal(okRecData.item.profileDirectory, 'Profile 5');

  // 8. PATCH PWA temperature, name, notes, and profile -> updates PWA, broadcasts SSE, does NOT alter active session profile
  const patchRes = await fetch(`${baseUrl}/api/pwas/int_pwa_2`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Cassino B Atualizado',
      temperature: 'hot',
      notes: 'Nota de teste',
      profileDirectory: 'Profile 9',
    }),
  });
  assert.equal(patchRes.status, 200);
  const patchData = await patchRes.json();
  assert.equal(patchData.item.name, 'Cassino B Atualizado');
  assert.equal(patchData.item.temperature, 'hot');
  assert.equal(patchData.item.profileDirectory, 'Profile 9');

  const checkWsRes = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(sessionId)}`);
  const checkWsData = await checkWsRes.json();
  assert.equal(checkWsData.session.profileDirectory, 'Profile 5'); // Running window profile remains unchanged
  assert.equal(checkWsData.session.items[1].name, 'Cassino B Atualizado');

  // 9. Extension config PUT & GET persistence
  const cfgPutRes = await fetch(`${baseUrl}/api/extension/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      orientation: { defaultMode: 'portrait', autoDetectPG: true },
      floatingMenuPosition: { x: 180, y: 260 },
    }),
  });
  assert.equal(cfgPutRes.status, 200);
  const cfgGetRes = await fetch(`${baseUrl}/api/extension/config`);
  const cfgGetData = await cfgGetRes.json();
  assert.equal(cfgGetData.config.orientation.defaultMode, 'portrait');
  assert.deepEqual(cfgGetData.config.floatingMenuPosition, { x: 180, y: 260 });

  // 10. End Work Session keeps currentIndex
  const endRes = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(sessionId)}/end`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keepPageOpen: true }),
  });
  assert.equal(endRes.status, 200);
  const endData = await endRes.json();
  assert.equal(endData.session.status, 'ended');
  assert.equal(endData.session.currentIndex, 1);

  await new Promise((r) => setTimeout(r, 100));
  sseController.abort();
  await sseFetch;
  assert.ok(sseEvents.join('').includes('work_session_updated'));
  assert.ok(sseEvents.join('').includes('pwa_updated'));
});

test('Integration: WorkSession ?includeMeta=1 bundle and navToken idempotency prevent duplicate accessCount increments', async () => {
  const testItems = [
    {
      id: 'tok_pwa_1',
      name: 'Token Site A',
      url: 'https://tokena.example.com',
      category: 'Jogos',
      group: 'Jogos',
      notes: 'Obs A',
      profileDirectory: 'Profile 6',
      lastAccessedDate: null,
      accessCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'tok_pwa_2',
      name: 'Token Site B',
      url: 'https://tokenb.example.com',
      category: 'Jogos',
      group: 'Jogos',
      notes: '',
      profileDirectory: 'Profile 6',
      lastAccessedDate: null,
      accessCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];

  const seedRes = await fetch(`${baseUrl}/api/pwas/state`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: testItems }),
  });
  assert.equal(seedRes.status, 200);

  const wsRes = await fetch(`${baseUrl}/api/work-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pwaIds: ['tok_pwa_1', 'tok_pwa_2'], openWindow: false }),
  });
  assert.equal(wsRes.status, 200);
  const { session } = await wsRes.json();

  // includeMeta=1 returns session + itemsMeta + folders + groups + chromeProfiles
  const metaRes = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(session.id)}?includeMeta=1`);
  assert.equal(metaRes.status, 200);
  const metaData = await metaRes.json();
  assert.equal(metaData.itemsMeta.tok_pwa_1.notes, 'Obs A');
  assert.ok(Array.isArray(metaData.folders));
  assert.ok(Array.isArray(metaData.groups));
  assert.ok(Array.isArray(metaData.chromeProfiles));

  // Failed navigation does not increment accessCount
  const failRes = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(session.id)}/record-navigation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pwaId: 'tok_pwa_2',
      index: 1,
      navToken: 'tok_fail_1',
      ok: false,
      errorMessage: 'Pop-up bloqueado',
    }),
  });
  assert.equal(failRes.status, 200);
  const failData = await failRes.json();
  assert.equal(failData.markedAccessed, false);
  assert.equal(failData.item, null);
  assert.equal(failData.matchedItem.status, 'failed');

  // Verify PWA state did NOT mark failed item as accessed
  const pwasAfterFailRes = await fetch(`${baseUrl}/api/pwas`);
  const pwasAfterFailData = await pwasAfterFailRes.json();
  const tokPwa2 = pwasAfterFailData.pwas.find((it: { id: string }) => it.id === 'tok_pwa_2');
  assert.equal(tokPwa2.accessCount, 0);
  assert.equal(tokPwa2.lastAccessedDate, null);

  // First effective navigation with navToken increments accessCount to 1
  const okFirst = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(session.id)}/record-navigation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pwaId: 'tok_pwa_1',
      index: 0,
      navToken: 'tok_ok_1',
      ok: true,
      finalUrl: 'https://tokena.example.com/home',
    }),
  });
  assert.equal(okFirst.status, 200);
  const okFirstData = await okFirst.json();
  assert.equal(okFirstData.markedAccessed, true);
  assert.equal(okFirstData.item.accessCount, 1);

  // Replay with exact same navToken MUST be deduplicated and NOT increment accessCount again
  const okReplay = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(session.id)}/record-navigation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pwaId: 'tok_pwa_1',
      index: 0,
      navToken: 'tok_ok_1',
      ok: true,
      finalUrl: 'https://tokena.example.com/home',
    }),
  });
  assert.equal(okReplay.status, 200);
  const okReplayData = await okReplay.json();
  assert.equal(okReplayData.deduped, true);
  assert.equal(okReplayData.item.accessCount, 1);
});

test('Integration: same-URL PWAs across different profiles remain strictly isolated and /navigate reports queue boundaries', async () => {
  const sharedUrl = 'https://shared-casino.example.com/lobby';
  const seedItems = [
    {
      id: 'shared_p2',
      name: 'Shared Casino P2',
      url: sharedUrl,
      category: 'Jogos',
      group: 'Jogos',
      notes: '',
      profileDirectory: 'Profile 2',
      lastAccessedDate: null,
      accessCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'shared_p5',
      name: 'Shared Casino P5',
      url: sharedUrl,
      category: 'Jogos',
      group: 'Jogos',
      notes: '',
      profileDirectory: 'Profile 5',
      lastAccessedDate: null,
      accessCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];

  const seedRes = await fetch(`${baseUrl}/api/pwas/state`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: seedItems }),
  });
  assert.equal(seedRes.status, 200);

  const wsRes = await fetch(`${baseUrl}/api/work-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pwaIds: ['shared_p5'], openWindow: false }),
  });
  assert.equal(wsRes.status, 200);
  const { session } = await wsRes.json();

  // Start item 0, then test prev boundary ('start') and next boundary ('end')
  await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(session.id)}/navigate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'start' }),
  });
  const prevBound = await (
    await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(session.id)}/navigate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'prev' }),
    })
  ).json();
  assert.equal(prevBound.changed, false);
  assert.equal(prevBound.boundary, 'start');
  assert.ok(prevBound.boundaryMessage);

  const nextBound = await (
    await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(session.id)}/navigate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'next' }),
    })
  ).json();
  assert.equal(nextBound.changed, false);
  assert.equal(nextBound.boundary, 'end');
  assert.ok(nextBound.boundaryMessage);

  // Mismatched profileDirectory must return 409 and leave state untouched
  const wrongProfRes = await fetch(
    `${baseUrl}/api/work-sessions/${encodeURIComponent(session.id)}/record-navigation`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pwaId: 'shared_p5',
        profileDirectory: 'Profile 2',
        ok: true,
        finalUrl: sharedUrl,
      }),
    }
  );
  assert.equal(wrongProfRes.status, 409);

  // Matching profileDirectory updates ONLY shared_p5, never shared_p2
  const okRes = await fetch(
    `${baseUrl}/api/work-sessions/${encodeURIComponent(session.id)}/record-navigation`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pwaId: 'shared_p5',
        profileDirectory: 'Profile 5',
        navToken: 'tok_shared_p5',
        ok: true,
        finalUrl: sharedUrl,
      }),
    }
  );
  assert.equal(okRes.status, 200);

  const allPwas = await (await fetch(`${baseUrl}/api/pwas`)).json();
  const p2 = allPwas.pwas.find((p: { id: string }) => p.id === 'shared_p2');
  const p5 = allPwas.pwas.find((p: { id: string }) => p.id === 'shared_p5');
  assert.equal(p5.accessCount, 1);
  assert.ok(p5.lastAccessedDate);
  assert.equal(p2.accessCount, 0);
  assert.equal(p2.lastAccessedDate, null);
});

test('Integration: Direct autostart URL, live queue reorder preserving active PWA & SSE, independent group/category PATCH, and forceFailure', async () => {
  const seedItems = [
    {
      id: 'reord_1',
      name: 'Reorder One',
      url: 'https://r1.example.com',
      category: 'Cat A',
      group: 'Grp A',
      notes: '',
      profileDirectory: 'Profile 8',
      lastAccessedDate: null,
      accessCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'reord_2',
      name: 'Reorder Two',
      url: 'https://r2.example.com',
      category: 'Cat B',
      group: 'Grp B',
      notes: '',
      profileDirectory: 'Profile 8',
      lastAccessedDate: null,
      accessCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'reord_3',
      name: 'Reorder Three',
      url: 'https://r3.example.com',
      category: 'Cat C',
      group: 'Grp C',
      notes: '',
      profileDirectory: 'Profile 8',
      lastAccessedDate: null,
      accessCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];

  const seedRes = await fetch(`${baseUrl}/api/pwas/state`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: seedItems }),
  });
  assert.equal(seedRes.status, 200);

  // Start session -> starts immediately in navigating mode at index 0 with autostart=1 URL
  const startRes = await fetch(`${baseUrl}/api/work-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pwaIds: ['reord_1', 'reord_2', 'reord_3'], openWindow: false }),
  });
  assert.equal(startRes.status, 200);
  const startData = await startRes.json();
  assert.equal(startData.session.viewMode, 'navigating');
  assert.equal(startData.session.currentIndex, 0);
  assert.match(startData.workPagePath, /autostart=1/);

  const sessionId = startData.session.id;

  // Jump to index 1 (reord_2 active)
  await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(sessionId)}/navigate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'jump', index: 1 }),
  });

  // Listen to SSE for work_session_updated
  const sseCtrl = new AbortController();
  const sseBuf: string[] = [];
  const sseTask = fetch(`${baseUrl}/api/events`, { signal: sseCtrl.signal })
    .then(async (res) => {
      const reader = res.body?.getReader();
      if (!reader) return;
      const dec = new TextDecoder();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf.push(dec.decode(value));
        if (sseBuf.join('').includes('work_session_updated')) break;
      }
    })
    .catch(() => {});

  // Reorder active item index 1 (reord_2) -> index 2 via POST /reorder
  const reordRes = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(sessionId)}/reorder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fromIndex: 1, toIndex: 2 }),
  });
  assert.equal(reordRes.status, 200);
  const reordData = await reordRes.json();
  assert.equal(reordData.changed, true);
  assert.deepEqual(
    reordData.session.items.map((it: { pwaId: string }) => it.pwaId),
    ['reord_1', 'reord_3', 'reord_2']
  );
  // Active item identity ('reord_2') preserved -> currentIndex shifts to 2!
  assert.equal(reordData.session.currentIndex, 2);
  assert.equal(reordData.session.viewMode, 'navigating');
  assert.equal(reordData.session.profileDirectory, 'Profile 8');

  // Also test independent category vs group updates on PATCH /api/pwas/:id
  const catOnlyRes = await fetch(`${baseUrl}/api/pwas/reord_2`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ category: 'Nova Categoria' }),
  });
  assert.equal(catOnlyRes.status, 200);
  const catOnlyData = await catOnlyRes.json();
  assert.equal(catOnlyData.item.category, 'Nova Categoria');
  assert.equal(catOnlyData.item.group, 'Grp B');

  const grpOnlyRes = await fetch(`${baseUrl}/api/pwas/reord_2`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ group: 'Novo Grupo' }),
  });
  assert.equal(grpOnlyRes.status, 200);
  const grpOnlyData = await grpOnlyRes.json();
  assert.equal(grpOnlyData.item.group, 'Novo Grupo');
  assert.equal(grpOnlyData.item.category, 'Nova Categoria');

  // Test forceFailure=true marks session item failed even if previously accessed
  await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(sessionId)}/record-navigation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pwaId: 'reord_2', ok: true, navToken: 'ok_r2' }),
  });
  const forcedFailRes = await fetch(`${baseUrl}/api/work-sessions/${encodeURIComponent(sessionId)}/record-navigation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pwaId: 'reord_2',
      ok: false,
      forceFailure: true,
      errorMessage: 'Marcado manualmente no HUD',
    }),
  });
  assert.equal(forcedFailRes.status, 200);
  const forcedFailData = await forcedFailRes.json();
  assert.equal(forcedFailData.matchedItem.status, 'failed');
  assert.equal(forcedFailData.markedAccessed, false);

  await new Promise((r) => setTimeout(r, 80));
  sseCtrl.abort();
  await sseTask;
  assert.ok(sseBuf.join('').includes('work_session_updated'));
});

test('Integration: corrupted "Profile"/"Profile\\" entries recover to real profiles, never leak phantom "profile" option, and launch cleanly', async () => {
  const seedRes = await fetch(`${baseUrl}/api/pwas/state`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [
        {
          id: 'p5_corrupt_fn',
          name: 'P5 By Filename',
          url: 'https://p5fn.example.com',
          category: 'Jogos',
          group: 'Jogos',
          notes: '',
          profileDirectory: 'Profile',
          rawFileName: 'chrome-abc123-Profile_5.desktop',
          lastAccessedDate: null,
          accessCount: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'p5_corrupt_exec',
          name: 'P5 By Escaped Exec',
          url: 'https://p5exec.example.com',
          category: 'Jogos',
          group: 'Jogos',
          notes: '',
          profileDirectory: 'Profile\\',
          execLine: '/opt/google/chrome/google-chrome --profile-directory=Profile\\ 5 --app=https://p5exec.example.com',
          lastAccessedDate: null,
          accessCount: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'p5_corrupt_icon',
          name: 'P5 By Icon',
          url: 'https://p5icon.example.com',
          category: 'Jogos',
          group: 'Jogos',
          notes: '',
          profileDirectory: 'Profile',
          icon: '/api/icon?name=chrome-zzzzzzzzzzzzzzzz-Profile_5&url=https%3A%2F%2Fp5icon.example.com',
          lastAccessedDate: null,
          accessCount: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    }),
  });
  assert.equal(seedRes.status, 200);

  const createPhantomRes = await fetch(`${baseUrl}/api/pwas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'p_created_phantom',
      name: 'Manual With Phantom Profile',
      url: 'https://manualphantom.example.com',
      profileDirectory: 'Profile',
    }),
  });
  assert.equal(createPhantomRes.status, 200);
  const createPhantomData = await createPhantomRes.json();
  assert.equal(createPhantomData.pwa.profileDirectory, 'Default');

  const getRes = await fetch(`${baseUrl}/api/pwas`);
  assert.equal(getRes.status, 200);
  const getData = await getRes.json();

  assert.equal(
    getData.chromeProfiles.some((p: { directory: string }) => /^profile\\?$/i.test(p.directory)),
    false,
    'chromeProfiles must never contain phantom "Profile" entry'
  );

  const fnItem = getData.pwas.find((p: { id: string }) => p.id === 'p5_corrupt_fn');
  const execItem = getData.pwas.find((p: { id: string }) => p.id === 'p5_corrupt_exec');
  const iconItem = getData.pwas.find((p: { id: string }) => p.id === 'p5_corrupt_icon');
  assert.equal(fnItem?.profileDirectory, 'Profile 5');
  assert.equal(execItem?.profileDirectory, 'Profile 5');
  assert.equal(iconItem?.profileDirectory, 'Profile 5');

  const launchRes = await fetch(`${baseUrl}/api/pwas/p5_corrupt_exec/launch`, {
    method: 'POST',
  });
  assert.equal(launchRes.status, 200);
  const launchData = await launchRes.json();
  assert.equal(launchData.success, true);
  assert.equal(launchData.launched, true);
  assert.equal(launchData.pwa.accessCount, 1);
  assert.notEqual(launchData.pwa.profileDirectory, 'Profile');
  assert.notEqual(launchData.pwa.profileDirectory, 'Profile\\');
});


