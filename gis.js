import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Loader } from '@googlemaps/js-api-loader';
import { MarkerClusterer } from '@googlemaps/markerclusterer';
import * as turf from '@turf/turf';
import { Camera, MapPin, Layers, ShieldAlert, RefreshCw } from 'lucide-react';

const GOOGLE_MAPS_API_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || 'YOUR_API_KEY_HERE';

// SVG Camera Icon for Map Markers
const CAMERA_ICON_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(`
  <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="#2563EB" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/>
    <circle cx="12" cy="13" r="3"/>
  </svg>
`)}`;

export default function CameraMap() {
  const mapRef = useRef(null);
  const googleMapInstance = useRef(null);
  const clustererRef = useRef(null);
  const activeMarkersRef = useRef([]);
  const drawingManagerRef = useRef(null);
  const currentShapeRef = useRef(null);

  // Component State
  const [isLoaded, setIsLoaded] = useState(false);
  const [visibleCameraCount, setVisibleCameraCount] = useState(0);
  const [selectedAreaCameraCount, setSelectedAreaCameraCount] = useState(null);
  const [selectedCamera, setSelectedCamera] = useState(null);
  const [isFetching, setIsFetching] = useState(false);
  const [allCameraData, setAllCameraData] = useState([]); // In-memory geojson cache if needed

  /**
   * Mock API fetch - Replace this with your actual backend endpoint:
   * GET `/api/cameras/bbox?minLat=&minLng=&maxLat=&maxLng=`
   */
  const fetchCamerasInBBox = async (bounds) => {
    setIsFetching(true);
    const ne = bounds.getNorthEast();
    const sw = bounds.getSouthWest();

    try {
      // Example production API call:
      // const res = await fetch(`/api/cameras/bbox?minLat=${sw.lat()}&minLng=${sw.lng()}&maxLat=${ne.lat()}&maxLng=${ne.lng()}`);
      // const data = await res.json();

      // SIMULATED DEMO DATA GENERATOR based on current bounds:
      const simulatedFeatures = generateMockCamerasInBounds(sw, ne, 150); 
      setAllCameraData(simulatedFeatures);
      setIsFetching(false);
      return simulatedFeatures;
    } catch (err) {
      console.error('Failed to fetch camera points:', err);
      setIsFetching(false);
      return [];
    }
  };

  /**
   * Render and Cluster Markers on Google Map
   */
  const updateMapMarkers = useCallback((cameraFeatures) => {
    if (!googleMapInstance.current) return;

    // Clear existing markers & clusters
    if (clustererRef.current) {
      clustererRef.current.clearMarkers();
    }
    activeMarkersRef.current.forEach((m) => m.setMap(null));
    activeMarkersRef.current = [];

    // Create new Google Maps Markers
    const newMarkers = cameraFeatures.map((feat) => {
      const [lng, lat] = feat.geometry.coordinates;
      const marker = new window.google.maps.Marker({
        position: { lat, lng },
        icon: {
          url: CAMERA_ICON_SVG,
          scaledSize: new window.google.maps.Size(28, 28),
          anchor: new window.google.maps.Point(14, 14),
        },
        title: feat.properties.name || `Camera #${feat.properties.id}`,
      });

      // Marker Click Event
      marker.addListener('click', () => {
        setSelectedCamera(feat.properties);
      });

      return marker;
    });

    activeMarkersRef.current = newMarkers;

    // Re-initialize Clusterer with new markers
    if (clustererRef.current) {
      clustererRef.current.addMarkers(newMarkers);
    }
    
    setVisibleCameraCount(newMarkers.length);
  }, []);

  /**
   * Recalculate cameras inside user-drawn polygon/circle boundary
   */
  const calculateCamerasInShape = useCallback((shape, features) => {
    if (!shape) return;

    let count = 0;
    const cameraFeatures = features || allCameraData;

    if (shape.type === 'polygon') {
      const path = shape.overlay.getPath();
      const polyCoords = [];
      for (let i = 0; i < path.getLength(); i++) {
        const pt = path.getAt(i);
        polyCoords.push([pt.lng(), pt.lat()]);
      }
      // Close the polygon loop for Turf
      polyCoords.push(polyCoords[0]);
      const searchPoly = turf.polygon([polyCoords]);

      cameraFeatures.forEach((feat) => {
        const pt = turf.point(feat.geometry.coordinates);
        if (turf.booleanPointInPolygon(pt, searchPoly)) {
          count++;
        }
      });
    } else if (shape.type === 'circle') {
      const center = shape.overlay.getCenter();
      const radiusMeters = shape.overlay.getRadius();
      const centerPt = turf.point([center.lng(), center.lat()]);

      cameraFeatures.forEach((feat) => {
        const pt = turf.point(feat.geometry.coordinates);
        const distance = turf.distance(centerPt, pt, { units: 'meters' });
        if (distance <= radiusMeters) {
          count++;
        }
      });
    }

    setSelectedAreaCameraCount(count);
  }, [allCameraData]);

  /**
   * Handle dynamic viewport changes (Pan/Zoom)
   */
  const handleViewportChange = useCallback(async () => {
    if (!googleMapInstance.current) return;
    const bounds = googleMapInstance.current.getBounds();
    if (!bounds) return;

    const cameraFeatures = await fetchCamerasInBBox(bounds);
    updateMapMarkers(cameraFeatures);

    // If there is an active drawn shape, recalculate points inside it
    if (currentShapeRef.current) {
      calculateCamerasInShape(currentShapeRef.current, cameraFeatures);
    }
  }, [updateMapMarkers, calculateCamerasInShape]);

  /**
   * Initialize Google Maps
   */
  useEffect(() => {
    const loader = new Loader({
      apiKey: GOOGLE_MAPS_API_KEY,
      version: 'weekly',
      libraries: ['drawing', 'geometry', 'places'],
    });

    loader.load().then(() => {
      if (!mapRef.current) return;

      // Initialize Map instance
      const map = new window.google.maps.Map(mapRef.current, {
        center: { lat: 23.2156, lng: 72.6369 }, // Default Center
        zoom: 13,
        mapTypeId: 'roadmap',
        disableDefaultUI: false,
        zoomControl: true,
        streetViewControl: false,
        styles: mapDarkStyle, // Optional custom style array
      });

      googleMapInstance.current = map;

      // Initialize Marker Clusterer
      clustererRef.current = new MarkerClusterer({ map, markers: [] });

      // Initialize Drawing Manager
      const drawingManager = new window.google.maps.drawing.DrawingManager({
        drawingMode: null,
        drawingControl: true,
        drawingControlOptions: {
          position: window.google.maps.ControlPosition.TOP_CENTER,
          drawingModes: [
            window.google.maps.drawing.OverlayType.POLYGON,
            window.google.maps.drawing.OverlayType.CIRCLE,
          ],
        },
        polygonOptions: {
          fillColor: '#3B82F6',
          fillOpacity: 0.3,
          strokeWeight: 2,
          strokeColor: '#2563EB',
          clickable: false,
          editable: true,
          zIndex: 1,
        },
        circleOptions: {
          fillColor: '#10B981',
          fillOpacity: 0.3,
          strokeWeight: 2,
          strokeColor: '#059669',
          clickable: false,
          editable: true,
          zIndex: 1,
        },
      });

      drawingManager.setMap(map);
      drawingManagerRef.current = drawingManager;

      // Handle custom drawing complete events
      window.google.maps.event.addListener(drawingManager, 'overlaycomplete', (event) => {
        // Clear previous drawing if exists
        if (currentShapeRef.current) {
          currentShapeRef.current.overlay.setMap(null);
        }

        // Switch off drawing mode
        drawingManager.setDrawingMode(null);

        const newShape = {
          type: event.type,
          overlay: event.overlay,
        };
        currentShapeRef.current = newShape;

        // Recalculate
        calculateCamerasInShape(newShape);

        // Add edit listeners
        if (event.type === 'circle') {
          window.google.maps.event.addListener(event.overlay, 'radius_changed', () => calculateCamerasInShape(newShape));
          window.google.maps.event.addListener(event.overlay, 'center_changed', () => calculateCamerasInShape(newShape));
        } else if (event.type === 'polygon') {
          const path = event.overlay.getPath();
          window.google.maps.event.addListener(path, 'set_at', () => calculateCamerasInShape(newShape));
          window.google.maps.event.addListener(path, 'insert_at', () => calculateCamerasInShape(newShape));
        }
      });

      // Bind dynamic bounds listener (Triggers on map pan/zoom complete)
      map.addListener('idle', () => {
        handleViewportChange();
      });

      setIsLoaded(true);
    });
  }, [handleViewportChange, calculateCamerasInShape]);

  // Clear current drawn region
  const clearSelection = () => {
    if (currentShapeRef.current) {
      currentShapeRef.current.overlay.setMap(null);
      currentShapeRef.current = null;
      setSelectedAreaCameraCount(null);
    }
  };

  return (
    <div className="relative w-full h-screen font-sans bg-slate-900 text-slate-100 overflow-hidden">
      {/* Map Container */}
      <div ref={mapRef} className="w-full h-full" />

      {/* Loading Overlay Indicator */}
      {isFetching && (
        <div className="absolute top-4 right-4 bg-slate-800/90 text-white text-xs px-3 py-1.5 rounded-full shadow-lg flex items-center backdrop-blur border border-slate-700">
          <RefreshCw className="w-3.5 h-3.5 animate-spin mr-2 text-blue-400" />
          Updating Bounds...
        </div>
      )}

      {/* Floating Statistics Dashboard */}
      <div className="absolute top-4 left-4 z-10 w-80 bg-slate-800/95 border border-slate-700 backdrop-blur-md rounded-xl p-4 shadow-2xl text-slate-200">
        <div className="flex items-center space-x-2 border-b border-slate-700 pb-3 mb-3">
          <Camera className="w-6 h-6 text-blue-400" />
          <h2 className="text-lg font-bold text-white tracking-wide">GIS Camera Intel</h2>
        </div>

        <div className="space-y-3">
          <div className="flex justify-between items-center bg-slate-900/60 p-3 rounded-lg border border-slate-700/50">
            <span className="text-xs text-slate-400 flex items-center">
              <Layers className="w-4 h-4 mr-1.5 text-indigo-400" /> Viewport Total:
            </span>
            <span className="text-lg font-bold text-blue-400">{visibleCameraCount}</span>
          </div>

          {selectedAreaCameraCount !== null && (
            <div className="flex justify-between items-center bg-emerald-950/40 p-3 rounded-lg border border-emerald-800/50">
              <span className="text-xs text-emerald-400 flex items-center">
                <MapPin className="w-4 h-4 mr-1.5" /> Selected Zone:
              </span>
              <span className="text-lg font-bold text-emerald-400">{selectedAreaCameraCount}</span>
            </div>
          )}
        </div>

        {selectedAreaCameraCount !== null && (
          <button
            onClick={clearSelection}
            className="w-full mt-3 bg-red-600/20 hover:bg-red-600/30 text-red-400 text-xs font-semibold py-1.5 rounded-md border border-red-500/30 transition-all"
          >
            Clear Selected Zone
          </button>
        )}
      </div>

      {/* Selected Camera Details Modal/Panel */}
      {selectedCamera && (
        <div className="absolute bottom-6 left-4 z-10 w-80 bg-slate-800/95 border border-slate-700 backdrop-blur-md rounded-xl p-4 shadow-2xl">
          <div className="flex justify-between items-start mb-2">
            <h3 className="font-bold text-white text-md flex items-center">
              <ShieldAlert className="w-4 h-4 text-amber-400 mr-2" />
              {selectedCamera.name || `Camera #${selectedCamera.id}`}
            </h3>
            <button
              onClick={() => setSelectedCamera(null)}
              className="text-slate-400 hover:text-white text-xs font-bold px-1"
            >
              ✕
            </button>
          </div>

          <div className="text-xs text-slate-300 space-y-1.5 border-t border-slate-700/60 pt-2">
            <p><span className="text-slate-400">Agency:</span> {selectedCamera.agency || 'Public Infrastructure'}</p>
            <p><span className="text-slate-400">Status:</span> <span className="text-emerald-400 font-semibold">{selectedCamera.status || 'Active'}</span></p>
            <p><span className="text-slate-400">Coordinates:</span> {selectedCamera.lat?.toFixed(4)}, {selectedCamera.lng?.toFixed(4)}</p>
            <p><span className="text-slate-400">Direction/FOV:</span> {selectedCamera.bearing || '360° Omnidirectional'}</p>
          </div>
        </div>
      )}
    </div>
  );
}

