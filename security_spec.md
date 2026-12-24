# StoryFrame AI — Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Identity Isolation**: A `Project`, `BookChapter`, `ProjectVersion`, `FeedbackEntry`, or `UserPrivateInfo` document can never be created with an `ownerId`, `authorId`, or `uid` differing from `request.auth.uid`.
2. **No Self-Promoted Roles**: A `UserProfile` document must always enforce `role == 'user'`. Administrator privileges are checked solely via verified email (`request.auth.token.email_verified == true && request.auth.token.email == 'muthuthangam2005@gmail.com'`) or an immutable `/admins/{uid}` allowlist record.
3. **PII Separation**: Email addresses are stored exclusively inside `/users/{userId}/private/info` and are readable only by the owner or a verified admin.
4. **Master Gate on Subcollections**: `/projects/{projectId}/chapters/{chapterId}`, `/projects/{projectId}/versions/{versionId}`, and `/projects/{projectId}/versions/{versionId}/chapters/{chapterId}` verify parent ownership via `get(/databases/$(database)/documents/projects/$(projectId)).data.ownerId == request.auth.uid`.
5. **Immutable Ownership & Timestamps**: `ownerId`, `createdAt`, and `projectId` are immutable after creation; all `createdAt` and `updatedAt` timestamps must match `request.time`.
6. **Zero Raw API Keys in Firestore**: BYOK provider API keys are encrypted server-side in the Express vault (`AES-256-GCM`) and are never permitted in Firestore documents.
7. **Strict Field & Array Bounds**: Every string has an explicit `.size()` ceiling, every array has a `.size()` limit and element-type check, `bookMeta` and `imageAttribution` maps enforce explicit key whitelists, `chapterNumber` is bounded `1..40`, and every update uses `affectedKeys().hasOnly(...)` combined with `isValid[Entity](incoming())`.

## 2. The "Dirty Dozen" + Chapter Security Attack Payloads
1. **Spoofed Project Owner**: Creating `/projects/p1` with `ownerId: "victim-uid"` while authenticated as `"attacker-uid"`.
2. **Shadow Admin Role Escalation**: Creating `/users/attacker-uid` with `role: "admin"` or `isAdmin: true`.
3. **Unverified Email Admin Spoof**: Calling admin-protected reads/writes with `email: "muthuthangam2005@gmail.com"` and `email_verified: false`.
4. **Shadow Ghost Field Injection**: Updating `/projects/p1` with valid `title` plus an undeclared `apiKey: "sk-leak"` or `isVerified: true` field.
5. **Path ID Poisoning**: Creating `/projects/a_very_long_invalid_id$with_bad_chars...` (>128 chars or invalid characters).
6. **Orphaned Version / Chapter Creation**: Creating `/projects/other-users-project/versions/v1` or `/chapters/ch1` referencing a project the caller does not own.
7. **Client Timestamp Forgery**: Creating `/projects/p1` or `/chapters/ch1` with a backdated `createdAt` (`2020-01-01T00:00:00Z`) instead of `request.time`.
8. **Ownership Transfer on Update**: Updating `/projects/p1` or `/chapters/ch1` to reassign `ownerId` from caller to another user.
9. **Value Poisoning on Update**: Updating `/projects/p1` with `wordCount: -999`, `/chapters/ch1` with `chapterNumber: 41`, or a `title` exceeding 200 characters.
10. **PII Cross-User Read**: Reading `/users/victim-uid/private/info` as another signed-in user.
11. **Unfiltered Collection Scraping**: Listing `/projects` without `where('ownerId', '==', uid)`.
12. **Terminal Status Bypass on Feedback/Reports**: Non-admin user updating `/feedback/f1` to `status: "resolved"` or reading `/reports/r1`.
13. **Cross-User Chapter Read/Write**: Reading, updating, or deleting `/projects/victim_proj/chapters/ch1` as an attacker.
14. **Version Chapter Immutability Bypass**: Attempting to update an immutable snapshot chapter under `/projects/p_owned/versions/v1/chapters/ch1`.
