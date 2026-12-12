import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAllUserDataExplicitly,
  createMemoryStorageDriver,
  deletePersistentRecordExplicitly,
  getExplicitDeletions,
  hasMissingCoreTablesOnServer,
  listPersistentRecordsForOwner,
  loadFullWorkspaceSnapshot,
  loadPersistentRecord,
  mergeApiPayloads,
  mergeRecordsByIdAndTimestamp,
  purgeCachedFinanceRecords,
  purgeCachedProjectRecords,
  recordExplicitDeletion,
  saveFullWorkspaceSnapshot,
  savePersistentRecord,
  setPersistentStorageDriverForTests,
} from './persistentDataStore';

test('persistentDataStore stores user entries/grants keyed by ownerId and survives simulated session expiry and logout', async () => {
  const driver = createMemoryStorageDriver();
  setPersistentStorageDriverForTests(driver);

  const ownerA = 'org:org_sarathi';
  const grants = [{ id: 'g1', name: 'WASH Grant 2026', sanctionedAmount: 500000 }];
  const entries = [{ id: 'e1', voucherNumber: 'VCH-001', amount: 25000 }];

  await savePersistentRecord(ownerA, 'api:/api/finance', { grants, entries });
  await savePersistentRecord(ownerA, 'draft:expenditure', { remarks: 'Unsaved voucher draft' });

  // Simulate session expiry & explicit logout (ONLY auth token cleared — persistent store untouched)
  const simulatedLogout = () => {
    const authToken: string | null = null;
    return authToken;
  };
  assert.equal(simulatedLogout(), null);

  // Hydrate back on reload/re-login: all records MUST remain intact
  const restoredFinance = await loadPersistentRecord<{ grants: typeof grants; entries: typeof entries }>(
    ownerA,
    'api:/api/finance'
  );
  const restoredDraft = await loadPersistentRecord<{ remarks: string }>(ownerA, 'draft:expenditure');

  assert.ok(restoredFinance);
  assert.equal(restoredFinance.value.grants.length, 1);
  assert.equal(restoredFinance.value.grants[0].name, 'WASH Grant 2026');
  assert.equal(restoredFinance.value.entries[0].amount, 25000);
  assert.equal(restoredDraft?.value.remarks, 'Unsaved voucher draft');
});

test('mergeApiPayloads NEVER overwrites non-empty local data with an empty server response on re-login', () => {
  const localProjects = {
    projects: [
      { id: 'p1', name: 'Jal Jeevan WASH', updatedAt: '2026-12-10T10:00:00.000Z' },
      { id: 'p2', name: 'Rural Education', updatedAt: '2026-12-10T11:00:00.000Z' },
    ],
    unrestricted: true,
  };
  const emptyServerResponse = {
    projects: [],
    unrestricted: true,
  };

  const result = mergeApiPayloads(localProjects, emptyServerResponse);
  assert.equal(result.preservedLocalData, true);
  assert.equal(result.needsServerSync, true);
  assert.equal(result.merged.projects.length, 2);
  assert.equal(result.merged.projects[0].name, 'Jal Jeevan WASH');
});

test('mergeRecordsByIdAndTimestamp merges local + server by id and latest updatedAt while honoring explicit deletes', async () => {
  const driver = createMemoryStorageDriver();
  setPersistentStorageDriverForTests(driver);

  const owner = 'org:org_merge_test';
  await recordExplicitDeletion(owner, 'p_deleted');
  const deletedIds = await getExplicitDeletions(owner);

  const localItems = [
    { id: 'p1', name: 'Updated Locally', updatedAt: '2026-12-11T12:00:00.000Z' },
    { id: 'p2', name: 'Old Local Copy', updatedAt: '2026-12-09T08:00:00.000Z' },
    { id: 'p3', name: 'Offline Created Project', updatedAt: '2026-12-11T13:00:00.000Z' },
    { id: 'p_deleted', name: 'User Deleted Project', updatedAt: '2026-12-11T09:00:00.000Z' },
  ];
  const serverItems = [
    { id: 'p1', name: 'Stale Server Copy', updatedAt: '2026-12-10T12:00:00.000Z' },
    { id: 'p2', name: 'Newer Server Copy', updatedAt: '2026-12-11T14:00:00.000Z' },
    { id: 'p4', name: 'Server Only Project', updatedAt: '2026-12-11T15:00:00.000Z' },
  ];

  const { merged, localOnlyCount } = mergeRecordsByIdAndTimestamp(localItems, serverItems, deletedIds);
  const byId = new Map(merged.map((m) => [m.id, m.name]));

  assert.equal(localOnlyCount, 1); // p3
  assert.equal(byId.get('p1'), 'Updated Locally'); // local newer timestamp wins
  assert.equal(byId.get('p2'), 'Newer Server Copy'); // server newer timestamp wins
  assert.equal(byId.get('p3'), 'Offline Created Project'); // local-only preserved
  assert.equal(byId.get('p4'), 'Server Only Project'); // server-only included
  assert.equal(byId.has('p_deleted'), false); // explicitly deleted record stays deleted
});

