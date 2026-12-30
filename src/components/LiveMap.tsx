import "leaflet/dist/leaflet.css";
import L from "leaflet";
import { LocateFixed } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { bearing, distanceM, type Point } from "@/lib/live-map";

const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
/** O motorista desliza até a posição nova nesse tempo (um pouco mais que o intervalo entre posições, pra não parar). */
const GLIDE_MS = 3_300;
/** Longe demais pra deslizar (voltou o sinal depois de um tempo): pula direto. */
const JUMP_M = 1_500;
/** Você só entra no enquadramento se estiver perto do embarque (pode ter pedido a corrida pra outra pessoa). */
const NEAR_PICKUP_M = 2_000;

// Uma etiqueta em cima e outra embaixo: a pessoa costuma estar bem no ponto de embarque.
const label = (text: string, color: string, side: "top" | "bottom") =>
  `<span style="position:absolute;left:50%;${side === "top" ? "bottom" : "top"}:calc(100% + 3px);transform:translateX(-50%);white-space:nowrap;background:${color};color:#fff;font:700 11px/1 system-ui;padding:4px 7px;border-radius:99px;box-shadow:0 1px 4px rgba(0,0,0,.4)">${text}</span>`;

const PICKUP_ICON = L.divIcon({
  className: "",
  iconSize: [26, 26],
  iconAnchor: [13, 13],
  html: `<div style="width:26px;height:26px;box-sizing:border-box;border-radius:50%;background:#16a34a;border:4px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.5)"></div>${label("Embarque", "#16a34a", "top")}`,
});
const ME_ICON = L.divIcon({
  className: "",
  iconSize: [22, 22],
  iconAnchor: [11, 11],
  html: `<div style="width:22px;height:22px;box-sizing:border-box;border-radius:50%;background:#2563eb;border:4px solid #fff;box-shadow:0 0 0 9px rgba(37,99,235,.22),0 2px 8px rgba(0,0,0,.5)"></div>${label("Você", "#2563eb", "bottom")}`,
});

// Veículos vistos de cima, com a frente para o norte (o mapa gira o desenho para onde o motorista anda).
const CAR = `<rect x="4" y="13" width="5" height="9" rx="2" fill="#111"/><rect x="35" y="13" width="5" height="9" rx="2" fill="#111"/><rect x="4" y="38" width="5" height="9" rx="2" fill="#111"/><rect x="35" y="38" width="5" height="9" rx="2" fill="#111"/><rect x="7" y="4" width="30" height="52" rx="11" fill="#ff6a00" stroke="#fff" stroke-width="2.5"/><path d="M12 21q10-6 20 0l-2 8H14z" fill="#1f2937"/><path d="M14 44h16l1.500 5q-9.500 3-19 0z" fill="#1f2937"/><rect x="11" y="6" width="6" height="4" rx="2" fill="#fff3c4"/><rect x="27" y="6" width="6" height="4" rx="2" fill="#fff3c4"/>`;
const MOTO = `<rect x="18.500" y="3" width="7" height="15" rx="3.500" fill="#111" stroke="#fff" stroke-width="1.500"/><rect x="18.500" y="42" width="7" height="15" rx="3.500" fill="#111" stroke="#fff" stroke-width="1.500"/><rect x="8" y="15" width="28" height="5" rx="2.500" fill="#1f2937" stroke="#fff" stroke-width="1.500"/><rect x="14" y="17" width="16" height="30" rx="8" fill="#ff6a00" stroke="#fff" stroke-width="2.500"/><circle cx="22" cy="31" r="7" fill="#1f2937" stroke="#fff" stroke-width="1.500"/>`;

const vehicleIcon = (moto: boolean) =>
  L.divIcon({
    className: "",
    iconSize: [36, 50],
    iconAnchor: [18, 25],
    html: `<svg data-vehicle viewBox="0 0 44 60" width="36" height="50" style="filter:drop-shadow(0 3px 4px rgba(0,0,0,.45))">${moto ? MOTO : CAR}</svg>`,
  });

function rotate(marker: L.Marker, angle: number) {
  const svg = marker.getElement()?.querySelector<SVGElement>("[data-vehicle]");
  if (svg) svg.style.transform = `rotate(${angle}deg)`;
}

