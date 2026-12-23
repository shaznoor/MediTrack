# Account deletion and data export: plan

**Status:** APPROVED with the recommendations in §3, 2026-12-23. **Steps 1 and 2 accepted, 2026-12-23. Step 3 (deploy to dev and test on a phone) not started.** The function isn't deployed, so on a phone deletion would only say that it isn't available. Covers PRIV-01, and prepares PRIV-03 and the "file stays on the phone" part of PRIV-06. It replaces the design in `SECURITY.md` §7.

## 1. What people get

1. **Settings → Delete account.** Removes the account and everything in it, on the server and on this phone. Guests too.
2. **Settings → Download my data.** One complete file (JSON) and one table of doses for a spreadsheet (CSV).

## 2. Rules to meet

Read on the stores' and Supabase's own pages, 2026-12-23. Not legal advice.

- **Google Play:** deletion inside the app **and** through a web link that works without the app. Anything kept must be explained to users.
- **Apple:** deletion must start inside the app. Switching an account off isn't enough. Automatically made guest accounts must be deletable too. Asking people to confirm who they are is allowed. With Sign in with Apple, its access must also be withdrawn at Apple.
- **Supabase:** a user is deleted with a server-only key. Sign-ins end, but a pass already handed out (access token) stays valid until it runs out.

## 3. Decisions for the owner

| #   | Question                                      | Recommendation                                                                 | Alternative and its cost                                                                                                         |
| --- | --------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| 1   | When does deletion happen?                    | **At once, for good.** Simple and easy to explain.                             | A waiting period (for example 14 days) lets people change their mind, but needs a timer, a database change and a "restore" flow. |
| 2   | How do people confirm?                        | **Type DELETE, and enter the password** (or repeat Google sign-in). Guests only type DELETE; they have no password. | Only a button: quicker, but anyone holding an unlocked phone could delete everything.                                            |
| 3   | Where is the download made?                   | **On the phone.** No copy of someone's medical entries is left on a server.    | On the server with a link that expires, as `SECURITY.md` §7 says: more parts, and a sensitive file to protect.                   |
| 4   | A single deleted medicine (PRIV-03)           | **After 30 days, clear its notes, instructions and other details; keep the name and dose that history shows.** Decided and built separately. | Keep everything and say so in the app and the privacy policy.                                                                    |

## 4. Deletion

### On the server: one small function, `delete-account`

- Takes the user **only** from the verified sign-in. It accepts no user ID.
- Registered users must have signed in within the last 10 minutes, checked by the server and not just by the screen.
- Deletes the sign-in user. The database then removes profile, medicines, schedules, times, plan history, doses and dose history by itself. The existing test "deleting the account removes all of it" covers this, so **no database change is expected**.
- The powerful server key exists only inside the function. Logs hold success or failure, never who.
- Asking twice does no harm.

### On the phone

1. The screen says what will be lost, including changes not sent yet, and offers **Download my data** first.
2. The user confirms (decision 2). An internet connection is needed; without one, nothing starts.
3. Syncing stops, and the server deletes the account.
4. Only then does the phone remove its data file, sign-in, account notes, planned reminders and reminders still showing. Then it opens the welcome screen.

| If this happens                        | Then                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------ |
| The server refuses or can't be reached | Nothing is removed; the account opens again.                                                     |
| The answer is lost on the way          | The app asks whether the account still exists before it removes or keeps anything.               |
| The app closes halfway                 | A small note lets the next start finish the job.                                                 |
| Someone else's unsent data is on it    | Untouched. Only the deleted account's files go.                                                  |

### Another phone with the same account

It can't sync or bring anything back: new rows need an account that no longer exists. It is signed out when its pass runs out. Its copy of the data stays on that phone, because the app can't always tell "deleted" from "signed out by the server", and must not erase unsent changes on a guess. So the sign-in screen gets **Remove the data kept on this phone** (this also closes that part of PRIV-06), and the deletion screen says so.

### Backups

Server backups may hold deleted data until they expire. How long depends on the production plan, which is postponed. The privacy policy has to state it.

## 5. Download

