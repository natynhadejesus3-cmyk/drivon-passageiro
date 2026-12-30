import { ArrowLeft, MapPin, MessageCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { DriverAvatar } from "../components/DriverAvatar";
import { LiveMap } from "../components/LiveMap";
import { vehiclesOf } from "../components/VehicleBadges";
import { useDriverProfile, useLink, useLiveDrivers } from "@/lib/hooks";
import { distanceM, liveText, restOfRoute, type Point } from "@/lib/live-map";
import { getCachedDriverName } from "@/lib/repository";
import { routeLine } from "@/lib/routing";
import { watchMyPosition } from "@/lib/services/location-service";

/** Motorista a mais que isso da rota desenhada: ele pegou outro caminho, traça de novo. */
const OFF_ROUTE_M = 120;
const REROUTE_EVERY_MS = 15_000;

/** Mapa ao vivo do motorista vindo buscar (aberto pela conversa ou pela Agenda). */
export function DriverMap() {
  const { linkId = "" } = useParams();
  const navigate = useNavigate();
  const { link } = useLink(linkId);
  const { profile } = useDriverProfile(link?.driver_id);
  const { drivers, loading, offline } = useLiveDrivers(3_000);
  const live = drivers.find((d) => d.link_id === linkId);

  const [me, setMe] = useState<Point | null>(null);
  const [noGps, setNoGps] = useState(false);
  const [route, setRoute] = useState<{ line: Point[]; minutesPerM: number } | null>(null);
  const lastRouteAt = useRef(0);

  const active = !!live;
  useEffect(() => {
    if (!active) return;
    let stop: (() => void) | null = null;
    let closed = false;
    watchMyPosition(setMe)
      .then((s) => {
        if (closed) s();
        else stop = s;
      })
      .catch(() => setNoGps(true)); // sem GPS a pessoa ainda vê o motorista e o embarque
    return () => {
      closed = true;
      stop?.();
    };
  }, [active]);

  const driver = live?.lat != null && live.lng != null ? { lat: live.lat, lng: live.lng } : null;
  const pickup = live?.pickup_lat != null && live.pickup_lng != null ? { lat: live.pickup_lat, lng: live.pickup_lng } : null;
  const left = driver && route ? restOfRoute(route.line, driver) : null;
  const needsRoute = !!driver && !!pickup && !live!.arrived && (!left || left.offM > OFF_ROUTE_M);

  useEffect(() => {
    if (!needsRoute || !driver || !pickup || Date.now() - lastRouteAt.current < REROUTE_EVERY_MS) return;
    lastRouteAt.current = Date.now();
    routeLine(driver, pickup)
      .then((r) => setRoute({ line: r.line, minutesPerM: r.duration_min / Math.max(1, r.distance_km * 1000) }))
      .catch(() => {}); // sem rota agora: segue mostrando a distância em linha reta e tenta de novo
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsRoute, drivers]);

  const name = (profile?.full_name || (link ? getCachedDriverName(link.driver_id) : "Motorista")).split(" ")[0];
  const vehicles = vehiclesOf(profile?.vehicle_types);
  const remainingM = left ? left.remainingM : driver && pickup ? distanceM(driver, pickup) : null;
  const text = live
    ? liveText({
        name,
        arrived: live.arrived,
        secondsAgo: driver ? live.seconds_ago : null,
        remainingM,
        minutes: left && route ? left.remainingM * route.minutesPerM : null,
      })
    : null;

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="relative min-h-0 flex-1">
        {live ? (
          <LiveMap
            driver={driver}
            heading={live.heading}
            moto={!vehicles.includes("car")}
            pickup={pickup}
            me={me}
            route={live.arrived ? null : (left?.rest ?? null)}
          />
        ) : (
          !loading && (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center text-muted-foreground">
              <MapPin size={40} />
              <p className="text-body font-semibold text-foreground">
                {offline ? "Sem internet agora" : `${name} não está a caminho agora`}
              </p>
              <p className="text-body">
                {offline
                  ? "O mapa volta sozinho quando a conexão voltar."
                  : "O mapa aparece quando o motorista sai para te buscar e fecha quando a corrida começa."}
              </p>
            </div>
          )
        )}
        <button
          onClick={() => navigate(-1)}
          aria-label="Voltar"
          className="absolute left-3 top-3 z-10 grid h-11 w-11 place-items-center rounded-full bg-card text-foreground shadow-xl"
        >
          <ArrowLeft size={20} />
        </button>
      </div>

      <div className="border-t border-[color:var(--color-hairline)] bg-card px-4 py-4">
        <div className="flex items-center gap-3">
          <DriverAvatar name={name} avatarUrl={profile?.avatar_url} size={48} />
          <div className="min-w-0 flex-1" aria-live="polite">
            <p className="text-[17px] font-extrabold leading-tight">{text?.title ?? name}</p>
            {text && <p className="mt-0.5 text-label">{text.detail}</p>}
          </div>
          <button
            onClick={() => navigate(`/chat/${linkId}`)}
            aria-label={`Conversar com ${name}`}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"
          >
            <MessageCircle size={20} />
          </button>
        </div>
        {live && offline && <p className="mt-2 text-[11px] font-semibold text-warning">Sem internet: o mapa volta sozinho.</p>}
        {live && noGps && !me && (
          <p className="mt-2 text-[11px] text-muted-foreground">Permita a localização para aparecer no mapa também.</p>
        )}
      </div>
    </div>
  );
}
