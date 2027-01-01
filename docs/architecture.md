# Architecture

## Flow

1. **Sign-in**: Google is the only way to authenticate, for the browser and
   for API clients (iOS app, Chrome extension). The server is the OAuth client
   of Google, accepts any verified Google account (up to `MAX_USERS`), and issues its own
   session cookie (browser) or opaque bearer token (clients). Each token
   belongs to a user (their lower-cased email), and everything below acts for
   that user's household: its items, its Woolworths session, its passkey (see
   [Households](#households)). Endpoints,
   token lifetime and the client contract are in [`auth.md`](auth.md).
2. **The web app** (`src/admin.ts`, pages in `src/admin-pages.ts`): signed-in
   pages share a top navigation (marking the current page with
   `aria-current="page"`, plus Sign out): **Items** (`/`) lists, edits and
   removes the user's items, **Cart** (`/cart/manage`) lists the household's
   Personal Shopper cart with a Remove button per entry and a Check out button
   that shows what was added to the Woolworths cart and what stayed (the
   button exists only when the server has a Woolworths cart client), **Add item** (`/items/new`) adds one, **Household**
   (`/household/manage`) manages the household and **Account** (`/account`)
   shows the user's own active sessions with a revoke button and whether a
   Woolworths passkey is registered, with a "Remove passkey" button when one
   is (`POST /account/passkey/remove`: session cookie, same rate limit as
   `DELETE /woolworths/passkey`, both through `removePasskey` in
   `src/passkey.ts`, which also deletes the household's stored Woolworths session). Form posts return to the page they came
   from, showing validation errors there. The household page is not at
   `/household` because `GET /household` is the JSON member list, and the cart
   page is not at `/cart` because `GET /cart` is the JSON entry list. Items
   are the signed-in user's own, kept across three tables (`src/items.ts`,
   `ItemStore`): `items` (an id and, optionally, a household-chosen `name` and
   the looked-up `listing`), `item_words` (the trigger phrases that resolve to
   an item — a word belongs to exactly one item) and `item_candidates` (an
   item's stockcode/quantity options, an unordered set with no primary or
   alternative distinction — see `pickCheapest` in the cart section below). An item is the
   household's own concept of a product (e.g. "kitchen garbage bags"), listed
   one row per item: its trigger words display-cased, one per line, under its
   title (its name, else its listing, else its first word), and every
   candidate's stockcode and quantity listed against the row, not just the
   first — sorted by title (case-insensitive, numbers in natural order;
   storage order is untouched). It is behind Google sign-in
   (`/login` is a "Sign in with Google" button; routes in
   `src/login.ts`). Since
   Woolworths' search is broken (see risks below), there's no in-app product
   search; you find a product on woolworths.com.au yourself and paste its URL
   in, and the stockcode is parsed out of `/shop/productdetails/<stockcode>/...`.
   Requests with `Accept: application/json` and a bearer token get JSON
   instead of the web UI's redirects: `GET /items`,
   `POST /items`, `PATCH /items/:id`, `DELETE /items/:id`, `GET /cart`,
   `DELETE /cart/items/:id`, `POST /cart/checkout`,
   the household routes below, and `401 {error}` when unauthenticated. The web app owns the root-level paths `/`, `/login`, `/logout`, `/account`, `/items`, `/household` and `/sessions`; everything else lives under `/auth`, `/cart`, `/pickup`, `/woolworths` or `/healthz` (the web app's cart page and the cart's JSON routes, which accept the session cookie, are the exceptions under `/cart`). Saving a user's items replaces
   them in one transaction, so a reader never sees a partial list; an item that keeps its id keeps its cart entry. An
   item's `listing`, the product's title on woolworths.com.au, is looked up
   with `WoolworthsClient.listing` (below) for its first candidate when the
   item is added or that candidate's stockcode changes, and backfilled in the
   background for items without one. A failed lookup is logged and never
   fails the request. An item's further candidates (e.g. the same product sold
   both individually and in a multipack) are editable from the web admin's
   add-item and item-edit forms, the JSON API (`PATCH /items/:id`) and the iOS
   app's edit-item sheet. See [`auth.md`](auth.md#using-the-token).
