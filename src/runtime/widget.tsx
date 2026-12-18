/** @jsx jsx */
/** @jsxFrag React.Fragment */
import { React, jsx, WidgetState, getAppStore, appActions } from 'jimu-core'
import type { AllWidgetProps } from 'jimu-core'
import { JimuMapViewComponent, loadArcGISJSAPIModules } from 'jimu-arcgis'
import ReactDOM from 'react-dom'
import type { IMConfig } from '../config'

const { useState, useEffect, useRef, useCallback } = React

// Minimal shape of the map view handle this widget uses. jimu-arcgis's JimuMapView
// resolves to any here, and a union with any trips no-redundant-type-constituents.
interface MapViewHandle {
    view: any
}

// Shape of the click event passed to view.on('click', ...)
interface MapClickEvent {
    mapPoint: any
    stopPropagation: () => void
}

// Declared so the file type-checks without @types/node. Delete this line if
// @types/node is installed and "node" is in tsconfig's types.
declare const require: (path: string) => string

declare global {
    interface Window {
        google: any
        initGoogleMapsCallback: () => void
    }
}

// Flying pegman icons live as editable .svg files in ./assets. They're outside the
// "icon"/"icons" path the webpack inline-loader claims, so url-loader returns a
// usable data-URI string (perfect for <img src>). flying-left is just the mirror.
const FLYING_ICON_RIGHT_URL = require('./assets/flying-right.svg')
const FLYING_ICON_LEFT_URL = require('./assets/flying-left.svg')

// Size of the pegman that "rides along" with the cursor while picking
const CARRY_ICON_SIZE = 42

// How far to search for imagery around the placed point. Google's own
// StreetViewPanorama(position) setter silently snaps within a fixed ~50m
// default and renders a plain black div on zero results — no message at
// all — so we search explicitly via StreetViewService instead, which lets
// us set our own radius and show our own "no imagery" wording on failure.
const SEARCH_RADIUS_FEET = 250
const SEARCH_RADIUS_METERS = SEARCH_RADIUS_FEET * 0.3048

// The marker stays upright — the view cone shows heading. Width/height keep
// icon.svg's portrait aspect ratio (~14.66 x 25.35) so it isn't squished.
const MARKER_W = 24
const MARKER_H = 42

