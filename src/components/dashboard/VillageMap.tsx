import React, { useEffect, useRef } from 'react';
import L from 'leaflet';

export interface VillageMapPoint {
  villageId: string;
  name: string;
  latitude: number;
  longitude: number;
  submissions: number;
  beneficiaries: number;
}

export const VillageMap: React.FC<{ points: VillageMapPoint[] }> = ({ points }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }

    const center: [number, number] =
      points.length > 0 ? [points[0].latitude, points[0].longitude] : [18.45, 73.75];

    const map = L.map(el, {
      center,
      zoom: 10,
      scrollWheelZoom: false,
      zoomAnimation: false,
      fadeAnimation: false,
      markerZoomAnimation: false,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);

    const bounds: [number, number][] = [];

    points.forEach((pt) => {
      const radius = Math.min(20, Math.max(7, Math.sqrt(Math.max(1, pt.beneficiaries)) * 0.9));
      const marker = L.circleMarker([pt.latitude, pt.longitude], {
        radius,
        color: '#047857',
        weight: 2,
        fillColor: '#10b981',
        fillOpacity: 0.72,
      }).addTo(map);

      const popupEl = document.createElement('div');
      popupEl.className = 'text-xs space-y-0.5';
      const title = document.createElement('div');
      title.className = 'font-bold text-emerald-950';
      title.textContent = pt.name;
      const meta = document.createElement('div');
      meta.className = 'text-slate-600';
      meta.textContent = `${pt.beneficiaries.toLocaleString('en-IN')} beneficiaries · ${pt.submissions} record(s)`;
      popupEl.appendChild(title);
      popupEl.appendChild(meta);

      marker.bindPopup(popupEl);
      bounds.push([pt.latitude, pt.longitude]);
    });

    if (bounds.length > 1) {
      map.fitBounds(bounds, { padding: [32, 32], maxZoom: 12, animate: false });
    }

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [points]);

  return (
    <div className="relative h-72 w-full overflow-hidden rounded-2xl border border-emerald-100 bg-emerald-50/40">
      <div ref={containerRef} className="h-full w-full z-0" />
      {points.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-white/80 text-xs font-medium text-emerald-900">
          No village submissions match the active filters.
        </div>
      )}
    </div>
  );
};
