# GymTrack

A personal, offline gym tracker for iPhone. It covers workouts and sets, automatic PRs, calories and protein, water, and training days with streaks.
It has no server, no account and no dependencies. Your data stays on your phone, in IndexedDB.

## 1. Put it online (free, one time)

The app has to be served over HTTPS once so the iPhone can install it. After that it works with no internet.

**GitHub Pages**
1. Create a new public repo, e.g. `gymtrack`.
2. Upload every file in this folder, including the `icons/` folder, to the repo root.
3. Go to Settings → Pages → Source: "Deploy from a branch" → `main` / root → Save.
4. After a minute your app is live at `https://<your-username>.github.io/gymtrack/`.

(Netlify Drop also works: drag the folder onto app.netlify.com/drop.)

## 2. Install on iPhone

1. Open the URL in **Safari**. Other browsers can't install web apps on iOS.
2. Tap Share → **Add to Home Screen** → Add.
3. Open GymTrack from the Home Screen icon, not from Safari. This matters because the Home Screen app keeps its own storage, which iOS won't clear.
4. Turn on Airplane mode and open it to confirm it works offline.

## 3. Back up regularly

Go to ⚙︎ → **Export backup** → save it to Files or Google Drive.
If you ever change phones, or delete the app, install it again and use **Import backup**.
Deleting the Home Screen icon deletes its data.

## Updating the app

Edit the files and push them to GitHub. Then change `CACHE = 'gymtrack-v1'` in `sw.js` to `v2`, `v3` and so on.
The app picks up the new version the next time you open it (sometimes it takes two launches).

## Files

| File | Purpose |
|---|---|
| `index.html` | App shell and iOS install meta tags |
| `app.js` | All logic: IndexedDB storage, views, PR detection, streaks, backup |
| `styles.css` | Mobile styles, with dark/light following iPhone settings |
| `sw.js` | Service worker that caches the app for offline use |
| `manifest.webmanifest` | App name, icon and standalone display |
| `icons/` | Home Screen icons |

## How things are calculated

- **PR:** your heaviest weight for an exercise. When the weight ties, the set with more reps counts as the PR. Est. 1RM uses the Epley formula, `w × (1 + reps/30)`.
- **Streak:** consecutive days logged as Trained or Rest day. Logging any set marks the day as Trained automatically.
- **Exercise names** are matched without caring about capitals, so "bench press" and "Bench Press" count as one exercise.
