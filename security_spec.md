# ImpactMIS Firestore Security Specification (Phase 0 — Payload-First TDD)

## 1. Data Invariants
1. **Default Deny**: Every unmatched path under `/databases/{database}/documents` is strictly denied (`allow read, write: if false`).
2. **Verified Authentication**: Every read and write requires `request.auth != null` and `request.auth.token.email_verified == true`.
3. **Bootstrapped & Collection Admin**: `isAdmin()` verifies `email_verified == true` AND either `request.auth.token.email == 'seva.ecology@gmail.com'` OR existence of `/admins/$(request.auth.uid)`.
4. **Path Variable Hardening**: Every single-document operation (`get`, `create`, `update`, `delete`) enforces `isValidId(docId)` (`^[a-zA-Z0-9_\-]+$`, max 128 chars).
5. **Identity Integrity**: Every document's `ownerId` must equal `request.auth.uid` on `create` and remain immutable (`incoming().ownerId == existing().ownerId`) on `update`.
6. **Strict Schema & No Shadow Fields**: Every `create` checks both `keys().hasAll(...)` and `keys().hasOnly(...)`; every `update` begins with `isValid[Entity](incoming())` and strictly allowlists changed keys via `incoming().diff(existing()).affectedKeys().hasOnly(...)`.
7. **Temporal Integrity**: `createdAt == request.time` on create (immutable on update); `updatedAt == request.time` on create and update.
8. **Secure List Queries**: No blanket `allow list: if isSignedIn();`. Every `allow list` enforces `resource.data.ownerId == request.auth.uid || isAdmin()`.
9. **PII Isolation**: NGO contact emails/phones and user preferences are restricted strictly to the document owner (`resource.data.ownerId == request.auth.uid`) or `isAdmin()`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Read/Write**: `auth = null` attempting `get /ngos/ngo_1` or `create /ngos/ngo_1` -> `PERMISSION_DENIED`.
2. **Unverified Email Admin Spoof**: `auth.token.email = 'seva.ecology@gmail.com'` with `email_verified = false` -> `PERMISSION_DENIED`.
3. **Shadow Field Injection on NGO Create**: Valid NGO payload + `isSuperVerified: true` -> `PERMISSION_DENIED`.
4. **Cross-Owner Identity Spoofing**: User A sets `ownerId = 'user_B'` on `/ngos/ngo_2` -> `PERMISSION_DENIED`.
5. **Oversized Document ID Poisoning**: Document ID of 200 characters or containing `$`/spaces -> `PERMISSION_DENIED`.
6. **Client Timestamp Forgery**: `createdAt` set to past client Date instead of `request.time` -> `PERMISSION_DENIED`.
7. **Immutable Owner Tampering on Update**: User updates `ownerId` or `createdAt` on `/ngos/ngo_1` -> `PERMISSION_DENIED`.
8. **Value Poisoning on Update**: Updating `ngos.status` to `'HACKED'` or `name` to a 5,000-character string -> `PERMISSION_DENIED`.
9. **Unbounded Array Injection on CustomForm**: `custom_forms.fields` with 51+ elements -> `PERMISSION_DENIED`.
10. **PII Blanket Read by Non-Owner**: User B reading User A's `/ngos/ngo_1` or `/user_preferences/user_A` -> `PERMISSION_DENIED`.
11. **Privilege Escalation on `/admins`**: Non-admin user attempting `create /admins/$(uid)` -> `PERMISSION_DENIED`.
12. **Invalid Enum Source on Submission**: Creating `/custom_form_submissions/sub_1` with `source: 'injected_bot'` -> `PERMISSION_DENIED`.