- Contents: profile settings, medicines (archived ones too), schedules, doses with corrections and notes. Never tokens or internal IDs that mean nothing to people.
- Read from the server for the signed-in user only, page by page, under the existing access rules. No server change.
- Unsent changes are synced first. If that fails, the user is told what would be missing and chooses.
- Handed to the phone's own save/share window. The app warns that the file isn't protected and removes its temporary copy.
- **Two packages needed, to be approved first:** `expo-file-system` (write the file) and `expo-sharing` (open the save/share window). Both are Expo's own.
- Spreadsheet cells that look like formulas are made harmless.

## 6. Steps

Each ends with a stop for approval.

| Step | What                                                                 | Needs separately                          |
| ---- | -------------------------------------------------------------------- | ----------------------------------------- |
| 1    | Server function and its tests, on this computer only                 | —                                         |
| 2    | Delete account in the app, with tests                                | —                                         |
| 3    | Put the function on `meditrack-dev`; test on the phone with throwaway accounts | Approval to deploy, and per test account  |
| 4    | Download my data                                                     | Approval for the two packages             |
| 5    | Remove the data kept on this phone                                   | —                                         |
| 6    | Single deleted medicines after 30 days (decision 4)                  | Approval for a database change            |
| Later | Web page for deletion (Google Play)                                 | Web address and hosting (postponed)       |
| Later | Withdrawing Sign in with Apple                                      | Apple set up first                        |

### Step 1: result

- `supabase/functions/delete-account/`: `handler.ts` (all rules) and `index.ts` (starts it). No packages, no database change.
- The request is `POST` with the user's token and exactly `{"confirm":"DELETE"}`. Anything more, such as a user ID, is refused.

| Answer                      | Meaning for the app                                                       |
| --------------------------- | ------------------------------------------------------------------------- |
| 200 `deleted`               | Gone. Also when it already was, so a lost answer is settled by asking again while the token is valid. |
| 400 `not_confirmed`         | The confirmation is missing or wrong.                                     |
| 401 `signed_out`            | No valid sign-in.                                                         |
| 403 `sign_in_again`         | Registered user, and no password, Google or Apple sign-in in the last 10 minutes. An email link or a renewed token doesn't count. |
| 503 `try_again`             | The server couldn't finish. Asking again is safe.                         |

- Tests: `supabase/tests/delete-account-api.mjs`, 30 checks with rows in all eight tables of a disposable database. The Auth server is a stand-in. Five deliberate mistakes in the function were all caught.

### Step 2: result

- **Settings → Delete account** (`DeleteAccountScreen.tsx`): what goes, unsent changes, the word DELETE, and the password or one more Google sign-in. Capital letters aren't required.
- `delete-account.ts` proves who it is and asks the server; `auth-store.ts` then clears the phone. The password check is a separate sign-in, so a wrong one changes nothing.
- **Lost answer:** asked again at once with the same sign-in. If that fails too, nothing is removed and the user is told it isn't certain. The next try, or the next start of the app, finds out.
- **Limit:** if the answer stays unknown until the sign-in on the phone has run out (up to an hour), the app can't tell any more. The user is then signed out and the data file stays, closed. Step 5 covers it.
- A guest whose sign-in the server no longer accepts can't be deleted from the app; Settings says so.
- The download offer (Step 4) and withdrawing Apple access aren't there yet. **Don't switch Apple on before deletion handles it.**
- Tests: 19 with the real sign-in library and account files, 6 for the screen, 1 each for Settings and the files. A sign-in renewed at the very moment of deletion was left on the phone; found by a test and fixed.

## 7. What must be proven

- Only the caller's account goes; another user's rows are untouched.
- Refused: signed out, damaged or expired pass, sign-in too long ago, a user ID slipped into the request.
- A pass from before the deletion can't read old data or create anything.
- Guest, password and Google accounts. Google sign-in itself still has to be tested first.
- Lost answer, no connection, app closed halfway, unsent changes, a second phone.
- After deletion the phone has no file, sign-in or reminder of that account.
- The download holds everything of this user, nothing of anyone else, and opens in a spreadsheet.

## 8. Not checked yet

- How a real Supabase server answers for a deleted user, and that it reports the time of sign-in as expected. Step 3 checks both on dev; until then, tests use a stand-in.
- iPhone.
