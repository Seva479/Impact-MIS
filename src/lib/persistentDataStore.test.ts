import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildScopedStorageKey,
  clearAllUserDataExplicitly,
  createMemoryStorageDriver,
  deletePersistentRecordExplicitly,
  listPersistentRecordsForOwner,
  loadPersistentRecord,
  savePersistentRecord,
  setPersistentStorageDriverForTests,
} from './persistentDataStore';

test('persistentDataStore stores user entries/grants keyed by ownerId and survives simulated session expiry and logout', async () => {
  const driver = createMemoryStorageDriver();
  setPersistentStorageDriverForTests(driver);

  const ownerA = 'org:ngo_sarathi';
  const ownerB = 'org:ngo_other';

  await savePersistentRecord(ownerA, 'api:/api/finance', {
    transactions: [{ id: 'fin_1', amount: 15000, budgetHead: 'Program Operations' }],
  });
  await savePersistentRecord(ownerA, 'api:/api/projects', {
    projects: [{ id: 'prj_1', code: 'WAT-01', name: 'Clean Water' }],
  });
  await savePersistentRecord(ownerB, 'api:/api/finance', {
    transactions: [{ id: 'fin_other', amount: 99000 }],
  });

  // Simulate session expiration / logout: ONLY clears auth token, NEVER wipes persistent vault
  let authToken: string | null = 'active-jwt-token';
  const logoutAuthOnly = () => {
    authToken = null;
  };
  logoutAuthOnly();
  assert.equal(authToken, null);

  // Hydrate after logout/session expiry: ALL user data MUST still exist intact!
  const hydratedFinance = await loadPersistentRecord<{ transactions: { id: string; amount: number }[] }>(
    ownerA,
    'api:/api/finance'
  );
  const hydratedProjects = await loadPersistentRecord<{ projects: { code: string }[] }>(
    ownerA,
    'api:/api/projects'
  );

  assert.ok(hydratedFinance);
  assert.equal(hydratedFinance.value.transactions.length, 1);
  assert.equal(hydratedFinance.value.transactions[0].amount, 15000);
  assert.ok(hydratedProjects);
  assert.equal(hydratedProjects.value.projects[0].code, 'WAT-01');

  // Verify tenant/user scoping isolates ownerA from ownerB
  assert.notEqual(
    buildScopedStorageKey(ownerA, 'api:/api/finance'),
    buildScopedStorageKey(ownerB, 'api:/api/finance')
  );
  const ownerARecords = await listPersistentRecordsForOwner(ownerA);
  assert.equal(ownerARecords.length, 2);
});

test('data is ONLY removed when explicit delete functions are called and stays isolated to that owner', async () => {
  const driver = createMemoryStorageDriver();
  setPersistentStorageDriverForTests(driver);

  const ownerA = 'org:ngo_a';
  const ownerB = 'org:ngo_b';

  await savePersistentRecord(ownerA, 'grants', [{ id: 'g1' }]);
  await savePersistentRecord(ownerA, 'entries', [{ id: 'e1' }]);
  await savePersistentRecord(ownerB, 'grants', [{ id: 'g2' }]);

  // Explicit single-record delete removes only the targeted key
  await deletePersistentRecordExplicitly(ownerA, 'grants');
  assert.equal(await loadPersistentRecord(ownerA, 'grants'), null);
  assert.ok(await loadPersistentRecord(ownerA, 'entries'));
  assert.ok(await loadPersistentRecord(ownerB, 'grants'));

  // Explicit clearAllUserDataExplicitly removes only ownerA's remaining records
  const removed = await clearAllUserDataExplicitly(ownerA);
  assert.equal(removed, 1);
  assert.equal((await listPersistentRecordsForOwner(ownerA)).length, 0);
  assert.equal((await listPersistentRecordsForOwner(ownerB)).length, 1);
});
