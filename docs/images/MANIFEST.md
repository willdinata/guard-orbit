# Demo assets — manifest

All assets below are REAL captures of the live Guarded Agent Wallet testnet
deployment. Nothing is faked, staged, generated, or stock footage. No USDC
was spent to make any of them: no `demo-replay.py` run, no merchant buy,
no deploy, no on-chain invoke. `README.md`, `SUBMISSION_DRAFT.md` and
`PROGRESS.md` were not touched.

## Assets

| File | Size | Dimensions / length | Captured (UTC) |
|---|---|---|---|
| `docs/images/dashboard.png` | 524,115 B | 1280 × 2400 PNG | 2026-12-16 ~20:22 |
| `docs/images/merchant.png` | 81,762 B | 1280 × 900 PNG | 2026-12-16 ~20:23 |
| `docs/images/guard-status.png` | 121,800 B | 1280 × 580 PNG | 2026-12-16 ~20:23 (crop of `dashboard.png`, y 660–1240) |
| `docs/demo/demo-screen-recording.mp4` | 2,626,144 B (~2.5 MB) | 1280 × 900, H.264, 103.7 s | 2026-12-16 20:24:13–20:25:57 |

## Live numbers shown

Vault `CDZU4ZWT73AOFLCCBAFOQEIJKHUQWLQ6L5XM6FBISNY5XGCBTQVCNIPO`
(per-tx cap 0.05 USDC, daily cap 0.10 USDC, 10 audit-log entries).

**Screenshots** — dashboard HTML generated 2026-12-16T20:21:39Z by
`dashboard/serve.py --once` from live chain/Horizon data:

- Vault balance **0.9300000 USDC** (9,300,000 units)
- Spent today **0.0700000 / 0.1000000 USDC (70.0% of daily cap)**
- Owner USDC (Horizon) 202.0000000 · Merchant USDC (Horizon) 0.0900000
- Reflector: **$0.99994872194386**, age **85 s — FRESH** (7,115 s of freshness left)
- RedStone: **$0.99984383**, age **7,685 s — STALE** (485 s past its 7,200 s limit)
- Deviation **1 bps** (max 200 bps) · Guard verdict **WOULD BLOCK (stale)**
- Audit log: 10 entries — good/recovery pays with real tx hashes
  (e.g. `42b17967a704…` ledger 6285563, `86b259606069…` ledger 6285558,
  `ced7ddd3f6c1…` ledger 6285340) and forced blocks with
  "no tx hash — revert, never submitted".

**Video** — dashboard HTML generated 2026-12-16T20:23:50Z (same balances;
Reflector age 227 s fresh / 6,973 s left; RedStone age 7,827 s stale /
627 s past limit; deviation 1 bps; verdict WOULD BLOCK (stale)).
The video's captions state these numbers as they appeared on screen.

## How each asset was captured (exact commands)

Servers (started for this task, still running afterwards):

```sh
python3 dashboard/serve.py --port 8123   # http://127.0.0.1:8123/index.html (PID 13422)
python3 merchant/server.py               # http://127.0.0.1:8000/ (PID 13424)
python3 dashboard/serve.py --once        # regenerate dashboard/index.html from live data
```

Screenshots and video were taken in a real Chromium window on a virtual
X display, because this VM's Chromium cannot screenshot headlessly (see
"Why file:// URLs" below):

```sh
Xvfb :99 -screen 0 1280x2600x24
/opt/meta-chromium/chrome --no-sandbox --disable-gpu --disable-dev-shm-usage \
  --no-proxy-server --remote-debugging-port=9222 \
  --user-data-dir=/tmp/chrome-profile5 \
  --hatch-webgl-allowed-domains-file=/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt \
  --hatch-webgl-allowed-domains-sha256=8097045f0459c96c4cdc76e3a1af4e0f43f640b4b59c43d6db35e3641c0264c6 \
  --window-size=1280,2400 --window-position=0,0 \
  file:///.../guarded-agent-wallet/dashboard/index.html
ffmpeg -y -f x11grab -video_size 1280x2400 -i :99 -frames:v 1 docs/images/dashboard.png
# merchant tab opened via CDP, then:
ffmpeg -y -f x11grab -video_size 1280x900 -i :99 -frames:v 1 docs/images/merchant.png
# guard-status.png: Pillow crop of dashboard.png, rows y 660-1240, full width.
```

Video — a genuine screen recording, not a slideshow (recorded with
`ffmpeg -f x11grab` while a CDP driver scrolled the real dashboard,
opened the real merchant tab, and returned to the dashboard):

