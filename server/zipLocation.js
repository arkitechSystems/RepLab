// City and state from the US ZIP code someone enters, looked up in a list on this
// server (data/zipPlaces.json) so nothing is sent to an outside service.
//
// The list is { state: { city: [zip, ...] } }, made from the "zipcodes" npm
// package 8.0.0 (license: data/zipPlaces.LICENSE.txt). It leaves out some ZIPs,
// such as 02101; those get the state alone when every listed ZIP with the same
// first three digits is in one state.
import { readFileSync } from 'node:fs';

let places = null; // zip -> [city, state]
let prefixes = null; // first three digits -> state, or null when mixed

function loadPlaces() {
  const states = JSON.parse(readFileSync(new URL('./data/zipPlaces.json', import.meta.url), 'utf8'));
  places = new Map();
  prefixes = new Map();
  for (const [state, cities] of Object.entries(states)) {
    for (const [city, zips] of Object.entries(cities)) {
      const place = [city, state];
      for (const zip of zips) {
        places.set(zip, place);
        const prefix = zip.slice(0, 3);
        prefixes.set(prefix, prefixes.has(prefix) && prefixes.get(prefix) !== state ? null : state);
      }
    }
  }
}

// Accepts "75001" or "75001-1234". Anything else, or an unknown ZIP: nulls.
export function zipLocation(zipCode) {
  const zip = String(zipCode ?? '').trim().match(/^(\d{5})(-?\d{4})?$/)?.[1];
  if (!zip) return { city: null, state: null };
  if (!places) loadPlaces();
  const place = places.get(zip);
  if (place) return { city: place[0], state: place[1] };
  return { city: null, state: prefixes.get(zip.slice(0, 3)) || null };
}
