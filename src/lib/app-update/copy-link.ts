/**
 * Copiar um texto (o link do APK) pra área de transferência.
 *
 * Por que existe: no APK ANTIGO (sem o plugin ApkUpdater) o botão "Atualizar agora" tenta abrir o link do download
 * por uma âncora target=_blank, e o WebView daquele APK pode simplesmente não abrir nada. Então a tela mostra o link
 * e um botão "Copiar link": a pessoa cola no Chrome e baixa de lá.
 *
 * Tudo "de fora" é injetado (clipboard e o plano B com textarea), então dá pra testar sem celular.
 */

export type CopyDeps = {
  /** navigator.clipboard.writeText, quando existe. */
  clipboardWrite?: (text: string) => Promise<void>;
  /** Plano B (textarea + execCommand("copy")); devolve se deu certo. */
  legacyCopy?: (text: string) => boolean;
};

/** true = o texto foi copiado; false = não deu (a pessoa ainda pode selecionar o link e copiar à mão). */
export async function copyText(text: string, deps: CopyDeps): Promise<boolean> {
  if (!text) return false;
  if (deps.clipboardWrite) {
    try {
      await deps.clipboardWrite(text);
      return true;
    } catch {
      /* sem permissão (WebView/contexto): cai no plano B */
    }
  }
  if (deps.legacyCopy) {
    try {
      return deps.legacyCopy(text) === true;
    } catch {
      return false;
    }
  }
  return false;
}

/** As dependências reais do navegador/WebView. */
export function browserCopyDeps(): CopyDeps {
  return {
    clipboardWrite:
      typeof navigator !== "undefined" && navigator.clipboard?.writeText
        ? (t) => navigator.clipboard.writeText(t)
        : undefined,
    legacyCopy: (t) => {
      if (typeof document === "undefined") return false;
      const ta = document.createElement("textarea");
      ta.value = t;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, t.length);
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      ta.remove();
      return ok;
    },
  };
}