// The placed-marker icon lives in ./assets/icon.svg. webpack's svg-inline-loader
// claims that "assets/icon" path and returns raw SVG markup (not a URL), so we wrap
// it in a data URI for use as a picture-marker symbol. The loader also strips the
// <svg> width/height, and without them Firefox squeezes the pegman to about a third
// of its width when it's drawn to a canvas — so put an explicit size back.
const MAP_ICON_SVG = require('./assets/icon.svg').replace(/<svg\b[^>]*>/, tag =>
    tag
        .replace(/\s(?:width|height)="[^"]*"/g, '')
        .replace('<svg', `<svg width="${MARKER_W}" height="${MARKER_H}"`)
)
const MAP_ICON_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(MAP_ICON_SVG)}`

// The map's SVG picture-marker path can distort a non-square SVG (it drew the
// pegman about 8px wide). Rasterize it ourselves once, at the exact marker size
// (times the device pixel ratio for sharpness), and hand the map a PNG instead.
let markerPngUrl: string | null = null
const rasterizeMarker = (): void => {
    if (typeof document === 'undefined') return
    const img = new Image()
    img.onload = () => {
        try {
            const scale = Math.max(2, Math.ceil(window.devicePixelRatio || 1))
            const canvas = document.createElement('canvas')
            canvas.width = MARKER_W * scale
            canvas.height = MARKER_H * scale
            const ctx = canvas.getContext('2d')
            if (!ctx) return
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
            markerPngUrl = canvas.toDataURL('image/png')
        } catch (_) { /* keep the SVG fallback */ }
    }
    img.src = MAP_ICON_URL
}
rasterizeMarker()

const makeSymbol = () => ({
    type: 'picture-marker',
    url: markerPngUrl || MAP_ICON_URL,
    width: `${MARKER_W}px`,
    height: `${MARKER_H}px`
})

// ---------------------------------------------------------------------------
// Resizable + draggable Street View popup (rendered as a portal into document.body)
// ---------------------------------------------------------------------------
interface PopupProps {
    pos: { lat: number; lng: number }
    svDivRef: React.RefObject<HTMLDivElement>
    googleLoaded: boolean
    apiKey: string
    panoramaRef: React.RefObject<any>
    noImagery: boolean
    onClose: () => void
    onPickNew: () => void
}

function StreetViewPopup ({ pos, svDivRef, googleLoaded, apiKey, panoramaRef, noImagery, onClose, onPickNew }: PopupProps) {
    const [winPos, setWinPos] = useState(() => ({
        top: Math.max(20, window.innerHeight - 460),
        left: Math.max(20, window.innerWidth - 540)
    }))
    const [size, setSize] = useState({ width: 500, height: 400 })
    const dragRef = useRef<{ mx: number; my: number; top: number; left: number } | null>(null)
    const resizeRef = useRef<{ mx: number; my: number; w: number; h: number } | null>(null)

    // Pointer events (not mouse events) so dragging/resizing works with touch and
    // pen as well as mouse — on mobile, mouse* events never fire.
    const onTitlePointerDown = (e: React.PointerEvent) => {
        e.preventDefault()
        dragRef.current = { mx: e.clientX, my: e.clientY, top: winPos.top, left: winPos.left }
        const onMove = (ev: PointerEvent) => {
            if (!dragRef.current) return
            setWinPos({
                top: dragRef.current.top + ev.clientY - dragRef.current.my,
                left: dragRef.current.left + ev.clientX - dragRef.current.mx
            })
        }
        const onUp = () => {
            dragRef.current = null
            document.removeEventListener('pointermove', onMove)
            document.removeEventListener('pointerup', onUp)
            document.removeEventListener('pointercancel', onUp)
        }
        document.addEventListener('pointermove', onMove)
        document.addEventListener('pointerup', onUp)
        document.addEventListener('pointercancel', onUp)
    }

    const onResizePointerDown = (e: React.PointerEvent) => {
        e.preventDefault()
        e.stopPropagation()
        resizeRef.current = { mx: e.clientX, my: e.clientY, w: size.width, h: size.height }
        const onMove = (ev: PointerEvent) => {
            if (!resizeRef.current) return
            setSize({
                width: Math.max(320, resizeRef.current.w + ev.clientX - resizeRef.current.mx),
                height: Math.max(220, resizeRef.current.h + ev.clientY - resizeRef.current.my)
            })
        }
        const onUp = () => {
            resizeRef.current = null
            document.removeEventListener('pointermove', onMove)
            document.removeEventListener('pointerup', onUp)
            document.removeEventListener('pointercancel', onUp)
            if (panoramaRef.current) {
                window.google?.maps?.event.trigger(panoramaRef.current, 'resize')
            }
        }
        document.addEventListener('pointermove', onMove)
        document.addEventListener('pointerup', onUp)
        document.addEventListener('pointercancel', onUp)
    }

    return (
        <div
            css={{
                position: 'fixed',
                top: winPos.top,
                left: winPos.left,
                width: size.width,
                height: size.height,
                minWidth: 320,
                minHeight: 220,
                display: 'flex',
                flexDirection: 'column',
                borderRadius: '8px',
                boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
                zIndex: 9999,
                userSelect: 'none',
                backgroundColor: '#fff'
            }}
        >
            {/* Drag handle / title bar */}
            <div
                onPointerDown={onTitlePointerDown}
                css={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '7px 10px',
                    backgroundColor: '#003b64',
                    color: '#fff',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: 'grab',
                    flexShrink: 0,
                    borderRadius: '8px 8px 0 0',
                    touchAction: 'none'
                }}
            >
                <span css={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    Street View
                </span>
                <button
                    onClick={(e) => {
                        e.stopPropagation()
                        // Use live panorama position/heading if available, else the placed point
                        const pano = panoramaRef.current
                        const livePos = pano?.getPosition()
                        const lat = livePos ? livePos.lat() : pos.lat
                        const lng = livePos ? livePos.lng() : pos.lng
                        const pov = pano?.getPov()
                        const heading = pov?.heading ?? 0
                        const pitch = pov?.pitch ?? 0
                        const url = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lng}&heading=${heading}&pitch=${pitch}`
                        window.open(url, '_blank', 'noopener')
                    }}
                    title="Open this view in Google Maps in a new tab"
                    css={{
                        background: 'rgba(255,255,255,0.2)',
                        border: '1px solid rgba(255,255,255,0.5)',
                        color: '#fff',
                        fontSize: '11px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        padding: '3px 8px',
                        borderRadius: '4px',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                        lineHeight: 1.4
                    }}
                >
                    Open in Maps
                </button>
                <button
                    onClick={(e) => { e.stopPropagation(); onPickNew() }}
                    title="Pick a new location on the map"
                    css={{
                        background: 'rgba(255,255,255,0.2)',
                        border: '1px solid rgba(255,255,255,0.5)',
                        color: '#fff',
                        fontSize: '11px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        padding: '3px 8px',
                        borderRadius: '4px',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                        lineHeight: 1.4
                    }}
                >
                    New Location
                </button>
                <button
                    onClick={onClose}
                    aria-label="Close"
                    css={{
                        background: 'none',
                        border: 'none',
                        color: '#fff',
                        fontSize: '20px',
                        lineHeight: 1,
                        cursor: 'pointer',
                        padding: '0 2px',
                        flexShrink: 0
                    }}
                >×</button>
            </div>

            {/* Street View body */}
            <div css={{ flex: 1, position: 'relative', overflow: 'hidden', borderRadius: '0 0 8px 8px' }}>
                {(!apiKey || !googleLoaded || noImagery) && (
                    <div css={{
                        position: 'absolute', inset: 0, display: 'flex',
                        alignItems: 'center', justifyContent: 'center',
                        backgroundColor: '#f8f9fa', zIndex: 1, padding: 20, textAlign: 'center'
                    }}>
                        {!apiKey
                            ? <span css={{ color: '#d93025', fontSize: 13 }}>No Google Maps API key.<br />Add one in widget settings.</span>
                            : noImagery
                                ? <span css={{ color: '#5f6368', fontSize: 13 }}>No Street View imagery found within {SEARCH_RADIUS_FEET} ft of this location.<br />Try picking a point closer to a road.</span>
                                : <span css={{ color: '#5f6368', fontSize: 13 }}>Loading Street View…</span>
                        }
                    </div>
                )}
                {/* Street View renders into this div — always in DOM so the API can measure it. Hidden while
            there's no imagery so the panorama's blank/black canvas doesn't peek out from under the message. */}
                <div ref={svDivRef} css={{ width: '100%', height: '100%', visibility: noImagery ? 'hidden' : 'visible' }} />
            </div>

            {/* Resize handle (bottom-right corner) */}
            <div
                onPointerDown={onResizePointerDown}
                title="Resize"
                css={{
                    position: 'absolute',
                    bottom: 0,
                    right: 0,
                    width: 28,
                    height: 28,
                    cursor: 'nwse-resize',
                    zIndex: 2,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    touchAction: 'none'
                }}
            >
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                    <line x1="10" y1="2" x2="2" y2="10" stroke="rgba(0,0,0,0.3)" strokeWidth="1.5" strokeLinecap="round" />
                    <line x1="10" y1="6" x2="6" y2="10" stroke="rgba(0,0,0,0.3)" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
            </div>
        </div>
    )
}

