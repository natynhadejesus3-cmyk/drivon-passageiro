import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import type {
  ChatMessage,
  DriverPassengerLink,
  DriverPublicProfile,
  LiveDriver,
  PairWithDriverResult,
  PassengerProfile,
} from "@/integrations/supabase/types";
import { countUnreadAfterMyLast } from "@/lib/chat-unread";
import { parseInviteCode } from "@/lib/invite";

/**
 * driver_passenger_links has no driver display-name column (see integration
 * contract) — pair_with_driver only returns it once, at pairing time. We
 * cache it locally so the roster can render a name on later app opens
 * without ever touching the driver-owned `profiles` table.
 */
const NAME_CACHE_KEY = "drivon.passenger.driverNames";

function getNameCache(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(NAME_CACHE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function cacheDriverName(driverId: string, name: string) {
  const cache = getNameCache();
  cache[driverId] = name;
  localStorage.setItem(NAME_CACHE_KEY, JSON.stringify(cache));
}

export function getCachedDriverName(driverId: string): string {
  return getNameCache()[driverId] ?? "Motorista";
}

/**
 * Extracts the 10-char pairing code from a scanned/pasted payload. Understands the
 * old QR (`DRIVON-PAIR:CODE`), the new invite link (`https://.../?p=CODE`), the app's
 * own address (`drivonpassageiro://p/CODE`) and the bare code -- see lib/invite.ts.
 */
export function extractPairCode(raw: string): string | null {
  return parseInviteCode(raw);
}

/**
 * Primeiro nome do motorista dono do código (pra página de convite dizer "Fulano te
 * convidou"). Roda SEM login. Qualquer falha (sem rede, função ainda não criada no
 * banco, código inexistente) devolve null e a página mostra um convite genérico.
 */
export async function getInviteDriverName(code: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.rpc("driver_invite_info", { p_code: code });
    if (error) return null;
    return (data as { first_name: string }[] | null)?.[0]?.first_name ?? null;
  } catch {
    return null;
  }
}

/**
 * Código de convite (o do QR) do motorista, para o passageiro mostrar o QR a um amigo. O banco só entrega para quem
 * já está ligado a esse motorista. Qualquer falha (sem rede, função ainda não criada no banco, sem ligação) devolve
 * null e a tela mostra um aviso, sem quebrar o resto.
 */
export async function getDriverShareCode(driverId: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.rpc("driver_share_code", { p_driver_id: driverId });
    if (error) return null;
    const code = (data as { pairing_code: string }[] | null)?.[0]?.pairing_code;
    return parseInviteCode(code ?? null);
  } catch {
    return null;
  }
}

export async function pairWithDriver(code: string, displayName?: string): Promise<PairWithDriverResult> {
  const { data, error } = await supabase.rpc("pair_with_driver", {
    p_code: code,
    p_passenger_display_name: displayName || null,
  });
  if (error) throw error;
  // pair_with_driver is `RETURNS TABLE(...)`, so PostgREST always hands back
  // an array of rows (one, here) — never a bare object.
  const result = (data as PairWithDriverResult[])?.[0];
  if (!result) throw new Error("Código de pareamento inválido.");
  // A mesma conta pode ser motorista E passageiro: ninguém conversa com o próprio QR.
  const myId = (await supabase.auth.getSession()).data.session?.user.id;
  if (myId && result.driver_id === myId) {
    await unlinkDriver(result.link_id).catch(() => {});
    throw new Error("Esse é o seu próprio código de motorista. Use o código de outro motorista.");
  }
  cacheDriverName(result.driver_id, result.driver_name);
  return result;
}

/**
 * Quem sou eu (da sessão guardada no aparelho, sem ir à rede). Os dois apps usam a mesma conta: uma pessoa
 * pode ser motorista E passageira, e o banco devolve as conversas dos dois papéis. Aqui só interessam as
 * em que EU sou o passageiro: nas outras eu sou o motorista e não posso enviar como passageiro.
 */
async function myUserId(): Promise<string | null> {
  return (await supabase.auth.getSession()).data.session?.user.id ?? null;
}

