/**
 * Contas e textos do mapa do motorista chegando.
 * Rodar com: bun run scripts/live-map.test.ts
 */
import { bearing, distanceLabel, distanceM, liveText, restOfRoute } from "../src/lib/live-map";

const results: string[] = [];
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  results.push(`${ok ? "PASS" : "FAIL"} — ${name}${ok ? "" : ` (esperado ${JSON.stringify(expected)}, obtido ${JSON.stringify(actual)})`}`);
  if (!ok) process.exitCode = 1;
}
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

const O = { lat: -13.85, lng: -40.08 };
// ~1 km ao norte e ~1 km a leste de O (nesta latitude 1 grau de longitude = 108,1 km)
const N = { lat: O.lat + 1 / 111.32, lng: O.lng };
const E = { lat: O.lat, lng: O.lng + 1 / 108.084 };
const NE = { lat: N.lat, lng: E.lng };

check("1 km ao norte e 1 km a leste medem ~1 km", [near(distanceM(O, N), 1000, 5), near(distanceM(O, E), 1000, 5)], [true, true]);
check("direção: norte 0, leste 90, sul 180, oeste 270", [bearing(O, N), bearing(O, E), bearing(N, O), bearing(E, O)].map(Math.round), [0, 90, 180, 270]);

// Rota em L: O → N → NE (2 km)
const line = [O, N, NE];
{
  const r = restOfRoute(line, O);
  check("no começo faltam os 2 km", [near(r.remainingM, 2000, 10), near(r.offM, 0, 1)], [true, true]);
}
{
  const half = { lat: (O.lat + N.lat) / 2, lng: O.lng };
  const r = restOfRoute(line, half);
  check("no meio da 1ª rua faltam 1,5 km, e a linha começa no carro", [near(r.remainingM, 1500, 10), r.rest.length, near(distanceM(r.rest[0], half), 0, 1)], [true, 3, true]);
}
{
  const aside = { lat: (O.lat + N.lat) / 2, lng: O.lng + 0.0003 }; // ~32 m de lado (outra faixa, erro do GPS)
  const r = restOfRoute(line, aside);
  check("GPS um pouco de lado: ainda está na rota", [near(r.offM, 32, 3), near(r.remainingM, 1500, 10)], [true, true]);
}
check("pegou outro caminho: longe da rota", restOfRoute(line, { lat: O.lat, lng: O.lng - 0.005 }).offM > 500, true);
check("no fim não falta nada", near(restOfRoute(line, NE).remainingM, 0, 1), true);
check("rota de um ponto só (já no embarque) não quebra", restOfRoute([O, O], O).remainingM, 0);

check("distância escrita", [distanceLabel(4), distanceLabel(347), distanceLabel(994), distanceLabel(999), distanceLabel(1234)], ["10 m", "350 m", "990 m", "1,0 km", "1,2 km"]);

const base = { name: "Ana", arrived: false, secondsAgo: 2, remainingM: 1234, minutes: 3.6 };
check("a caminho: minutos e distância", liveText(base), { title: "Chega em uns 4 min", detail: "1,2 km até o embarque" });
check("nunca diz 0 min", liveText({ ...base, remainingM: 200, minutes: 0.2 }).title, "Chega em uns 1 min");
check("sem rota: só a distância", liveText({ ...base, minutes: null }).title, "Ana está a caminho");
check("pertinho", liveText({ ...base, remainingM: 140 }).title, "Ana está chegando!");
check("saiu mas o GPS ainda não achou", liveText({ ...base, secondsAgo: null }).detail, "Procurando o sinal do GPS…");
check("60 s ainda vale; depois avisa que está sem sinal", [liveText({ ...base, secondsAgo: 60 }).title, liveText({ ...base, secondsAgo: 130 })], ["Chega em uns 4 min", { title: "Sem sinal do motorista", detail: "Última posição há 2 min. O mapa volta sozinho quando o sinal voltar." }]);
check("chegou vale mais que tudo", liveText({ ...base, arrived: true, secondsAgo: 900 }).title, "Seu motorista chegou!");

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length - failed}/${results.length} verificações passaram`);
