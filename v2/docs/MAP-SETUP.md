# Map: OpenStreetMap

The app's map uses **OpenStreetMap data** (free, no API key, no licence files). Two styles, switched with the button at the bottom left of the map:

- **Clear map** (default): the CARTO "Voyager" rendering of OpenStreetMap. Sharp on phone screens (high-resolution tiles) with larger, easier street labels.
- **Standard map**: the openstreetmap.org look.

If a Clear-map tile cannot load, the app falls back to the Standard tile automatically.

## Street names

The map shows a street name only if it exists in OpenStreetMap. Many village streets in Chengalpattu have no name there yet. Two ways to fix that:

1. **In the app (immediate):** Setup → Areas (level *location*) + Setup → Boundaries → Draw on map. Your street names appear on the map and workers are matched to them.
2. **In OpenStreetMap itself (for everyone, free):** open openstreetmap.org, sign up, zoom to the street, click **Edit**, select the road and type its **Name**, then **Save**. The name appears in the app's map after the tiles refresh (usually a few days).

## Usage limits

- The free CARTO basemaps allow limited use (check carto.com/basemaps for the current terms); `tile.openstreetmap.org` is for light use. Fine for a pilot. For a district-wide rollout, use a paid tile provider (MapTiler, Stadia) by changing the `urlTemplate` lines in `lib/features/monitor/live_map_view.dart`.
- Tiles need internet. On a 2G ("E") connection they load slowly; the map shows a blurry or grey area until they arrive.