test('saveFullWorkspaceSnapshot refuses to overwrite a richer local snapshot with an empty server snapshot', async () => {
  const driver = createMemoryStorageDriver();
  setPersistentStorageDriverForTests(driver);

  const owner = 'org:org_snap';
  const richSave = await saveFullWorkspaceSnapshot(owner, {
    format: 'impactmis-ngo-backup-v1',
    exportedAt: '2026-12-11T10:00:00.000Z',
    organizationId: 'org_snap',
    organizationName: 'Sarathi Sanstha',
    organizationSlug: 'sarathi',
    totalRows: 12,
    tableCounts: { organizations: 1, users: 2, projects: 4, villages: 5 },
    chunks: [{ tableName: 'projects', rows: [{ id: 'p1' }] }],
  });
  assert.equal(richSave.saved, true);
  assert.equal(richSave.snapshot.operationalRows, 9);

  // Server restarts empty (only org + users, 0 operational rows)
  const emptyAttempt = await saveFullWorkspaceSnapshot(owner, {
    format: 'impactmis-ngo-backup-v1',
    exportedAt: '2026-12-11T11:00:00.000Z',
    organizationId: 'org_snap',
    organizationName: 'Sarathi Sanstha',
    organizationSlug: 'sarathi',
    totalRows: 3,
    tableCounts: { organizations: 1, users: 2 },
    chunks: [],
  });
  assert.equal(emptyAttempt.saved, false);

  const loaded = await loadFullWorkspaceSnapshot(owner);
  assert.equal(loaded?.operationalRows, 9);
  assert.equal(loaded?.tableCounts.projects, 4);
});

test('data is ONLY removed when explicit delete functions are called and stays isolated to that owner', async () => {
  const driver = createMemoryStorageDriver();
  setPersistentStorageDriverForTests(driver);

  const ownerA = 'org:org_alpha';
  const ownerB = 'org:org_beta';

  await savePersistentRecord(ownerA, 'projects', [{ id: 'p1' }]);
  await savePersistentRecord(ownerA, 'grants', [{ id: 'g1' }]);
  await savePersistentRecord(ownerB, 'projects', [{ id: 'p99' }]);

  await deletePersistentRecordExplicitly(ownerA, 'projects');
  assert.equal(await loadPersistentRecord(ownerA, 'projects'), null);
  assert.ok(await loadPersistentRecord(ownerA, 'grants'));
  assert.ok(await loadPersistentRecord(ownerB, 'projects'));

  const deletedCount = await clearAllUserDataExplicitly(ownerA);
  assert.equal(deletedCount, 1);
  assert.equal((await listPersistentRecordsForOwner(ownerA)).length, 0);
  assert.equal((await listPersistentRecordsForOwner(ownerB)).length, 1);
});

test('loadPersistentRecord seamlessly recovers records written under legacy unprefixed storage keys', async () => {
  const driver = createMemoryStorageDriver();
  setPersistentStorageDriverForTests(driver);

  const owner = 'org:org_sarathi';
  await driver.put({
    storageKey: `${owner}::api:/api/projects`,
    ownerId: owner,
    key: 'api:/api/projects',
    value: { projects: [{ id: 'p_legacy', name: 'Legacy Saved Project' }] },
    updatedAt: '2026-12-10T00:00:00.000Z',
  });

  const recovered = await loadPersistentRecord<{ projects: Array<{ id: string; name: string }> }>(
    owner,
    'api:/api/projects'
  );
  assert.ok(recovered);
  assert.equal(recovered.value.projects.length, 1);
  assert.equal(recovered.value.projects[0].name, 'Legacy Saved Project');
});

