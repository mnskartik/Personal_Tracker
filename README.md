# DayTrack

A personal, offline tracker for iPhone with two sections, switched from the top bar.

**Gym**
- **Progress:** log exercises and sets, mark Trained or Rest, and see a summary of today's calories, water, sleep and volume.
- **Calories:** food log with protein, saved foods you can add with one tap, a 7-day chart, and an editable calorie and protein target.
- **Water:** quick-add buttons and custom amounts, a timestamped list of entries, a 7-day chart, and an editable target and glass size.
- **Sleep:** bedtime and wake time (it handles midnight), quality from 1 to 5, a 7-night chart and average, and an editable target.
- **PRs:** heaviest lift and estimated one-rep max per exercise, found automatically, with a trend chart.
- **Days:** a calendar of trained and rest days, plus streaks.

**Daily**
- **Today:** a day log pulling together sleep, gym, calories, water, reminders and your rating. Rate mood and productivity out of 10 and write a short summary. Includes the day's reminders and notes.
- **Notes:** all notes grouped by day, with search.
- **Reminders:** every day, Mon–Fri, or once, with **Add to Calendar**.
- **History:** a 30-day mood and productivity chart, averages, and a list of past days.

There's no server, no account and no dependencies. Everything is stored on your phone (IndexedDB).

## Upload to GitHub Pages

1. Create a public repo, e.g. `daytrack`.
2. Click **uploading an existing file**. Drag in everything *inside* this folder (the files plus `icons/`), not the folder itself. Commit.
3. Go to Settings → Pages → Deploy from a branch → `main` / root → Save.
4. After a minute or two the app is live at `https://<username>.github.io/daytrack/`.

**Already uploaded the first GymTrack version?** Upload these files into the same repo and replace the old ones.
Your logged data stays, because it lives on the phone, not in the repo.
Open the app twice to pick up the new version.

## Install on iPhone

1. Open the link in **Safari**, tap Share, then **Add to Home Screen**.
2. Always open the app from the Home Screen icon.

## Reminders on iPhone: what to expect

- **Add to Calendar** (recommended): this turns a reminder into a repeating iPhone Calendar event with an alert. It goes off even when the app is closed, and it works offline.
- **In-app alerts:** tap *Turn on in-app alerts* in the Reminders tab. iOS only sends these while the app is open or was used recently.
  An iPhone web app can't schedule notifications for when it's closed without a paid push server. That's why the Calendar option exists.
- Tick reminders off in Daily → Today. A reminder that's overdue and not done shows its time in red.

## Backups

Your data exists only on the phone, and deleting the Home Screen icon deletes it.
Every week or two, go to ⚙︎ → **Export backup** and save the file to Files or Google Drive.
Backups from the first GymTrack version can also be imported.

## Updating the app later

Change the files, then change `CACHE = 'daytrack-v3'` in `sw.js` to `v4`, `v5` and so on, and upload.
The app picks up the new version the next time you open it (sometimes it takes two launches).
