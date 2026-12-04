# Attendance corrections and escalations

Two workflows added to the backend (Firestore rules + data layer + screens). No server code, so they work on the free plan.

## Attendance corrections (`correctionRequests`)

| Who | Can |
|---|---|
| Field worker, Supervisor (VP Secretary / MNP) | Ask for a fix to **their own** attendance for today or the last 7 days. Up to 3 requests a day. Withdraw while pending. |
| AD / BDO, Zonal Secretary of the area | Approve, or reject with a reason. Once only, never their own. |
| Collector, Supervisor, organisation admin, auditor | Read only (own scope). |
| System administrator | Nothing (no operational data). |

- Kinds: forgot check-in, forgot check-out, wrong time, wrong place, other. A reason of 10 to 500 letters is required; times must be on the chosen day and not in the future.
- Id: `<uid>_<yyyy-MM-dd>_<1..3>`.
- The original check-in is **never edited**. When the request is approved and the day's `attendanceSessions` record exists, the same batch adds a `correction` field with the agreed times (the rules check it matches the approved request exactly). Officers see "Corrected after approval" in the attendance details.

## Escalations (`escalations`)

Chain: **Supervisor → Zonal Secretary → AD / BDO → Collector**. `level` is who must act now and only moves up.

| Who | Raises to | Handles |
|---|---|---|
| Field worker | any level | no |
| Supervisor, organisation admin | Zonal Secretary and above | Supervisor: level `supervisor` |
| Zonal Secretary | AD / BDO, Collector | level `zonal_secretary` |
| AD / BDO | Collector | level `officer` |
| Collector | none | any level |

- Handling: acknowledge, resolve (note required), or pass up (note required). The raiser can withdraw. Nobody handles their own.
- A record it points to (task, attendance, report, photo, visit) must exist in the same area and belong to the raiser's scope; an organisation admin can only point to their own organisation's records.
- Limits: 5 a day per person. Id: `<uid>_<yyyy-MM-dd>_<1..5>`.
- Visibility: each officer sees what waits at **their level** in their areas (so a query filters on `level`), plus what they raised. The Collector and auditors see all. The app suggests overdue tasks as one-tap issues.

## Release

1. Upload the changed `v2/` files to GitHub; wait for **Build v2 (new app)** to turn green (it runs the new rules and unit tests).
2. **Publish `v2/firestore.rules`** in the Firebase console (Firestore → Rules → Publish). Required: without it the new screens fail with `permission-denied`.
3. **Deploy the new index** (`v2/firestore.indexes.json`, escalations: `areaPath` + `level`), or open the Escalations screen once as an officer and use the link in the error to create it.
