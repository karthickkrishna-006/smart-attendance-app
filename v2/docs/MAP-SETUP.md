# Map: OpenStreetMap

The app's map is **OpenStreetMap** (free, no licence files, no API key, no secrets). It works in every build, including the CI builds.

## What the map shows

Live workers (coloured initials pins), their movement trails, area boundaries, street cleaning zones, the phone's own position (blue dot with accuracy circle), and zoom / fit-all / locate buttons.

## Good to know

- **Tiles come from `tile.openstreetmap.org`**, which is meant for light use. A pilot with a few hundred workers is fine. For a district-wide rollout, use a paid tile provider (MapTiler, Stadia, or your own tile server) by changing the single `urlTemplate` line in `lib/features/monitor/live_map_view.dart`.
- **Needs internet** to load tiles. Tiles already viewed are cached for a while, so a brief signal drop does not blank the map.
- **Google Maps stays optional:** see [GOOGLE-MAPS-SETUP.md](GOOGLE-MAPS-SETUP.md). It is used only if a `MAPS_API_KEY` secret exists.
- **Mappls was removed.** The old `MAPPLS_*` GitHub secrets are no longer used; you can delete them.
