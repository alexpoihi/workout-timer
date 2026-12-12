# Interval — workout timer PWA

A single-screen interval timer that installs to your phone's home screen and
runs fully offline. No server, no account, no network calls. Workouts are
stored in your browser's localStorage on the device.

## Files

| file | what it is |
|---|---|
| `index.html` | markup + all styling |
| `app.js` | timer engine, menu, editor |
| `sw.js` | service worker (offline cache) |
| `manifest.webmanifest` | PWA metadata |
| `icon-*.png` | home-screen icons |

## Publish it free (GitHub Pages)

1. Create a new **public** repo, e.g. `workout-timer`.
2. Upload every file in this folder to the repo root ("Add file" → "Upload files").
3. Repo **Settings → Pages** → Source: *Deploy from a branch* → `main` / `/ (root)` → Save.
4. Wait ~60s, then open `https://<your-username>.github.io/workout-timer/` on your phone.

Cloudflare Pages or Netlify work identically — drag the folder onto their
dashboard. HTTPS is required for the service worker, which all three provide.

## Install to the home screen

- **iPhone:** open the URL in **Safari** → Share → *Add to Home Screen*.
- **Android:** open in Chrome → menu → *Install app* / *Add to Home screen*.

Launch it from the icon, not the browser tab — that gives fullscreen, no
browser chrome, and a more reliable wake lock.

## Updating it later

The service worker caches aggressively. After editing any file, bump the
version in `sw.js`:

```js
const CACHE = 'interval-v2';   // was v1
```

Otherwise your phone keeps serving the old copy.

## How the workout is built

```
warm up
  set 1:  exercise, rest, exercise, rest, ... (cycles times, no rest after the last)
  rest between sets
  set 2:  ...
warm down
```

Exercise count = cycles × sets. Any field set to 0 is skipped entirely.

### Naming the exercises

In the editor, tap **Exercise names** to expand a slot per cycle. Type a name
and it replaces "Exercise" on the running screen and in "up next". Leave a slot
blank and it just reads "Exercise". The list repeats for every set, and names
are kept if you lower the cycle count and raise it again.

Every exercise in a workout still shares one duration — that's what keeps the
whole thing configurable from a single screen.

## Behaviour notes

- **Timing is wall-clock.** Each phase stores an end timestamp, so locking the
  screen, switching apps or reloading can't drift the timer — on return it
  recomputes and fast-forwards through whatever elapsed.
- **Calls pause it.** iOS reports an `interrupted` audio context during a phone
  call; the timer pauses and auto-resumes when you come back. Android doesn't
  always report this — if it doesn't, the timer keeps running and you can pause
  manually.
- **Silent switch.** iOS mutes Web Audio when the ringer switch is off, so the
  beeps go quiet. The screen colour change and vibration still work.
- **Sound needs one tap.** Browsers won't make noise until you've tapped; the
  Start button handles that.
- **Countdown.** Every phase beeps at 3, 2 and 1 seconds remaining, flashes the
  whole screen white on each beep, vibrates and pulses the ring. Then a distinct
  transition tone: rising two-note for work, falling two-note for rest, a
  four-note run at the finish.
- **Halfway chime.** A double 880 Hz blip at the midpoint of any phase lasting
  20 seconds or more. Change `HALF_MIN` in `app.js` to adjust that threshold.
- **iOS silent switch.** The app sets `navigator.audioSession.type = 'playback'`
  (Safari 16.4+) so beeps play even with the ringer switch off. On older iOS the
  switch still mutes them — the screen flash and vibration carry on regardless.
- **Sound test.** The speaker button in the editor's top-right plays the full
  countdown so you can check audio before you start.