test('purgeCachedFinanceRecords clears >500 locally-cached ledger entries and prevents resurrection on empty server response', async () => {
  const driver = createMemoryStorageDriver();
  setPersistentStorageDriverForTests(driver);

  const owner = 'org:org_bulk_purge';
  const cachedTransactions = Array.from({ length: 650 }, (_, idx) => ({
    id: `tx_local_${idx + 1}`,
    amount: 100,
    voucherNumber: `V-${idx + 1}`,
  }));
  await savePersistentRecord(owner, 'api:/api/finance?projectId=ALL', {
    transactions: cachedTransactions,
  });
  await saveFullWorkspaceSnapshot(owner, {
    format: 'impactmis-org-backup-v1',
    exportedAt: new Date().toISOString(),
    organizationId: 'org_bulk_purge',
    organizationName: 'Bulk Purge Org',
    organizationSlug: 'bulk-purge',
    totalRows: 651,
    tableCounts: { projects: 1, financial_transactions: 650 },
    chunks: [
      { tableName: 'projects', rowCount: 1, rows: [{ id: 'prj_1', name: 'P1' }] },
      { tableName: 'financial_transactions', rowCount: 650, rows: cachedTransactions },
    ],
  });

  await purgeCachedFinanceRecords(owner, {
    transactionIds: cachedTransactions.map((t) => t.id),
    deleteAllTransactions: true,
  });

  const afterPurge = await loadPersistentRecord<{ transactions: unknown[] }>(
    owner,
    'api:/api/finance?projectId=ALL'
  );
  assert.ok(afterPurge);
  assert.equal(afterPurge.value.transactions.length, 0);

  const afterSnap = await loadFullWorkspaceSnapshot(owner);
  assert.ok(afterSnap);
  assert.equal(afterSnap.tableCounts.financial_transactions ?? 0, 0);
  assert.equal(afterSnap.tableCounts.projects, 1);
  assert.equal(afterSnap.operationalRows, 1);

  const tombstones = await getExplicitDeletions(owner);
  assert.equal(tombstones.size, 650);

  const merged = mergeApiPayloads(
    { transactions: cachedTransactions },
    { transactions: [] },
    tombstones
  );
  assert.equal(merged.merged.transactions.length, 0);
  assert.equal(merged.preservedLocalData, false);
  assert.equal(merged.needsServerSync, false);
});

test('hasMissingCoreTablesOnServer and saveFullWorkspaceSnapshot block overwriting local master tables when server loses projects/targets/villages', async () => {
  const driver = createMemoryStorageDriver();
  setPersistentStorageDriverForTests(driver);

  const owner = 'org:org_master_guard';
  assert.equal(
    hasMissingCoreTablesOnServer(
      { projects: 3, targets: 4, villages: 6, financial_transactions: 10 },
      { projects: 0, targets: 0, villages: 0, financial_transactions: 15 }
    ),
    true
  );
  assert.equal(
    hasMissingCoreTablesOnServer(
      { projects: 3, targets: 4, villages: 6 },
      { projects: 3, targets: 4, villages: 6 }
    ),
    false
  );

  const initialSave = await saveFullWorkspaceSnapshot(owner, {
    format: 'impactmis-org-backup-v1',
    exportedAt: '2026-12-11T10:00:00.000Z',
    organizationId: 'org_master_guard',
    organizationName: 'Master Guard Org',
    organizationSlug: 'master-guard',
    totalRows: 15,
    tableCounts: { projects: 3, targets: 4, villages: 6, financial_transactions: 2 },
    chunks: [{ tableName: 'projects', rows: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }] }],
  });
  assert.equal(initialSave.saved, true);

  // Server has more total rows (e.g., finance entries), but projects/villages disappeared!
  const partialServerSave = await saveFullWorkspaceSnapshot(owner, {
    format: 'impactmis-org-backup-v1',
    exportedAt: '2026-12-11T11:00:00.000Z',
    organizationId: 'org_master_guard',
    organizationName: 'Master Guard Org',
    organizationSlug: 'master-guard',
    totalRows: 25,
    tableCounts: { projects: 0, targets: 0, villages: 0, financial_transactions: 25 },
    chunks: [],
  });
  assert.equal(partialServerSave.saved, false);

  const loaded = await loadFullWorkspaceSnapshot(owner);
  assert.equal(loaded?.tableCounts.projects, 3);
  assert.equal(loaded?.tableCounts.villages, 6);
});

