# Truck Logbook (proof of concept)

A small browser app for a semi-truck driver's record of duty status (RODS):

- One-tap duty status changes: Off Duty, Sleeper Berth, Driving, On Duty
- Backdated entries with location and notes
- A 24-hour grid like the paper logbook, drawn per day
- Live hours-of-service clocks (simplified US FMCSA property-carrying rules):
  11-hour driving, 14-hour window, 30-minute break after 8 hours of driving, 70 hours in 8 days
- Data is stored only in the browser (localStorage). There is no backend.

> This is a demo. It is **not** a certified ELD, and the HOS math leaves out split-sleeper, adverse-conditions and other exceptions.

## Develop

```sh
npm install
npm run build   # outputs to dist/
npx serve dist  # or any static server
```
