import type { Locale } from "../locales.ts";
import type { StartupMessageKey } from "./types.ts";

export const STARTUP_CATALOGS: Readonly<
  Record<Locale, Readonly<Record<StartupMessageKey, string>>>
> = {
  en: {
    "startup.catalogLoadFailed": "Couldn't load language pack.",
    "startup.connectionFailed": "Couldn't connect to ren server.",
    "startup.reload": "Reload",
    "startup.retry": "Retry",
    "startup.somethingWentWrong": "Something went wrong.",
    "startup.splash.ariaLabel": "Loading ren",
  },
  ja: {
    "startup.catalogLoadFailed": "言語パックを読み込めませんでした。",
    "startup.connectionFailed": "ren server に接続できませんでした。",
    "startup.reload": "再読み込み",
    "startup.retry": "再試行",
    "startup.somethingWentWrong": "問題が発生しました。",
    "startup.splash.ariaLabel": "ren を読み込み中",
  },
  es: {
    "startup.catalogLoadFailed": "No se pudo cargar el paquete de idioma.",
    "startup.connectionFailed": "No se pudo conectar con ren server.",
    "startup.reload": "Recargar",
    "startup.retry": "Reintentar",
    "startup.somethingWentWrong": "Algo salió mal.",
    "startup.splash.ariaLabel": "Cargando ren",
  },
  "zh-Hans": {
    "startup.catalogLoadFailed": "无法加载语言包。",
    "startup.connectionFailed": "无法连接到 ren server。",
    "startup.reload": "重新加载",
    "startup.retry": "重试",
    "startup.somethingWentWrong": "出了点问题。",
    "startup.splash.ariaLabel": "正在加载 ren",
  },
  "zh-Hant": {
    "startup.catalogLoadFailed": "無法載入語言套件。",
    "startup.connectionFailed": "無法連線至 ren server。",
    "startup.reload": "重新載入",
    "startup.retry": "重試",
    "startup.somethingWentWrong": "發生錯誤。",
    "startup.splash.ariaLabel": "正在載入 ren",
  },
  ko: {
    "startup.catalogLoadFailed": "언어 팩을 불러오지 못했습니다.",
    "startup.connectionFailed": "ren server에 연결하지 못했습니다.",
    "startup.reload": "다시 불러오기",
    "startup.retry": "다시 시도",
    "startup.somethingWentWrong": "문제가 발생했습니다.",
    "startup.splash.ariaLabel": "ren 불러오는 중",
  },
  de: {
    "startup.catalogLoadFailed": "Sprachpaket konnte nicht geladen werden.",
    "startup.connectionFailed": "Verbindung zu ren server konnte nicht hergestellt werden.",
    "startup.reload": "Neu laden",
    "startup.retry": "Erneut versuchen",
    "startup.somethingWentWrong": "Etwas ist schiefgelaufen.",
    "startup.splash.ariaLabel": "ren wird geladen",
  },
  fr: {
    "startup.catalogLoadFailed": "Impossible de charger le pack de langue.",
    "startup.connectionFailed": "Impossible de se connecter à ren server.",
    "startup.reload": "Recharger",
    "startup.retry": "Réessayer",
    "startup.somethingWentWrong": "Une erreur s'est produite.",
    "startup.splash.ariaLabel": "Chargement de ren",
  },
  "pt-BR": {
    "startup.catalogLoadFailed": "Não foi possível carregar o pacote de idioma.",
    "startup.connectionFailed": "Não foi possível conectar ao ren server.",
    "startup.reload": "Recarregar",
    "startup.retry": "Tentar novamente",
    "startup.somethingWentWrong": "Algo deu errado.",
    "startup.splash.ariaLabel": "Carregando ren",
  },
};