3. **The `extension/` Chrome extension** and **the `ios/` app** are clients of
   that JSON API: from the Woolworths product page (extension) or share sheet
   (iOS) they add a product from its URL. See
   [`extension/README.md`](../extension/README.md) and
   [`ios/README.md`](../ios/README.md); both sign in with the client flow in
   [`auth.md`](auth.md#api-client-sign-in).
4. **The Personal Shopper cart** (`src/cart-store.ts`, `CartStore`) holds the
   household's wishes: the `cart_entries` table, one row per item with a
   count, keyed by household like items. Adding picks no product and never
   contacts Woolworths, so a price change before checkout cannot make the
   choice stale. There are two ways in: an iCloud Reminders list that the
   server syncs (below), and `POST /cart/items` (`src/cart.ts`), which the iOS
   app's App Intent calls with a bearer token and a spoken phrase. It
   resolves the phrase against the token's user's items and adds one to that
   item's count. `GET /cart`, `DELETE /cart/items/:id` and the Cart page
   read and edit the cart. **Checkout** (`POST /cart/checkout`,
   `src/checkout.ts`; bearer token or session cookie) sends the cart to the
   Woolworths cart. It reads the Woolworths cart once first
   (`WoolworthsClient.trolley`); an entry any of whose candidates is already in
   it, in any quantity, counts as satisfied: it is not added, leaves the cart
   (only the counted amount) and is reported in `skipped`. Otherwise it picks
   the candidate with `pickCheapest` at current prices, adds that candidate's quantity times the entry's count
   with `WoolworthsClient.addToCart`, and removes the count it added (so
   anything added to the cart meanwhile stays). An entry that fails stays in the
   cart and is reported in `failed`; a rejected Woolworths session is a `502`
   after removing the entries that had already landed. A cart that cannot be
   read is also a `502`, with nothing changed, so a duplicate is never risked.
   Limits: a product the item has no candidate for, or one added to the
   Woolworths cart after the read, is not detected, and any quantity of a
   present candidate counts as satisfied. It never places an
   order; paying stays manual. Contract in
   [`auth.md`](auth.md#the-cart).
5. **Pickup arrival**: `POST /pickup/en-route` and `POST /pickup/arrived`
   (`src/pickup.ts`) tell Woolworths a Direct to boot customer is on their way or
   has parked in a bay. The body carries the `w.wowpu.com.au/<code>` short link
   from the ready-order SMS, or the `myorder.woolworths.com.au/pickup/order` link
   it redirects to, each checked strictly before any call. A short link is
   resolved with one 5s request that never follows redirects and sends no
   cookies; its `Location` must pass the `myorder` check. `PickupClient`
   (`src/woolworths/pickup.ts`) exchanges the long link at
   `prod-apix.woolworths.com.au/signed-link-provider/SignedLink/Verify` for a
   short-lived bearer token (its `orderNo` claim names the order), not the
   household's session, then calls `/handover/portal/v1/wow/customer/orders/<orderNo>`:
   `featureStatus` (location consent) then `enroute`, or `Checkin/atdrivebay`.
   Both answer the order's status, plus the store's name and address from the
   order Woolworths returns (it gives no store coordinates).
   A link Woolworths rejects is a `422`, other upstream failures a `502`. Links,
   tokens and coordinates are never logged. The iOS app's Pickup tab and its
   Siri pickup shortcuts are the clients; after the tab's `en-route` it geocodes
   the store's address on the device, watches a 150 m `CLMonitor` geofence
   around it and calls `arrived` on entry. Its Share extension leaves a shared link in the shared Keychain
   access group for the app to pick up, the short `w.wowpu.com.au` link as
   received. Contract in
   [`auth.md`](auth.md#pickup-arrival).
6. **`WoolworthsClient`** (`src/woolworths/client.ts`) calls Woolworths'
   unofficial API directly. `POST /api/v3/ui/trolley/update` for cart changes
   is confirmed working against a live cart. `GET /apis/ui/product/detail/<stockcode>`
   is read-only and works with the same session cookies (and fails without
   them); `GET /apis/ui/Trolley` (not `/api/v3/ui/trolley`) is the cart read:
   `AvailableItems[].Stockcode` and `Quantity` are what is in it, and the other
   `*Items` arrays are not counted; `Product.DisplayName` is the listing text and `Product.Price` (a plain
   number) the current price, `undefined` when unavailable or unparsable.
   `POST /apis/ui/Search/products` for search is confirmed broken or
   deprecated; see the risks below. When an item has more than one candidate,
   checkout (`src/checkout.ts`, `pickCheapest`) looks up the price of
   each of the item's candidates and adds whichever has the lowest price per
   unit, falling back to the first candidate (in stored order) when a price
   lookup fails or none is cheaper — a candidate's price lookup failing never
   fails the checkout; an item with one candidate costs no lookup.
7. **`SessionStore`** (`src/woolworths/session.ts`) holds a user's cookie jar
   (the `woolworths_sessions` table, via `PgSessionStorage`) those calls
   authenticate with and refreshes it through `GET /auth/heartbeat`
   (Woolworths' endpoint, not this server's). `UserWoolworths`
   (`src/users/woolworths.ts`) creates one `SessionStore` and
   `WoolworthsClient` per user on first use and caches them. The stored
   session is the household's, so its members act on one Woolworths account;
   households never share a session. The keepalive timer visits one member per
   household.

## Households

A household (`src/households.ts`, `HouseholdStore`) is the unit that owns items,
the Woolworths session and the passkey credential; its members each keep their
own Google sign-in and tokens. The stores stay keyed by email and resolve it
to the user's household, so everything that acts for a user (cart, Reminders
sync, scripts, `/`) reads and writes the household's shared state. A new
user starts in a household of their own.

- Any member creates an invite code (`POST /household/invites`): 16
  random bytes, base64url, single use, valid 24 hours; only its SHA-256 is
  stored. A household holds at most `MAX_INVITES_PER_HOUSEHOLD` unexpired
  invites.
- Joining (`POST /household/join` with `{code}`) moves the joiner into
  the inviter's household and consumes the code. Their previous household,
  with its items, session and passkey, is deleted when they were its only
  member. An unknown, expired or used code is `400`; a code to the joiner's
  own household is `409`.
- Leaving (`POST /household/leave`) moves the user into a new, empty
  household, deleting the old one if they were its last member. A user who
  is their household's only member gets `409`, since there is nothing to
  leave.
- `GET /household` lists the members (`{members:[{email, you}]}`).
- Members edit one shared list; concurrent edits replace the whole list, so
  the last save wins. Saves lock the household row, so they run one at a
  time.

Membership changes are serialised by a Postgres advisory lock, so a household
is never deleted while someone joins it.

## Data

All state is in Supabase Postgres, reached with `DATABASE_URL` from the server
only (no Supabase client keys, no client access), always over SSL unless the
database is on the same machine. The schema is
`supabase/migrations/*.sql`, applied with the Supabase CLI; the server never
migrates. Every table has row level security enabled and no policies, so the
`anon` and `authenticated` roles can read and write nothing; the server uses
the privileged role.

| Table                 | Holds                                                                          |
| --------------------- | ------------------------------------------------------------------------------ |
| `households`          | A group of users sharing one Woolworths account; the key of the shared data.   |
| `users`               | One row per email (lower-cased, unique), in one household.                     |
| `tokens`              | Hashed bearer tokens and web sessions, per user, with client and expiry.       |
| `items`               | A household item: id, position, optional display name and looked-up listing.   |
| `item_words`          | The trigger phrases that resolve to an item (one row per word).                |
| `item_candidates`     | An item's stockcode/quantity options, an unordered set.                        |
| `woolworths_sessions` | A household's Woolworths cookie jar.                                           |
| `passkey_credentials` | A household's passkey credential, AES-256-GCM encrypted (IV, tag, ciphertext). |
| `household_invites`   | Hashed single-use invite codes, with household, creator and expiry.            |

`CredentialStore` (`src/users/credentials.ts`: `get`, `put`, `has`, `delete` per household)
encrypts with `CREDENTIALS_ENCRYPTION_KEY` before the credential reaches the
database, so the key is never stored there and the credential is never logged.
The server refuses to start without the key when any credential exists.

On start, `importLegacyFiles` (`src/users/import.ts`) imports `items.yml`,
`session.json`, `passkey-credentials.json` and `tokens.json` from
`ITEMS_PATH`, `SESSION_PATH`, `PASSKEY_CREDENTIALS_PATH` and `TOKEN_STORE_PATH`
when they exist: tokens keep their emails and the rest becomes the owner's. A
file is imported only into an empty destination and then renamed with an
`.imported` suffix, so nothing is lost and the import never runs twice.

## Reminders queue

A shared iCloud Reminders list ("Shopping List" by default) is the queue the
server drains into the Personal Shopper cart. Adding a reminder to it, such as with Siri's
built-in "add milk to my Shopping List", queues that item.

`ICloudRemindersClient` (`src/reminders/client.ts`) polls that list over
iCloud's CalDAV interface (`https://caldav.icloud.com`), authenticated with
an app-specific password (`ICLOUD_USERNAME` /
`ICLOUD_APP_SPECIFIC_PASSWORD`, generated at appleid.apple.com, not the
Apple ID password itself). `syncReminders` (`src/reminders/sync.ts`) runs on
an interval (`REMINDERS_SYNC_INTERVAL_MS`, default 5 minutes) from
`src/server.ts`: for each pending reminder it resolves the title against
the owner's items (an exact, normalised match on the trigger word), adds one
of that item to the owner's Personal Shopper cart, and deletes the
reminder once it is in the cart. The sync never contacts Woolworths, so it does not
depend on a live session. A reminder with no mapping, or one that fails to be
added, is left queued and retried on the next interval. This is opt-in: deployments that don't set both
iCloud env vars skip it entirely. It is server-side only and needs no sign-in.
The list belongs to the operator, so the sync acts for one user, the owner
(`REMINDERS_OWNER_EMAIL`, required to enable the sync): it resolves
titles against the owner's items and adds to the owner's cart.

## Session capture

Woolworths' login (Auth0 at `auth.woolworths.com.au`) signs in without a
password or SMS code when a discoverable passkey is available, and sits behind
Akamai Bot Manager. Two paths produce a user's stored session:

- **Passkey login** (`src/woolworths/passkey.ts`): plain `fetch` with a cookie
  jar, no browser. It walks `GET /auth/login` through the redirects to the
  Auth0 identifier page (`/u/login/identifier?state=…`), reads the WebAuthn
  challenge from the page's embedded context
  (`screen.data.passkey.public_key.challenge`), and signs it with the stored
  credential's private key: `clientDataJSON` for origin
  `https://auth.woolworths.com.au`, `authenticatorData` of the RP ID hash, flags
  `0x05` and a timestamp sign count. Ed25519 keys sign raw, ES256 (P-256) keys
  produce a DER signature. The assertion is posted to the identifier form;
  following `/authorize/resume` and `/auth/callback` leaves the jar holding
  `w-rctx`, `wow-auth-token`, `prodwow-auth-token`, `w-aref` (httpOnly,
  `/auth`-scoped) and `w-loggedin`. Cookies set by the responses are kept
  (deletions applied); the session stores the required ones plus any Akamai
  cookies. Errors distinguish an Akamai block (403, non-HTML or "Access
  Denied" response), a rejected passkey and missing cookies. `pnpm passkey-login`
  runs it by hand, for the same `--user`.
- **Manual capture** (`pnpm capture-session`, `scripts/capture-session.ts`):
  opens a visible browser, waits for you to log in and set your Click &
  Collect store/pickup slot by hand, then extracts the required cookies into
  the user's session.

The iOS app registers a user's passkey without the CLI
([`ios/README.md`](../ios/README.md#woolworths-passkey)): Settings > Woolworths
passkey opens the Woolworths login in a `WKWebView` with a user script
(`passkey-authenticator.js` in `PersonalShopperKit`) that replaces
`navigator.credentials.create` and `get` for public-key requests with a
software ES256 authenticator (WebCrypto, `none` attestation). The script posts
each credential it creates to a native message handler, which accepts it only
from a frame on `auth.woolworths.com.au` and uploads it with
`PUT /woolworths/passkey` in the form below; the screen reports the server's
error and dismisses on success. A few seconds later, once the browser has
closed, the app calls `POST /woolworths/passkey/verify`, retrying quietly, and
the settings screen shows "Verified" or, only after the retries, "Not
verified". The
same screen shows whether a passkey is registered and removes it with `DELETE`.

The Chrome extension registers a user's passkey without the CLI
([`extension/README.md`](../extension/README.md#woolworths-passkey)): its
service worker attaches a virtual authenticator to a new tab with
`chrome.debugger` (the same options as the script), the user logs in and
accepts Woolworths' prompt, and the credential read with
`WebAuthn.getCredentials` is uploaded with `PUT /woolworths/passkey`
([`auth.md`](auth.md#registering-a-woolworths-passkey); `src/passkey.ts`),
which stores it through `CredentialStore` and drops the user's cached session
store so the next login uses it. `GET` and `DELETE` on the same path report and
remove it, and `/account` shows whether one is registered, with a "Register
passkey" (or "Replace passkey") button that opens the extension's options page:
a content script on the web app's origin (`extension/web-app.js`) marks the page
as having the extension and asks the service worker to open the options page
with `?register=1` (reusing an open options tab), which starts the registration
unless the user is signed out, one is already running or Incognito access is
off. The page needs no extension ID and shows install guidance instead when the marker is absent. These routes need
`CREDENTIALS_ENCRYPTION_KEY`.

`pnpm register-passkey` (`scripts/register-passkey.ts`) registers the
credential from a developer machine: it opens a headed Chrome (the only passkey step that needs a
browser) with a virtual authenticator, you
log in and accept Woolworths' prompt to create a passkey, and the credential
(the output of `WebAuthn.getCredentials`) is encrypted and stored for the user
(`--user <email>`, default the owner) through `CredentialStore`. The scripts
read `DATABASE_URL` and `CREDENTIALS_ENCRYPTION_KEY` from the environment. It
grants login to the account, so treat it like a password.

### Heartbeat refresh

`GET /auth/heartbeat`, sent with the cookie jar, returns
`{"refreshed":true}` and re-issues `w-rctx`, `wow-auth-token`,
`prodwow-auth-token` and `w-loggedin` (1 hour lifetime) plus `w-aref` (30
day lifetime, re-issued on every call, so it rotates). `SessionStore.refresh`
calls it with browser-like headers and writes every re-issued cookie back to
`session.json` atomically (temp file plus rename). It runs:

- on demand, when a request finds the tokens older than 55 minutes;
- on a timer (`SESSION_KEEPALIVE_INTERVAL_MS`, default 6 hours, `0`
  disables) that visits every user with a stored session (the owner and
  everyone with an active token), so each 30 day `w-aref` window keeps rolling
  while idle.

A non-200, `refreshed:false`, or a response without a new `w-aref` is a
rejected session. If the user has a stored passkey credential,
`SessionStore` runs the passkey login and persists the result; concurrent
callers for the same user share one refresh and one login. Otherwise the request
fails with the session-expired error (and the Reminders sync leaves items
queued) until `pnpm passkey-login` or `pnpm capture-session` is run. A failed
passkey login surfaces its own error; the next call retries it.

When no session is stored (cleared after a failed sign-in, say) but the user has
a passkey credential, `SessionStore.load` signs in with it, saves the session
and returns it; concurrent callers share one sign-in. Without a credential it
throws the session-expired error. `find` never signs in, so the keepalive timer
skips users with no stored session.

## Deployment

Runs as one always-on Fly.io machine in `syd`, publicly reachable over HTTPS
so the clients work from any network. The image is a multi-stage Node
build with production dependencies only and no browser; Chrome is only used
by the one-off `pnpm register-passkey` and `pnpm capture-session` on a
developer machine. State is in Supabase Postgres (above); a Fly volume at
`/data` is only needed to hold single-user files for the start-up import.
Because the server is on the
internet, `/auth/*` is rate limited per client IP (keyed on `X-Forwarded-For`
when `TRUST_PROXY=true`), the session cookie is `Secure` over HTTPS, and
`GET /healthz` is the unauthenticated health check.
See [`deployment.md`](deployment.md).

## Risks / open questions

- **Session lifetime**: `wow-auth-token` and `prodwow-auth-token` are
  short-lived JWTs (refreshed after 55 minutes in `SessionStore`). The
  heartbeat keeps the login alive for as long as `w-aref` (30 days, rotated
  on each refresh) stays valid. When the refresh is rejected the server
  signs in with the stored passkey; without one, run `pnpm capture-session`
  again.
- **Passkey login**: depends on Woolworths keeping discoverable-passkey login
  and on Akamai accepting plain HTTP requests with browser-like headers;
  either can change without notice, in which case the login fails with a descriptive
  error. Whether the Click & Collect store/slot survives a passkey login
  (rather than a hand-captured session) is unverified; if items land against
  the wrong store, re-select it with `pnpm capture-session`.
- **Anti-bot**: Akamai Bot Manager cookies (`bm_sv`, `_abck`, `ak_bmsc`) are
  present on woolworths.com.au but are optional in a session: the passkey
  login, `GET /auth/heartbeat` and an authenticated read
  (`GET /api/v3/ui/trolley`, which reports the account as signed in) all
  succeed without them, over plain HTTP with browser-like headers. Cart writes
  (`POST /api/v3/ui/trolley/update`) without them are unverified, as they
  mutate the real cart; if Akamai challenges writes, a hand-captured session
  (`pnpm capture-session`) still carries them.
- **Click & Collect store/slot persistence is confirmed working.** Picking
  the store by hand in `pnpm capture-session`'s real browser, then replaying
  the captured cookies through `WoolworthsClient.addToCart`, successfully
  added an item to the live cart — the fulfilment store selected during
  capture does carry over onto subsequent API-only cart calls. Store lookup
  itself is also confirmed: `GET /api/v3/ui/fulfilment/stores?postcode=XXXX`
  returns nearby stores, each with a `FulfilmentStoreId` and
  `FulfilmentMethod` (`DriveUp` is Direct to boot, `DTBNow` is Direct to boot
  Now, `Pickup` is in-store); saving a selection requires an authenticated
  session (an anonymous save redirects to `/shop/securelogin`).
- **`POST /apis/ui/Search/products` is confirmed broken or deprecated.**
  Against a real authenticated session it returns a generic 400 ("Sorry an
  error has occurred") regardless of the request body shape — adding the
  extra community-documented fields (`formatObject`, `isSpecial`, `isBundle`,
  `isMobile`, `groupEdmVariants`) made no difference. `pnpm search-product`
  doesn't currently work; find stockcodes by hand instead from a product's
  URL (`/shop/productdetails/<stockcode>/...`). `addToCart` is unaffected.
- **No on-device path into the Woolworths app exists.** Its
  `apple-app-site-association` file (`https://www.woolworths.com.au/.well-
known/apple-app-site-association`) confirms `/shop/productdetails/*` is a
  registered universal link, so opening a product URL deep-links into the
  app's product page, but there's no documented URL parameter, App Intent, or
  Siri Shortcut donation that adds to cart from there, so it still needs a
  manual tap. An on-device-only flow can't replace this repo's server.
