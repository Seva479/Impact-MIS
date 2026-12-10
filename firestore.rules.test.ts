import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const rulesText = fs.readFileSync(rulesPath, 'utf8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));

test('firestore.rules uses rules_version 2 and has default-deny catch-all', () => {
  assert.match(rulesText, /rules_version\s*=\s*'2'/);
  assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test('every collection in firebase-blueprint.json has an explicit match block in firestore.rules', () => {
  const paths = Object.keys(blueprint.firestore);
  assert.ok(paths.length >= 8);
  for (const colPath of paths) {
    assert.ok(
      rulesText.includes(`match ${colPath}`),
      `Expected match block for ${colPath} in firestore.rules`
    );
  }
});

test('enforces verified authentication, valid IDs, bounded lists, and immutable ownership', () => {
  assert.ok(rulesText.includes('request.auth.token.email_verified == true'));
  assert.ok(rulesText.includes("id.matches('^[a-zA-Z0-9_\\\\-]+$')"));
  assert.ok(rulesText.includes('data.fields.size() <= 50'));
  assert.ok(rulesText.includes('data.fields.size() <= 60'));
  assert.ok(rulesText.includes('incoming().ownerId == existing().ownerId'));
  assert.ok(rulesText.includes('incoming().createdAt == existing().createdAt'));
  assert.ok(rulesText.includes('incoming().updatedAt == request.time'));
  assert.ok(rulesText.includes('affectedKeys().hasOnly('));
});

test('user_preferences forbids collection listing (PII isolation)', () => {
  const prefBlock = rulesText.slice(rulesText.indexOf('match /user_preferences/{userId}'));
  assert.ok(prefBlock.includes('allow list: if false;'));
});

test('workspace_records cloud backup collection is strictly admin-only and bounded', () => {
  const wsIdx = rulesText.indexOf('match /workspace_records/{recordId}');
  assert.ok(wsIdx > 0, 'Expected match /workspace_records/{recordId} block');
  const wsBlock = rulesText.slice(wsIdx, rulesText.indexOf('// Default deny', wsIdx));
  assert.ok(wsBlock.includes('allow get: if isValidId(recordId) && isAdmin();'));
  assert.ok(wsBlock.includes('allow list: if isAdmin();'));
  assert.ok(wsBlock.includes('isValidWorkspaceRecord(incoming())'));
  assert.ok(wsBlock.includes('incoming().tableName == existing().tableName'));
  assert.ok(wsBlock.includes('incoming().chunkIndex == existing().chunkIndex'));
  assert.ok(rulesText.includes('data.rows.size() <= 200'));
  assert.ok(rulesText.includes('data.rows[0] is map'));
});