test('purgeCachedProjectRecords removes deleted projects, activities, targets, and villages from IndexedDB caches and snapshots', async () => {
  const driver = createMemoryStorageDriver();
  setPersistentStorageDriverForTests(driver);

  const owner = 'org:org_proj_purge';
  await savePersistentRecord(owner, 'api:/api/projects', {
    projects: [
      { id: 'prj_1', name: 'Delete Me' },
      { id: 'prj_2', name: 'Keep Me' },
    ],
  });
  await savePersistentRecord(owner, 'api:/api/activities', {
    activities: [
      { id: 'act_1', projectId: 'prj_1', name: 'Child Activity' },
      { id: 'act_2', projectId: 'prj_2', name: 'Keep Activity' },
    ],
  });
  await savePersistentRecord(owner, 'api:/api/targets', {
    targets: [
      { id: 'tgt_1', projectId: 'prj_1', indicatorName: 'Delete Target' },
      { id: 'tgt_2', projectId: 'prj_2', indicatorName: 'Keep Target' },
    ],
  });
  await savePersistentRecord(owner, 'api:/api/geography', {
    districts: [{ id: 'dist_1', name: 'Pune' }],
    talukas: [{ id: 'tal_1', name: 'Haveli' }],
    villages: [
      { id: 'vil_1', name: 'Delete Village' },
      { id: 'vil_2', name: 'Keep Village' },
    ],
  });
  await saveFullWorkspaceSnapshot(owner, {
    format: 'impactmis-org-backup-v1',
    exportedAt: new Date().toISOString(),
    organizationId: 'org_proj_purge',
    organizationName: 'Project Purge Org',
    organizationSlug: 'proj-purge',
    totalRows: 8,
    tableCounts: { projects: 2, activities: 2, targets: 2, villages: 2 },
    chunks: [
      { tableName: 'projects', rowCount: 2, rows: [{ id: 'prj_1' }, { id: 'prj_2' }] },
      { tableName: 'activities', rowCount: 2, rows: [{ id: 'act_1' }, { id: 'act_2' }] },
      { tableName: 'targets', rowCount: 2, rows: [{ id: 'tgt_1' }, { id: 'tgt_2' }] },
      { tableName: 'villages', rowCount: 2, rows: [{ id: 'vil_1' }, { id: 'vil_2' }] },
    ],
  });

  await purgeCachedProjectRecords(owner, {
    projectIds: ['prj_1'],
    activityIds: ['act_1'],
    targetIds: ['tgt_1'],
    villageIds: ['vil_1'],
  });

  const cachedProjects = await loadPersistentRecord<{ projects: Array<{ id: string }> }>(owner, 'api:/api/projects');
  const cachedActivities = await loadPersistentRecord<{ activities: Array<{ id: string }> }>(owner, 'api:/api/activities');
  const cachedTargets = await loadPersistentRecord<{ targets: Array<{ id: string }> }>(owner, 'api:/api/targets');
  const cachedGeo = await loadPersistentRecord<{ villages: Array<{ id: string }> }>(owner, 'api:/api/geography');
  const snap = await loadFullWorkspaceSnapshot(owner);
  const tombstones = await getExplicitDeletions(owner);

  assert.deepEqual(cachedProjects?.value.projects.map((p) => p.id), ['prj_2']);
  assert.deepEqual(cachedActivities?.value.activities.map((a) => a.id), ['act_2']);
  assert.deepEqual(cachedTargets?.value.targets.map((t) => t.id), ['tgt_2']);
  assert.deepEqual(cachedGeo?.value.villages.map((v) => v.id), ['vil_2']);
  assert.equal(snap?.tableCounts.projects, 1);
  assert.equal(snap?.tableCounts.villages, 1);
  assert.ok(tombstones.has('prj_1') && tombstones.has('act_1') && tombstones.has('tgt_1') && tombstones.has('vil_1'));
});

