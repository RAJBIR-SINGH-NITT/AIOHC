# Staneal: All-in-One Health Care

One patient profile that connects the clinic, the lab or scan centre and the medical shop, so the family stops being the messenger.

## The app

Staneal, the working app with a shared server, is in [`app/`](app/README.md). The files below are the earlier browser-only demo, which still uses the old name, My Health.

The phone version to try is in `staneal/` and is served at https://rajbir-singh-nitt.github.io/AIOHC/staneal/ . It is made from `app/`, so do not edit it by hand.

## Live website

Once GitHub Pages is on (Settings > Pages > Deploy from a branch > `main`, `/ (root)`), the demo is live at https://rajbir-singh-nitt.github.io/AIOHC/ . `index.html` is the same file as `demo/My_Health_demo_v3.html`.

## Demo

Open `demo/My_Health_demo_v3.html` in any modern browser (Chrome, Edge, Safari, Firefox). No server or install is needed. All data is fictional and stays in the browser.

| Who | Sign in with |
| --- | --- |
| Patient | phone 9000000001, OTP shown on screen |
| Family caregiver (son of Patient A) | phone 9000000004, OTP shown on screen |
| Clinic / doctor | CLN-001 / demo1234 |
| Medical shop | PHR-001 / demo1234 |
| Lab / scan centre | SCN-001 / demo1234 |
| Administrator | ADMIN-01 / admin1234 |

New in v3: a calmer, larger and more accessible design with a text size switch, Tamil / Hindi / English, phone + OTP sign in for patients, a simulated AI voice reminder call, medicine pickup or home delivery with status tracking, family caregiver approval and a break-glass emergency summary.

`demo/My_Health_demo_v2.html` is the earlier version, kept for reference.

Not for emergencies. In an emergency call 112.
