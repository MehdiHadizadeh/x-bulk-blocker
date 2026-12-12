# x-bulk-blocker

**Safe & simple bulk-block tool for X (Twitter)**  
A tiny browser-console script that blocks a list of accounts by username, with no extensions and no API keys.

Works with the current X.com single-page app. X changes its UI often; if something breaks, see Troubleshooting.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)

## Features

- DOM-based: clicks the same menu items you would
- Matches menu items exactly ("Block @name"), so it never clicks Mute or Report by mistake. Words default to English; for another X language, edit `BLOCK_WORDS` / `UNBLOCK_WORDS` / `MORE_WORDS` at the top of the script
- Accepts usernames one per line, space/comma separated, with `@`, or as profile links; `#` comments and duplicates are dropped
- Verifies each block with X's own server response (the "Blocked" button alone can show before X accepts), and reports blocked / already blocked / unverified / failed
- Rate-limit aware: when X answers "rate limit exceeded" it waits 15 minutes and retries the same user; it stops the run if X keeps refusing, or reports a locked/suspended account
- Takes a 15-minute break after every 100 blocks, plus random 2–5 second delays between users
- Live status box with progress and a **Stop** button
- Pauses while the tab is hidden (browsers slow down timers in background tabs)
- Resumable: progress is saved in the browser, and re-running with the same list skips users already handled; failed users are retried
- No installation: copy-paste into the browser console

## How to Use (30 seconds)

1. Go to https://x.com/home and make sure you’re logged in  
2. Open Developer Console  
   → Press `F12` or `Ctrl+Shift+I` (Windows) / `Cmd+Option+I` (Mac) → click the **Console** tab  
3. Copy the entire script from [`bulk-block.js`](bulk-block.js)  
4. Paste it into the console and press **Enter**  
5. A panel opens. Paste your usernames, or load a `.txt` file, then click **Start blocking**
6. Keep the tab open **and visible** (not minimized, not behind another tab). Progress shows in a box at the bottom right and in the console
7. Press **Stop** in that box at any time. Run the script again with the same list to continue later
8. At the end it prints a summary and the list of failed usernames, ready to paste into a new run

Done → Check your blocked list: https://x.com/settings/blocked

## Speed, Limits & Large Lists

**How long it takes.** Each user takes about 3–5 seconds of page work plus the 2–5 second random delay, so roughly 6–9 seconds per user, plus a 15-minute break every 100 blocks:

| List size | Approximate time (default settings) |
|-----------|-------------------------------------|
| 100       | 10–15 minutes                       |
| 300       | 60–75 minutes                       |
| 1000      | 4–5 hours                           |

**Limits.** X does not publish how many blocks per day it allows, and any automation carries some risk of a temporary restriction (rate limit, "Something went wrong", or a temporary account lock). The script cannot promise a list will finish in one go. What it does:

- On "rate limit exceeded" (HTTP 429 / error 88): waits 15 minutes and retries the same user, up to 3 times, then stops
- On a locked, suspended or logged-out account (errors 326, 64, 32, 215): stops at once
- After 3 failures in a row of any other kind: pauses 10 minutes
- Never records a failed user as done, so the next run retries it

**For a list of 1000 or more**, a cautious plan is to run about 300 per day: split the list into files, or press Stop after a few hundred and continue the next day with the same list. If X starts refusing blocks, stop for the day.

All of these are settings at the top of `bulk-block.js`: `DELAY_MIN`, `DELAY_MAX`, `BATCH_SIZE`, `BATCH_PAUSE_MS`, `RATE_LIMIT_PAUSE_MS`, `MAX_RATE_LIMIT_RETRIES`.

**Why use this script when Red Block exists?**  
→ Because Red Block is the gold standard for large-scale blocking (1000+),  
but this script is the perfect lightweight, no-install alternative for

  • when extensions are blocked  
  • when Red Block is temporarily broken after an X update  
  • when you only need to block a few hundred accounts a day  
  • or when you just love having full control over the code.

## Tips

- Test first with 3–5 usernames  
- If you see “Something went wrong”, wait 10–15 minutes, then re-run with the same list and choose to skip users already handled
- Progress is saved in this browser only (`localStorage`); a different browser or profile starts from scratch
- Want zero screen flashing? Use the excellent Chrome/Firefox extension **Red Block** instead


## Files

- `bulk-block.js` → the script (copy-paste ready)  
- `example-usernames.txt` → sample format

## Troubleshooting

| Problem                        | Fix                                                    |
|--------------------------------|--------------------------------------------------------|
| Script stops mid-way           | Re-run with the same list and click OK to skip users already handled; failed users are retried |
| “Paused: keep this tab visible” | Bring the tab to the front; the script continues by itself |
| “X kept rate-limiting”         | X is limiting your account for now; continue tomorrow  |
| “X reported an account problem” | Open X normally and check your account (lock, verification, or logged out) before running again |
| “Profile did not load”         | User doesn’t exist, is suspended, or the network is slow; it is skipped and listed as failed |
| “Block menu item not found”    | X is not in English: add your language’s words to `BLOCK_WORDS` etc.; otherwise X changed its UI |
| Many “unverified” results      | The script did not see X's block request; check https://x.com/settings/blocked/all and open an issue |
| Too fast / temporary lock      | Increase `DELAY_MIN` and `DELAY_MAX` to 4000–8000 ms   |

## Legal / Ethical Note

Use only to block spam, bots, harassers, or accounts you don’t want to see.  
Mass-blocking for coordinated harassment violates X’s rules.

## Contributing

Pull requests are welcome! Especially:
- Better selectors for future X UI changes  
- Tampermonkey version

## License

MIT © 2025 – feel free to fork, share, and improve.

---

Made because cleaning your timeline shouldn’t be painful.