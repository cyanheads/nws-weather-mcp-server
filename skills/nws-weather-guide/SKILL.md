---
name: nws-weather-guide
description: Reconcile nws_* forecasts, active and recent alerts, station trends, and forecaster discussions for a time-and-location weather decision. Use when planning outdoor activity, checking a claimed all-clear, asking whether a place was under a warning at a past time, comparing an alert update, or explaining changing conditions across these sources.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.2"
---

## Scope

Use this workflow when a conclusion depends on several NWS products agreeing on the place and time being discussed.

## Gates

- Before reporting no hazards, check what the alert search actually covered. An empty point search means no active alerts matched that point and the applied filters. Check the forecast or county zone returned by `nws_get_forecast`, or a broader area, in separate searches when assessing local hazards; inspect each broader match's affected area before applying it to the point. State the scope and filters checked; an empty result is not a forecast of safe conditions.
- Before combining precipitation amounts for an activity window, inspect each native interval and its unit. Amount intervals cover the full grid feed independently of the forecast period page, so another hourly page can repeat the same amount intervals. Do not add those copies, treat a whole interval as a total for only part of it, or add overlapping station 1-, 3-, and 6-hour accumulations as independent increments. Report unavailable or insufficient window coverage instead of inventing a total.
- Before answering whether a place was under a watch or warning at a past time, search the alert messages issued in a `start`/`end` window on `nws_search_alerts` rather than the active alerts, which no longer hold an expired warning. The window bounds when each message was sent, inclusive at both ends, not when its hazard was in effect: start it early enough to catch a warning issued before the time in question that was still in effect, and read each message's `onset`, `ends`, `expires`, and `messageType` (a window returns updates and cancellations too) to decide whether the time fell inside it. NWS keeps messages for 7 days; an empty or truncated window says so in its notice, and an empty result is not proof that no warning was issued before the cutoff. State the window, filters, and location scope searched.
- Before comparing changing conditions, align the forecast period, observation timestamp, and discussion issuance with the requested time. Keep a station trend on one station ID. If stale or sparse observations require another station, start a separate series and identify the change rather than splicing the readings into a trend.
- Before using a forecaster discussion to explain a local decision, check its issuance and the locations and times its selected text discusses. The newest product on file can be past its expiry, which a notice names; treat an expired Special Weather Statement as history and use `nws_search_alerts` with event "Special Weather Statement" for statements in effect now. An office discussion supplies reasoning across the office's area; retain the local forecast and active alert instructions as separate evidence.
- Before using a zone forecast's first periods, read its `notice`. `nws_get_zone_forecast` checks the forecast against the newest ZFP (CWF for a coastal zone) on file for the zone's office, and a notice naming an expiry means the first periods may already have elapsed: take the current period from the clock, not from the top of the list. A notice that the check could not be made leaves the expiry unknown; it does not show the forecast is current. A zone with no notice has its segment of the newest product in effect. A marine zone with no zone forecast has its text forecast as a segment of a marine product (CWF, NSH, GLF, or OFF) on `nws_get_office_discussion`, which the zone tool's error names.

## Workflows

### Plan an activity window

Read the forecast periods that overlap the activity, then check alerts for that location. Use observations for measured conditions near the station, and the office discussion when the decision needs an explanation of uncertainty or changing weather. Report the relevant time window and any stale or missing evidence. For an amount question, apply the interval gate before calculating anything. A 12-hour period's `windGustKmh` (with `include_gusts`) is that period's peak, not the gust at every hour in it; use an hourly forecast when the hour of the gust matters. Before treating a forecast or reading as conditions at the activity location, compare the forecast's grid elevation and distance from its named place, and the station's distance and elevation, with that location: a mountain or valley site can differ from a grid cell or station far above or below it.

### Check an all-clear or changed alert

For an all-clear claim, apply the geographic search gate before concluding no active alerts matched; for a past time, apply the issuance-window gate. For “what changed,” start from the current search result and use `nws_get_alert` to read the referenced prior messages. Compare the affected area, hazard timing, instructions, and reported hazard tags. Keep superseded messages separate from current active-alert evidence; a prior message's disappearance from active search does not by itself show that its hazard ended.

### Explain a station trend

Use the station ID from `nws_get_observations` for `nws_get_observation_history`, or select a station with `nws_find_stations` first. Read the actual timestamps across the requested window rather than treating a number of records as a duration. Compare reported measurements within that station's series; missing readings do not establish a rise, fall, or dry interval. Keep a pressure trend on one quantity: `barometricPressurePa` is the altimeter setting and `seaLevelPressurePa` is the sea-level pressure from hourly records only, so a series mixing the two shows a jump that is not weather. At some stations NWS drops the altimeter on every record, and the hourly sea-level pressure is then the only pressure series. A value read from a record's `rawMessage` is the station's undecoded report, not an NWS decoded field: label it that way, and keep it out of a series of decoded values, since NWS left it null. Add the relevant office discussion for the forecaster's explanation, clearly separated from the measured trend.
