import React, { useEffect, useRef, useState } from "react";
import { Layers, MapPin, Timer } from "lucide-react";
import optimizedMap from "../assets/map-roads-nav.jpg";
import "./NavigationPanel.css";

const FH6_MAP_IMAGE_SIZE = 6144;
const FH6_MAP_FACTOR_X = -3.5131;
const FH6_MAP_OFFSET_X = -172.55;
const FH6_MAP_FACTOR_Y = 3.512;
const FH6_MAP_OFFSET_Y = 12.86;
const GPS_MAP_ZOOM = 1.82;
const MAP_SCALE_METERS = 100;
const MAP_STATE_KEY = "forzadash_last_map_state";
const MAP_POSITION_SMOOTHING = 0.42;
const MAP_ROTATION_SMOOTHING = 0.18;
const MAP_TELEPORT_THRESHOLD = 160;
const COMPASS_DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

// Highway centerline traced on the 2048px map, then scaled to map coordinates.
const DEMO_HIGHWAY = [
  [438, 1210], [438, 1128], [443, 1112], [456, 1101], [481, 1092],
  [515, 1085], [540, 1075], [565, 1055], [590, 1035], [608, 1024],
  [647, 1019], [681, 1010], [717, 996], [755, 982], [774, 974],
  [780, 964], [783, 938], [789, 923], [806, 911], [824, 903],
  [835, 902], [852, 907], [873, 916], [894, 921], [915, 918],
  [934, 909], [943, 901], [953, 874], [960, 843], [963, 802], [963, 754],
].map(([x, y]) => ({ x: x * 3, y: y * 3 }));

let highwayLength = 0;
const DEMO_HIGHWAY_SEGMENTS = DEMO_HIGHWAY.slice(1).map((end, index) => {
  const start = DEMO_HIGHWAY[index];
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  const offset = highwayLength;
  highwayLength += length;
  return { start, end, offset, length };
});

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function lerp(current, target, amount) {
  return current + (target - current) * amount;
}

function lerpAngle(current, target, amount) {
  const delta = Math.atan2(Math.sin(target - current), Math.cos(target - current));
  return current + delta * amount;
}

function worldToMapPoint(telemetry) {
  const worldX = Number(telemetry.positionX);
  const worldY = Number(telemetry.positionZ);

  if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) return null;
  if (telemetry.status !== "DEMO" && Number(telemetry.isRaceOn) === 0)
    return null;

  if (
    telemetry.status !== "DEMO" &&
    Math.abs(worldX) < 0.001 &&
    Math.abs(worldY) < 0.001
  ) {
    return null;
  }

  return {
    x: FH6_MAP_IMAGE_SIZE / 2 - (worldX / FH6_MAP_FACTOR_X + FH6_MAP_OFFSET_X),
    y: FH6_MAP_IMAGE_SIZE / 2 - (worldY / FH6_MAP_FACTOR_Y + FH6_MAP_OFFSET_Y),
  };
}

function readStoredMapState() {
  try {
    const stored = JSON.parse(localStorage.getItem(MAP_STATE_KEY) || "null");
    const point = stored?.point;

    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return null;
    }

    return {
      point: {
        x: clamp(point.x, 0, FH6_MAP_IMAGE_SIZE),
        y: clamp(point.y, 0, FH6_MAP_IMAGE_SIZE),
      },
      yaw: Number.isFinite(stored.yaw) ? stored.yaw : 0,
      speed: Number.isFinite(stored.speed) ? stored.speed : 0,
      hasPosition: true,
    };
  } catch {
    return null;
  }
}

function storeMapState(mapState) {
  try {
    localStorage.setItem(
      MAP_STATE_KEY,
      JSON.stringify({
        point: mapState.point,
        yaw: mapState.yaw,
        speed: mapState.speed,
      }),
    );
  } catch {}
}

function telemetrySourceKey(telemetry) {
  return `${telemetry?.status || ""}:${telemetry?.isRaceOn ?? ""}:${telemetry?.lastSender || ""}`;
}

function headingFromYaw(yaw) {
  if (!Number.isFinite(yaw)) {
    return {
      label: "--",
      degrees: 0,
      degreesLabel: "---",
    };
  }

  const degrees = ((yaw * 180) / Math.PI + 360) % 360;
  const directionIndex =
    Math.round(degrees / (360 / COMPASS_DIRECTIONS.length)) %
    COMPASS_DIRECTIONS.length;

  return {
    label: COMPASS_DIRECTIONS[directionIndex],
    degrees,
    degreesLabel: `${Math.round(degrees).toString().padStart(3, "0")} DEG`,
  };
}

