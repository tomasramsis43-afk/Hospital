# تطبيق الطاقم الطبي — Hospital Staff (Android)

Native Android app for doctors and nurses, written in Kotlin with Jetpack Compose. It signs in to the
same hospital server as the web app and calls the same `/api` with the same accounts, permissions and
audit trail. Nothing on the server was changed for it.

Arabic is the default language (right to left); English is in Settings. Light and dark themes follow the
device or the user's choice.

| | |
|---|---|
| ![Home](docs/screenshots/ar-light-01-home.png) | ![Encounter](docs/screenshots/en-dark-03-encounter.png) |
| ![Medication chart](docs/screenshots/nurse-02-mar.png) | ![ER ticket](docs/screenshots/en-dark-07-er-ticket.png) |

All 28 screenshots are in `docs/screenshots/`. They are rendered from the real screens against a
running server with demo data (see "Screenshot tour" below).

## What staff can do

Doctors
- **Clinic queue**: own queue or all clinics, refreshes every 30 s, call the next patient of a specialty.
- **Encounter**: clinical note with ICD-10 diagnosis search (Arabic or English, hamza-insensitive);
  vitals with range checks; lab, imaging and procedure orders, moved along pending → paid → in
  progress → completed or cancelled with a reason; prescribing with live drug-safety checks
  (allergies, interactions, duplicates), quantity worked out from times a day × days, and an override
  reason required for serious alerts; referral to a specialty or an outside facility; complete visit.
- **Referrals inbox**: accept, decline with a note, mark completed.
- **Appointments** by day, with a "mine only" filter. **Operations**: day list and the WHO surgical
  safety checklist (sign in → time out → sign out, in order).
- **Critical lab results** list, with a notification as soon as one appears.
- **Inpatients**: prescribe for the admission, discharge or transfer with a summary.

Nurses
- **Ward**: inpatients grouped by ward, bed board, bed status changes (cleaning, maintenance…).
- **Bedside medication chart (MAR)**: which doses are due; give a dose by scanning the wristband
  (checked on the phone and on the server) and the drug barcode, or write why it is given without
  scanning; hold or record a refusal with a reason.
- **Nursing notes** with vitals. **Shift handover**: write it per patient (stable / watch), receive
  and acknowledge the incoming one.

Everyone, by permission
- **Patient search** by name, MRN, phone or wristband scan; **patient file** with timeline, notes,
  vitals and trends, lab results, imaging reports and prescriptions. A doctor outside the patient's
  care can open the file through audited emergency access (break-glass) with a reason.
- **Emergency**: board sorted by triage level, five-level triage with vitals, start treatment,
  close (discharged / admitted / left), open the ER visit as an encounter.
- **Notifications**: critical results, new patients in my queue, handovers waiting, new ER patients.
  Checked every minute while the app is open and about every 15 minutes in the background.

The app only offers what the account's permissions and the hospital's contracted departments allow;
the server enforces the same rules on every call.

## Security

- The session token is kept in encrypted storage (Android keystore) and only sent in the
  `Authorization` header. A rejected token signs the app out.
- Optional fingerprint or device-PIN lock when the app comes back after 0–15 minutes.
- Screens cannot be captured or shown in the recent-apps preview (`FLAG_SECURE`).
- `http` is accepted only for private network addresses (10/8, 172.16/12, 192.168/16, 100.64/10,
  localhost, `.local`); a public address must use `https`.
- No backup or device transfer of app data. Notifications hide patient names on the lock screen.
- Supports the server's two-step verification, forced password change, active sessions and
  "sign out other sessions".

## Connecting to the hospital server

On first launch the app asks for the server address, the same one staff open in the browser:

- On the hospital network: the machine running the server, e.g. `192.168.1.10:3000`
  (the app adds `http://` for private addresses).
- From outside: the public HTTPS gateway, e.g. `https://hospital.example.com`.

The app checks `/healthz` before accepting the address. To change it later, sign out and choose
"Change server" on the sign-in screen. A build can also carry a default address:
`./gradlew assembleRelease -PhospitalServerUrl=https://hospital.example.com`.

## Build

Requirements: JDK 17 and the Android SDK (platform 35, build-tools 35). Set `sdk.dir` in
`local.properties` or `ANDROID_HOME`.

```
cd apps/mobile-android
./gradlew assembleDebug          # app/build/outputs/apk/debug/app-debug.apk
./gradlew testDebugUnitTest      # unit tests
./gradlew lintDebug
```

Release signing (keep the keystore out of git):

```
./gradlew assembleRelease \
  -PhospitalStoreFile=/path/to/hospital.jks -PhospitalStorePassword=… \
  -PhospitalKeyAlias=hospital -PhospitalKeyPassword=…
```

Minimum Android 8.0 (API 26). Scanning uses the camera with on-device barcode reading (ML Kit);
every scan also accepts a typed code, so phones without a camera work.

## Screenshot tour

`ScreenTourTest` signs in to a running server with the demo accounts (`dr1`, `nurse1`) and saves every
main screen in Arabic/light and English/dark to `docs/screenshots/`. It is skipped unless a server is given:

```
./gradlew testDebugUnitTest --tests '*ScreenTour*' -PscreenshotServer=http://localhost:3000
```

`-PscreenshotPassword=…` overrides the demo password, and `-ProbolectricRepo=<maven mirror>` sets
where Robolectric downloads the Android runtime from.

## Layout

```
app/src/main/java/com/hospital/staff/
  data/net        Retrofit API, JSON rules, errors, server address rules, auth interceptor
  data/model      request and response shapes of the server API
  data/session    encrypted session store, device settings
  data/repo       auth and clinical repositories
  domain          permissions, ICD-10 list, dose timing, shifts, order flow
  notify          channels, alert checks, background worker
  ui/theme        palette (accent #0A63D1, dark #4DA3FF), glass surfaces, IBM Plex Sans Arabic
  ui/components   glass cards, patient header, vitals, segmented controls, dialogs
  ui/screens      auth, home, clinic, patients, ward, er, referrals, appointments, surgery, alerts, settings
```

IBM Plex Sans Arabic is included under the SIL Open Font License (`app/src/main/assets/IBM-Plex-OFL.txt`).
