import "maplibre-gl/dist/maplibre-gl.css";
import type { Feature } from "geojson";
import { LocateFixed } from "lucide-react";
import { Map, Marker, setWorkerUrl, type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { useEffect, useRef, useState } from "react";
import carSheet from "@/assets/carro-3d.webp";
import motoSheet from "@/assets/moto-3d.webp";
import { bearing, distanceM, frameCamera, type Point } from "@/lib/live-map";

setWorkerUrl(workerUrl);

/** Mapa com prédios em 3D (OpenFreeMap: grátis, sem chave, uso comercial liberado). */
const STYLE = "https://tiles.openfreemap.org/styles/liberty";
/** Plano B se o servidor de cima estiver fora do ar: o mapa comum, sem prédios. */
const FLAT_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: { type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 19, attribution: "© OpenStreetMap" },
  },
  layers: [{ id: "osm", type: "raster", source: "osm" }],
};
/** Nomes em português (o estilo pede inglês), menos comércios e prédios claros. */
function drivonStyle(_: unknown, next: StyleSpecification): StyleSpecification {
  const s: StyleSpecification = JSON.parse(JSON.stringify(next).replaceAll('"name_en"', '"name"'));
  s.light = { anchor: "viewport", color: "#fff", intensity: 0.25 };
  s.layers = s.layers.filter((l) => !["poi_r20", "poi_r7", "building"].includes(l.id));
  for (const l of s.layers) {
    if (l.type !== "fill-extrusion") continue;
    l.minzoom = 15; // de longe só atrapalham e pesam; aparecem conforme o motorista chega
    l.paint = {
      ...l.paint,
      "fill-extrusion-color": "#e6e1d9",
      "fill-extrusion-opacity": 0.9,
      "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 15, 0, 16, ["*", 0.7, ["get", "render_height"]]],
    };
  }
  return s;
}
/** Inclinação da câmera. Os desenhos do veículo foram feitos nesse ângulo (motor-animacao/veiculos-mapa/gera.js). */
const PITCH = 55;
/** O motorista desliza até a posição nova nesse tempo (um pouco mais que o intervalo entre posições, pra não parar). */
const GLIDE_MS = 3_300;
/** Longe demais pra deslizar (voltou o sinal depois de um tempo): pula direto. */
const JUMP_M = 1_500;
/** Você só entra no enquadramento se estiver perto do embarque (pode ter pedido a corrida pra outra pessoa). */
const NEAR_PICKUP_M = 2_000;

// Folha com o veículo visto de 72 lados (9 colunas x 8 linhas, 5° cada, começando pelo norte).
const SIDES = 72;
const COLS = 9;
const SIZE = 68;

const pin = (color: string, text: string, side: "top" | "bottom") => {
  const e = document.createElement("div");
  e.innerHTML = `<div style="position:relative;width:24px;height:24px;box-sizing:border-box;border-radius:50%;background:${color};border:4px solid #fff;box-shadow:0 0 0 7px ${color}38,0 2px 8px rgba(0,0,0,.5)"><span style="position:absolute;left:50%;${side === "top" ? "bottom" : "top"}:calc(100% + 8px);transform:translateX(-50%);white-space:nowrap;background:${color};color:#fff;font:700 11px/1 system-ui;padding:4px 7px;border-radius:99px;box-shadow:0 1px 4px rgba(0,0,0,.4)">${text}</span></div>`;
  return e;
};

/** Mostra o lado certo do veículo para o rumo dele, já descontando o quanto a pessoa girou o mapa. */
function turnVehicle(el: HTMLElement, heading: number, mapBearing: number) {
  const side = Math.round((((heading - mapBearing) % 360) + 360) / (360 / SIDES)) % SIDES;
  el.style.backgroundPosition = `${-(side % COLS) * SIZE}px ${-Math.floor(side / COLS) * SIZE}px`;
}