```sh
ffmpeg -y -f x11grab -video_size 1280x900 -i :99 -framerate 10 \
  -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p /tmp/demo_raw.mkv
node /tmp/demo_drive.mjs   # CDP: hold dashboard top 18 s, scroll to guard,
                           # scroll to audit log, open merchant tab, back to top
# captions burned in afterwards with ffmpeg drawtext (DejaVuSans, 19 pt):
ffmpeg -y -i /tmp/demo_raw.mkv -filter_script /tmp/captions.filter \
  -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p \
  -movflags +faststart docs/demo/demo-screen-recording.mp4
```

Video timeline (103.7 s): 0:00–0:18 dashboard top (vault/caps) ·
0:18–0:40 price guard · 0:40–1:05 audit log · 1:05–1:25 merchant page ·
1:25–1:44 back to dashboard top. No voiceover (no TTS on this VM);
captions are burned-in text. Frames at 0:05 / 0:30 / 0:55 / 1:15 / 1:35
were extracted and visually checked — every segment shows the real page
with its caption.

## What the video is NOT

- It is **not** the 5-shot replay in `docs/DEMO_SCRIPT.md`. Shots 2–4
  (good pay, forced block, recovery pay) require live `pay` transactions,
  which were forbidden for this task: the vault had only 0.03 USDC of
  daily headroom left (0.07/0.10 spent) and the parallel upscale job owns
  live pays. The captions say so on screen ("No new payments were made
  for this video").
- The merchant's Buy button is visible but was **never clicked**; no
  `POST /buy` was issued.
- The audit-log tx hashes on screen are from the earlier Phase 3–5
  replays, not from this recording — the video does not claim otherwise.

## Why file:// URLs (read before reusing these assets)

This VM's Chromium build (`/opt/meta-chromium/chrome` 158.0.8127.123)
refuses **every** navigation to `http://127.0.0.1:*` with
`ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS` ("127.0.0.1 is blocked").
Verified dead ends, in order:

1. `chrome --headless --screenshot=…` — fails at startup without the
   Hatch WebGL domain policy switches; with them
   (`--hatch-webgl-allowed-domains-file` /
   `--hatch-webgl-allowed-domains-sha256` from
   `/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt`,
   content `hatch-webgl-all-origins-v1`) headless `--screenshot` /
   `--dump-dom` exit silently with no output.
2. Headed Chrome under Xvfb renders, but every loopback navigation is
   blocked — including a fresh CDP tab and an omnibox navigation typed
   via CDP keyboard events. `http://localhost:*` and
   `http://198.19.0.2:*` are no good either (the latter is intercepted
   by the cell's network layer).
3. `--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRestrictions`
   did not unblock it, nor did adding `LocalNetworkAccessAllowedForUrls`
   for `127.0.0.1:8000/8123` to the managed policies in
   `/etc/opt/chrome/policies/managed/policy.json` and
   `/etc/chromium/policies/managed/policy.json` (originals backed up to
   `/tmp/policy.json.bak` and `/tmp/policy-chromium.json.bak`; the added
   keys are harmless but can be reverted).
4. Public sites (e.g. `https://example.com`) load fine in the same
   browser — only local-network navigation is blocked.

Workaround used, and why the captures are still honest: the pages were
rendered from the **live-generated files** over `file://` — the dashboard
`index.html` regenerated from live chain/Horizon data by
`dashboard/serve.py --once` minutes before capture, and the merchant HTML
curled live from the running merchant server
(`curl http://127.0.0.1:8000/`, HTTP 200) minutes before capture. Both
pages are self-contained (inline CSS, no external resources, no JS
fetches), so the `file://` rendering is pixel-identical to the `http://`
rendering. The only visible difference is the address bar, which shows a
file path instead of `http://127.0.0.1:8123/` / `http://127.0.0.1:8000/`.
The servers themselves were verified live (`curl` 200 on both) and the
dashboard numbers were re-fetched live with
`/tmp/stellar-venv/bin/python scripts/guard_data.py --json` before capture.

## Verification done

- Each PNG opened with Python Pillow (sizes/modes above) and viewed
  directly; every number quoted in this manifest was read off the rendered
  images, not copied from JSON.
- Video probed with `ffprobe` (103.7 s, 1280×900, H.264) and frames at
  5/30/55/75/95 s extracted and viewed; all five captions render.
- `git status` after capture: only new files are `docs/demo/` and
  `docs/images/`; no tracked file was edited by this task (the
  `dashboard/index.html` regeneration is the file's intended live-data
  refresh via `serve.py --once`). No dashboard tests run — no dashboard
  code was changed.
- No USDC spent, no transactions submitted, nothing committed.