/** Mapa com o motorista andando, o ponto de embarque, a rota que falta e a própria pessoa. */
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
  const map = useRef<L.Map | null>(null);
  const car = useRef<{ marker: L.Marker; at: Point; angle: number; raf: number } | null>(null);
  const meMarker = useRef<L.Marker | null>(null);
  const line = useRef<L.Polyline | null>(null);
  // Mexeu no mapa com o dedo: para de enquadrar sozinho até tocar no botão.
  const [follow, setFollow] = useState(true);

  useEffect(() => {
    const m = L.map(el.current!, { zoomControl: false });
    map.current = m;
    m.setView([-14.2, -51.9], 4); // Brasil, só até chegar a primeira posição
    L.tileLayer(TILES, { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(m);
    m.attributionControl.setPrefix(false);
    line.current = L.polyline([], { color: "#ff6a00", weight: 6, opacity: 0.85 }).addTo(m);
    const free = () => setFollow(false);
    const pinch = (e: TouchEvent) => e.touches.length > 1 && free();
    m.on("dragstart", free);
    m.getContainer().addEventListener("wheel", free, { passive: true });
    m.getContainer().addEventListener("touchmove", pinch, { passive: true });
    const resized = new ResizeObserver(() => m.invalidateSize());
    resized.observe(m.getContainer());
    return () => {
      resized.disconnect();
      if (car.current) cancelAnimationFrame(car.current.raf);
      car.current = null;
      meMarker.current = null;
      m.remove();
    };
  }, []);

  useEffect(() => {
    if (!pickup) return;
    const marker = L.marker([pickup.lat, pickup.lng], { icon: PICKUP_ICON }).addTo(map.current!);
    return () => void marker.remove();
  }, [pickup?.lat, pickup?.lng]);

  useEffect(() => {
    if (!me) return;
    if (meMarker.current) meMarker.current.setLatLng([me.lat, me.lng]);
    else meMarker.current = L.marker([me.lat, me.lng], { icon: ME_ICON, zIndexOffset: 500 }).addTo(map.current!);
  }, [me?.lat, me?.lng]);

  useEffect(() => {
    line.current?.setLatLngs((route ?? []).map((p) => [p.lat, p.lng]));
  }, [route]);

  useEffect(() => {
    if (!driver) return;
    if (!car.current) {
      const marker = L.marker([driver.lat, driver.lng], { icon: vehicleIcon(moto), zIndexOffset: 1000 }).addTo(map.current!);
      car.current = { marker, at: driver, angle: heading ?? 0, raf: 0 };
    }
    const c = car.current;
    const from = c.at;
    const moved = distanceM(from, driver);
    // Gira pelo lado mais curto; parado (ou tremendo no lugar) mantém a direção que já tinha.
    const target = moved > 8 ? bearing(from, driver) : (heading ?? c.angle);
    const turn = ((((target - c.angle) % 360) + 540) % 360) - 180;
    const startAngle = c.angle;
    const glide = moved > JUMP_M ? 1 : GLIDE_MS;
    let t0 = 0;
    const step = (now: number) => {
      t0 ||= now;
      const t = Math.min(1, (now - t0) / glide);
      c.at = { lat: from.lat + (driver.lat - from.lat) * t, lng: from.lng + (driver.lng - from.lng) * t };
      c.angle = startAngle + turn * Math.min(1, t * 4);
      c.marker.setLatLng([c.at.lat, c.at.lng]);
      rotate(c.marker, c.angle);
      if (t < 1) c.raf = requestAnimationFrame(step);
    };
    cancelAnimationFrame(c.raf);
    c.raf = requestAnimationFrame(step);
    // `heading` e `moto` acompanham a posição: não precisam redesenhar sozinhos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driver?.lat, driver?.lng]);

  // O tipo de veículo vem do perfil, que pode carregar depois da primeira posição.
  useEffect(() => {
    if (!car.current) return;
    car.current.marker.setIcon(vehicleIcon(moto));
    rotate(car.current.marker, car.current.angle);
  }, [moto]);

  // Enquadra motorista, embarque e você: quanto mais perto ele chega, mais o mapa se aproxima.
  useEffect(() => {
    if (!follow) return;
    const near = me && (!pickup || distanceM(me, pickup) < NEAR_PICKUP_M) ? me : null;
    const points = [driver, pickup, near].filter((p): p is Point => p !== null);
    if (points.length === 0) return;
    map.current!.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])), {
      paddingTopLeft: [50, 90],
      paddingBottomRight: [50, 60],
      maxZoom: 17,
      animate: map.current!.getZoom() > 8, // a primeira vez vai direto, sem voar pelo Brasil
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow, driver?.lat, driver?.lng, pickup?.lat, pickup?.lng, me?.lat, me?.lng]);

  return (
    <div className="relative isolate h-full w-full">
      <div ref={el} className="absolute inset-0 z-0" role="application" aria-label="Mapa com o motorista chegando" />
      {!follow && (
        <button
          onClick={() => setFollow(true)}
          aria-label="Voltar a acompanhar o motorista"
          className="absolute bottom-7 right-3 z-10 grid h-12 w-12 place-items-center rounded-full bg-card text-primary shadow-xl"
        >
          <LocateFixed size={22} />
        </button>
      )}
    </div>
  );
}