export async function getLinks(): Promise<DriverPassengerLink[]> {
  const uid = await myUserId();
  if (!uid) return [];
  const { data, error } = await supabase
    .from("driver_passenger_links")
    .select("*")
    .eq("passenger_id", uid)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function getLink(linkId: string): Promise<DriverPassengerLink | null> {
  const uid = await myUserId();
  if (!uid) return null;
  const { data, error } = await supabase
    .from("driver_passenger_links")
    .select("*")
    .eq("id", linkId)
    .eq("passenger_id", uid)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** Ids das conversas em que sou o passageiro (pra filtrar mensagens, que não têm o passageiro na linha). */
async function myLinkIds(): Promise<string[]> {
  return (await getLinks()).map((l) => l.id);
}

export async function unlinkDriver(linkId: string): Promise<void> {
  const { error } = await supabase.from("driver_passenger_links").delete().eq("id", linkId);
  if (error) throw error;
}

export async function getMessages(linkId: string): Promise<ChatMessage[]> {
  const { data, error } = await supabase
    .from("chat_messages")
    .select("*")
    .eq("link_id", linkId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

export type RideRequestDetails = {
  originLabel: string;
  originLat: number;
  originLng: number;
  destinationLabel: string;
  destinationLat: number;
  destinationLng: number;
  requestedAt: string;
};

export async function sendMessage(
  linkId: string,
  passengerId: string,
  body: string,
  isRideRequest = false,
  rideRequest?: RideRequestDetails,
): Promise<ChatMessage> {
  const { data, error } = await supabase
    .from("chat_messages")
    .insert({
      link_id: linkId,
      sender_role: "passenger",
      sender_id: passengerId,
      body,
      is_ride_request: isRideRequest,
      origin_label: rideRequest?.originLabel ?? null,
      origin_lat: rideRequest?.originLat ?? null,
      origin_lng: rideRequest?.originLng ?? null,
      destination_label: rideRequest?.destinationLabel ?? null,
      destination_lat: rideRequest?.destinationLat ?? null,
      destination_lng: rideRequest?.destinationLng ?? null,
      requested_at: rideRequest?.requestedAt ?? null,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function markRead(messageId: string): Promise<void> {
  const { error } = await supabase
    .from("chat_messages")
    .update({ read_at: new Date().toISOString() })
    .eq("id", messageId);
  if (error) throw error;
}

export type InboxState = {
  /** linkId -> mensagens do motorista sem ler, só as que vieram DEPOIS da última resposta do passageiro. */
  unread: Record<string, number>;
  /** linkId -> hora da última mensagem (de qualquer lado); a lista de motoristas se ordena por ela. */
  lastAt: Record<string, string>;
};

/** Só das conversas em que EU sou o passageiro (a mesma conta pode ser motorista em outras, ver myUserId). */
export async function getInboxState(): Promise<InboxState> {
  const out: InboxState = { unread: {}, lastAt: {} };
  const ids = await myLinkIds();
  if (ids.length === 0) return out;
  const { data, error } = await supabase
    .from("chat_messages")
    .select("link_id, sender_role, read_at, created_at")
    .in("link_id", ids)
    .order("created_at", { ascending: false })
    .limit(400);
  if (error) throw error;
  const byLink = new Map<string, { sender_role: string; read_at: string | null }[]>();
  for (const m of data ?? []) {
    const list = byLink.get(m.link_id as string) ?? [];
    list.push({ sender_role: m.sender_role as string, read_at: (m.read_at as string | null) ?? null });
    byLink.set(m.link_id as string, list);
    out.lastAt[m.link_id as string] ??= m.created_at as string; // vem da mais nova pra mais antiga
  }
  for (const [linkId, list] of byLink) {
    const n = countUnreadAfterMyLast(list, "passenger");
    if (n > 0) out.unread[linkId] = n;
  }
  return out;
}

/** Avisa quando QUALQUER mensagem das conversas do passageiro muda (pra a lista atualizar na hora). */
export function subscribeToInbox(onChange: () => void, onReconnect?: () => void): RealtimeChannel {
  let subscribedOnce = false;
  return supabase
    .channel(`inbox:${crypto.randomUUID()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "chat_messages" }, onChange)
    .subscribe((status) => {
      if (status === "SUBSCRIBED") {
        if (subscribedOnce) onReconnect?.();
        subscribedOnce = true;
      }
    });
}
/** Ride requests the driver has confirmed — across every paired driver (only conversations where I am the passenger). */
export async function getConfirmedRides(): Promise<ChatMessage[]> {
  const ids = await myLinkIds();
  if (ids.length === 0) return [];
  const { data, error } = await supabase
    .from("chat_messages")
    .select("*")
    .in("link_id", ids)
    .eq("is_ride_request", true)
    .eq("ride_confirmed", true)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

/**
 * Todos os pedidos de corrida que fiz (aceitos, cancelados ou sem resposta), os mais recentes primeiro.
 * Alimenta a Agenda e o Histórico (ver lib/agenda.ts, que decide o que aparece em cada um).
 */
export async function getRideRequests(): Promise<ChatMessage[]> {
  const ids = await myLinkIds();
  if (ids.length === 0) return [];
  const { data, error } = await supabase
    .from("chat_messages")
    .select("*")
    .in("link_id", ids)
    .eq("is_ride_request", true)
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) throw error;
  return data ?? [];
}

/** Motoristas que estão vindo me buscar agora, com a última posição de cada um (normalmente nenhum ou um). */
export async function getLiveDrivers(): Promise<LiveDriver[]> {
  const { data, error } = await supabase.rpc("my_live_drivers");
  if (error) throw error;
  return data ?? [];
}

/** Nome/foto/status real do motorista — só devolve algo se o pareamento existir de verdade (checado dentro da view). */
export async function getDriverPublicProfile(driverId: string): Promise<DriverPublicProfile | null> {
  const full = await supabase
    .from("driver_public_profile")
    .select("full_name, avatar_url, per_km, is_online, last_seen_at, driver_id, vehicle_types")
    .eq("driver_id", driverId)
    .maybeSingle();
  let data = full.data as DriverPublicProfile | null;
  if (full.error) {
    // O banco ainda não tem a coluna do tipo de veículo: busca sem ela (o motorista aparece como carro).
    const basic = await supabase
      .from("driver_public_profile")
      .select("full_name, avatar_url, per_km, is_online, last_seen_at, driver_id")
      .eq("driver_id", driverId)
      .maybeSingle();
    if (basic.error) throw basic.error;
    data = basic.data as DriverPublicProfile | null;
  }
  if (data?.full_name) cacheDriverName(driverId, data.full_name);
  return data;
}

/**
 * Telefone que o motorista escolheu mostrar (perfil > "Mostrar meu WhatsApp"). Null = ele não quis divulgar,
 * ou o banco ainda não tem a coluna (busca separada de propósito: nunca atrapalha o resto do perfil).
 */
export async function getDriverContactPhone(driverId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("driver_public_profile")
    .select("contact_phone")
    .eq("driver_id", driverId)
    .maybeSingle();
  if (error) return null;
  const phone = (data as { contact_phone?: string | null } | null)?.contact_phone;
  return phone?.trim() ? phone.trim() : null;
}

export async function getMyPassengerProfile(userId: string): Promise<PassengerProfile | null> {
  const { data, error } = await supabase.from("passenger_profiles").select("*").eq("id", userId).maybeSingle();
  if (error) throw error;
  return data;
}

export async function upsertPassengerProfile(
  userId: string,
  patch: Partial<Pick<PassengerProfile, "full_name" | "avatar_url">>,
): Promise<void> {
  const { error } = await supabase
    .from("passenger_profiles")
    .upsert({ id: userId, ...patch, updated_at: new Date().toISOString() }, { onConflict: "id" });
  if (error) throw error;
}

export async function saveFcmToken(
  userId: string,
  deviceId: string,
  token: string,
  userAgent?: string,
): Promise<void> {
  // o mesmo token não pode pertencer a dois aparelhos
  await supabase.from("passenger_push_tokens").delete().eq("token", token).neq("device_id", deviceId);
  const { error } = await supabase.from("passenger_push_tokens").upsert(
    {
      passenger_id: userId,
      device_id: deviceId,
      token,
      user_agent: userAgent ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "device_id" },
  );
  if (error) throw error;
}

/**
 * Garante que o motorista sempre tenha ALGUM nome pra ver, mesmo que o
 * passageiro nunca abra a tela de perfil manualmente — usa o nome que ele já
 * deu no cadastro. Só roda quando ainda não existe full_name salvo (não
 * sobrescreve uma edição manual).
 */
export async function seedPassengerNameIfMissing(userId: string, displayName?: string): Promise<void> {
  if (!displayName?.trim()) return;
  const existing = await getMyPassengerProfile(userId);
  if (existing?.full_name) return;
  await upsertPassengerProfile(userId, { full_name: displayName.trim() });
}

export async function setPassengerPresence(userId: string, online: boolean): Promise<void> {
  const { error } = await supabase
    .from("passenger_profiles")
    .upsert({ id: userId, is_online: online, last_seen_at: new Date().toISOString() }, { onConflict: "id" });
  if (error) throw error;
}

export function subscribeToChat(linkId: string, onChange: () => void, onReconnect?: () => void): RealtimeChannel {
  let subscribedOnce = false;
  return supabase
    .channel(`chat:${linkId}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "chat_messages", filter: `link_id=eq.${linkId}` },
      onChange,
    )
    .subscribe((status) => {
      // Reconectou depois de cair: o tempo real não reenvia o que passou
      // enquanto estava fora do ar, então quem chamou busca de novo.
      if (status === "SUBSCRIBED") {
        if (subscribedOnce) onReconnect?.();
        subscribedOnce = true;
      }
    });
}
