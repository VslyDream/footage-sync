# Usage statistics payload — schema 1

Product rules: `SPEC.md` §20.7. This file is the single contract between the plugin (`plugin/`) and the receiver (`server/`).

The plugin keeps cumulative totals since installation and sends the whole snapshot at most once a day. The receiver keeps the latest snapshot per `installId` per day, so a lost or repeated send changes nothing.

```json
{
  "schema": 1,
  "installId": "random UUID v4 created on first run, stored in the plugin data folder",
  "day": "2026-12-09",
  "plugin": "0.3.0",
  "premiere": "25.6.2",
  "os": "win",
  "settings": { "links": 3, "timeline": true, "auto": false },
  "counters": {
    "syncManual": 0,
    "syncAuto": 0,
    "filesVideo": 0,
    "filesAudio": 0,
    "filesOther": 0,
    "timelineClips": 0,
    "markersAdded": 0,
    "fragmentedSeen": 0,
    "fragmentedImportOriginal": 0,
    "fragmentedSkipped": 0,
    "scanTimeouts": 0,
    "errors": { "<kind>": 0 },
    "warnings": { "<kind>": 0 }
  },
  "timing": { "scanCount": 0, "scanMsTotal": 0, "syncCount": 0, "syncMsTotal": 0 }
}
```

Rules:

- `os` is `win` or `mac`. `day` is the UTC date of sending.
- Every number is a non-negative integer. Averages are computed by the reader from `*MsTotal / *Count`.
- `<kind>` is a short fixed identifier from the plugin's own list of problem kinds (for example `fragmented`, `media-error`, `conflict`, `marker-txt`, `sequence`, `unavailable`, `bin-missing`). It is never free text, a message, a path or a file name. At most 32 kinds, each matching `^[a-z0-9-]{1,32}$`.
- Nothing else is sent: no file names, paths, project or sequence names, user or machine names.
- The receiver rejects unknown top-level fields, wrong types and bodies over 4 KB, and does not store the sender's address.

Transport: `POST <receiver>/v1/stats`, `Content-Type: application/json`, response `204` on success. The plugin treats any failure as silent and retries on the next day's attempt.
