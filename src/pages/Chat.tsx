import { isArrivalMessage, parsePickupMessage, type ParsedPickupMessage } from "@/lib/driver-notices";
import { ArrowLeft, BellRing, Calendar, Check, Clock, Crosshair, Flag, MapPin, Navigation, Send, Wallet, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AddressAutocomplete } from "../components/AddressAutocomplete";
import { CancelRideControl } from "../components/CancelRideControl";
import { errorMessage } from "@/lib/error-messages";
import type { ChatMessage } from "@/integrations/supabase/types";
import { DriverAvatar } from "../components/DriverAvatar";
import { VehicleBadges } from "../components/VehicleBadges";
import { useAuth } from "@/lib/auth-context";
import { formatLastSeen, seenAgo } from "@/lib/format";
import { useDriverProfile, useLink, useLiveDrivers, useMessages } from "@/lib/hooks";
import { getCachedDriverName, markRead, sendMessage, type RideRequestDetails } from "@/lib/repository";
import {
  resolveLocationContext,
  reverseGeocodeAddress,
  type LocationContext,
} from "@/lib/services/location-service";
import type { AddressSuggestion } from "@/lib/services/pelias-search-service";
import { NIGHT_SURCHARGE_PCT, rideFareDetail } from "@/lib/fare";
import { routeDistance } from "@/lib/routing";
import { useIncomingMessageSound } from "@/lib/use-incoming-message-sound";
import { useTypingIndicator } from "@/lib/use-typing-indicator";
import { TypingBubble } from "../components/TypingBubble";