/** Mapa em 3D com o motorista andando, o ponto de embarque, a rota que falta e a própria pessoa. */
export function LiveMap({
  driver,
  heading,
  moto,
  pickup,
  me,
  route,
}: {
  driver: Point | null;
  heading: number | null;
  moto: boolean;
  pickup: Point | null;
  me: Point | null;
  route: Point[] | null;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<Map | null>(null);
  const car = useRef<{ marker: Marker; at: Point; angle: number; raf: number } | null>(null);
  const meMarker = useRef<Marker | null>(null);
  const line = useRef<Point[]>([]);
  /** De onde o veículo está saindo: a rota começa nele enquanto desliza, e não lá na frente. */
  const tail = useRef<Point | null>(null);
  /** Tempo do próximo enquadramento: o primeiro vai direto, sem voar pelo Brasil. */
  const frameMs = useRef(0);
  // Mexeu no mapa com o dedo: para de enquadrar sozinho até tocar no botão.
  const [follow, setFollow] = useState(true);
  const [failed, setFailed] = useState(false);

  const drawRoute = () => {
    const l = line.current.length && tail.current ? [tail.current, ...line.current] : line.current;
    map.current?.getSource<GeoJSONSource>("route")?.setData(routeData(l));
  };

  useEffect(() => {
    let m: Map;
    try {
      m = new Map({
        container: el.current!,
        center: [-51.9, -14.2], // Brasil, só até chegar a primeira posição
        zoom: 3,
        pitch: PITCH,
        maxPitch: 65,
        pixelRatio: Math.min(window.devicePixelRatio, 2), // tela muito fina só deixaria o celular lento
        attributionControl: { compact: true },
      });
    } catch {
      setFailed(true); // aparelho sem WebGL: o cartão de baixo continua dizendo os minutos e a distância
      return;
    }
    map.current = m;
    m.setStyle(STYLE, { transformStyle: drivonStyle });
    m.on("style.load", () => {
      m.addSource("route", { type: "geojson", data: routeData([]) });
      const round = { "line-cap": "round", "line-join": "round" } as const;
      // No chão: por cima das ruas e por baixo dos prédios, que tapam a rota conforme o ângulo da câmera.
      const above = m.getStyle().layers.find((l) => l.type === "fill-extrusion")?.id;
      m.addLayer({ id: "route-edge", type: "line", source: "route", layout: round, paint: { "line-color": "#fff", "line-width": 11 } }, above);
      m.addLayer({ id: "route", type: "line", source: "route", layout: round, paint: { "line-color": "#ff6a00", "line-width": 7 } }, above);
      drawRoute();
    });
    let flat = false;
    m.on("error", () => {
      if (flat || m.getLayer("route")) return; // o mapa já abriu: foi só um pedaço que não carregou
      flat = true;
      m.setStyle(FLAT_STYLE);
    });
    const free = (e: { originalEvent?: unknown }) => e.originalEvent && setFollow(false);
    m.on("dragstart", free);
    m.on("zoomstart", free);
    m.on("rotatestart", free);
    m.on("rotate", () => car.current && turnVehicle(car.current.marker.getElement(), car.current.angle, m.getBearing()));
    return () => {
      if (car.current) cancelAnimationFrame(car.current.raf);
      car.current = null;
      meMarker.current = null;
      map.current = null;
      frameMs.current = 0;
      m.remove();
    };
  }, []);

  useEffect(() => {
    if (!pickup || !map.current) return;
    const marker = new Marker({ element: pin("#16a34a", "Embarque", "top") }).setLngLat(pickup).addTo(map.current);
    return () => void marker.remove();
  }, [pickup?.lat, pickup?.lng]);

  useEffect(() => {
    if (!me || !map.current) return;
    if (meMarker.current) meMarker.current.setLngLat(me);
    else meMarker.current = new Marker({ element: pin("#2563eb", "Você", "bottom") }).setLngLat(me).addTo(map.current);
  }, [me?.lat, me?.lng]);

  useEffect(() => {
    const m = map.current;
    if (!driver || !m) return;
    if (!car.current) {
      const e = document.createElement("div");
      e.dataset.vehicle = "";
      e.style.cssText = `width:${SIZE}px;height:${SIZE}px;background-size:${SIZE * COLS}px auto;z-index:2`;
      e.style.backgroundImage = `url(${moto ? motoSheet : carSheet})`;
      car.current = { marker: new Marker({ element: e }).setLngLat(driver).addTo(m), at: driver, angle: heading ?? 0, raf: 0 };
    }
    const c = car.current;
    const from = c.at;
    const moved = distanceM(from, driver);
    // Gira pelo lado mais curto; parado (ou tremendo no lugar) mantém a direção que já tinha.
    const target = moved > 8 ? bearing(from, driver) : (heading ?? c.angle);
    const turn = ((((target - c.angle) % 360) + 540) % 360) - 180;
    const startAngle = c.angle;
    const glide = moved > JUMP_M ? 1 : GLIDE_MS;
    tail.current = glide > 1 ? from : null;
    let t0 = 0;
    const step = (now: number) => {
      t0 ||= now;
      const t = Math.min(1, (now - t0) / glide);
      c.at = { lat: from.lat + (driver.lat - from.lat) * t, lng: from.lng + (driver.lng - from.lng) * t };
      c.angle = startAngle + turn * Math.min(1, t * 4);
      c.marker.setLngLat(c.at);
      turnVehicle(c.marker.getElement(), c.angle, m.getBearing());
      if (t < 1) {
        c.raf = requestAnimationFrame(step);
      } else {
        tail.current = null;
        drawRoute();
      }
    };
    cancelAnimationFrame(c.raf);
    c.raf = requestAnimationFrame(step);
    // `heading` e `moto` acompanham a posição: não precisam redesenhar sozinhos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driver?.lat, driver?.lng]);

  useEffect(() => {
    line.current = route ?? [];
    drawRoute();
  }, [route]);

  // O tipo de veículo vem do perfil, que pode carregar depois da primeira posição.
  useEffect(() => {
    if (car.current) car.current.marker.getElement().style.backgroundImage = `url(${moto ? motoSheet : carSheet})`;
  }, [moto]);

  // Enquadra motorista, embarque e você: quanto mais perto ele chega, mais o mapa se aproxima.
  useEffect(() => {
    const m = map.current;
    if (!follow || !m) return;
    const near = me && (!pickup || distanceM(me, pickup) < NEAR_PICKUP_M) ? me : null;
    const points = [driver, pickup, near].filter((p): p is Point => p !== null);
    if (points.length === 0) return;
    const box = m.getContainer();
    m.easeTo({
      ...frameCamera(points, { width: box.clientWidth, height: box.clientHeight }, { top: 100, bottom: 70, left: 55, right: 55 }, PITCH, 17.5),
      pitch: PITCH,
      bearing: 0,
      duration: frameMs.current,
      easing: (t) => t, // no mesmo passo do veículo, senão a câmera chega antes e ele sai da tela
    });
    frameMs.current = GLIDE_MS;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow, driver?.lat, driver?.lng, pickup?.lat, pickup?.lng, me?.lat, me?.lng]);

  return (
    <div className="relative isolate h-full w-full">
      <div ref={el} className="!absolute inset-0 z-0" role="application" aria-label="Mapa com o motorista chegando" />
      {failed && (
        <p className="absolute inset-0 grid place-items-center px-10 text-center text-body text-muted-foreground">
          Este celular não consegue desenhar o mapa. Acompanhe os minutos e a distância aqui embaixo.
        </p>
      )}
      {!follow && (
        <button
          onClick={() => {
            frameMs.current = 500;
            setFollow(true);
          }}
          aria-label="Voltar a acompanhar o motorista"
          className="absolute bottom-10 right-3 z-10 grid h-12 w-12 place-items-center rounded-full bg-card text-primary shadow-xl"
        >
          <LocateFixed size={22} />
        </button>
      )}
    </div>
  );
}

function routeData(line: Point[]): Feature {
  return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line.map((p) => [p.lng, p.lat]) } };
}
