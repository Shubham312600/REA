# Firestore Security Specification (`security_spec.md`)

## 1. Data Invariants
1. **Default Deny:** Every path not explicitly matched under `/users/{userId}` and `/users/{userId}/notes/{noteId}` denies all reads and writes.
2. **Owner-Only PII Isolation:** `/users/{userId}` stores private `email` and `displayName`. Only the authenticated owner (`request.auth.uid == userId`) can `get`, `create`, `update`, or `delete` their own profile. Blanket `list` on `/users` is denied.
3. **Parent Master Gate:** Every note under `/users/{userId}/notes/{noteId}` requires `request.auth.uid == userId`, verified email on writes (`request.auth.token.email_verified == true`), and parent profile existence (`exists(/databases/$(database)/documents/users/$(userId))`) on creation.
4. **Immutable Ownership & Timestamps:** `uid` / `ownerId` and `createdAt` cannot be modified after creation. `createdAt` on create and `updatedAt` on create/update must equal `request.time`.
5. **Strict Keys & Bounds:** No shadow fields (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update), bounded string lengths matching `firebase-blueprint.json`, `tags.size() <= 10`, and `isValidId()` regex validation on document path IDs.

## 2. Adversarial ("Dirty Dozen") Payloads Rejected
1. **Cross-user profile read:** User B reads `/users/userA` → `PERMISSION_DENIED`.
2. **User directory scraping:** User B lists `/users` → `PERMISSION_DENIED`.
3. **Unverified email write:** User with `email_verified: false` creates `/users/userA` → `PERMISSION_DENIED`.
4. **Identity spoofing (profile):** User A creates `/users/userA` with `uid: "userB"` → `PERMISSION_DENIED`.
5. **Shadow field injection:** User A creates `/users/userA` with `{ ..., "isAdmin": true }` → `PERMISSION_DENIED`.
6. **Fake timestamp:** User A creates `/users/userA` with client-supplied `createdAt` not equal to `request.time` → `PERMISSION_DENIED`.
7. **Orphaned note write:** User A creates `/users/userA/notes/n1` without existing parent `/users/userA` → `PERMISSION_DENIED`.
8. **Cross-user note list/get:** User B lists `/users/userA/notes` → `PERMISSION_DENIED`.
9. **ID poisoning:** User A creates `/users/userA/notes/<150-char junk>` → `PERMISSION_DENIED`.
10. **Immutable field tampering:** User A updates `ownerId` or `createdAt` on an existing note → `PERMISSION_DENIED`.
11. **Value poisoning / unbounded body:** User A updates note `body` with >8000 characters or `tags` with >10 items → `PERMISSION_DENIED`.
12. **Unlisted collection write:** Any user writes `/test/connection` or `/admin/flags` → `PERMISSION_DENIED`.
