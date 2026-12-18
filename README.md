<div align="center">

# CAGIS Street View

![ExB Version](https://img.shields.io/badge/Experience%20Builder-1.20-0079c1?style=flat-square&logo=esri&logoColor=white)
![License](https://img.shields.io/badge/License-Apache%202.0-blue?style=flat-square)

Drop a pegman on the map to open Google Street View in a popup.

</div>


## Getting Started

### Prerequisites

- [ArcGIS Experience Builder Developer Edition](https://developers.arcgis.com/experience-builder/guide/downloads/): download the version shown above
- [Node.js](https://nodejs.org/)
- A Google Maps Platform API key with the **Maps JavaScript API** enabled, in a Google Cloud project with billing turned on

### Installation

1. Download and extract the widget, or clone the repo.
2. Copy the `CAGISStreetView` folder into your Experience Builder install at `client\your-extensions\widgets\CAGISStreetView`.

   `manifest.json` must sit directly inside `widgets\CAGISStreetView\`.

### Setup

Open the widget settings and fill in:

| Setting | What to enter |
|---|---|
| Select map | The Map widget to use |
| API Key | Your Google Maps JavaScript API key |

---

## API Key

The key is saved in your app's configuration and sent to every visitor's browser. Restrict it in the [Google Cloud Console](https://console.cloud.google.com/google/maps-apis/credentials) instead

Experience Builder stores the key as `googleMapsApiKey` in these files:

```
server/public/apps/<app id>/config.json                    # Draft you edit in Builder
server/public/apps/<app id>/resources/config/config.json   # Published version visitors load
```
Google bills Street View use to the project that owns the key. See [Google Maps Platform pricing](https://mapsplatform.google.com/pricing/) for current rates and free usage limits. Use of the service is also covered by the [Google Maps Platform Terms of Service](https://cloud.google.com/maps-platform/terms).
---

## Opening Street View from Another Widget

Other widgets on the page can open Street View at a location by sending a `cagis-streetview-open` event on `window`. The CAGIS right-click widget (`rightclick_1.20`) uses this for its **Open in Street View** menu item.

```ts
const handled = !window.dispatchEvent(new CustomEvent('cagis-streetview-open', {
  detail: { lat: 39.1031, lng: -84.512 },
  cancelable: true
}))
```

| Field | Notes |
|---|---|
| `lat`, `lng` | WGS84 decimal degrees. `lon` also works in place of `lng`. |
| `cancelable` | Keep it `true`. The widget calls `preventDefault()` when it accepts the request, which makes `handled` true. |

`handled` is false if the coordinates are invalid, or if the widget isn't on the page yet or its map is still loading. In the loading case, wait briefly and send the event again.

---

## Widget Structure

```
CAGISStreetView/
├── src/
│   ├── runtime/
│   │   ├── assets/          # Pegman icons (map marker and flying cursor)
│   │   └── widget.tsx       # Button, map marker, view cone and Street View popup
│   ├── setting/
│   │   └── setting.tsx      # Settings panel (map and API key)
│   └── config.ts            # Config type
├── config.json              # Default config (empty API key)
├── manifest.json            # Widget metadata and ExB registration
└── LICENSE
```

---

## Resources

- [ExB Developer Guide](https://developers.arcgis.com/experience-builder/)
- [Maps JavaScript API: Street View](https://developers.google.com/maps/documentation/javascript/streetview)
- [Widget Community](https://community.esri.com/t5/experience-builder-custom-widgets/gh-p/eb-custom-widgets)

---

## License

Licensed under the [Apache License 2.0](LICENSE).

Google Maps, Street View and Pegman are trademarks of Google LLC. This widget isn't affiliated with or endorsed by Google.
