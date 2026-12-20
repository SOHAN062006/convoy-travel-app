import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Crosshair, MapPin } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
import type { TripMarkerModel } from '../lib/tripPresence.ts';

interface TripLiveMapProps {
  markers: TripMarkerModel[];
  onPickLocation?: (lat: number, lng: number) => void;
  focusRequest?: { lat: number; lng: number; seq: number } | null;
}

const DEFAULT_CENTER: [number, number] = [37.7749, -122.4194];
const DEFAULT_ZOOM = 4;

/**
 * Builds a DOM element for a custom Leaflet divIcon marker using textContent
 * (never HTML string concatenation) so display names are always XSS-safe.
 */
function buildMarkerElement(marker: TripMarkerModel): HTMLElement {
  const isOffline = marker.status === 'offline';
  const accent = marker.isCurrentUser ? '#FF7A45' : isOffline ? '#6E7787' : '#5B8DEF';

  const wrapper = document.createElement('div');
  wrapper.style.display = 'flex';
  wrapper.style.flexDirection = 'column';
  wrapper.style.alignItems = 'center';
  wrapper.style.transform = 'translate(-50%, -100%)';
  wrapper.style.pointerEvents = 'auto';
  wrapper.style.opacity = isOffline ? '0.62' : '1';
  wrapper.setAttribute('data-marker-user-id', marker.userId);
  wrapper.setAttribute('data-marker-status', marker.status);

  // Label pill above the pin
  const pill = document.createElement('div');
  pill.style.display = 'inline-flex';
  pill.style.flexDirection = 'column';
  pill.style.alignItems = 'center';
  pill.style.padding = '3px 9px';
  pill.style.borderRadius = '9999px';
  pill.style.backgroundColor = 'rgba(18, 21, 26, 0.92)';
  pill.style.border = isOffline ? '1px dashed #6E7787' : `1px solid ${accent}`;
  pill.style.whiteSpace = 'nowrap';
  pill.style.marginBottom = '4px';
  pill.style.boxShadow = '0 4px 12px rgba(0, 0, 0, 0.4)';

  const primary = document.createElement('span');
  primary.textContent = marker.label;
  primary.style.fontFamily = 'Inter, system-ui, sans-serif';
  primary.style.fontSize = '11px';
  primary.style.fontWeight = '600';
  primary.style.lineHeight = '1.25';
  primary.style.color = isOffline ? '#98A2B3' : '#F2F4F7';
  pill.appendChild(primary);

  if (marker.secondaryLabel) {
    const secondary = document.createElement('span');
    secondary.textContent = marker.secondaryLabel;
    secondary.style.fontFamily = 'Inter, system-ui, sans-serif';
    secondary.style.fontSize = '10px';
    secondary.style.fontWeight = '500';
    secondary.style.lineHeight = '1.2';
    secondary.style.color = '#98A2B3';
    pill.appendChild(secondary);
  }

  wrapper.appendChild(pill);

  // Pin node circle
  const pin = document.createElement('div');
  pin.style.width = marker.isCurrentUser ? '20px' : '16px';
  pin.style.height = marker.isCurrentUser ? '20px' : '16px';
  pin.style.borderRadius = '9999px';
  pin.style.backgroundColor = '#12151A';
  pin.style.border = isOffline
    ? '2px dashed #98A2B3'
    : `3px solid ${accent}`;
  pin.style.display = 'flex';
  pin.style.alignItems = 'center';
  pin.style.justifyContent = 'center';
  pin.style.boxShadow = isOffline ? 'none' : '0 2px 10px rgba(0, 0, 0, 0.55)';

  const core = document.createElement('div');
  core.style.width = marker.isCurrentUser ? '6px' : '5px';
  core.style.height = marker.isCurrentUser ? '6px' : '5px';
  core.style.borderRadius = '9999px';
  core.style.backgroundColor = accent;
  pin.appendChild(core);

  wrapper.appendChild(pin);
  return wrapper;
}

function buildPopupElement(marker: TripMarkerModel): HTMLElement {
  const container = document.createElement('div');
  container.style.fontFamily = 'Inter, system-ui, sans-serif';
  container.style.minWidth = '140px';

  const name = document.createElement('p');
  name.textContent = marker.isCurrentUser ? `${marker.displayName} (You)` : marker.displayName;
  name.style.margin = '0';
  name.style.fontSize = '13px';
  name.style.fontWeight = '600';
  name.style.color = '#F2F4F7';
  container.appendChild(name);

  const statusLine = document.createElement('p');
  statusLine.textContent =
    marker.status === 'online'
      ? 'Live now'
      : marker.secondaryLabel
        ? `Disconnected · ${marker.secondaryLabel}`
        : 'Disconnected';
  statusLine.style.margin = '3px 0 0';
  statusLine.style.fontSize = '11px';
  statusLine.style.color =
    marker.status === 'online' ? '#5B8DEF' : '#98A2B3';
  container.appendChild(statusLine);

  const coords = document.createElement('p');
  coords.textContent = `${marker.lat.toFixed(5)}, ${marker.lng.toFixed(5)}`;
  coords.style.margin = '6px 0 0';
  coords.style.fontSize = '11px';
  coords.style.fontFamily = 'ui-monospace, SFMono-Regular, monospace';
  coords.style.color = '#6E7787';
  container.appendChild(coords);

  return container;
}

