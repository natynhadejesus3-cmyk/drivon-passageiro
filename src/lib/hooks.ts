import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatMessage, DriverPassengerLink, DriverPublicProfile, LiveDriver } from "@/integrations/supabase/types";
import { getDriverPublicProfile, getInboxState, getLink, getLinks, getLiveDrivers, getMessages, getRideRequests, subscribeToChat, subscribeToInbox, type InboxState } from "./repository";

function useRefetchOnFocus(refetch: () => void) {
  useEffect(() => {
    const onFocus = () => document.visibilityState === "visible" && refetch();
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("focus", onFocus);
    };
  }, [refetch]);
}

export function useLinks() {
  const [links, setLinks] = useState<DriverPassengerLink[]>([]);
  const [loading, setLoading] = useState(true);

  const refetch = useCallback(() => {
    getLinks()
      .then(setLinks)
      .catch((e) => console.error("[drivon] getLinks failed", e))
      .finally(() => setLoading(false));
  }, []);

  useEffect(refetch, [refetch]);
  useRefetchOnFocus(refetch);

  return { links, loading, refetch };
}

export function useLink(linkId: string | undefined) {
  const [link, setLink] = useState<DriverPassengerLink | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!linkId) return;
    setLoading(true);
    getLink(linkId)
      .then(setLink)
      .catch((e) => console.error("[drivon] getLink failed", e))
      .finally(() => setLoading(false));
  }, [linkId]);

  return { link, loading };
}

export function useMessages(linkId: string | undefined) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);

  const refetch = useCallback(() => {
    if (!linkId) return;
    getMessages(linkId)
      .then(setMessages)
      .catch((e) => console.error("[drivon] getMessages failed", e))
      .finally(() => setLoading(false));
  }, [linkId]);

  useEffect(refetch, [refetch]);

  useEffect(() => {
    if (!linkId) return;
    const channel = subscribeToChat(linkId, refetch, refetch);
    return () => {
      channel.unsubscribe();
    };
  }, [linkId, refetch]);

  // Voltou pro app (tocou numa notificação, trocou de app): busca de novo. O
  // tempo real cai quando o Android suspende o app e não reenvia o que passou
  // nesse meio-tempo -- sem isso a mensagem nova só aparecia depois de sair da
  // conversa e entrar de novo.
  useRefetchOnFocus(refetch);

  // Rede de segurança com a conversa aberta, caso o tempo real falhe.
  useEffect(() => {
    if (!linkId) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") refetch();
    }, 6_000);
    return () => clearInterval(id);
  }, [linkId, refetch]);

  return { messages, loading, refetch };
}

/**
 * Nome/foto/status real do motorista. A view não pode entrar no Realtime do
 * Postgres (só tabelas base podem), então atualiza por polling — suficiente
 * pra "online agora" não ficar visivelmente desatualizado numa conversa aberta.
 */
export function useDriverProfile(driverId: string | undefined, pollMs = 8_000) {
  const [profile, setProfile] = useState<DriverPublicProfile | null>(null);

  const refetch = useCallback(() => {
    if (!driverId) return;
    getDriverPublicProfile(driverId)
      .then(setProfile)
      .catch((e) => console.error("[drivon] getDriverPublicProfile failed", e));
  }, [driverId]);

  useEffect(refetch, [refetch]);

  useEffect(() => {
    if (!driverId) return;
    const id = setInterval(refetch, pollMs);
    return () => clearInterval(id);
  }, [driverId, pollMs, refetch]);

  useRefetchOnFocus(refetch);

  return { profile, refetch };
}

/** Pedidos de corrida da pessoa (qualquer situação); a Agenda separa o que é agenda e o que é histórico. */
export function useRideRequests() {
  const [rides, setRides] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);

  const refetch = useCallback(() => {
    getRideRequests()
      .then(setRides)
      .catch((e) => console.error("[drivon] getRideRequests failed", e))
      .finally(() => setLoading(false));
  }, []);

  useEffect(refetch, [refetch]);
  useRefetchOnFocus(refetch);

  return { rides, loading, refetch };
}

/**
 * Mensagens não lidas e hora da última mensagem de cada conversa, pra lista de motoristas mostrar "Mensagem não lida"
 * e pôr no topo quem falou por último. Atualiza na hora pelo tempo real, ao voltar pro app e, por garantia, a cada
 * 15 s. `loading` só até a primeira resposta (mesmo com erro), pra lista não trocar de ordem embaixo do dedo.
 */
export function useInbox() {
  const [inbox, setInbox] = useState<InboxState>({ unread: {}, lastAt: {} });
  const [loading, setLoading] = useState(true);

  const refetch = useCallback(() => {
    getInboxState()
      .then(setInbox)
      .catch((e) => console.error("[drivon] getInboxState failed", e))
      .finally(() => setLoading(false));
  }, []);

  useEffect(refetch, [refetch]);

  useEffect(() => {
    const channel = subscribeToInbox(refetch, refetch);
    return () => {
      void channel.unsubscribe();
    };
  }, [refetch]);

  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") refetch();
    }, 15_000);
    return () => clearInterval(id);
  }, [refetch]);

  useRefetchOnFocus(refetch);

  return { ...inbox, loading };
}

/**
 * Motorista vindo buscar, no mapa. Pergunta ao banco de `pollMs` em `pollMs` com o app à vista.
 * shortcut: consulta repetida em vez de tempo real; trocar se houver centenas de passageiros com o mapa aberto juntos.
 */
export function useLiveDrivers(pollMs: number) {
  const [state, setState] = useState<{ drivers: LiveDriver[]; loading: boolean; offline: boolean }>({
    drivers: [],
    loading: true,
    offline: false,
  });
  const busy = useRef(false);

  const refetch = useCallback(() => {
    if (busy.current) return; // internet lenta: espera a resposta anterior em vez de embaralhar as posições
    busy.current = true;
    getLiveDrivers()
      .then((drivers) => setState({ drivers, loading: false, offline: false }))
      .catch(() => setState((s) => ({ ...s, loading: false, offline: true })))
      .finally(() => {
        busy.current = false;
      });
  }, []);

  useEffect(refetch, [refetch]);
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") refetch();
    }, pollMs);
    return () => clearInterval(id);
  }, [pollMs, refetch]);
  useRefetchOnFocus(refetch);

  return state;
}
