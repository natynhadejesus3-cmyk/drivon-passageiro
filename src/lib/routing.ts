// Mesmo servico publico OSRM ja usado no app do motorista (routing.ts) --
// so a distancia real de carro importa aqui, pra estimar o valor da corrida
// com a tarifa por km do motorista pareado.
export type GeoPoint = { lat: number; lng: number };

export type RouteResult = {
  distance_km: number;
  duration_min: number;
};

export async function routeDistance(a: GeoPoint, b: GeoPoint): Promise<RouteResult> {
  const url = `https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`;
  const r = await fetch(url);
  const j = await r.json();
  const rt = j.routes?.[0];
  if (!rt) throw new Error("Rota não encontrada");
  return { distance_km: rt.distance / 1000, duration_min: rt.duration / 60 };
}

/** Caminho de carro entre dois pontos, com o desenho da rota (para o mapa do motorista chegando). */
export async function routeLine(a: GeoPoint, b: GeoPoint): Promise<RouteResult & { line: GeoPoint[] }> {
  const url = `https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`;
  const r = await fetch(url);
  const j = await r.json();
  const rt = j.routes?.[0];
  if (!rt) throw new Error("Rota não encontrada");
  return {
    distance_km: rt.distance / 1000,
    duration_min: rt.duration / 60,
    line: (rt.geometry.coordinates as [number, number][]).map(([lng, lat]) => ({ lat, lng })),
  };
}