export function TripLiveMap({ markers, onPickLocation, focusRequest }: TripLiveMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerLayerRef = useRef<Map<string, L.Marker>>(new Map());
  const didAutoFitRef = useRef(false);
  const onPickRef = useRef(onPickLocation);
  onPickRef.current = onPickLocation;

  // Initialize Leaflet map once with OpenStreetMap tiles (zero paid API key).
  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) {
      return;
    }

    const map = L.map(container, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: false,
      attributionControl: true,
    });

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    }).addTo(map);

    map.on('click', (event: L.LeafletMouseEvent) => {
      if (onPickRef.current) {
        onPickRef.current(event.latlng.lat, event.latlng.lng);
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(container);

    mapRef.current = map;

    return () => {
      resizeObserver.disconnect();
      markerLayerRef.current.clear();
      map.remove();
      mapRef.current = null;
      didAutoFitRef.current = false;
    };
  }, []);

  const fitAllMarkers = useCallback((list: TripMarkerModel[]) => {
    const map = mapRef.current;
    if (!map || list.length === 0) return;

    if (list.length === 1) {
      map.setView([list[0].lat, list[0].lng], Math.max(map.getZoom(), 13), { animate: true });
      return;
    }
    const bounds = L.latLngBounds(list.map((m) => [m.lat, m.lng] as [number, number]));
    map.fitBounds(bounds, { padding: [56, 56], maxZoom: 15, animate: true });
  }, []);

  // Reconcile Leaflet markers incrementally keyed by userId — no fixed cap on marker count.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const existing = markerLayerRef.current;
    const activeIds = new Set<string>();

    for (const model of markers) {
      activeIds.add(model.userId);
      const icon = L.divIcon({
        className: 'convoy-marker-icon',
        html: buildMarkerElement(model),
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      const current = existing.get(model.userId);
      if (current) {
        current.setLatLng([model.lat, model.lng]);
        current.setIcon(icon);
        current.setZIndexOffset(model.zIndexOffset);
        current.setPopupContent(buildPopupElement(model));
      } else {
        const created = L.marker([model.lat, model.lng], {
          icon,
          zIndexOffset: model.zIndexOffset,
          title: model.secondaryLabel
            ? `${model.label} — ${model.secondaryLabel}`
            : model.label,
        })
          .bindPopup(buildPopupElement(model))
          .addTo(map);
        existing.set(model.userId, created);
      }
    }

    for (const [userId, marker] of existing.entries()) {
      if (!activeIds.has(userId)) {
        marker.remove();
        existing.delete(userId);
      }
    }

    if (!didAutoFitRef.current && markers.length > 0) {
      didAutoFitRef.current = true;
      fitAllMarkers(markers);
    }
  }, [markers, fitAllMarkers]);

  // Explicit focus from clicking a member in the roster panel.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusRequest) return;
    map.setView([focusRequest.lat, focusRequest.lng], Math.max(map.getZoom(), 14), {
      animate: true,
    });
  }, [focusRequest]);

  return (
    <div className="relative h-full min-h-[420px] w-full overflow-hidden rounded-[24px] border border-[#2A3038] bg-[#12151A]">
      <div
        ref={containerRef}
        className={`convoy-map-container h-full min-h-[420px] w-full ${
          onPickLocation ? 'cursor-crosshair' : ''
        }`}
        aria-label="Live trip map showing member vehicle positions"
      />

      {markers.length === 0 && (
        <div className="pointer-events-none absolute inset-x-4 top-4 z-[450] flex justify-center">
          <div className="inline-flex max-w-lg items-center gap-2 rounded-full border border-[#2A3038] bg-[#1B1F26]/95 px-4 py-2 text-center text-xs text-[#98A2B3] shadow-lg backdrop-blur-sm">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-[#FF7A45]" strokeWidth={2} />
            <span>Share GPS or click anywhere on the map to place your pin.</span>
          </div>
        </div>
      )}

      {markers.length > 0 && (
        <button
          type="button"
          onClick={() => fitAllMarkers(markers)}
          className="absolute right-3 top-3 z-[450] inline-flex h-9 items-center gap-1.5 rounded-full border border-[#2A3038] bg-[#1B1F26]/95 px-3.5 text-xs font-medium text-[#F2F4F7] shadow-md backdrop-blur-sm transition-colors hover:border-[#5B8DEF]/60 hover:text-[#5B8DEF] cursor-pointer"
          aria-label="Fit all markers in view"
        >
          <Crosshair className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>Fit all ({markers.length})</span>
        </button>
      )}
    </div>
  );
}
