# Authentication tokens

How GridLearnia issues, checks and revokes credentials. Benchmarked against
the [OWASP JWT cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_Cheat_Sheet.html),
[RFC 8725](https://datatracker.ietf.org/doc/html/rfc8725) (JWT BCP),
RFC 9700 (OAuth security BCP, refresh rotation) and
[NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b/authenticators).

## Token kinds

| Token | Format | Lifetime | Stored server-side | Revoked by |
|---|---|---|---|---|
| Access | JWT, HS256, `iss=gridlearnia-api`, `aud=gridlearnia`, `typ=access`, claims `sub`, `tenantId`, `ver` | 15 min (`JWT_EXPIRES_IN`) | no; `ver` is checked against `users.tokenVersion` on every request | bumping `tokenVersion` (password reset, sign-out-everywhere) |
| Refresh | JWT, own secret, `typ=refresh`, claims `sub`, `jti`, `fam` | 7 days sliding (`JWT_REFRESH_EXPIRES_IN`), capped at 30 days per sign-in (`SESSION_MAX_DAYS`) | yes, `refresh_tokens` row per `jti` | logout (family), reuse detection (family), password reset / sign-out-everywhere (all) |
| 2FA challenge | JWT, own secret, `typ=2fa` | 15 min | no | expiry |
| Email code | 6 digits, `randomInt`, SHA-256 stored | 10 min, 5 guesses | yes | use, newer code, reset |
| Verify / reset / invite link | 32 random bytes, SHA-256 stored | 24 h / 1 h / 7 days | yes | single use (atomic) |

All three JWT kinds use **different secrets** and verify with a **pinned
algorithm, issuer and audience**, so none can stand in for another and `alg`
tricks (`none`, HS512) fail. See `src/auth/token.service.ts`.

## Refresh rotation and reuse detection

Each `/auth/refresh` consumes the presented token (atomically) and returns a
new one in the same family. If a consumed token is presented again more than
10 seconds later, two parties hold it: the whole family is revoked, an
`REFRESH_TOKEN_REUSE` audit entry is written, and the user signs in again.
The 10-second grace covers two tabs refreshing at once.

## Sign-in protections

- Unknown email, locked account and wrong password all return **the same
  message after one bcrypt comparison**: no account enumeration by message or timing.
- **Per email + IP**: 5 failures, refilling over 15 min, then 429. The real
  user on another network is unaffected.
- **Per account**: 20 failures from anywhere lock it for 15 min and email the
  owner. 15 wrong 2FA codes in an hour do the same.
- **2FA**: attempts are counted atomically *before* comparing; at most 10
  codes per user per hour; comparisons are constant-time.
- **Passwords**: bcrypt cost 12 (older hashes upgrade on next login), ≤ 72
  bytes, common/trivial passwords and ones containing the email name are refused.
- Registration says "already registered" (the flow needs it) behind a 5/min limit.

## Configuration

```
JWT_SECRET=          # openssl rand -base64 48   (each one different)
JWT_REFRESH_SECRET=
JWT_2FA_SECRET=      # new: required in production
JWT_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d
SESSION_MAX_DAYS=30
TRUST_PROXY=         # hop count / CIDRs; see .env.example
```

In production the API **refuses to start** if any secret is missing, shorter
than 32 characters, still a placeholder, or shared with another.

## Deploying this change

1. Set `JWT_2FA_SECRET` (new) and confirm the other two secrets are strong and distinct.
2. `npm run prisma:migrate:deploy` (adds `users.tokenVersion`, `refresh_tokens`).
3. Everyone is signed out once: tokens minted before the deploy have no
   `iss`/`aud`/`ver` and no refresh record.
4. Both frontends now call `POST /auth/logout` on sign-out. `POST /auth/logout-all`
   (authenticated) is available for a "sign out of all devices" button.

## Known limits

- Login throttles live in the in-memory `TokenBucketStore`: per instance.
  Swap in Redis before running more than one API instance.
- Per-IP limits are only as good as `TRUST_PROXY` (see MULTI_TENANCY.md).
- Email codes are a weaker second factor than TOTP or passkeys; offering
  those (at least for SUPER_ADMIN and school admins) is the next step up.