function formatMoney(v: number) {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

// Corrida aceita que já passou 30 min do horário já saiu (resolve-se com o motorista); pedido sem resposta sempre pode ser cancelado.
const PAST_AFTER_MS = 30 * 60_000;
function canStillCancel(m: ChatMessage) {
  if (!m.ride_confirmed) return true;
  return new Date(m.requested_at ?? m.created_at).getTime() >= Date.now() - PAST_AFTER_MS;
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

// Endereço sem o ", Brasil" do fim (só atrapalha na leitura).
function shortAddress(label: string) {
  return label.replace(/,\s*Brasil\s*$/i, "").trim();
}

// Pedido de corrida arrumado em linhas: embarque, destino, quando e valor (o valor vem na última linha do texto).
// "Estou indo até o embarque" do motorista: deslocamento, corrida e total em quadradinhos.
function PickupNoticeCard({ p }: { p: ParsedPickupMessage }) {
  const box = "rounded-xl bg-black/25 px-3 py-2";
  const tag = "mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide opacity-80";
  return (
    <div className="space-y-2">
      <p className="flex items-center gap-1.5 font-semibold">
        <Navigation size={15} /> Estou indo até o embarque!
      </p>
      <div className="grid grid-cols-2 gap-2">
        <div className={box}>
          <p className={tag}>Deslocamento</p>
          <p className="text-[13px] font-semibold text-foreground">{p.fee}</p>
          <p className="text-[11px] opacity-80">{p.km} km</p>
        </div>
        <div className={box}>
          <p className={tag}>Corrida</p>
          <p className="text-[13px] font-semibold text-foreground">{p.ride}</p>
        </div>
      </div>
      <div className="flex items-center justify-between rounded-xl bg-black/25 px-3 py-2.5">
        <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide opacity-80">
          <Wallet size={12} /> Total
        </p>
        <p className="text-lg font-extrabold">{p.total}</p>
      </div>
    </div>
  );
}

const distanceCache = new Map<string, number>();

function RideRequestCard({ m, perKm }: { m: ChatMessage; perKm?: number }) {
  const when = new Date(m.requested_at ?? m.created_at);
  // Pedidos novos trazem o valor no texto; os antigos (e os sem valor) são calculados na hora com a rota e a tarifa do motorista.
  const textPrice = m.body.match(/Valor estimado:\s*(R\$[^\n]+)/)?.[1]?.trim();
  const [km, setKm] = useState<number | null>(null);
  useEffect(() => {
    if (textPrice || m.origin_lat == null || m.origin_lng == null || m.destination_lat == null || m.destination_lng == null) return;
    const key = `${m.origin_lat},${m.origin_lng};${m.destination_lat},${m.destination_lng}`;
    const cached = distanceCache.get(key);
    if (cached !== undefined) {
      setKm(cached);
      return;
    }
    let alive = true;
    routeDistance({ lat: m.origin_lat, lng: m.origin_lng }, { lat: m.destination_lat, lng: m.destination_lng })
      .then((r) => {
        distanceCache.set(key, r.distance_km);
        if (alive) setKm(r.distance_km);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [textPrice, m.origin_lat, m.origin_lng, m.destination_lat, m.destination_lng]);
  const price =
    textPrice ?? (km != null && perKm && perKm > 0 ? formatMoney(rideFareDetail(km, perKm, when).total) : undefined);
  const dateLabel = when.toLocaleDateString("pt-BR");
  const timeLabel = when.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const box = "rounded-xl bg-black/25 px-3 py-2";
  const tag = "mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide opacity-80";
  const value = "text-[13px] font-semibold leading-snug text-foreground";
  return (
    <div className="space-y-2">
      <p className="font-semibold">Oi, você pode me buscar?</p>
      <div className={box}>
        <p className={tag}>
          <MapPin size={11} /> Embarque
        </p>
        <p className={value}>{shortAddress(m.origin_label ?? "")}</p>
      </div>
      <div className={box}>
        <p className={tag}>
          <Flag size={11} /> Destino
        </p>
        <p className={value}>{shortAddress(m.destination_label ?? "")}</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className={box}>
          <p className={tag}>
            <Calendar size={11} /> Data
          </p>
          <p className={value}>{dateLabel}</p>
        </div>
        <div className={box}>
          <p className={tag}>
            <Clock size={11} /> Horário
          </p>
          <p className={value}>{timeLabel}</p>
        </div>
      </div>
      {price && (
        <div className="flex items-center justify-between rounded-xl bg-black/25 px-3 py-2.5">
          <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide opacity-80">
            <Wallet size={12} /> Valor
          </p>
          <p className="text-lg font-extrabold">{price}</p>
        </div>
      )}
    </div>
  );
}

// Data de HOJE no relógio do celular (YYYY-MM-DD). Não pode ser
// toISOString().slice(0, 10): isso dá a data em UTC, que no Brasil já vira
// "amanhã" depois das 21h -- aí o campo de data não deixava escolher hoje.
function todayInputValue() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Pede ao navegador do celular pra abrir o calendário/relógio no toque. Em alguns Androids o toque no campo
// sozinho não abria o seletor. Se já estiver aberto ou o aparelho não suportar, não faz nada.
function openNativePicker(el: HTMLInputElement) {
  try {
    el.showPicker?.();
  } catch {
    /* já aberto, ou sem suporte: o toque normal continua valendo */
  }
}

// Tolerância pro "agora": o horário padrão é o momento em que a pessoa abriu o
// formulário, e até enviar já passaram alguns minutos.
const PAST_TOLERANCE_MS = 5 * 60_000;

function isPastRequest(date: string, time: string) {
  const t = new Date(`${date}T${time}`).getTime();
  return Number.isFinite(t) && t < Date.now() - PAST_TOLERANCE_MS;
}

function nowInputValue() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// Rascunho do pedido de corrida salvo localmente, por motorista -- sair da
// conversa (trocar de aba) e voltar não pode apagar o que já foi preenchido.
type RideDraft = {
  origin: string;
  selectedOrigin: AddressSuggestion | null;
  destination: string;
  selectedAddress: AddressSuggestion | null;
  rideDate: string;
  rideTime: string;
};

function rideDraftKey(linkId: string) {
  return `drivon:draft:ride-request:${linkId}`;
}

function loadRideDraft(linkId: string): Partial<RideDraft> {
  try {
    const raw = window.localStorage.getItem(rideDraftKey(linkId));
    return raw ? (JSON.parse(raw) as Partial<RideDraft>) : {};
  } catch {
    return {};
  }
}

function clearRideDraft(linkId: string) {
  try {
    window.localStorage.removeItem(rideDraftKey(linkId));
  } catch {
    /* ignore */
  }
}

export function Chat() {
  const { linkId = "" } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { link, loading: linkLoading } = useLink(linkId);
  const { profile } = useDriverProfile(link?.driver_id);
  const { messages, loading: messagesLoading, refetch } = useMessages(linkId);
  const live = useLiveDrivers(10_000).drivers.find((d) => d.link_id === linkId);
  // Som de mensagem nova do motorista (só com a conversa aberta e o app à vista; abrir a conversa não toca nada).
  useIncomingMessageSound(messages, "passenger", !messagesLoading, linkId);
  const [text, setText] = useState("");
  const [rideDraft] = useState(() => loadRideDraft(linkId));
  const [origin, setOrigin] = useState(rideDraft.origin ?? "");
  const [selectedOrigin, setSelectedOrigin] = useState<AddressSuggestion | null>(rideDraft.selectedOrigin ?? null);
  const [destination, setDestination] = useState(rideDraft.destination ?? "");
  const [selectedAddress, setSelectedAddress] = useState<AddressSuggestion | null>(rideDraft.selectedAddress ?? null);
  const [rideDate, setRideDate] = useState(rideDraft.rideDate ?? todayInputValue);
  const [rideTime, setRideTime] = useState(rideDraft.rideTime ?? nowInputValue);
  const [location, setLocation] = useState<LocationContext | null>(null);
  const [locating, setLocating] = useState(false);
  const [locatingOrigin, setLocatingOrigin] = useState(false);
  const [askingRide, setAskingRide] = useState(false);
  const [sending, setSending] = useState(false);
  const [estimate, setEstimate] = useState<{ distanceKm: number; perKm: number; price: number } | null>(null);
  const [estimating, setEstimating] = useState(false);
  // Motivo de o envio ter falhado (mensagem ou pedido de corrida); some ao digitar de novo.
  const [sendError, setSendError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  // Só pra forçar o "Visto há X minutos" a se atualizar sozinho com o tempo.
  const [, tick] = useState(0);

  function fillOriginFromGps(loc: LocationContext) {
    if (loc.source !== "gps") return; // localização por IP é só de cidade, longe demais pra virar "origem"
    setLocatingOrigin(true);
    reverseGeocodeAddress(loc.lat, loc.lng)
      .then((addr) => {
        if (addr) {
          setOrigin(addr.label);
          setSelectedOrigin(addr);
        }
      })
      .finally(() => setLocatingOrigin(false));
  }

  // Instante da última mudança de layout (teclado abrindo/fechando). Um toque
  // logo depois disso costuma ser "clique fantasma": o dedo apertou uma coisa
  // e, quando o toque termina, a tela já mexeu e o clique cai em outro lugar --
  // era assim que o pedido de corrida fechava sozinho enquanto a pessoa
  // preenchia os campos.
  const lastLayoutShiftRef = useRef(0);
  useEffect(() => {
    if (!askingRide) return;
    const mark = () => {
      lastLayoutShiftRef.current = Date.now();
    };
    const vv = window.visualViewport;
    vv?.addEventListener("resize", mark);
    window.addEventListener("resize", mark);
    return () => {
      vv?.removeEventListener("resize", mark);
      window.removeEventListener("resize", mark);
    };
  }, [askingRide]);

  // Só o X fecha a folha (e nunca por um clique fantasma). Tocar fora dela
  // apenas tira o teclado -- antes fechava tudo e a pessoa tinha que reabrir.
  function closeRideRequest() {
    if (Date.now() - lastLayoutShiftRef.current < 350) return;
    setAskingRide(false);
  }

  function dismissKeyboard() {
    const el = document.activeElement as HTMLElement | null;
    if (el && el !== document.body) el.blur();
  }

  function openRideRequest() {
    setAskingRide(true);
    // Data/hora já vêm do rascunho restaurado (ou do padrão "agora" definido
    // no primeiro carregamento) -- não mexe aqui pra não apagar o que a
    // pessoa já tinha ajustado antes de sair e voltar pra conversa. Só
    // corrige rascunho velho que ficou no passado (ex.: de ontem): esse
    // volta pra "agora".
    if (isPastRequest(rideDate, rideTime)) {
      setRideDate(todayInputValue());
      setRideTime(nowInputValue());
    }
    // Melhor ordenação das sugestões por proximidade, e preenche a origem
    // automaticamente — se a pessoa negar a permissão, tudo isso continua
    // funcionando normalmente, só sem os dois.
    if (!location) {
      setLocating(true);
      resolveLocationContext()
        .then((loc) => {
          setLocation(loc);
          if (loc && !origin) fillOriginFromGps(loc);
        })
        .finally(() => setLocating(false));
    }
  }

  const { otherTyping, notifyTyping, stopTyping, clearOtherTyping } = useTypingIndicator(linkId || undefined, "passenger");

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, otherTyping]);

  useEffect(() => {
    messages
      .filter((m) => m.sender_role === "driver" && !m.read_at)
      .forEach((m) => markRead(m.id).catch(() => {}));
  }, [messages]);

  // A mensagem do motorista chegou: o "digitando" some na hora.
  useEffect(() => {
    if (messages[messages.length - 1]?.sender_role === "driver") clearOtherTyping();
  }, [messages, clearOtherTyping]);

  useEffect(() => {
    const id = setInterval(() => tick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const d: RideDraft = { origin, selectedOrigin, destination, selectedAddress, rideDate, rideTime };
    try {
      window.localStorage.setItem(rideDraftKey(linkId), JSON.stringify(d));
    } catch {
      /* ignore */
    }
  }, [linkId, origin, selectedOrigin, destination, selectedAddress, rideDate, rideTime]);

  // Valor estimado da corrida: distância real (OSRM) x tarifa por km DESTE
  // motorista especificamente (cada um pode cobrar um valor diferente, ver
  // driver_public_profile.per_km) -- só calcula quando os dois endereços já
  // têm coordenada confirmada (selecionados da lista, não só texto digitado).
  useEffect(() => {
    const ready =
      !!selectedOrigin && selectedOrigin.label === origin && !!selectedAddress && selectedAddress.label === destination;
    if (!ready || !selectedOrigin || !selectedAddress) {
      setEstimate(null);
      return;
    }
    // Sem o preço por km REAL do motorista (perfil ainda carregando ou fora do ar) não mostra valor
    // nenhum: antes caía num 2,80 "chutado" e o passageiro via um valor diferente do que o motorista cobra.
    const perKm = Number(profile?.per_km);
    if (profile?.per_km == null || !Number.isFinite(perKm)) {
      setEstimate(null);
      setEstimating(false);
      return;
    }
    let cancelled = false;
    setEstimating(true);
    routeDistance(
      { lat: selectedOrigin.lat, lng: selectedOrigin.lng },
      { lat: selectedAddress.lat, lng: selectedAddress.lng },
    )
      .then((r) => {
        if (cancelled) return;
        // Mesma conta do app do motorista (lib/fare.ts), centavo por centavo.
        setEstimate({ distanceKm: r.distance_km, perKm, price: rideFareDetail(r.distance_km, perKm).base });
      })
      .catch(() => {
        if (!cancelled) setEstimate(null);
      })
      .finally(() => {
        if (!cancelled) setEstimating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedOrigin, origin, selectedAddress, destination, profile?.per_km]);

  if (linkLoading) return null;

  if (!link) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground">
        <p className="text-body">Motorista não encontrado.</p>
        <button onClick={() => navigate("/")} className="font-semibold text-primary">
          Voltar
        </button>
      </div>
    );
  }

  const driverName = profile?.full_name || getCachedDriverName(link.driver_id);
  const driverOnline = profile?.is_online ?? false;

  // Exige endereço escolhido da lista (com coordenada real), não só texto
  // digitado -- é isso que deixa a corrida nascer pronta pro motorista, sem
  // ele precisar completar/corrigir nada depois de aceitar.
  const originReady = !!selectedOrigin && selectedOrigin.label === origin;
  const destinationReady = !!selectedAddress && selectedAddress.label === destination;
  // Hoje já pode escolher; só horário que já passou não (não dá pra pedir
  // uma corrida pro passado).
  const requestInPast = isPastRequest(rideDate, rideTime);
  // Tarifa noturna (+30%, das 22h às 5h): vale pela hora que o passageiro escolheu pra corrida, a mesma que o
  // motorista usa ao calcular (ver lib/fare.ts).
  const rideWhen = new Date(`${rideDate}T${rideTime}`);
  const fare = estimate
    ? rideFareDetail(estimate.distanceKm, estimate.perKm, Number.isFinite(rideWhen.getTime()) ? rideWhen : null)
    : null;

  async function submitRideRequest() {
    if (!originReady || !destinationReady || !selectedOrigin || !selectedAddress || !user || requestInPast) return;
    setSending(true);
    try {
      const when = new Date(`${rideDate}T${rideTime}`);
      const dateLabel = when.toLocaleDateString("pt-BR");
      const timeLabel = when.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
      const priceLine = fare ? `\nValor estimado: ${formatMoney(fare.total)}` : "";
      const body = `Você pode me buscar em ${origin.trim()} e me levar em ${destination.trim()} no dia ${dateLabel} às ${timeLabel}?${priceLine}`;
      const rideRequest: RideRequestDetails = {
        originLabel: selectedOrigin.label,
        originLat: selectedOrigin.lat,
        originLng: selectedOrigin.lng,
        destinationLabel: selectedAddress.label,
        destinationLat: selectedAddress.lat,
        destinationLng: selectedAddress.lng,
        requestedAt: when.toISOString(),
      };
      await sendMessage(linkId, user.id, body, true, rideRequest);
      setOrigin("");
      setSelectedOrigin(null);
      setDestination("");
      setSelectedAddress(null);
      setAskingRide(false);
      clearRideDraft(linkId);
      refetch();
    } catch (e) {
      // Antes o erro sumia em silêncio e o botão parecia "não fazer nada".
      console.error("[drivon] pedido de corrida não enviou", e);
      setSendError(errorMessage(e, "Não foi possível enviar o pedido agora. Tente de novo."));
    } finally {
      setSending(false);
    }
  }

  async function submitText() {
    if (!text.trim() || !user) return;
    stopTyping();
    setSending(true);
    setSendError(null);
    try {
      await sendMessage(linkId, user.id, text.trim(), false);
      setText("");
      refetch();
    } catch (e) {
      console.error("[drivon] mensagem não enviou", e);
      // O texto continua no campo: a pessoa não perde o que escreveu.
      setSendError(errorMessage(e, "Não foi possível enviar a mensagem agora. Tente de novo."));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="flex items-center gap-3 border-b border-[color:var(--color-hairline)] px-4 py-3">
        <button onClick={() => navigate(-1)} className="rounded-full p-1 text-muted-foreground">
          <ArrowLeft size={20} />
        </button>
        {/* Tocar no motorista abre o perfil dele (com o QR para compartilhar). */}
        <button
          onClick={() => navigate(`/motorista/${linkId}`)}
          aria-label="Ver perfil do motorista"
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <DriverAvatar name={driverName} avatarUrl={profile?.avatar_url} online={driverOnline} size={40} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="truncate font-bold leading-tight">{driverName}</p>
              <VehicleBadges vehicles={profile?.vehicle_types} />
            </div>
            <p className="truncate text-label">
              {otherTyping ? (
                <span className="text-success">digitando…</span>
              ) : driverOnline ? (
                <span className="text-success">Online agora</span>
              ) : (
                formatLastSeen(profile?.last_seen_at)
              )}
            </p>
          </div>
        </button>
      </header>

      {live && (
        <button
          onClick={() => navigate(`/mapa/${linkId}`)}
          className="flex items-center gap-2.5 bg-primary px-4 py-3 text-left text-[13px] font-bold text-primary-foreground"
        >
          <Navigation size={16} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {live.arrived ? "Seu motorista chegou!" : `${driverName.split(" ")[0]} está vindo te buscar`}
          </span>
          <span className="shrink-0 rounded-full bg-black/20 px-3 py-1">Ver no mapa</span>
        </button>
      )}

      <div className="flex-1 space-y-2 overflow-y-auto px-4 py-4">
        {messages.length === 0 && (
          <p className="mt-10 text-center text-label">
            Mande uma mensagem ou peça uma corrida pra {driverName.split(" ")[0]}.
          </p>
        )}
        {messages.map((m) => {
          const mine = m.sender_role === "passenger";
          const isRideEvent = m.is_ride_request;
          return (
            <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[80%] rounded-2xl px-3.5 py-2.5 text-[15px] ${
                  isRideEvent
                    ? m.cancelled_at
                      ? "bg-destructive/10 text-destructive"
                      : m.ride_confirmed
                        ? "bg-success/15 text-success"
                        : "bg-primary-soft text-primary"
                    : mine
                      ? "bg-primary text-primary-foreground"
                      : "card-elevated"
                }`}
              >
                {isRideEvent && m.origin_label && m.destination_label ? (
                  <RideRequestCard m={m} perKm={profile?.per_km} />
                ) : parsePickupMessage(m.body) ? (
                  <PickupNoticeCard p={parsePickupMessage(m.body)!} />
                ) : isArrivalMessage(m.body) ? (
                  <div className="flex items-center gap-2 rounded-xl bg-black/25 px-3 py-2">
                    <BellRing size={18} />
                    <div>
                      <p className="font-bold">Cheguei ao local de embarque!</p>
                      <p className="text-[12px] opacity-85">Estou te esperando.</p>
                    </div>
                  </div>
                ) : (
                  <p className="whitespace-pre-line">{m.body}</p>
                )}
                {isRideEvent && (
                  <p className="mt-1 flex items-center gap-1 text-[10px] font-bold uppercase opacity-90">
                    {m.cancelled_at ? (
                      <>
                        <X size={12} strokeWidth={3} />
                        {m.ride_confirmed ? "Corrida cancelada" : "Pedido cancelado"}
                        {m.cancelled_by === "driver" ? " pelo motorista" : " por você"}
                      </>
                    ) : m.ride_confirmed ? (
                      <>
                        <Check size={12} strokeWidth={3} /> Corrida aceita
                      </>
                    ) : (
                      "Pedido de corrida · aguardando"
                    )}
                  </p>
                )}
                <p className="mt-1 text-[10px] opacity-70">{formatTime(m.created_at)}</p>
                {/* Pedido ainda sem resposta, ou corrida aceita que ainda não passou do horário: dá pra cancelar. */}
                {isRideEvent && mine && !m.cancelled_at && canStillCancel(m) && (
                  <CancelRideControl
                    messageId={m.id}
                    kind={m.ride_confirmed ? "ride" : "request"}
                    driverName={driverName.split(" ")[0] ?? ""}
                    onDone={refetch}
                  />
                )}
              </div>
            </div>
          );
        })}
        {(() => {
          const last = messages[messages.length - 1];
          if (!last || last.sender_role !== "passenger" || !last.read_at) return null;
          return <p className="pr-1 text-right text-[10px] text-muted-foreground">{seenAgo(last.read_at)}</p>;
        })()}
        {otherTyping && <TypingBubble />}
        <div ref={bottomRef} />
      </div>

      {askingRide && (
        <div className="absolute inset-0 z-50 flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/60" onClick={dismissKeyboard} />
          <div
            className="relative max-h-[88%] overflow-y-auto rounded-t-3xl border-t border-[color:var(--color-hairline)] bg-card-elevated px-5 pb-6 pt-5"
            // Tocar num espaço vazio da folha também só fecha o teclado.
            onPointerDown={(e) => {
              if (!(e.target as HTMLElement).closest("input, button, label, textarea, a")) dismissKeyboard();
            }}
          >
            <div className="mb-4 flex items-center justify-between">
              <p className="text-title">Pedir corrida</p>
              <button
                onClick={closeRideRequest}
                aria-label="Fechar"
                className="grid h-9 w-9 place-items-center rounded-full text-muted-foreground"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mb-1 flex items-center justify-between">
              <p className="section-label">Origem</p>
              <button
                onClick={() => location && fillOriginFromGps(location)}
                disabled={!location || locatingOrigin}
                title="Usar minha localização atual"
                className="flex items-center gap-1 text-[11px] font-semibold text-primary disabled:opacity-40"
              >
                <Crosshair size={12} />
                Usar localização atual
              </button>
            </div>
            <AddressAutocomplete
              value={origin}
              onChange={(v) => {
                setOrigin(v);
                if (selectedOrigin && v !== selectedOrigin.label) setSelectedOrigin(null);
              }}
              onSelect={setSelectedOrigin}
              bias={location}
              hasSelection={!!selectedOrigin && selectedOrigin.label === origin}
              placeholder={locatingOrigin ? "Localizando..." : "Rua, praça, bairro..."}
              inputClassName="w-full rounded-xl border border-[color:var(--color-hairline)] bg-background px-4 py-3 text-[15px] outline-none focus:border-primary"
            />

            <p className="section-label mb-2 mt-4">Destino</p>
            <AddressAutocomplete
              value={destination}
              onChange={(v) => {
                setDestination(v);
                if (selectedAddress && v !== selectedAddress.label) setSelectedAddress(null);
              }}
              onSelect={setSelectedAddress}
              bias={location}
              hasSelection={!!selectedAddress && selectedAddress.label === destination}
              placeholder="Rua, praça, bairro..."
              inputClassName="w-full rounded-xl border border-[color:var(--color-hairline)] bg-background px-4 py-3 text-[15px] outline-none focus:border-primary"
            />
            {locating && <p className="mt-1.5 text-[11px] text-muted-foreground">Localizando você...</p>}
            {!locating && !location && (
              <p className="mt-1.5 text-[11px] text-warning">
                Sem localização — resultados podem não vir ordenados pela sua proximidade.
              </p>
            )}

            <div className="mt-4 grid grid-cols-2 gap-3">
              <label className="block">
                <span className="section-label mb-2 flex items-center gap-1.5">
                  <Calendar size={12} />
                  Data
                </span>
                <input
                  type="date"
                  value={rideDate}
                  min={todayInputValue()}
                  onClick={(e) => openNativePicker(e.currentTarget)}
                  onChange={(e) => setRideDate(e.target.value)}
                  className="w-full rounded-xl border border-[color:var(--color-hairline)] bg-background px-3.5 py-3 text-[15px] outline-none focus:border-primary"
                />
              </label>
              <label className="block">
                <span className="section-label mb-2 flex items-center gap-1.5">
                  <Clock size={12} />
                  Horário
                </span>
                <input
                  type="time"
                  value={rideTime}
                  onClick={(e) => openNativePicker(e.currentTarget)}
                  onChange={(e) => setRideTime(e.target.value)}
                  className="w-full rounded-xl border border-[color:var(--color-hairline)] bg-background px-3.5 py-3 text-[15px] outline-none focus:border-primary"
                />
              </label>
            </div>

            {requestInPast && (
              <p className="mt-3 text-[11px] text-warning">
                Esse horário já passou — escolha um horário a partir de agora.
              </p>
            )}

            {(origin.trim() && !originReady) || (destination.trim() && !destinationReady) ? (
              <p className="mt-3 text-[11px] text-warning">
                Escolha um endereço da lista pra origem e destino ficarem certinhos pro motorista.
              </p>
            ) : null}

            {originReady && destinationReady && (estimating || estimate) && (
              <div className="relative mt-4 overflow-hidden rounded-2xl bg-primary-soft p-5 text-center">
                <p className="section-label text-primary/70">Valor estimado</p>
                {estimating && !estimate ? (
                  <p className="mt-1 text-[13px] text-primary/70">Calculando...</p>
                ) : (
                  estimate && (
                    <>
                      <p className="mt-0.5 text-[32px] font-black leading-none tracking-tight text-primary">
                        {formatMoney(fare?.total ?? estimate.price)}
                      </p>
                      <p className="mt-1.5 text-[11px] text-primary/70">
                        {estimate.distanceKm.toFixed(1).replace(".", ",")} km × {formatMoney(estimate.perKm)}/km · tarifa de {driverName.split(" ")[0]}
                      </p>
                      {fare?.isNight && (
                        <p className="mt-1.5 text-[11px] font-semibold text-primary">
                          Inclui tarifa noturna de +{NIGHT_SURCHARGE_PCT}% ({formatMoney(fare.surcharge)}): corridas das 22h às 5h
                        </p>
                      )}
                    </>
                  )
                )}
              </div>
            )}

            <button
              onClick={submitRideRequest}
              disabled={!originReady || !destinationReady || sending || requestInPast}
              className="btn-primary mt-5 flex w-full items-center justify-center gap-2 disabled:opacity-40"
            >
              <Send size={16} />
              Enviar pedido
            </button>
          </div>
        </div>
      )}

      {sendError && (
        <p role="alert" className="border-t border-[color:var(--color-hairline)] bg-destructive/10 px-4 py-2 text-[12px] font-semibold text-destructive">
          {sendError}
        </p>
      )}

      <div className="flex items-center gap-2 border-t border-[color:var(--color-hairline)] px-3 py-3">
        <button
          onClick={openRideRequest}
          className="flex shrink-0 items-center gap-1.5 rounded-full bg-primary-soft px-3.5 py-2.5 text-label font-semibold text-primary"
        >
          <Navigation size={16} />
          Pedir corrida
        </button>
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSendError(null);
            notifyTyping(e.target.value.trim().length > 0);
          }}
          onBlur={stopTyping}
          onKeyDown={(e) => e.key === "Enter" && submitText()}
          placeholder="Mensagem"
          className="min-w-0 flex-1 rounded-full border border-[color:var(--color-hairline)] bg-card px-4 py-2.5 text-[15px] outline-none focus:border-primary"
        />
        <button
          // Enviar não pode tirar o foco do campo (o teclado fecharia e a tela mexeria).
          onMouseDown={(e) => e.preventDefault()}
          onClick={submitText}
          disabled={!text.trim() || sending}
          className="shrink-0 rounded-full bg-secondary p-2.5 text-foreground disabled:opacity-40"
        >
          <Send size={16} />
        </button>
      </div>
    </div>
  );
}
