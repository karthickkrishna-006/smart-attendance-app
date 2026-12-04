# Sign in with a mobile number (SMS code)

Made for field staff who do not use Gmail or e-mail: **type the mobile number → Send code → type the 6 digits**. The code is checked automatically when the sixth digit is typed. Google and e-mail sign-in are still there below.

## How access works
- Signing in grants nothing by itself. The administrator first adds the person **by mobile number** (Setup → People → Add a person → "Sign-in email or mobile number", or the Import sheet).
- The number is stored as `+91XXXXXXXXXX` in `preregistrations` (the `email` field holds the sign-in ID: an e-mail address *or* a number). People may type `98765 43210`, `098765-43210` or `+91 98765 43210`; all become the same ID.
- On first sign-in with that number the person gets exactly the role, staff type and area prepared for them, once (same rule as e-mail).
- Phone accounts have no e-mail; the account stores `phone`. A phone sign-in can never become the first administrator.

## One-time setup in Firebase (you must do this)
1. Firebase console → Authentication → Sign-in method → **Phone** → Enable.
2. Project settings → Your apps → Android → add **both** the SHA-1 and the SHA-256 of the signing key (SHA-256 is needed for SMS auto-fill and the reCAPTCHA fallback).
3. For testing without sending SMS: Authentication → Phone → "Phone numbers for testing" (for example +91 9000000001 with code 123456).
4. Real SMS needs the Blaze plan. Set a budget alert; each SMS costs a few paise to rupees depending on the region.

## Messages people may see (English and Tamil)
Wrong code · code expired · too many tries · daily SMS limit reached · no internet · app not set up for SMS (fingerprint missing).

## Easy for first-time users
- Language buttons (தமிழ் / English) are at the top of the sign-in screen, and the choice is saved to the person's account.
- Large number and code boxes, one big button, number keypad.
- Field worker home has a "How to use this app" card (3 steps, in the chosen language).

## Release
1. Upload the changed `v2/` files; wait for **Build v2 (new app)** to turn green.
2. **Publish `v2/firestore.rules`** (Firebase console → Firestore → Rules → Publish). Without it, mobile sign-in fails with `permission-denied`.
3. Do the Firebase setup above, then install the APK and test with a test number.