// ---------------------------------------------------------------------------
// Main widget
// ---------------------------------------------------------------------------
export default function Widget (props: AllWidgetProps<IMConfig>) {
    const [isActive, setIsActive] = useState(false)
    const [showSV, setShowSV] = useState(false)
    const [googleLoaded, setGoogleLoaded] = useState(false)
    const [svPos, setSvPos] = useState<{ lat: number; lng: number } | null>(null)
    // True when the last StreetViewService lookup found nothing within SEARCH_RADIUS_METERS
    const [noImagery, setNoImagery] = useState(false)
    const [jimuMapView, setJimuMapView] = useState<MapViewHandle | null>(null)
    // Screen position of the pegman that rides along with the cursor while picking
    const [carryPos, setCarryPos] = useState<{ x: number; y: number } | null>(null)
    // Which way the flying pegman faces — flips to match the cursor's horizontal motion
    const [carryDir, setCarryDir] = useState<'left' | 'right'>('right')
    const lastCarryXRef = useRef<number | null>(null)

    const graphicsLayerRef = useRef<any>(null)
    const placedArrowRef = useRef<any>(null)
    const clickHandlerRef = useRef<any>(null)
    const panoramaRef = useRef<any>(null)
    const streetViewServiceRef = useRef<any>(null)
    // Bumped on every lookup so a slow/stale StreetViewService response can't clobber a newer one
    const lookupIdRef = useRef(0)
    const svDivRef = useRef<HTMLDivElement>(null)
    const GraphicRef = useRef<any>(null)
    const projectionRef = useRef<any>(null)
    const SpatialReferenceRef = useRef<any>(null)
    const PointRef = useRef<any>(null)
    const PolygonRef = useRef<any>(null)
    const viewshedRef = useRef<any>(null)
    const jimuMapViewRef = useRef<MapViewHandle | null>(null)
    // True when svPos was updated by navigation inside Street View (not a map click)
    const internalMoveRef = useRef(false)

    // Draw/update the view cone wedge at the arrow position, oriented to heading.
    // Radius is 40 meters; FOV derived from Street View zoom (zoom 1 ≈ 90°).
    const updateViewshed = useCallback((heading: number, zoom?: number) => {
        const Polygon = PolygonRef.current
        const Graphic = GraphicRef.current
        const center = placedArrowRef.current?.geometry
        const view = jimuMapViewRef.current?.view
        if (!Polygon || !Graphic || !center || !view) return

        // Cone radius: 40 meters expressed in map units (metersPerUnit handles feet/meters/etc.)
        const metersPerUnit = view.spatialReference?.metersPerUnit ?? 1
        const radius = 40 / metersPerUnit

        const fov = Math.min(170, Math.max(20, 180 / Math.pow(2, zoom ?? 1)))
        const startAngle = heading - fov / 2
        const endAngle = heading + fov / 2

        // Wedge: center vertex + arc sampled every 5°. Angles clockwise from north.
        const ring: number[][] = [[center.x, center.y]]
        const steps = Math.max(2, Math.ceil(fov / 5))
        for (let i = 0; i <= steps; i++) {
            const a = ((startAngle + (i / steps) * (endAngle - startAngle)) * Math.PI) / 180
            ring.push([center.x + radius * Math.sin(a), center.y + radius * Math.cos(a)])
        }
        ring.push([center.x, center.y])

        const polygon = new Polygon({ rings: [ring], spatialReference: view.spatialReference })

        if (viewshedRef.current) {
            viewshedRef.current.geometry = polygon
        } else {
            const graphic = new Graphic({
                geometry: polygon,
                symbol: {
                    type: 'simple-fill',
                    color: [26, 115, 232, 0.25],
                    outline: { color: [26, 115, 232, 0.6], width: 1 }
                }
            })
            // Insert the cone at index 0 so the marker stays drawn on top
            graphicsLayerRef.current?.graphics.add(graphic, 0)
            viewshedRef.current = graphic
        }
    }, [])

    const removeViewshed = useCallback(() => {
        if (viewshedRef.current) {
            graphicsLayerRef.current?.remove(viewshedRef.current)
            viewshedRef.current = null
        }
    }, [])

    const apiKey = props.config?.googleMapsApiKey ?? ''
    const useMapWidgetId = props.useMapWidgetIds?.[0]

    // Sync active state with CAGISToggleButton (or any widget controlling our state)
    useEffect(() => {
        if (props.state === WidgetState.Opened) {
            setIsActive(true)
        } else if (props.state === WidgetState.Closed) {
            // Tear down everything: select mode, popup, panorama, and placed arrow
            setIsActive(false)
            setShowSV(false)
            setNoImagery(false)
            panoramaRef.current = null
            if (placedArrowRef.current) {
                graphicsLayerRef.current?.remove(placedArrowRef.current)
                placedArrowRef.current = null
            }
            removeViewshed()
        }
    }, [props.state, removeViewshed])

    // Load Google Maps JS API
    useEffect(() => {
        if (!apiKey) return
        if (window.google?.maps?.StreetViewPanorama) { setGoogleLoaded(true); return }
        if (document.getElementById('cagis-gmaps-script')) return
        window.initGoogleMapsCallback = () => { setGoogleLoaded(true) }
        const s = document.createElement('script')
        s.id = 'cagis-gmaps-script'
        s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&callback=initGoogleMapsCallback`
        s.async = true
        document.head.appendChild(s)
    }, [apiKey])

    // Preload all ArcGIS modules when map view is ready so clicks are synchronous
    const onMapViewReady = useCallback(async (jmv: MapViewHandle) => {
        setJimuMapView(jmv)
        const [GraphicsLayer, Graphic, projectOperator, SpatialReference, Point, Polygon] = await loadArcGISJSAPIModules([
            'esri/layers/GraphicsLayer',
            'esri/Graphic',
            'esri/geometry/operators/projectOperator',
            'esri/geometry/SpatialReference',
            'esri/geometry/Point',
            'esri/geometry/Polygon'
        ])
        await projectOperator.load()
        GraphicRef.current = Graphic
        projectionRef.current = projectOperator
        SpatialReferenceRef.current = SpatialReference
        PointRef.current = Point
        PolygonRef.current = Polygon
        jimuMapViewRef.current = jmv
        const layer = new GraphicsLayer({ id: 'cagis-streetview-layer', listMode: 'hide' })
        jmv.view.map.add(layer)
        graphicsLayerRef.current = layer
    }, [])

    // While active, keep a normal crosshair cursor and have the pegman "ride along"
    // next to it (tracked via mousemove) so it looks like the cursor is carrying it.
    useEffect(() => {
        if (!jimuMapView) return
        const container = jimuMapView.view.container as HTMLElement
        if (!container) return
        if (!isActive) {
            container.style.cursor = ''
            setCarryPos(null)
            return
        }
        container.style.cursor = 'crosshair'
        const onMove = (e: MouseEvent) => {
            const lastX = lastCarryXRef.current
            // Small threshold so tiny jitters don't flip him back and forth
            if (lastX != null) {
                if (e.clientX - lastX > 2) setCarryDir('right')
                else if (e.clientX - lastX < -2) setCarryDir('left')
            }
            lastCarryXRef.current = e.clientX
            setCarryPos({ x: e.clientX, y: e.clientY })
        }
        const onLeave = () => { setCarryPos(null); lastCarryXRef.current = null }
        container.addEventListener('mousemove', onMove)
        container.addEventListener('mouseleave', onLeave)
        return () => {
            container.style.cursor = ''
            container.removeEventListener('mousemove', onMove)
            container.removeEventListener('mouseleave', onLeave)
            setCarryPos(null)
        }
    }, [isActive, jimuMapView])

    // Register map click handler when active
    useEffect(() => {
        if (!jimuMapView) return
        if (!isActive) {
            clickHandlerRef.current?.remove()
            clickHandlerRef.current = null
            return
        }

        clickHandlerRef.current = jimuMapView.view.on('click', (event: MapClickEvent) => {
            event.stopPropagation()
            const Graphic = GraphicRef.current
            const projection = projectionRef.current
            const SpatialReference = SpatialReferenceRef.current

            if (!Graphic || !projection || !SpatialReference) {
                console.warn('[StreetView] modules not ready yet')
                return
            }

            try {
                const wgs84 = new SpatialReference({ wkid: 4326 })
                const projected = projection.execute(event.mapPoint, wgs84)
                const lat = projected.y
                const lng = projected.x

                if (placedArrowRef.current) graphicsLayerRef.current?.remove(placedArrowRef.current)
                const graphic = new Graphic({ geometry: event.mapPoint, symbol: makeSymbol() })
                graphicsLayerRef.current?.add(graphic)
                placedArrowRef.current = graphic
                updateViewshed(0, panoramaRef.current?.getZoom?.() ?? 1)

                setSvPos({ lat, lng })
                setShowSV(true)
                setIsActive(false)
            } catch (err) {
                console.error('[StreetView] projection error:', err)
            }
        })

        return () => {
            clickHandlerRef.current?.remove()
            clickHandlerRef.current = null
        }
    }, [isActive, jimuMapView, updateViewshed])

    // Open Street View at a point requested by another widget (e.g. the
    // right-click menu) via a window event. Calling preventDefault on the
    // cancelable event tells the sender we handled it, so it skips its fallback.
    useEffect(() => {
        const onOpenRequest = (e: Event) => {
            const detail = (e as CustomEvent).detail
            const lat = Number(detail?.lat)
            const lng = Number(detail?.lng ?? detail?.lon)
            if (!isFinite(lat) || !isFinite(lng)) return

            const Graphic = GraphicRef.current
            const projection = projectionRef.current
            const SpatialReference = SpatialReferenceRef.current
            const Point = PointRef.current
            const jmv = jimuMapViewRef.current
            if (!Graphic || !projection || !SpatialReference || !Point || !jmv) return

            try {
                const wgs84 = new SpatialReference({ wkid: 4326 })
                const wgs84Point = new Point({ x: lng, y: lat, spatialReference: wgs84 })
                const mapPoint = projection.execute(wgs84Point, jmv.view.spatialReference)

                if (placedArrowRef.current) graphicsLayerRef.current?.remove(placedArrowRef.current)
                const graphic = new Graphic({ geometry: mapPoint, symbol: makeSymbol() })
                graphicsLayerRef.current?.add(graphic)
                placedArrowRef.current = graphic
                updateViewshed(0, panoramaRef.current?.getZoom?.() ?? 1)

                setSvPos({ lat, lng })
                setShowSV(true)
                setIsActive(false)
                e.preventDefault()
            } catch (err) {
                console.error('[StreetView] open-request error:', err)
            }
        }
        window.addEventListener('cagis-streetview-open', onOpenRequest)
        return () => { window.removeEventListener('cagis-streetview-open', onOpenRequest) }
    }, [updateViewshed])

    // Initialize or reposition Street View panorama. We look up a pano explicitly via
    // StreetViewService (radius = SEARCH_RADIUS_METERS) instead of handing svPos straight
    // to StreetViewPanorama, since the panorama's own position-setter silently snaps within
    // a fixed ~50m default and just renders a blank/black div on zero results.
    useEffect(() => {
        if (!showSV || !svPos || !googleLoaded || !apiKey) return
        const div = svDivRef.current
        if (!div) return
        const { google } = window
        if (!google?.maps) return

        // Skip if this position update came from navigating inside Street View —
        // only map clicks should re-trigger a lookup/reposition
        if (panoramaRef.current && internalMoveRef.current) {
            internalMoveRef.current = false
            return
        }

        if (!streetViewServiceRef.current) {
            streetViewServiceRef.current = new google.maps.StreetViewService()
        }

        const lookupId = ++lookupIdRef.current

        streetViewServiceRef.current.getPanorama(
            { location: svPos, radius: SEARCH_RADIUS_METERS },
            (data: any, status: string) => {
                // A newer lookup superseded this one (user clicked elsewhere while this was in flight)
                if (lookupId !== lookupIdRef.current) return

                if (status !== google.maps.StreetViewStatus.OK) {
                    setNoImagery(true)
                    return
                }
                setNoImagery(false)

                if (panoramaRef.current) {
                    panoramaRef.current.setPano(data.location.pano)
                    panoramaRef.current.setPov({ heading: 0, pitch: 0 })
                    return
                }

                const panorama = new google.maps.StreetViewPanorama(div, {
                    pano: data.location.pano,
                    pov: { heading: 0, pitch: 0 },
                    zoom: 1,
                    addressControl: false,
                    fullscreenControl: false,
                    motionTracking: false,
                    motionTrackingControl: false
                })

                panorama.addListener('pov_changed', () => {
                    if (!placedArrowRef.current) return
                    const { heading } = panorama.getPov()
                    updateViewshed(heading, panorama.getZoom())
                })

                panorama.addListener('zoom_changed', () => {
                    const { heading } = panorama.getPov()
                    updateViewshed(heading, panorama.getZoom())
                })

                panorama.addListener('position_changed', () => {
                    const newPos = panorama.getPosition()
                    if (!newPos || !placedArrowRef.current || !projectionRef.current || !PointRef.current || !SpatialReferenceRef.current || !jimuMapViewRef.current) return
                    const lat = newPos.lat()
                    const lng = newPos.lng()
                    try {
                        const SpatialReference = SpatialReferenceRef.current
                        const Point = PointRef.current
                        const wgs84 = new SpatialReference({ wkid: 4326 })
                        const mapSR = jimuMapViewRef.current.view.spatialReference
                        const wgs84Point = new Point({ x: lng, y: lat, spatialReference: wgs84 })
                        const projected = projectionRef.current.execute(wgs84Point, mapSR)
                        placedArrowRef.current.geometry = projected
                        updateViewshed(panorama.getPov().heading, panorama.getZoom())
                        internalMoveRef.current = true
                        setSvPos({ lat, lng })
                    } catch (err) {
                        console.error('[StreetView] position_changed error:', err)
                    }
                })

                panoramaRef.current = panorama

                setTimeout(() => { google.maps.event.trigger(panorama, 'resize') }, 100)
                setTimeout(() => { google.maps.event.trigger(panorama, 'resize') }, 500)
            }
        )
    }, [showSV, googleLoaded, svPos, apiKey, updateViewshed])

    useEffect(() => () => { clickHandlerRef.current?.remove() }, [])

    const handleClose = useCallback(() => {
        setShowSV(false)
        setIsActive(false)
        setNoImagery(false)
        panoramaRef.current = null
        // Remove the arrow and view cone directly — don't rely on the state round-trip
        if (placedArrowRef.current) {
            graphicsLayerRef.current?.remove(placedArrowRef.current)
            placedArrowRef.current = null
        }
        removeViewshed()
        // closeWidget actually changes the widget's runtime state
        getAppStore().dispatch(appActions.closeWidget(props.id))
    }, [props.id, removeViewshed])

    // "New Location" button re-enters select mode
    const handlePickNew = useCallback(() => {
        setIsActive(true)
    }, [])

    return (
        <div css={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {useMapWidgetId
                ? (
                    <>
                        <JimuMapViewComponent
                            useMapWidgetId={useMapWidgetId}
                            onActiveViewChange={onMapViewReady}
                        />
                        <button
                            onClick={() => { setIsActive(v => !v) }}
                            title={isActive ? 'Click the map to place the Street View arrow' : 'Activate Street View'}
                            css={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '10px 18px',
                                fontWeight: 600,
                                fontSize: '14px',
                                cursor: 'pointer',
                                border: `2px solid ${isActive ? '#003b64' : '#dadce0'}`,
                                borderRadius: '8px',
                                backgroundColor: isActive ? '#003b64' : '#ffffff',
                                color: isActive ? '#ffffff' : '#3c4043',
                                boxShadow: isActive ? '0 2px 8px rgba(26,115,232,0.45)' : '0 1px 4px rgba(0,0,0,0.12)',
                                transition: 'all 0.2s ease',
                                outline: 'none',
                                whiteSpace: 'nowrap'
                            }}
                        >
                            <span css={{ fontSize: '18px', lineHeight: 1 }}>↑</span>
                            {isActive ? 'Click Map…' : 'Street View'}
                        </button>
                    </>
                )
                : (
                    <p css={{ color: '#5f6368', fontSize: '13px', textAlign: 'center', padding: '12px' }}>
                        Select a map widget in settings.
                    </p>
                )
            }

            {isActive && carryPos && ReactDOM.createPortal(
                <img
                    src={carryDir === 'left' ? FLYING_ICON_LEFT_URL : FLYING_ICON_RIGHT_URL}
                    width={CARRY_ICON_SIZE}
                    height={CARRY_ICON_SIZE}
                    alt=""
                    css={{
                        position: 'fixed',
                        left: carryPos.x,
                        top: carryPos.y,
                        // Tuck the pegman just below-right of the cursor tip so it feels "carried"
                        transform: 'translate(6px, 6px)',
                        pointerEvents: 'none',
                        zIndex: 10000,
                        filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.35))'
                    }}
                />,
                document.body
            )}

            {showSV && svPos && ReactDOM.createPortal(
                <StreetViewPopup
                    pos={svPos}
                    svDivRef={svDivRef}
                    googleLoaded={googleLoaded}
                    apiKey={apiKey}
                    panoramaRef={panoramaRef}
                    noImagery={noImagery}
                    onClose={handleClose}
                    onPickNew={handlePickNew}
                />,
                document.body
            )}
        </div>
    )
}