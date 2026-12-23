# Production setup: decisions for the owner

> **Postponed by the owner, 2026-12-23**, until development is finished. No recommendation below has been accepted yet.

For OPS-01, OPS-02 and SEC-08. Prices checked 2026-12-23, in US dollars, before tax; check them again before paying. Nothing here has been created, bought or changed.

## The short version

| #   | Decision                | Recommendation                                             | Cost                    |
| --- | ----------------------- | ---------------------------------------------------------- | ----------------------- |
| 1   | When to start paying    | Domain and email now; the production project later         | -                       |
| 2   | Domain                  | One short domain you own, bought at any registrar          | About $10 to $15 a year |
| 3   | Email sender            | Resend, free plan                                          | $0                      |
| 4   | Code or link in emails  | A 6-digit code                                             | $0                      |
| 5   | Supabase plan           | Pro, in a separate organization; dev stays free            | $25 a month             |
| 6   | Region                  | Closest to most users. **Can't simply be changed later**   | $0                      |
| 7   | Backups                 | Daily, kept 7 days (part of Pro)                           | $0                      |
| 8   | Staging project         | None yet; dev does that job                                | $0                      |

**Now: about $10 to $15 a year. Once production exists: about $25 a month more.**

## The decisions

### 1. When to start paying

- **Recommended:** do the domain and email first, on `meditrack-dev`. That ends the limit of a few emails an hour and lets us test codes. Create the production project only when testers are close.
- **Why:** account deletion (PRIV-01) and a privacy policy (PRIV-02) are needed before real people's data goes in, so a production project would sit unused until then, at $25 a month.
- Changing the email settings of `meditrack-dev` needs your separate approval.

### 2. Domain

- Needed for sending email, and later for the website, privacy policy and safer app links.
- `.com` costs about $10 to $11 a year and `.app` about $14 (third-party price lists; the first year may differ).
- **You choose the name.** Check first that no other health app or brand uses it. "MediTrack" is a common name, so do this before the store listing too.

### 3. Email sender

| Service               | Free                                | First paid plan             |
| --------------------- | ----------------------------------- | --------------------------- |
| **Resend** (proposed) | 3,000 a month, at most 100 a day    | $20 a month for 50,000      |
| Postmark              | 100 a month                         | $15 a month for 10,000      |
| Amazon SES            | -                                   | About $0.10 per 1,000; more setup work |

- 100 emails a day is enough for testers and a small launch. Supabase also starts at 30 an hour with an own sender; that can be raised.
- **To know:** Resend sends from the US, Ireland, Brazil or Japan, and keeps its account data in the US. It would see users' email addresses, but no medicine data. The privacy policy has to name it.

### 4. Code or link in emails

- **Recommended: a code** the user types into the app. It works when the email is opened on another device, and mail filters can't use it up. Today's link shows a blank page on a computer.
- The email text and part of the app's code check already exist. The screens need a small change.

### 5. Supabase plan

- **Free isn't suitable for real users:** no backups, and a project is paused after a week without activity.
- **Pro, $25 a month:** daily backups, no pausing, one smallest server included, and the leaked-password check you couldn't turn on before.
- One organization can't mix free and paid projects. With production in its own organization, dev stays free. In the same one, dev would cost about $10 a month more.
- Keep the spending cap on. It doesn't cover everything: servers and add-ons are billed anyway.

### 6. Region

- Choose where most users will be. If that is India: Mumbai (`ap-south-1`).
- Moving later means a new project and moving the data. Where health data may be stored can also be a legal question, so ask your adviser before real users join.

### 7. Backups

| Option                   | Could lose at worst | Cost                                        |
| ------------------------ | ------------------- | ------------------------------------------- |
| **Daily** (proposed)     | Up to a day         | Included in Pro                             |
| Any moment (add-on)      | About 2 minutes     | About $105 a month more, larger server included |

- Phones keep their own copy, but the app isn't built to refill the server from it, so don't count on that.
- We practise one restore into a temporary project. That costs a few cents an hour or less, and we delete it afterwards with your approval. Sign-in settings aren't part of a restore, so we write them down.

### 8. Staging project

- The original plan has one between dev and production. For one developer it adds cost and work, so dev can do the job until real users depend on the app. This changes `DEPLOYMENT.md` §2.

## Not a choice: allowed links (SEC-08)

Production gets only the three exact app links (`meditrack://auth-callback`, `verify-email`, `reset-password`) and the real website. No wildcards or home-network addresses.

## What I need from you

1. The domain name, bought in your own account.
2. A Resend account, or another choice.
3. Where most of your users will be.
4. Yes or no to: a code instead of a link, no staging project, and daily backups.

You create the accounts and enter payment details, passwords and keys yourself. I prepare each step and ask before changing any hosted setting.

## Sources

[Supabase pricing](https://supabase.com/pricing) · [Supabase backups](https://supabase.com/docs/guides/platform/backups) · [Restore to a new project](https://supabase.com/docs/guides/platform/clone-project) · [Supabase billing](https://supabase.com/docs/guides/platform/billing-faq) · [Resend pricing](https://resend.com/pricing) · [Resend regions](https://resend.com/docs/dashboard/domains/regions) · [Postmark pricing](https://postmarkapp.com/pricing) · [Amazon SES comparison](https://mailtrap.io/blog/transactional-email-services/) · [.app prices](https://costgoat.com/compare/domains/app) · [Cloudflare domain prices](https://costgoat.com/pricing/cloudflare-domains)
