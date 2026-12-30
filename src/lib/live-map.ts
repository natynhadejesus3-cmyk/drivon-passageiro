/**
 * Contas do mapa "motorista chegando" (sem React e sem mapa, pra testar sozinho: scripts/live-map.test.ts).
 */
export type Point = { lat: number; lng: number };

const M_PER_DEG = 111_320;

/** Posição de `p` em metros a partir de `o` (plano; de sobra pra distâncias dentro de uma cidade). */
function toMeters(p: Point, o: Point) {
  return { x: (p.lng - o.lng) * M_PER_DEG * Math.cos((o.lat * Math.PI) / 180), y: (p.lat - o.lat) * M_PER_DEG };
}

export function distanceM(a: Point, b: Point): number {
  const d = toMeters(b, a);
  return Math.hypot(d.x, d.y);
}

/** Direção de `a` para `b` em graus (0 = norte, 90 = leste). */
export function bearing(a: Point, b: Point): number {
  const d = toMeters(b, a);
  return ((Math.atan2(d.x, d.y) * 180) / Math.PI + 360) % 360;
}

/**
 * O que ainda falta da rota a partir de onde o motorista está. `offM` = quanto ele está longe da rota (saiu dela? é
 * hora de traçar outra).
 */
export function restOfRoute(line: Point[], p: Point): { rest: Point[]; remainingM: number; offM: number } {
  let best = { offM: Infinity, next: 1, at: p };
  for (let i = 1; i < line.length; i++) {
    const a = toMeters(line[i - 1], p);
    const b = toMeters(line[i], p);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, -(a.x * dx + a.y * dy) / len2));
    const offM = Math.hypot(a.x + t * dx, a.y + t * dy);
    if (offM < best.offM) {
      const at = {
        lat: line[i - 1].lat + t * (line[i].lat - line[i - 1].lat),
        lng: line[i - 1].lng + t * (line[i].lng - line[i - 1].lng),
      };
      best = { offM, next: i, at };
    }
  }
  const rest = [best.at, ...line.slice(best.next)];
  const remainingM = rest.reduce((sum, q, i) => (i === 0 ? 0 : sum + distanceM(rest[i - 1], q)), 0);
  return { rest, remainingM, offM: best.offM };
}

export function distanceLabel(m: number): string {
  return m < 995 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1).replace(".", ",")} km`;
}

/** Sem posição nova há mais que isso, o mapa avisa em vez de fingir que o motorista está parado. */
export const NO_SIGNAL_AFTER_S = 60;
const ARRIVING_M = 150;

/** Texto do cartão embaixo do mapa. */
export function liveText(o: {
  name: string;
  arrived: boolean;
  /** Segundos desde a última posição (null = ainda não chegou nenhuma). */
  secondsAgo: number | null;
  remainingM: number | null;
  minutes: number | null;
}): { title: string; detail: string } {
  if (o.arrived) return { title: "Seu motorista chegou!", detail: `${o.name} está te esperando no local de embarque.` };
  if (o.secondsAgo === null || o.remainingM === null)
    return { title: `${o.name} saiu para te buscar`, detail: "Procurando o sinal do GPS…" };
  if (o.secondsAgo > NO_SIGNAL_AFTER_S) {
    const min = Math.floor(o.secondsAgo / 60);
    return { title: "Sem sinal do motorista", detail: `Última posição há ${min} min. O mapa volta sozinho quando o sinal voltar.` };
  }
  if (o.remainingM <= ARRIVING_M) return { title: `${o.name} está chegando!`, detail: "Já pode ir para o local de embarque." };
  const far = `${distanceLabel(o.remainingM)} até o embarque`;
  if (o.minutes === null) return { title: `${o.name} está a caminho`, detail: far };
  return { title: `Chega em uns ${Math.max(1, Math.round(o.minutes))} min`, detail: far };
}

/**
 * Câmera inclinada que mostra todos os pontos o mais perto possível. O enquadramento pronto do MapLibre faz a conta
 * como se o mapa fosse visto de cima: na vista em 3D o que está mais perto da câmera escapava pelos lados.
 * `pad` = beirada livre em pixels; o norte fica para cima.
 */
export function frameCamera(
  points: Point[],
  size: { width: number; height: number },
  pad: { top: number; bottom: number; left: number; right: number },
  pitchDeg: number,
  maxZoom: number,
): { center: Point; zoom: number } {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  // Mercator de 0 a 1 (x para leste, y para o sul)
  const world = points.map((p) => ({ x: (p.lng + 180) / 360, y: (1 - Math.asinh(Math.tan(rad(p.lat))) / Math.PI) / 2 }));
  const sin = Math.sin(rad(pitchDeg));
  const cos = Math.cos(rad(pitchDeg));
  const eye = size.height * 1.5; // distância da câmera ao centro no MapLibre (abertura de 36,87°)
  const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
  const half = (v: number[]) => (Math.max(...v) - Math.min(...v)) / 2;

  const tryZoom = (zoom: number) => {
    const k = 512 * 2 ** zoom;
    const c = { x: mid(world.map((p) => p.x)), y: mid(world.map((p) => p.y)) };
    let fits = false;
    for (let i = 0; i < 15; i++) {
      let behind = false; // perto demais: o ponto ficou atrás da câmera
      const seen = world.map((p) => {
        const north = (c.y - p.y) * k;
        const depth = eye + north * sin;
        if (depth < eye * 0.2) behind = true;
        const far = eye / Math.max(eye * 0.2, depth);
        return { x: (p.x - c.x) * k * far, y: -north * cos * far };
      });
      const xs = seen.map((p) => p.x);
      const ys = seen.map((p) => p.y);
      const offX = mid(xs) - (pad.left - pad.right) / 2;
      const offY = mid(ys) - (pad.top - pad.bottom) / 2;
      c.x += offX / k;
      c.y += offY / k / cos;
      const centered = Math.abs(offX) < 1 && Math.abs(offY) < 1;
      fits = centered && !behind && half(xs) * 2 <= size.width - pad.left - pad.right && half(ys) * 2 <= size.height - pad.top - pad.bottom;
    }
    return { c, fits };
  };

  let zoom = maxZoom;
  if (!tryZoom(maxZoom).fits) {
    let far = 1;
    let near = maxZoom;
    for (let i = 0; i < 20; i++) {
      zoom = (far + near) / 2;
      if (tryZoom(zoom).fits) far = zoom;
      else near = zoom;
    }
    zoom = far;
  }
  const { c } = tryZoom(zoom);
  return { center: { lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * c.y))) * 180) / Math.PI, lng: c.x * 360 - 180 }, zoom };
}