export default React.memo(function NavigationPanel({
  telemetry,
  online,
  mapQuality = "full",
}) {
  const [fullQualityMap, setFullQualityMap] = useState(null);
  const [northUp, setNorthUp] = useState(false);
  const [tilted, setTilted] = useState(false);
  const [initialMapState] = useState(readStoredMapState);
  const driveStatsRef = useRef({
    lastAt: Date.now(),
    minutes: 0,
    distanceKm: 0,
  });
  const lastMapStateRef = useRef(
    initialMapState || {
      point: null,
      yaw: 0,
      speed: 0,
      hasPosition: false,
    },
  );
  const displayMapStateRef = useRef(null);
  const demoCruiseRef = useRef({ distance: 0, lastAt: null });
  const lastSavedAtRef = useRef(0);
  const sourceKeyRef = useRef(telemetrySourceKey(telemetry));

  const liveSpeed = Math.round(Number(telemetry.speedKmh) || 0);
  const now = Date.now();
  const demo = telemetry.status === "DEMO" || telemetry.status === "MUSIC";
  const cruise = demoCruiseRef.current;
  let point = worldToMapPoint(telemetry);
  let liveYaw = Number(telemetry.yaw);
  if (demo) {
    const elapsed = clamp((now - (cruise.lastAt ?? now)) / 1000, 0, 0.25);
    cruise.distance = (cruise.distance + (liveSpeed / 3.6) * elapsed / FH6_MAP_FACTOR_Y) % (2 * highwayLength);
    cruise.lastAt = now;
    const returning = cruise.distance > highwayLength;
    const distance = returning ? 2 * highwayLength - cruise.distance : cruise.distance;
    const segment = DEMO_HIGHWAY_SEGMENTS.find(({ offset, length }) => distance <= offset + length);
    const { start, end, offset, length } = segment;
    const progress = (distance - offset) / length;
    point = { x: lerp(start.x, end.x, progress), y: lerp(start.y, end.y, progress) };
    liveYaw = Math.atan2(end.x - start.x, start.y - end.y) + (returning ? Math.PI : 0);
  } else {
    cruise.lastAt = null;
  }
  const liveHasPosition = Boolean(point);
  const currentSourceKey = telemetrySourceKey(telemetry);

  if (currentSourceKey !== sourceKeyRef.current) {
    sourceKeyRef.current = currentSourceKey;
    displayMapStateRef.current = null;
    if (telemetry.status === "DEMO") {
      lastMapStateRef.current = {
        point: null,
        yaw: 0,
        speed: 0,
        hasPosition: false,
      };
    }
  }

  if (liveHasPosition) {
    lastMapStateRef.current = {
      point,
      yaw: Number.isFinite(liveYaw) ? liveYaw : lastMapStateRef.current.yaw,
      speed: liveSpeed,
      hasPosition: true,
    };

    if (online && !demo && now - lastSavedAtRef.current >= 1000) {
      storeMapState(lastMapStateRef.current);
      lastSavedAtRef.current = now;
    }
  }

  const mapState = lastMapStateRef.current;
  const yaw = mapState.yaw;
  const speed = mapState.hasPosition ? mapState.speed : liveSpeed;
  const hasPosition = mapState.hasPosition;
  const mapPoint = mapState.point;

  const mapX = mapPoint
    ? clamp(mapPoint.x, 0, FH6_MAP_IMAGE_SIZE)
    : FH6_MAP_IMAGE_SIZE / 2;

  const mapY = mapPoint
    ? clamp(mapPoint.y, 0, FH6_MAP_IMAGE_SIZE)
    : FH6_MAP_IMAGE_SIZE / 2;

  const previous = displayMapStateRef.current;
  const zoom = online || demo ? lerp(2.15, 1.27, clamp((speed - 25) / 135, 0, 1)) : GPS_MAP_ZOOM;
  const snapCamera = !previous || Math.hypot(previous.x - mapX, previous.y - mapY) > MAP_TELEPORT_THRESHOLD;
  if (snapCamera) {
    displayMapStateRef.current = {
      x: mapX,
      y: mapY,
      yaw,
      zoom,
    };
  } else {
    displayMapStateRef.current = {
      x: lerp(displayMapStateRef.current.x, mapX, MAP_POSITION_SMOOTHING),
      y: lerp(displayMapStateRef.current.y, mapY, MAP_POSITION_SMOOTHING),
      yaw: lerpAngle(displayMapStateRef.current.yaw, yaw, MAP_ROTATION_SMOOTHING),
      zoom: lerp(previous.zoom, zoom, 0.09),
    };
  }

  const displayMapX = clamp(displayMapStateRef.current.x, 0, FH6_MAP_IMAGE_SIZE);
  const displayMapY = clamp(displayMapStateRef.current.y, 0, FH6_MAP_IMAGE_SIZE);
  const displayYaw = displayMapStateRef.current.yaw;
  const displayZoom = displayMapStateRef.current.zoom;

  const mapRotation = northUp ? 0 : -displayYaw;
  const markerRotation = northUp ? displayYaw : 0;
  const markerCos = Math.cos(markerRotation);
  const markerSin = Math.sin(markerRotation);

  const elapsedSeconds = clamp(
    (now - driveStatsRef.current.lastAt) / 1000,
    0,
    2,
  );

  driveStatsRef.current.lastAt = now;

  if ((online || demo) && hasPosition && speed > 1) {
    driveStatsRef.current.minutes += elapsedSeconds / 60;
    driveStatsRef.current.distanceKm += (speed / 3600) * elapsedSeconds;
  }

  const driveMinutes = Math.floor(driveStatsRef.current.minutes);
  const drivenKm = driveStatsRef.current.distanceKm.toFixed(1);
  const mapImage =
    mapQuality === "full" && fullQualityMap ? fullQualityMap : optimizedMap;
  const heading = headingFromYaw(displayYaw);

  useEffect(() => {
    let cancelled = false;
    if (mapQuality !== "full" || fullQualityMap) return undefined;

    import("../assets/map-roads.jpg")
      .then((module) => {
        if (!cancelled) setFullQualityMap(module.default);
      })
      .catch(() => {
        if (!cancelled) setFullQualityMap(null);
      });

    return () => {
      cancelled = true;
    };
  }, [fullQualityMap, mapQuality]);

  return (
    <section className="glass-panel live-map-panel">
      <div
        className="live-map"
        data-tilted={tilted}
        data-snap={snapCamera}
        style={{
          "--map-camera-zoom": `var(--gps-map-zoom, ${displayZoom})`,
          "--map-scale-width": `${MAP_SCALE_METERS / Math.abs(FH6_MAP_FACTOR_X)}px`,
        }}
      >
        <div className="minimap-title road-map-header">
          <button
            type="button"
            aria-label="North up"
            aria-pressed={northUp}
            title={northUp ? "North up" : "Heading up"}
            onClick={() => setNorthUp((current) => !current)}
          >
            <svg className="map-compass" viewBox="0 0 24 24" aria-hidden="true">
              <g style={{ transform: `rotate(${mapRotation}rad)` }}>
                <path d="M12 2 16 12H8Z" fill="#ff6972" />
                <path d="M12 22 8 12h8Z" fill="#bccbd6" />
              </g>
            </svg>
          </button>
          <button
            type="button"
            aria-label="Tilt map"
            aria-pressed={tilted}
            title={tilted ? "Tilted view" : "Top-down view"}
            onClick={() => setTilted((current) => !current)}
          >
            <Layers size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="forza-minimap-disc">
          <div className="live-map-camera">
            <div
              className="live-map-world"
              style={{
                transform: `rotate(${mapRotation}rad) scale(var(--map-camera-zoom)) translate(${-displayMapX}px, ${-displayMapY}px)`,
              }}
            >
              <img src={mapImage} alt="" />
            </div>
          </div>

          <div
            className="live-map-marker"
            hidden={!hasPosition}
            aria-hidden="true"
          >
            <svg
              viewBox="0 0 44 44"
              style={{ transform: `matrix(${markerCos}, ${markerSin}, ${-markerSin}, ${markerCos}, 0, 0)` }}
            >
              <path d="M22 3.5 38.7 37 22 29.8 5.3 37Z" />
            </svg>
          </div>

          <div className="live-map-vignette" />
          <div className="forza-north" aria-label={`Heading ${heading.degreesLabel}`}>
            N
          </div>
          <div className="map-scale" aria-label={`Map scale, ${MAP_SCALE_METERS} meters`}>
            <span>{MAP_SCALE_METERS} m</span>
            <i aria-hidden="true" />
          </div>
        </div>
        <div className="navigation-stats">
          <span className="navigation-muted" title="Elapsed driving time">
            <Timer size={16} /> {driveMinutes} min
          </span>

          <span className="navigation-heading" aria-label={`Heading ${heading.degreesLabel}`}>
            {heading.label}
          </span>

          <span className="navigation-muted" title="Distance driven">
            <MapPin size={15} /> {drivenKm} km
          </span>
        </div>
      </div>
    </section>
  );
});