// Simulated dynamic mock generator for backend substitution
function generateMockCamerasInBounds(sw, ne, count = 100) {
  const features = [];
  for (let i = 0; i < count; i++) {
    const lat = sw.lat() + Math.random() * (ne.lat() - sw.lat());
    const lng = sw.lng() + Math.random() * (ne.lng() - sw.lng());
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lng, lat] },
      properties: {
        id: `CAM-${i + 1000}`,
        name: `Public CCTV ${i + 1}`,
        agency: i % 2 === 0 ? 'City Traffic Dept' : 'Municipal Security',
        status: 'Active',
        lat,
        lng,
        bearing: `${(i * 35) % 360}°`,
      },
    });
  }
  return features;
}

// Custom Dark Map Styling for modern GIS look
const mapDarkStyle = [
  { elementType: 'geometry', stylers: [{ color: '#242f3e' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#242f3e' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#746855' }] },
  {
    featureType: 'administrative.locality',
    elementType: 'labels.text.fill',
    stylers: [{ color: '#d59563' }],
  },
  {
    featureType: 'road',
    elementType: 'geometry',
    stylers: [{ color: '#38414e' }],
  },
  {
    featureType: 'road',
    elementType: 'geometry.stroke',
    stylers: [{ color: '#212a37' }],
  },
  {
    featureType: 'water',
    elementType: 'geometry',
    stylers: [{ color: '#17263c' }],
  },
];