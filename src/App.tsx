import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";

import {
  Host,
  Network,
  Info,
  Extra,
  InfoState,
  fmtUptime,
  diskPct,
  lightClass,
  worstDisk,
  diskText,
  diskAlerts,
  pctClass,
  ficha,
  SortKey,
  userOf,
  fmtRam,
  shortOs,
  fmtBytes,
  ipNum,
  deviceKind,
  osVersion,
  bitlockerText,
  portsText,
  PORT_NAMES,
} from "./lib";
import { COLS, colLabel, DEFAULT_COLS, Row } from "./columns";
import { saveBytes } from "./files";
import Manual from "./Manual";
import ReportDialog from "./ReportDialog";
import DeviceIcon from "./DeviceIcon";
import NewsDialog from "./NewsDialog";
import LogDialog from "./LogDialog";
import AboutDialog from "./AboutDialog";
import { logEvent } from "./log";
import { t, tn, setLang, initialLang, locale } from "./i18n";
import DonateButton from "./DonateButton";
import { loadNotes, setNote, getNote, noteText } from "./notes";
import { UPDATE_REPO } from "./credits";
import CompareDialog from "./CompareDialog";
import { recordScan, getHist, histKeys } from "./history";
import { loadStars, saveStars, starKey, loadKnown, saveKnown, hasMac } from "./marks";
import { vendorOf, isRandomMac } from "./oui";
import ConfirmDialog, { type ConfirmReq } from "./ConfirmDialog";
import WelcomeDialog from "./WelcomeDialog";
import Splash from "./Splash";
import SoftwareDialog from "./SoftwareDialog";
import { buildXlsx } from "./excel";
import SettingsDialog, { DEFAULT_SETTINGS, Settings } from "./SettingsDialog";

function AlertIcon({ info }: { info?: Info }) {
  if (!info) return null;
  const a = diskAlerts(info);
  if (!a.length) return null;
  const tip = a
    .map((x) => `${x.d.letter} ${x.d.label}`.trim() + `: ${t("{p}% ocupado ({free} libres)", { p: x.p, free: fmtBytes(x.d.free) })}`)
    .join("\n");
  return (
    <span className="alert bad" title={tip}>
      ⚠
    </span>
  );
}

const PREFS = "ipscanner.prefs.v1";
interface Prefs {
  range?: string;
  autoCheck?: boolean;
  onlyAlerts?: boolean;
  kindFilter?: string;
  tcols?: string[];
  twidth?: Record<string, number>;
  views?: SavedView[];
  hideNews?: boolean;
  welcomed?: boolean;
  sort?: { key: SortKey; asc: boolean };
  settings?: Settings;
  reportCols?: string[];
}
const loadPrefs = (): Prefs => {
  try {
    return JSON.parse(localStorage.getItem(PREFS) ?? "{}");
  } catch {
    return {};
  }
};

interface SavedView {
  name: string;
  filter: string;
  kind: string;
  alerts: boolean;
  quick: "" | "new" | "noaccess" | "conflict" | "star" | "unknown";
  builtin?: boolean;
}
const LAST = "ipscanner.lastscan.v1";
interface LastScan {
  at: number;
  ips: string[];
  hosts?: Host[];
}
const loadLast = (): LastScan | null => {
  try {
    const v = JSON.parse(localStorage.getItem(LAST) ?? "null");
    return v && Array.isArray(v.ips) ? v : null;
  } catch {
    return null;
  }
};

const TCOL_KEYS = ["name", "ip", "mac", "vendor", "user", "os", "osver", "ram", "disk", "ms", "av", "bl", "patch", "ports", "note"];
const DEFAULT_TCOLS = ["name", "ip", "mac", "user", "os", "osver", "ram", "disk", "ms"];

export default function App() {
  const prefs = useRef<Prefs>(loadPrefs()).current;
  const [prevScan, setPrevScan] = useState<LastScan | null>(null);
  const prevSet = useMemo(() => new Set(prevScan?.ips ?? []), [prevScan]);
  const [networks, setNetworks] = useState<Network[]>([]);
  const [range, setRange] = useState(prefs.range ?? "");
  const [hosts, setHosts] = useState<Map<string, Host>>(new Map());
  const hostsRef = useRef<Map<string, Host>>(new Map());
  const rangeRef = useRef("");
  const [scanning, setScanning] = useState(false);
  const scanningRef = useRef(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>(prefs.sort ?? { key: "ip", asc: true });
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const unlisten = useRef<UnlistenFn[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [infos, setInfos] = useState<Map<string, InfoState>>(new Map());
  const [cred, setCred] = useState({ user: "", pass: "" });
  const [ports, setPorts] = useState<Map<string, number[]>>(new Map());
  const [portsBusy, setPortsBusy] = useState<Set<string>>(new Set());
  const [swHost, setSwHost] = useState<Host | null>(null);
  const [extras, setExtras] = useState<Map<string, Extra>>(new Map());
  const [extrasBusy, setExtrasBusy] = useState<Set<string>>(new Set());
  const [autoCheck, setAutoCheck] = useState(prefs.autoCheck ?? true);
  const [onlyAlerts, setOnlyAlerts] = useState(prefs.onlyAlerts ?? false);
  const [kindFilter, setKindFilter] = useState<string>(prefs.kindFilter || "all");
  const [settings, setSettings] = useState<Settings>({ ...DEFAULT_SETTINGS, ...prefs.settings });
  setLang(initialLang(settings.lang));
  const [reportCols, setReportCols] = useState<string[]>(prefs.reportCols ?? DEFAULT_COLS);
  const firstRun = !prefs.welcomed && !prefs.range;
  const [welcomed, setWelcomed] = useState(!firstRun);
  const [dialog, setDialog] = useState<null | "report" | "manual" | "news" | "log" | "about" | "compare" | "welcome">(firstRun ? "welcome" : prefs.hideNews ? null : "news");
  const [netsReady, setNetsReady] = useState(false);
  const [minDone, setMinDone] = useState(false);
  const [splashGone, setSplashGone] = useState(false);
  // Splash: visible al menos 1,5 s y hasta que las redes estén detectadas (o haya error).
  useEffect(() => {
    const id = setTimeout(() => setMinDone(true), 1500);
    return () => clearTimeout(id);
  }, []);
  const splashLeaving = minDone && netsReady;
  useEffect(() => {
    if (!splashLeaving) return;
    const id = setTimeout(() => setSplashGone(true), 450);
    return () => clearTimeout(id);
  }, [splashLeaving]);
  const [confirmReq, setConfirmReq] = useState<ConfirmReq | null>(null);
  const askConfirm = (r: Omit<ConfirmReq, "resolve">) => new Promise<boolean>((resolve) => setConfirmReq({ ...r, resolve }));
  const [hideNews, setHideNews] = useState(prefs.hideNews ?? false);
  const [showSettings, setShowSettings] = useState(false);
  const [toast, setToast] = useState("");
  const toastTimer = useRef<number | undefined>(undefined);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [quick, setQuick] = useState<"" | "new" | "noaccess" | "conflict" | "star" | "unknown">("");
  const [stars, setStars] = useState<Set<string>>(() => loadStars());
  const [known, setKnown] = useState(() => loadKnown());
  const [tcols, setTcols] = useState<string[]>(prefs.tcols ?? DEFAULT_TCOLS);
  const [twidth, setTwidth] = useState<Record<string, number>>(prefs.twidth ?? {});
  const [colMenu, setColMenu] = useState<null | { top: number; left: number }>(null);
  const [notesVer, setNotesVer] = useState(0);
  const [notesLoads, setNotesLoads] = useState(0);
  const resized = useRef(false);
  // Resultados del último escaneo mostrados al abrir (hasta que se escanee de nuevo)
  const [views, setViews] = useState<SavedView[]>(prefs.views ?? []);
  const [viewMenu, setViewMenu] = useState<null | { top: number; left: number }>(null);
  const [viewName, setViewName] = useState("");
  const [autoAlert, setAutoAlert] = useState("");
  const autoRun = useRef(false);
  const lastEnd = useRef(Date.now());
  const [actMenu, setActMenu] = useState<null | { top: number; left: number }>(null);
  const [msgAsk, setMsgAsk] = useState<null | string>(null);
  const [stale, setStale] = useState<number | null>(null);
  const [update, setUpdate] = useState<null | { v: string; url: string }>(null);
  const lastChecked = useRef<string | null>(null);
  const shiftHeld = useRef(false);
  const [menu, setMenu] = useState<{ x: number; y: number; h: Host } | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const unkAlert = useRef("");

  useEffect(() => {
    try {
      localStorage.setItem(PREFS, JSON.stringify({ welcomed, range, autoCheck, onlyAlerts, kindFilter, hideNews, sort, settings, reportCols, tcols, twidth, views }));
    } catch {
      /* sin almacenamiento: no pasa nada */
    }
  }, [welcomed, range, autoCheck, onlyAlerts, kindFilter, hideNews, sort, settings, reportCols, tcols, twidth, views]);

  // El texto de estado del pie queda en el idioma antiguo: se limpia al cambiar de idioma
  useEffect(() => {
    setMsg("");
  }, [settings.lang]);

  const notify = (text: string) => {
    setToast(text);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 1800);
  };
  const userOfHost = (h: Host) => userOf(infos.get(h.ip)?.info);
  const osOf = (h: Host) => shortOs(infos.get(h.ip)?.info?.os);
  const ramOf = (h: Host) => infos.get(h.ip)?.info?.ram_total ?? 0;
  const worstOf = (h: Host) => {
    const i = infos.get(h.ip)?.info;
    return i ? worstDisk(i)?.p ?? -1 : -1;
  };

  const loadInfo = useCallback(
    async (h: Host, useCred: boolean) => {
      const set = (s: InfoState) => setInfos((p) => new Map(p).set(h.ip, s));
      set({ loading: true });
      try {
        const withCred = useCred && cred.user.trim() !== "";
        const info = await invoke<Info>("get_info", {
          ip: h.ip,
          name: h.name,
          user: withCred ? cred.user : null,
          password: withCred ? cred.pass : null,
        });
        set({ loading: false, info });
        // Si el DNS tenía un nombre antiguo, se usa el nombre real que da Windows
        const real = info.hostname?.trim();
        const dnsLabel = h.name.split(".")[0].trim();
        if (real && dnsLabel && dnsLabel.slice(0, 15).toLowerCase() !== real.slice(0, 15).toLowerCase()) {
          setHosts((prev) => {
            const cur = prev.get(h.ip);
            return cur && !cur.oldName ? new Map(prev).set(h.ip, { ...cur, name: real, oldName: cur.name }) : prev;
          });
        }
      } catch (e) {
        set({ loading: false, error: String(e) });
      }
    },
    [cred]
  );

  // Comprobación de discos en segundo plano (equipos simultáneos según Ajustes) al terminar el escaneo
  useEffect(() => {
    if (scanning || !autoCheck || stale) return;
    const pending = [...hosts.values()].filter((h) => !infos.has(h.ip));
    const running = [...infos.values()].filter((i) => i.loading).length;
    pending.slice(0, Math.max(0, settings.consultas - running)).forEach((h) => loadInfo(h, false));
  }, [scanning, autoCheck, stale, hosts, infos, loadInfo, settings.consultas]);

  const select = (h: Host) => {
    setSelected(h.ip);
    if (!infos.has(h.ip)) loadInfo(h, false);
  };

  // Eventos del backend
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const subs = [
        await listen<Host>("scan-host", (e) =>
          setHosts((prev) => new Map(prev).set(e.payload.ip, e.payload))
        ),
        await listen<{ done: number; total: number }>("scan-progress", (e) =>
          setProgress(e.payload)
        ),
        await listen<{ found: number; cancelled: boolean }>("scan-done", (e) => {
          setScanning(false);
          logEvent("info", `Escaneo ${e.payload.cancelled ? "detenido" : "completado"}: ${e.payload.found} equipos`);
          if (!e.payload.cancelled) {
            const kn0 = loadKnown();
            const curHosts = [...hostsRef.current.values()];
            if (!kn0.init) {
              // primer escaneo: lo visto hasta ahora se considera conocido
              const kn1 = { init: true, keys: [...new Set([...histKeys(), ...curHosts.filter(hasMac).map(starKey)])] };
              saveKnown(kn1);
              setKnown(kn1);
            } else if (autoRun.current) {
              const ks = new Set(kn0.keys);
              const unk = curHosts.filter((h) => hasMac(h) && !ks.has(starKey(h)));
              if (unk.length) unkAlert.current = t("Escaneo automático ({d}): {n} equipo(s) desconocido(s): {l}", {
                d: new Date().toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }),
                n: unk.length,
                l: unk.slice(0, 5).map((h) => h.name || h.ip).join(", ") + (unk.length > 5 ? "…" : ""),
              });
            }
            const prev = loadLast();
            if (autoRun.current && prev) {
              const prevIps = new Set(prev.ips);
              const nuevos = [...hostsRef.current.values()].filter((h) => !prevIps.has(h.ip));
              if (nuevos.length)
                setAutoAlert(
                  t("Escaneo automático ({d}): {n} equipo(s) nuevo(s): {l}", {
                    d: new Date().toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }),
                    n: nuevos.length,
                    l: nuevos.slice(0, 5).map((h) => h.name || h.ip).join(", ") + (nuevos.length > 5 ? "…" : ""),
                  })
                );
            }
            if (unkAlert.current) {
              setAutoAlert(unkAlert.current);
              unkAlert.current = "";
            }
            autoRun.current = false;
            lastEnd.current = Date.now();
            try {
              recordScan([...hostsRef.current.values()], rangeRef.current);
            } catch {
              /* sin almacenamiento */
            }
            try {
              localStorage.setItem(LAST, JSON.stringify({ at: Date.now(), ips: [...hostsRef.current.keys()], hosts: [...hostsRef.current.values()] }));
            } catch {
              /* sin almacenamiento */
            }
          }
          setMsg(
            e.payload.cancelled
              ? t("Escaneo detenido · {n} equipos", { n: e.payload.found })
              : t("Escaneo completado · {n} equipos", { n: e.payload.found })
          );
        }),
      ];
      if (cancelled) subs.forEach((u) => u());
      else unlisten.current = subs;
    })();
    return () => {
      cancelled = true;
      unlisten.current.forEach((u) => u());
    };
  }, []);

  // Redes locales detectadas
  useEffect(() => {
    invoke<Network[]>("get_networks")
      .then((n) => {
        setNetworks(n);
        if (n.length) setRange((r) => r || n[0].cidr);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setNetsReady(true));
  }, []);

  rangeRef.current = range;
  scanningRef.current = scanning;
  const start = useCallback(async () => {
    logEvent("info", `Escaneo iniciado: ${range} (${settings.hilos} hilos)`);
    setError("");
    setMsg("");
    setPrevScan(loadLast());
    setStale(null);
    setMarked(new Set());
    setHosts(new Map());
    setSelected(null);
    setInfos(new Map());
    setProgress({ done: 0, total: 0 });
    try {
      const total = await invoke<number>("start_scan", { range, threads: settings.hilos });
      setProgress({ done: 0, total });
      setScanning(true);
    } catch (e) {
      setError(String(e));
    }
  }, [range, settings.hilos]);

  // Escaneo automático periódico (solo si hay un intervalo en Ajustes y el programa está libre)
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (!settings.autoScanMin) return;
    const id = window.setInterval(() => {
      if (scanningRef.current || Date.now() - lastEnd.current < settings.autoScanMin * 60000) return;
      autoRun.current = true;
      lastEnd.current = Date.now();
      startRef.current();
    }, 30000);
    return () => window.clearInterval(id);
  }, [settings.autoScanMin]);

  // Al abrir, se muestran los equipos del último escaneo (sin consultarlos) hasta que se escanee de nuevo
  useEffect(() => {
    const l = loadLast();
    if (l?.hosts?.length) {
      setHosts(new Map(l.hosts.map((h) => [h.ip, h])));
      setStale(l.at);
    }
  }, []);

  // Aviso de versión nueva (GitHub Releases); si no hay red, no se muestra nada
  useEffect(() => {
    if (!UPDATE_REPO) return;
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 6000);
    fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { signal: ctl.signal, headers: { Accept: "application/vnd.github+json" } })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const tag = String(j?.tag_name ?? "").replace(/^v/i, "");
        const num = (v: string) => v.split(".").map((x) => parseInt(x, 10) || 0);
        const [a, b] = [num(tag), num(__APP_VERSION__)];
        const newer = a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];
        if (/^\d+\.\d+\.\d+$/.test(tag) && newer) setUpdate({ v: tag, url: String(j.html_url || `https://github.com/${UPDATE_REPO}/releases/latest`) });
      })
      .catch(() => {})
      .finally(() => clearTimeout(to));
    return () => clearTimeout(to);
  }, []);

  // Si la sesión anterior se cerró sin avisar, se abre el registro automáticamente
  useEffect(() => {
    invoke<{ crashed: boolean }>("log_info")
      .then((i) => i?.crashed && setDialog("log"))
      .catch(() => {});
  }, []);

  const stop = () => invoke("stop_scan");

  hostsRef.current = hosts;

  const groupOf = (h: Host): string => {
    const k = deviceKind(h, infos.get(h.ip)?.info);
    return k === "server" ? "pc" : k === "camera" ? "other" : k;
  };
  const kindCount = useMemo(() => {
    const c: Record<string, number> = { pc: 0, printer: 0, router: 0, tv: 0, phone: 0, other: 0 };
    hosts.forEach((h) => {
      c[groupOf(h)]++;
    });
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hosts, infos]);

  useEffect(() => {
    loadNotes(settings.notesDir).then(() => {
      setNotesVer((v) => v + 1);
      setNotesLoads((v) => v + 1);
    });
  }, [settings.notesDir]);

  // Posibles conflictos de red (solo con el escaneo terminado):
  //  · la misma MAC responde en varias IP;
  //  · una IP que en el escaneo anterior tenía otra MAC (equipo cambiado o IP duplicada).
  const conflicts = useMemo(() => {
    const out = new Map<string, string[]>();
    if (scanning) return out;
    const add = (ip: string, msg: string) => out.set(ip, [...(out.get(ip) ?? []), msg]);
    const byMac = new Map<string, string[]>();
    hosts.forEach((h) => {
      if (h.mac) byMac.set(h.mac.toUpperCase(), [...(byMac.get(h.mac.toUpperCase()) ?? []), h.ip]);
    });
    byMac.forEach((ips, mac) => {
      if (ips.length > 1)
        ips.forEach((ip) => add(ip, t("La MAC {mac} también responde en: {ips}", { mac, ips: ips.filter((x) => x !== ip).join(", ") })));
    });
    const before = new Map((prevScan?.hosts ?? []).filter((h) => h.mac).map((h) => [h.ip, h.mac.toUpperCase()]));
    hosts.forEach((h) => {
      const old = before.get(h.ip);
      if (h.mac && old && old !== h.mac.toUpperCase())
        add(h.ip, t("Esta IP tenía antes la MAC {old}: equipo cambiado o IP duplicada", { old }));
    });
    return out;
  }, [hosts, scanning, prevScan]);

  const knownSet = useMemo(() => new Set(known.keys), [known]);
  const unknown = useMemo(() => {
    const out = new Set<string>();
    if (scanning || !known.init) return out;
    for (const h of hosts.values()) if (hasMac(h) && !knownSet.has(starKey(h))) out.add(h.ip);
    return out;
  }, [hosts, scanning, known, knownSet]);
  const isStar = (h: Host) => stars.has(starKey(h));
  const starCount = useMemo(() => [...hosts.values()].filter((h) => stars.has(starKey(h))).length, [hosts, stars]);
  // si el filtro rápido se queda sin equipos (p. ej. al marcarlos como conocidos), se quita solo
  useEffect(() => {
    if (scanning) return;
    if ((quick === "unknown" && unknown.size === 0) || (quick === "star" && starCount === 0)) setQuick("");
  }, [quick, unknown, starCount, scanning]);
  const toggleStar = (h: Host) =>
    setStars((cur) => {
      const n = new Set(cur);
      const k = starKey(h);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      saveStars(n);
      return n;
    });
  const markKnown = (list: Host[]) => {
    const ks = new Set(known.keys);
    list.filter(hasMac).forEach((h) => ks.add(starKey(h)));
    const k = { init: true, keys: [...ks] };
    saveKnown(k);
    setKnown(k);
    notify(t("Marcado como conocido"));
  };
  const fichaText = (h: Host) => {
    const info = infos.get(h.ip)?.info;
    const lines = COLS.filter((c) => c.key !== "estado")
      .map((c) => [colLabel(c), c.get({ h, info })] as const)
      .filter(([, v]) => v && v !== "-");
    return lines.map(([k, v]) => `${k}: ${v}`).join("\n");
  };


  const rows = useMemo(() => {
    const f = filter.trim().toLowerCase();
    let list = [...hosts.values()];
    if (onlyAlerts)
      list = list.filter((h) => {
        const i = infos.get(h.ip)?.info;
        return i ? diskAlerts(i).length > 0 : false;
      });
    if (kindFilter !== "all") list = list.filter((h) => groupOf(h) === kindFilter);
    if (quick === "new") list = list.filter((h) => prevScan && !prevSet.has(h.ip));
    if (quick === "conflict") list = list.filter((h) => conflicts.has(h.ip));
    if (quick === "star") list = list.filter((h) => stars.has(starKey(h)));
    if (quick === "unknown") list = list.filter((h) => unknown.has(h.ip));
    if (quick === "noaccess") list = list.filter((h) => !!infos.get(h.ip)?.error);
    if (f)
      list = list.filter((h) =>
        `${h.name} ${h.ip} ${h.mac} ${userOfHost(h)} ${infos.get(h.ip)?.info?.last_user ?? ""} ${infos.get(h.ip)?.info?.user ?? ""} ${noteText(h)}`.toLowerCase().includes(f)
      );
    const dir = sort.asc ? 1 : -1;
    list.sort((a, b) => {
      switch (sort.key) {
        case "ip":
          return (ipNum(a.ip) - ipNum(b.ip)) * dir;
        case "ms":
          return ((a.ms ?? 1e9) - (b.ms ?? 1e9)) * dir;
        case "user":
          return (userOfHost(a) || "\uffff").localeCompare(userOfHost(b) || "\uffff") * dir;
        case "os":
          return (osOf(a) || "\uffff").localeCompare(osOf(b) || "\uffff") * dir;
        case "ram":
          return ((ramOf(a) || 1e18) - (ramOf(b) || 1e18)) * dir;
        case "disk":
          return ((worstOf(a) < 0 ? 1e9 : worstOf(a)) - (worstOf(b) < 0 ? 1e9 : worstOf(b))) * dir;
        default:
          return a[sort.key].localeCompare(b[sort.key]) * dir;
      }
    });
    return list;
  }, [hosts, filter, sort, onlyAlerts, kindFilter, infos, quick, prevScan, prevSet, notesVer, conflicts, stars, unknown]);

  // Atajos de teclado
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const typing = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA";
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.key === "F1") {
        e.preventDefault();
        setDialog("manual");
        return;
      }
      if (e.key === "Escape" && marked.size > 0 && !dialog && !showSettings && !menu) {
        setMarked(new Set());
        return;
      }
      if (e.key === "Escape") {
        if (showSettings) setShowSettings(false);
        else if (dialog) setDialog(null);
        else if (document.activeElement === filterRef.current && filter) setFilter("");
        else if (menu) setMenu(null);
        else if (selected) setSelected(null);
        return;
      }
      if (dialog || showSettings) return;
      if (ctrl && !typing && e.key.toLowerCase() === "a") {
        e.preventDefault();
        markVisible();
        return;
      }
      if (ctrl && !typing && e.key.toLowerCase() === "i") {
        e.preventDefault();
        invertMarked();
        return;
      }
      if (ctrl && e.key.toLowerCase() === "f") {
        e.preventDefault();
        filterRef.current?.focus();
        filterRef.current?.select();
        return;
      }
      if (e.key === "F5" || (ctrl && e.key.toLowerCase() === "r")) {
        e.preventDefault();
        if (!scanning && range.trim()) start();
        return;
      }
      if (typing || (e.key !== "ArrowDown" && e.key !== "ArrowUp") || !rows.length) return;
      e.preventDefault();
      const i = rows.findIndex((h) => h.ip === selected);
      const n =
        e.key === "ArrowDown" ? Math.min(rows.length - 1, i + 1) : Math.max(0, i < 0 ? 0 : i - 1);
      select(rows[n]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    document.querySelector("tr.sel")?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const infoCell = (h: Host, v: string | null, label = "—") => {
    const s = infos.get(h.ip);
    if (!s) return autoCheck && !stale ? <span className="skel" /> : <span className="muted">—</span>;
    if (s.loading) return <span className="skel" />;
    if (s.error)
      return (
        <span className="muted" title={`${t("No se pudo consultar")}: ${s.error}`}>
          {label}
        </span>
      );
    return v ?? <span className="muted">—</span>;
  };

  const diskCell = (h: Host) => {
    const i = infos.get(h.ip)?.info;
    const w = i ? worstDisk(i) : null;
    if (!i || !w) return infoCell(h, i ? t("Sin discos") : null);
    const tip = i.disks
      .filter((d) => d.total > 0)
      .map((d) => `${`${d.letter} ${d.label}`.trim()}: ${t("{p}% ocupado ({free} libres)", { p: diskPct(d), free: fmtBytes(d.free) })}`)
      .join("\n");
    return (
      <span className="light" title={tip}>
        <span className={`dot ${lightClass(w.p)}`} /> {w.p}% · {w.d.letter}
      </span>
    );
  };

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, asc: !s.asc } : { key, asc: true }));

  const arrow = (k: SortKey) => (sort.key === k ? (sort.asc ? " ▲" : " ▼") : "");

  const [remote, setRemote] = useState<{ rdp: boolean; dameware: string | null }>({ rdp: false, dameware: null });
  useEffect(() => {
    invoke<{ rdp: boolean; dameware: string | null }>("remote_tools", { damewarePath: settings.dameware })
      .then((r) => r && setRemote(r))
      .catch(() => {});
  }, [settings.dameware]);

  type RemoteKind = "rdp" | "dameware" | "web" | "share" | "ping" | "shutdown" | "reboot" | "abort";
  const REMOTE_MSG = (k: RemoteKind) =>
    ({
      rdp: t("Escritorio remoto: conectando a"),
      dameware: t("DameWare: conectando a"),
      web: t("Abriendo en el navegador"),
      share: t("Abriendo recurso compartido de"),
      ping: t("Ping continuo a"),
      shutdown: t("Apagado en 30 s:"),
      reboot: t("Reinicio en 30 s:"),
      abort: t("Apagado cancelado:"),
    })[k];
  const openRemote = async (kind: RemoteKind, h: Host) => {
    const label = h.name ? `${h.name} (${h.ip})` : h.ip;
    if (kind === "shutdown" || kind === "reboot") {
      const ok = await askConfirm({
        title: kind === "shutdown" ? t("Apagar equipo") : t("Reiniciar equipo"),
        message: t(kind === "shutdown" ? "¿Apagar el equipo {label}?" : "¿Reiniciar el equipo {label}?", { label }),
        items: [{ ip: h.ip, name: h.name }],
        note: t("Se ejecutará en 30 segundos con tu usuario de Windows (necesita permisos de administrador en ese equipo). Podrás cancelarlo desde el menú."),
        okLabel: kind === "shutdown" ? t("Apagar") : t("Reiniciar"),
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await invoke("open_remote", {
        kind,
        ip: h.ip,
        damewarePath: settings.dameware,
        damewareAuth: settings.damewareAuth,
        damewareArgs: settings.damewareArgs,
        user: cred.user || null,
        password: cred.user ? cred.pass : null,
      });
      notify(`${REMOTE_MSG(kind)} ${label}`);
    } catch (e) {
      logEvent("warn", `Acción remota ${kind} sobre ${h.ip}: ${e}`);
      setError(String(e));
    }
  };

  const ownIps = useMemo(() => new Set(networks.map((n) => n.ip)), [networks]);
  const saveNote = (h: Host, patch: { ubic?: string; nota?: string }) => {
    const cur = getNote(h) ?? { nota: "", ubic: "" };
    const next = { ...cur, ...patch };
    if (next.nota.trim() === cur.nota && next.ubic.trim() === cur.ubic) return;
    setNote(h, next, settings.notesDir, (m) => setError(m));
    setNotesVer((v) => v + 1);
  };

  const BUILTIN_VIEWS = (): SavedView[] => [
    { name: "Discos en rojo", filter: "", kind: "all", alerts: true, quick: "", builtin: true },
    { name: "Nuevos desde el escaneo anterior", filter: "", kind: "all", alerts: false, quick: "new", builtin: true },
    { name: "Sin acceso", filter: "", kind: "all", alerts: false, quick: "noaccess", builtin: true },
    { name: "Equipos importantes", filter: "", kind: "all", alerts: false, quick: "star", builtin: true },
    { name: "Equipos desconocidos", filter: "", kind: "all", alerts: false, quick: "unknown", builtin: true },
    { name: "Impresoras", filter: "", kind: "printer", alerts: false, quick: "", builtin: true },
    { name: "Routers y red", filter: "", kind: "router", alerts: false, quick: "", builtin: true },
  ];
  const applyView = (v: SavedView) => {
    setFilter(v.filter);
    setKindFilter(v.kind);
    setOnlyAlerts(v.alerts);
    setQuick(v.quick);
    setViewMenu(null);
  };
  const saveView = () => {
    const name = viewName.trim();
    if (!name) return;
    const v: SavedView = { name, filter, kind: kindFilter, alerts: onlyAlerts, quick };
    setViews((cur) => [...cur.filter((x) => x.name !== name), v]);
    setViewName("");
    notify(t("Vista guardada"));
  };

  const markVisible = () => setMarked((p) => new Set([...p, ...rows.map((h) => h.ip)]));
  const invertMarked = () =>
    setMarked((p) => {
      const n = new Set(p);
      rows.forEach((h) => (n.has(h.ip) ? n.delete(h.ip) : n.add(h.ip)));
      return n;
    });

  const toggleCheck = (ip: string, on?: boolean) =>
    setMarked((p) => {
      const n = new Set(p);
      (on ?? !n.has(ip)) ? n.add(ip) : n.delete(ip);
      return n;
    });
  const checkRange = (to: string) => {
    const ips = rows.map((h) => h.ip);
    const a = ips.indexOf(lastChecked.current ?? to);
    const b = ips.indexOf(to);
    if (a < 0 || b < 0) return toggleCheck(to, true);
    setMarked((p) => {
      const n = new Set(p);
      ips.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((ip) => n.add(ip));
      return n;
    });
  };

  const bulkPower = async (kind: "shutdown" | "reboot" | "abort") => {
    const all = [...hosts.values()].filter((h) => marked.has(h.ip));
    const targets = all.filter((h) => !ownIps.has(h.ip));
    const skipped = all.length - targets.length;
    if (!targets.length) return setError(t("No hay equipos válidos: este propio equipo no se apaga ni reinicia desde aquí."));
    const verb = kind === "shutdown" ? t("Apagar") : t("Reiniciar");
    if (kind !== "abort") {
      const q = kind === "shutdown" ? tn(targets.length, "¿Apagar {n} equipo?", "¿Apagar {n} equipos?") : tn(targets.length, "¿Reiniciar {n} equipo?", "¿Reiniciar {n} equipos?");
      const ok = await askConfirm({
        title: q,
        message: q,
        items: targets,
        note: `${t("Se ejecutará en 30 segundos con tu usuario de Windows y podrás cancelarlo desde esta barra.")}${skipped ? ` ${t("(Este propio equipo se ha excluido.)")}` : ""}`,
        okLabel: verb,
        danger: true,
      });
      if (!ok) return;
    }
    logEvent("info", `${kind} masivo sobre ${targets.length} equipos: ${targets.map((h) => h.ip).join(", ")}`);
    const res = await Promise.allSettled(
      targets.map((h) =>
        invoke("open_remote", { kind, ip: h.ip, damewarePath: "", damewareAuth: "", damewareArgs: "", user: null, password: null })
      )
    );
    const fails = res
      .map((r, i) => (r.status === "rejected" ? `${targets[i].name || targets[i].ip}: ${r.reason}` : null))
      .filter(Boolean) as string[];
    fails.forEach((f) => logEvent("warn", `${kind} masivo: ${f}`));
    const okN = targets.length - fails.length;
    notify(`${REMOTE_MSG(kind)} ${tn(okN, "{n} equipo", "{n} equipos")}${fails.length ? ` · ${t("{n} con error", { n: fails.length })}` : ""}`);
    if (fails.length) setError(`${t("{n} equipo(s) con error:", { n: fails.length })}\n${fails.slice(0, 5).join("\n")}${fails.length > 5 ? "\n…" : ""}`);
  };

  const wake = async (list: { mac: string; ip: string; name?: string }[]) => {
    const withMac = list.filter((h) => h.mac);
    if (!withMac.length) return setError(t("Ningún equipo seleccionado tiene MAC conocida."));
    const res = await Promise.allSettled(withMac.map((h) => invoke("wake_on_lan", { mac: h.mac, ip: h.ip })));
    const fails = res.filter((x) => x.status === "rejected").length;
    logEvent("info", `Wake-on-LAN a ${withMac.length} equipos (${fails} con error)`);
    notify(
      fails
        ? t("Encendido enviado a {n} equipo(s) · {f} con error", { n: withMac.length - fails, f: fails })
        : t("Orden de encendido enviada a {n}. Pueden tardar un minuto en responder.", { n: tn(withMac.length, "{n} equipo", "{n} equipos") })
    );
  };

  const ACTIONS: { id: string; label: string; what: string }[] = [
    { id: "gpupdate", label: t("Actualizar directivas (gpupdate /force)"), what: t("ejecutará «gpupdate /force»") },
    { id: "flushdns", label: t("Vaciar la caché DNS"), what: t("ejecutará «ipconfig /flushdns»") },
    { id: "spooler", label: t("Reiniciar la cola de impresión"), what: t("reiniciará el servicio de cola de impresión (spooler)") },
    { id: "msg", label: t("Enviar un mensaje al usuario…"), what: t("mostrará el mensaje en la pantalla del usuario") },
  ];

  const runAction = async (id: string, text?: string) => {
    const act = ACTIONS.find((a) => a.id === id)!;
    const targets = [...hosts.values()].filter((h) => marked.has(h.ip));
    if (!targets.length) return;
    const ok = await askConfirm({
      title: act.label.replace("…", ""),
      message: t("En {n} se {w}.", { n: tn(targets.length, "{n} equipo", "{n} equipos"), w: act.what }),
      items: targets,
      note: t("Se ejecuta con tu usuario de Windows (necesita ser administrador de esos equipos) y queda anotado en el registro."),
      okLabel: t("Ejecutar"),
      danger: true,
    });
    if (!ok) return;
    logEvent("info", `Acción masiva ${id} sobre ${targets.length} equipos: ${targets.map((h) => h.ip).join(", ")}`);
    const fails: string[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(5, targets.length) }, async () => {
        while (next < targets.length) {
          const h = targets[next++];
          try {
            await invoke("run_action", { action: id, ip: h.ip, text: text ?? null });
          } catch (e) {
            fails.push(`${h.name || h.ip}: ${e}`);
            logEvent("warn", `Acción ${id} en ${h.ip}: ${e}`);
          }
        }
      })
    );
    const okN = targets.length - fails.length;
    notify(`${act.label.replace("…", "")}: ${tn(okN, "{n} equipo", "{n} equipos")} OK${fails.length ? ` · ${t("{n} con error", { n: fails.length })}` : ""}`);
    if (fails.length) setError(`${t("{n} equipo(s) con error:", { n: fails.length })}\n${fails.slice(0, 5).join("\n")}${fails.length > 5 ? "\n…" : ""}`);
  };

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(t("{what} copiado", { what }));
    } catch {
      setError(t("No se pudo copiar al portapapeles"));
    }
  };

  const toTable = (sep: string) =>
    [
      [t("Nombre"), "IP", "MAC", t("Sistema"), "RAM", t("Almacenamiento")].join(sep),
      ...rows.map((h) =>
        [h.name, h.ip, h.mac, osOf(h), ramOf(h) ? fmtRam(ramOf(h)) : "", diskText(infos.get(h.ip)?.info)].join(sep)
      ),
    ].join("\n");

  const exportCsv = () => {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const csv =
      "﻿" +
      [
        [t("Nombre"), "IP", "MAC", t("Sistema"), "RAM", t("Almacenamiento")].join(";"),
        ...rows.map((h) =>
          [h.name, h.ip, h.mac, osOf(h), ramOf(h) ? fmtRam(ramOf(h)) : "", diskText(infos.get(h.ip)?.info)]
            .map(esc)
            .join(";")
        ),
      ].join("\r\n");
    saveBytes(
      `${t("escaneo_red")}_${new Date().toISOString().slice(0, 10)}.csv`,
      t("CSV (Excel)"),
      "csv",
      new TextEncoder().encode(csv)
    )
      .then((path) => path && notify(t("CSV guardado")))
      .catch((e) => setError(String(e)));
  };

  /** Celda de un dato de «seguridad y parches»: vacío hasta que se consulta. */
  const extraCell = (h: Host, v: string | null) =>
    extrasBusy.has(h.ip) ? <span className="muted">…</span> : v ? v : <span className="muted">—</span>;

  const loadExtras = async (list: Host[]) => {
    const todo = list.filter((h) => !extrasBusy.has(h.ip));
    if (!todo.length) return;
    setExtrasBusy((c) => new Set([...c, ...todo.map((h) => h.ip)]));
    let i = 0;
    const worker = async () => {
      while (i < todo.length) {
        const h = todo[i++];
        try {
          const e = await invoke<Extra>("get_extra", {
            ip: h.ip,
            name: h.name,
            user: cred.user.trim() ? cred.user : null,
            password: cred.user.trim() ? cred.pass : null,
          });
          setExtras((c) => new Map(c).set(h.ip, e));
        } catch (e) {
          setError(`${h.name || h.ip}: ${e}`);
        }
        setExtrasBusy((c) => {
          const n = new Set(c);
          n.delete(h.ip);
          return n;
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
    if (todo.length > 1) notify(t("Seguridad y parches consultados en {n} equipos", { n: todo.length }));
  };

  const checkPorts = async (list: Host[]) => {
    const todo = list.filter((h) => !portsBusy.has(h.ip));
    if (!todo.length) return;
    setPortsBusy((c) => new Set([...c, ...todo.map((h) => h.ip)]));
    let i = 0;
    const worker = async () => {
      while (i < todo.length) {
        const h = todo[i++];
        try {
          const open = await invoke<number[]>("scan_ports", { ip: h.ip });
          setPorts((c) => new Map(c).set(h.ip, open));
        } catch (e) {
          setError(String(e));
        }
        setPortsBusy((c) => {
          const n = new Set(c);
          n.delete(h.ip);
          return n;
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, todo.length) }, worker));
    if (todo.length > 1) notify(t("Puertos comprobados en {n} equipos", { n: todo.length }));
  };

  const exportXlsx = async () => {
    try {
      const bytes = await buildXlsx(allRows, COLS, { sheet: t("Equipos"), disks: t("Discos") });
      const path = await saveBytes(
        `${t("inventario_red")}_${new Date().toISOString().slice(0, 10)}.xlsx`,
        t("Libro de Excel"),
        "xlsx",
        bytes
      );
      if (path) notify(t("Excel guardado"));
    } catch (e) {
      setError(String(e));
    }
  };

  const sel = selected ? hosts.get(selected) : undefined;
  const ds = sel ? infos.get(sel.ip) : undefined;
  const info = ds?.info;
  const row = (k: string, v: string | null | undefined) =>
    v ? (
      <>
        <dt>{k}</dt>
        <dd onDoubleClick={() => copy(v, k)}>{v}</dd>
      </>
    ) : null;
  const meter = (label: string, p: number, detail: string) => (
    <div className="disk">
      <div className="disk-top">
        <span>{label}</span>
        <b>{p}%</b>
      </div>
      <div className="meter">
        <div className={pctClass(p)} style={{ width: `${p}%` }} />
      </div>
      <div className="muted small">{detail}</div>
    </div>
  );

  type TCol = { key: string; label: string; sort?: SortKey; num?: boolean; td: (h: Host) => JSX.Element };
  const TCOLS: TCol[] = [
    {
      key: "name",
      label: t("Nombre del equipo"),
      sort: "name",
      td: (h) => (
        <td key="name" onDoubleClick={() => h.name && copy(h.name, t("Nombre"))}>
          <DeviceIcon kind={deviceKind(h, infos.get(h.ip)?.info)} />
          {h.name || <span className="muted">—</span>}
          {h.oldName && (
            <span className="old-name" title={t("El DNS indicaba «{old}» (nombre antiguo); este es el nombre real del equipo", { old: h.oldName })}>↺</span>
          )}
          {isStar(h) && <span className="star-mark" title={t("Equipo importante")}>★</span>}
          {unknown.has(h.ip) && <span className="unk-mark" title={t("MAC no vista antes en esta red")}>❓</span>}
          {conflicts.has(h.ip) && <span className="conf-mark" title={conflicts.get(h.ip)!.join("\n")}>⚡</span>}
          {getNote(h) && <span className="note-mark" title={noteText(h)}>📝</span>}
          {prevScan && !prevSet.has(h.ip) && (
            <span className="badge-nuevo" title={t("No estaba en el escaneo anterior")}>{t("Nuevo")}</span>
          )}
          <AlertIcon info={infos.get(h.ip)?.info} />
        </td>
      ),
    },
    { key: "ip", label: t("Dirección IP"), sort: "ip", td: (h) => <td key="ip" className="mono" onDoubleClick={() => copy(h.ip, "IP")}>{h.ip}</td> },
    {
      key: "mac",
      label: t("Dirección MAC"),
      sort: "mac",
      td: (h) => (
        <td key="mac" className="mono" onDoubleClick={() => h.mac && copy(h.mac, "MAC")}>
          {h.mac || <span className="muted">—</span>}
        </td>
      ),
    },
    {
      key: "vendor",
      label: t("Fabricante (MAC)"),
      td: (h) => {
        const v = h.mac ? vendorOf(h.mac) || (isRandomMac(h.mac) ? t("MAC privada (móvil/portátil)") : "") : "";
        return <td key="vendor" title={v}>{v || <span className="muted">—</span>}</td>;
      },
    },
    { key: "user", label: t("Último usuario"), sort: "user", td: (h) => <td key="user" className="user" title={userOfHost(h)}>{infoCell(h, userOfHost(h) || null)}</td> },
    { key: "os", label: t("Sistema operativo"), sort: "os", td: (h) => <td key="os" className="os" title={osOf(h)}>{infoCell(h, osOf(h) || null, t("Sin acceso"))}</td> },
    { key: "osver", label: t("Versión del SO"), td: (h) => <td key="osver" className="osver" title={osVersion(infos.get(h.ip)?.info)}>{infoCell(h, osVersion(infos.get(h.ip)?.info) || null)}</td> },
    { key: "ram", label: "RAM", sort: "ram", num: true, td: (h) => <td key="ram" className="num">{infoCell(h, ramOf(h) ? fmtRam(ramOf(h)) : null)}</td> },
    { key: "disk", label: t("Almacenamiento"), sort: "disk", td: (h) => <td key="disk">{diskCell(h)}</td> },
    { key: "ms", label: t("Latencia"), sort: "ms", num: true, td: (h) => <td key="ms" className="num">{h.ms != null ? `${h.ms} ms` : <span className="muted">—</span>}</td> },
    { key: "av", label: "Antivirus", td: (h) => { const v = extras.get(h.ip)?.av; return <td key="av" title={v ?? ""}>{extraCell(h, v || null)}</td>; } },
    { key: "bl", label: "BitLocker", td: (h) => { const v = bitlockerText(extras.get(h.ip)?.bitlocker); return <td key="bl" title={v}>{extraCell(h, v || null)}</td>; } },
    {
      key: "patch",
      label: t("Último parche"),
      td: (h) => {
        const e = extras.get(h.ip);
        return <td key="patch" title={e?.patches ? t("{n} parches instalados", { n: e.patches }) : ""}>{extraCell(h, e?.last_patch || null)}</td>;
      },
    },
    {
      key: "ports",
      label: t("Puertos abiertos"),
      td: (h) => {
        const p = ports.get(h.ip);
        return <td key="ports" title={portsText(p)}>{portsBusy.has(h.ip) ? <span className="muted">…</span> : p ? portsText(p) : <span className="muted">—</span>}</td>;
      },
    },
    {
      key: "note",
      label: t("Ubicación y nota"),
      td: (h) => (
        <td key="note" className="note" title={noteText(h)}>
          {noteText(h) || <span className="muted">—</span>}
        </td>
      ),
    },
  ];
  const shownCols = tcols.map((k) => TCOLS.find((c) => c.key === k)).filter((c): c is TCol => !!c);
  const moveCol = (k: string, d: -1 | 1) =>
    setTcols((cur) => {
      const i = cur.indexOf(k);
      const j = i + d;
      if (i < 0 || j < 0 || j >= cur.length) return cur;
      const n = [...cur];
      [n[i], n[j]] = [n[j], n[i]];
      return n;
    });
  const startResize = (k: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const th = (e.currentTarget as HTMLElement).parentElement as HTMLElement;
    const x0 = e.clientX;
    const w0 = th.offsetWidth;
    resized.current = true;
    const move = (ev: MouseEvent) => setTwidth((w) => ({ ...w, [k]: Math.max(50, w0 + ev.clientX - x0) }));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setTimeout(() => (resized.current = false), 0);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const alive = [...hosts.values()];
  const noAccessCount = alive.filter((h) => !!infos.get(h.ip)?.error).length;
  const newCount = prevScan ? alive.filter((h) => !prevSet.has(h.ip)).length : 0;
  const gone = prevScan && !scanning ? prevScan.ips.filter((ip) => !hosts.has(ip)) : [];
  const checked = alive.filter((h) => infos.get(h.ip) && !infos.get(h.ip)!.loading).length;
  const alertCount = [...hosts.values()].filter((h) => {
    const i = infos.get(h.ip)?.info;
    return i && diskAlerts(i).length > 0;
  }).length;

  const toRow = (h: Host): Row => ({ h, info: infos.get(h.ip)?.info, ports: ports.get(h.ip), extra: extras.get(h.ip) });
  const visibleRows: Row[] = rows.map(toRow);
  const allRows: Row[] = [...hosts.values()].sort((a, b) => ipNum(a.ip) - ipNum(b.ip)).map(toRow);

  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand clickable" onClick={() => setDialog("about")} title={t("Acerca de SGIIPP-IPSCANNER")}>
          <b>SGIIPP-IPSCANNER</b>
          <span title={settings.localidad ? `${settings.centro} · ${settings.localidad}` : settings.centro}>
            {settings.centro}
          </span>
        </div>
        <div className="range">
          <label>{t("Rango")}</label>
          <input
            value={range}
            onChange={(e) => setRange(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !scanning && start()}
            placeholder="192.168.1.0/24 · 192.168.1.1-254"
            spellCheck={false}
            disabled={scanning}
          />
          {networks.length > 0 && (
            <select
              value=""
              onChange={(e) => e.target.value && setRange(e.target.value)}
              disabled={scanning}
              title={t("Redes detectadas en este equipo")}
            >
              <option value="">{t("Mis redes…")}</option>
              {networks.length > 1 && <option value={networks.map((n) => n.cidr).join(", ")}>{t("Todas mis redes")}</option>}
              {networks.map((n) => (
                <option key={n.name + n.ip} value={n.cidr}>
                  {n.cidr} ({n.ip})
                </option>
              ))}
            </select>
          )}
        </div>
        {scanning ? (
          <button className="btn danger" onClick={stop}>■ {t("Detener")} · {pct}%</button>
        ) : (
          <button className="btn primary" data-scan onClick={start} disabled={!range.trim()}>▶ {t("Escanear")}</button>
        )}
        <div className="tools">
          {update && (
            <button
              className="btn update"
              onClick={() => invoke("open_url", { url: update.url }).catch((e) => setError(String(e)))}
              title={t("Hay una versión nueva ({v}). Pulsa para ver la descarga.", { v: update.v })}
            >
              ⬆ v{update.v}
            </button>
          )}
          <DonateButton compact />
          <button
            className="btn icon lang"
            onClick={() => setSettings((st) => ({ ...st, lang: st.lang === "en" ? "es" : "en" }))}
            title={t("Cambiar idioma")}
          >
            {settings.lang === "en" ? "ES" : "EN"}
          </button>
          <button className="btn icon" onClick={() => setDialog("compare")} title={t("Comparar escaneos")}>⇄</button>
          <button className="btn icon" onClick={() => setShowSettings(true)} title={t("Ajustes (nombre del centro)")}>⚙</button>
          <button className="btn icon" onClick={() => setDialog("manual")} title={t("Manual de usuario (F1)")}>?</button>
        </div>
      </header>

      {error && (
        <div className="banner" role="alert">
          <span>{error}</span>
          <button onClick={() => setError("")} title={t("Cerrar")}>✕</button>
        </div>
      )}

      <div className="subbar">
        <input
          ref={filterRef}
          className="filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t("Filtrar por nombre, IP, MAC o usuario…")}
        />
        <div className="seg" role="group" aria-label={t("Filtrar por tipo")}>
          {([
            ["all", t("Todos"), hosts.size],
            ["pc", t("Ordenadores"), kindCount.pc],
            ["printer", t("Impresoras"), kindCount.printer],
            ["router", t("Routers y red"), kindCount.router],
            ["tv", t("TV y multimedia"), kindCount.tv],
            ["phone", t("Móviles y teléfonos"), kindCount.phone],
            ["other", t("Otros"), kindCount.other],
          ] as const).map(([k, label, n]) => (
            <button
              key={k}
              className={kindFilter === k ? "on" : ""}
              onClick={() => setKindFilter(k)}
              title={`${label} (${n})`}
            >
              {k !== "all" && <DeviceIcon kind={k} />}
              {k === "all" ? t("Todos") : ""} <span className="n">{n}</span>
            </button>
          ))}
        </div>
        <label className="chk" title={t("Consulta los discos de los equipos al terminar el escaneo")}>
          <input type="checkbox" checked={autoCheck} onChange={(e) => setAutoCheck(e.target.checked)} />
          {t("Comprobar discos")}
        </label>
        <label className="chk">
          <input type="checkbox" checked={onlyAlerts} onChange={(e) => setOnlyAlerts(e.target.checked)} />
          {t("Solo con alertas")}
        </label>
        <div className="spacer" />
        <button
          className="btn"
          disabled={!alive.length || scanning}
          onClick={() => {
            logEvent("info", `Recomprobar pulsado (${alive.length} equipos, ${settings.consultas} consultas simultáneas)`);
            setInfos(new Map());
            setAutoCheck(true);
          }}
          title={t("Volver a consultar discos, RAM y sistema de todos los equipos")}
        >
          ↻ {t("Recomprobar")}
        </button>
        <button className="btn" disabled={!rows.length} onClick={() => copy(toTable("\t"), t("Listado"))}>
          {t("Copiar")}
        </button>
        <button className="btn" disabled={!rows.length} onClick={exportCsv}>
          {t("Exportar CSV")}
        </button>
        <button className="btn" disabled={!hosts.size} onClick={exportXlsx} title={t("Inventario completo en Excel (todos los equipos y columnas, más una hoja de discos)")}>
          {t("Exportar Excel")}
        </button>
        <button className="btn primary" disabled={!hosts.size} onClick={() => setDialog("report")}>
          {t("Informe PDF")}
        </button>
        <div className="colmenu-wrap">
          <button
            className="btn"
            onClick={(e) => {
              if (viewMenu) return setViewMenu(null);
              const b = e.currentTarget.getBoundingClientRect();
              setViewMenu({ top: b.bottom + 6, left: Math.max(8, Math.min(b.left, window.innerWidth - 288)) });
            }}
            title={t("Vistas guardadas")}
          >
            ☰ {t("Vistas")}
          </button>
          {viewMenu && (
            <>
              <div className="colmenu-bg" onClick={() => setViewMenu(null)} />
              <div className="colmenu" role="menu" style={{ top: viewMenu.top, left: viewMenu.left }}>
                <b>{t("Vistas guardadas")}</b>
                {[...BUILTIN_VIEWS(), ...views].map((v) => (
                  <div key={(v.builtin ? "b-" : "u-") + v.name} className="cm-row">
                    <button className="btn view-apply" onClick={() => applyView(v)}>{v.builtin ? t(v.name) : v.name}</button>
                    {!v.builtin && (
                      <button className="btn" onClick={() => setViews((cur) => cur.filter((x) => x.name !== v.name))} title={t("Borrar vista")}>✕</button>
                    )}
                  </div>
                ))}
                <div className="cm-row">
                  <input value={viewName} onChange={(e) => setViewName(e.target.value)} placeholder={t("Nombre de la vista")} onKeyDown={(e) => e.key === "Enter" && saveView()} />
                  <button className="btn" disabled={!viewName.trim()} onClick={saveView}>{t("Guardar")}</button>
                </div>
                <span className="muted small">{t("Guarda el filtro, el tipo y los avisos activos.")}</span>
              </div>
            </>
          )}
        </div>
        <div className="colmenu-wrap">
          <button
            className="btn icon"
            onClick={(e) => {
              if (colMenu) return setColMenu(null);
              const b = e.currentTarget.getBoundingClientRect();
              setColMenu({ top: b.bottom + 6, left: Math.max(8, Math.min(b.right - 270, window.innerWidth - 278)) });
            }}
            title={t("Columnas de la tabla")} aria-label={t("Columnas de la tabla")}>▦</button>
          {colMenu && (
            <>
              <div className="colmenu-bg" onClick={() => setColMenu(null)} />
              <div className="colmenu" role="menu" style={{ top: colMenu.top, left: colMenu.left }}>
                <b>{t("Columnas de la tabla")}</b>
                {[...tcols.filter((k) => TCOL_KEYS.includes(k)), ...TCOL_KEYS.filter((k) => !tcols.includes(k))].map((k) => {
                  const c = TCOLS.find((x) => x.key === k)!;
                  const on = tcols.includes(k);
                  return (
                    <div key={k} className="cm-row">
                      <label>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={on && tcols.length <= 1}
                          onChange={() => setTcols((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]))}
                        />
                        {c.label}
                      </label>
                      <button className="btn" disabled={!on} onClick={() => moveCol(k, -1)} title={t("Subir")}>▲</button>
                      <button className="btn" disabled={!on} onClick={() => moveCol(k, 1)} title={t("Bajar")}>▼</button>
                    </div>
                  );
                })}
                <button
                  className="btn"
                  onClick={() => {
                    setTcols(DEFAULT_TCOLS);
                    setTwidth({});
                  }}
                >
                  {t("Restablecer columnas")}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {(alertCount > 0 || (prevScan && newCount > 0) || noAccessCount > 0 || conflicts.size > 0 || starCount > 0 || unknown.size > 0) && !scanning && (
        <div className="summary" role="group" aria-label={t("Resumen")}>
          {alertCount > 0 && (
            <button className={"chip bad" + (onlyAlerts ? " on" : "")} onClick={() => setOnlyAlerts((v) => !v)} title={t("Mostrar solo estos equipos")}>
              ⚠ {tn(alertCount, "{n} disco crítico", "{n} discos críticos")}
            </button>
          )}
          {prevScan && newCount > 0 && (
            <button className={"chip new" + (quick === "new" ? " on" : "")} onClick={() => setQuick((q) => (q === "new" ? "" : "new"))} title={t("Mostrar solo estos equipos")}>
              ★ {tn(newCount, "{n} equipo nuevo", "{n} equipos nuevos")}
            </button>
          )}
          {starCount > 0 && (
            <button className={"chip star" + (quick === "star" ? " on" : "")} onClick={() => setQuick((q) => (q === "star" ? "" : "star"))} title={t("Mostrar solo estos equipos")}>
              ★ {tn(starCount, "{n} importante", "{n} importantes")}
            </button>
          )}
          {unknown.size > 0 && (
            <button className={"chip warn" + (quick === "unknown" ? " on" : "")} onClick={() => setQuick((q) => (q === "unknown" ? "" : "unknown"))} title={t("Equipos con una MAC que nunca se había visto. Pulsa para ver solo estos equipos.")}>
              ❓ {tn(unknown.size, "{n} desconocido", "{n} desconocidos")}
            </button>
          )}
          {quick === "unknown" && unknown.size > 0 && (
            <button className="chip" onClick={() => markKnown([...hosts.values()].filter((h) => unknown.has(h.ip)))}>
              ✓ {t("Marcar todos como conocidos")}
            </button>
          )}
          {conflicts.size > 0 && (
            <button className={"chip bad" + (quick === "conflict" ? " on" : "")} onClick={() => setQuick((q) => (q === "conflict" ? "" : "conflict"))} title={t("Posibles conflictos de red: MAC repetida o IP con otra MAC. Pulsa para ver solo estos equipos.")}>
              ⚡ {tn(conflicts.size, "{n} posible conflicto", "{n} posibles conflictos")}
            </button>
          )}
          {noAccessCount > 0 && (
            <button className={"chip warn" + (quick === "noaccess" ? " on" : "")} onClick={() => setQuick((q) => (q === "noaccess" ? "" : "noaccess"))} title={t("Mostrar solo estos equipos")}>
              {tn(noAccessCount, "{n} sin acceso", "{n} sin acceso")}
            </button>
          )}
        </div>
      )}

      {autoAlert && (
        <div className="stale auto" role="alert">
          <span>{autoAlert}</span>
          <button className="btn" onClick={() => setAutoAlert("")}>{t("Entendido")}</button>
        </div>
      )}

      {stale && !scanning && hosts.size > 0 && (
        <div className="stale" role="status">
          <span>{t("Resultados del escaneo del {d}. Pulsa Escanear para actualizarlos.", { d: new Date(stale).toLocaleString(locale()) })}</span>
          <button className="btn" onClick={start} disabled={!range.trim()}>▶ {t("Escanear")}</button>
        </div>
      )}

      {scanning && (
        <div className="bar"><div style={{ width: `${pct}%` }} /></div>
      )}

      {marked.size > 0 && (
        <div className="selbar" role="toolbar" aria-label={t("Acciones sobre los equipos seleccionados")}>
          <b>{tn(marked.size, "{n} seleccionado", "{n} seleccionados")}</b>
          <button className="btn" disabled={!remote.rdp} onClick={() => bulkPower("reboot")} title={t("Reiniciar en 30 s")}>{t("Reiniciar")}</button>
          <button className="btn danger" disabled={!remote.rdp} onClick={() => bulkPower("shutdown")} title={t("Apagar en 30 s")}>{t("Apagar")}</button>
          <button className="btn" disabled={!remote.rdp} onClick={() => bulkPower("abort")} title={t("Cancelar apagado o reinicio pendiente")}>{t("Cancelar apagado")}</button>
          <button
            className="btn"
            onClick={() => wake([...hosts.values()].filter((h) => marked.has(h.ip)))}
            title={t("Enviar la orden de encendido (Wake-on-LAN) a los equipos marcados")}
          >
            {t("Encender")}
          </button>
          <button
            className="btn"
            disabled={!remote.rdp}
            onClick={(e) => {
              if (actMenu) return setActMenu(null);
              const b = e.currentTarget.getBoundingClientRect();
              setActMenu({ top: b.bottom + 6, left: Math.max(8, Math.min(b.left, window.innerWidth - 318)) });
            }}
            title={t("Ejecutar una acción en los equipos marcados")}
          >
            {t("Acciones")} ▾
          </button>
          <button
            className="btn"
            onClick={() =>
              copy(
                [...hosts.values()].filter((h) => marked.has(h.ip)).map((h) => h.ip).join("\n"),
                "IPs"
              )
            }
          >
            {t("Copiar IPs")}
          </button>
          <button className="btn" onClick={() => loadExtras([...marked].map((ip) => hosts.get(ip)).filter((h): h is Host => !!h))} title={t("Consultar antivirus, BitLocker y parches de los equipos seleccionados (puede tardar)")}>
            {t("Seguridad")}
          </button>
          <button className="btn" onClick={() => checkPorts([...marked].map((ip) => hosts.get(ip)).filter((h): h is Host => !!h))} title={t("Comprobar los puertos habituales de los equipos seleccionados")}>
            {t("Puertos")}
          </button>
          <span className="sep-v" />
          <button className="btn" onClick={markVisible} title={t("Marcar todos los equipos visibles (Ctrl+A)")}>{t("Marcar visibles")}</button>
          <button className="btn" onClick={invertMarked} title={t("Invertir la selección entre los equipos visibles (Ctrl+I)")}>{t("Invertir")}</button>
          <div className="spacer" />
          <button className="btn" onClick={() => setMarked(new Set())} title={t("Quitar la selección (Esc)")}>{t("Limpiar selección")}</button>
        </div>
      )}
      <div className="content">
      <main className="table-wrap">
        <table>
          <thead>
            <tr>
              <th className="c-chk">
                <input
                  type="checkbox"
                  aria-label={t("Seleccionar todos los equipos visibles")}
                  title={t("Seleccionar todos los equipos visibles")}
                  checked={rows.length > 0 && rows.every((h) => marked.has(h.ip))}
                  onChange={(e) =>
                    setMarked((p) => {
                      const n = new Set(p);
                      rows.forEach((h) => (e.target.checked ? n.add(h.ip) : n.delete(h.ip)));
                      return n;
                    })
                  }
                />
              </th>
              <th className="c-state" />
              {shownCols.map((c) => (
                <th
                  key={c.key}
                  className={c.num ? "num" : ""}
                  style={twidth[c.key] ? { width: twidth[c.key], maxWidth: twidth[c.key] } : undefined}
                  onClick={() => c.sort && !resized.current && toggleSort(c.sort)}
                >
                  {c.label}
                  {c.sort && arrow(c.sort)}
                  <span className="rz" onMouseDown={(e) => startResize(c.key, e)} onClick={(e) => e.stopPropagation()} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((h) => (
              <tr
                key={h.ip}
                className={`${selected === h.ip ? "sel" : ""} ${marked.has(h.ip) ? "picked" : ""}`}
                tabIndex={0}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey) {
                    toggleCheck(h.ip);
                    lastChecked.current = h.ip;
                  } else if (e.shiftKey) {
                    checkRange(h.ip);
                  } else select(h);
                }}
                onKeyDown={(e) => e.key === "Enter" && select(h)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, h });
                }}
              >
                <td className="c-chk" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label={`${t("Seleccionar")} ${h.name || h.ip}`}
                    checked={marked.has(h.ip)}
                    onClick={(e) => {
                      shiftHeld.current = e.shiftKey;
                    }}
                    onChange={() => {
                      if (shiftHeld.current) checkRange(h.ip);
                      else toggleCheck(h.ip);
                      lastChecked.current = h.ip;
                    }}
                  />
                </td>
                <td className="c-state">
                  <span
                    className={`dot ${h.alive ? "on" : "arp"}`}
                    title={h.alive ? t("Responde a ping") : t("Solo en tabla ARP (no responde a ping)")}
                  />
                </td>
                {shownCols.map((c) => c.td(h))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <div className="empty">
            {scanning ? (
              <>
                <span className="spinner" /> {t("Buscando equipos…")}
              </>
            ) : hosts.size ? (
              <>
                {t("Ningún equipo coincide con el filtro.")}{" "}
                <button
                  className="btn"
                  onClick={() => {
                    setFilter("");
                    setOnlyAlerts(false);
                    setKindFilter("all");
                    setQuick("");
                  }}
                >
                  {t("Quitar filtros")}
                </button>
              </>
            ) : (
              t("Pulsa «Escanear» (o F5) para descubrir los equipos de la red.")
            )}
          </div>
        )}
      </main>

      {sel && (
        <aside className="detail">
          <div className="d-head">
            <div>
              <h2>{sel.name || sel.ip}</h2>
              <span className="muted mono">{sel.ip}</span>
            </div>
            <div className="d-btns">
              <button className={"btn star-btn" + (isStar(sel) ? " on" : "")} onClick={() => toggleStar(sel)} title={isStar(sel) ? t("Quitar de importantes") : t("Marcar como importante")} aria-pressed={isStar(sel)}>
                {isStar(sel) ? "★" : "☆"}
              </button>
              <button className="btn" onClick={() => copy(fichaText(sel), t("Ficha"))} title={t("Copiar ficha del equipo (para pegar en un ticket)")}>
                {t("Copiar ficha")}
              </button>
              <button className="btn" onClick={() => setSelected(null)} title={t("Cerrar")}>✕</button>
            </div>
          </div>
          <dl>
            <dt>MAC</dt>
            <dd className="mono">{sel.mac || "—"}</dd>
            {sel.mac && (
              <>
                <dt>{t("Fabricante")}</dt>
                <dd>{vendorOf(sel.mac) || (isRandomMac(sel.mac) ? t("MAC privada (móvil/portátil)") : <span className="muted">{t("Desconocido")}</span>)}</dd>
              </>
            )}
            <dt>{t("Latencia")}</dt>
            <dd>{sel.ms != null ? `${sel.ms} ms` : "—"}</dd>
            <dt>{t("Estado")}</dt>
            <dd>{sel.alive ? t("Responde a ping") : t("Solo en tabla ARP")}</dd>
          </dl>

          {unknown.has(sel.ip) && (
            <div className="d-sec conflict">
              <h3>❓ {t("Equipo desconocido")}</h3>
              <p className="small">{t("Esta MAC no se había visto nunca en esta red.")}</p>
              <button className="btn" onClick={() => markKnown([sel])}>✓ {t("Marcar como conocido")}</button>
            </div>
          )}

          {conflicts.has(sel.ip) && (
            <div className="d-sec conflict">
              <h3>⚡ {t("Aviso de red")}</h3>
              {conflicts.get(sel.ip)!.map((m, i) => (
                <p key={i} className="small">{m}</p>
              ))}
            </div>
          )}

          <div className="d-sec notes" key={`${sel.ip}-${notesLoads}`}>
            <h3>{t("Notas")}</h3>
            <input
              defaultValue={getNote(sel)?.ubic ?? ""}
              placeholder={t("Ubicación (planta, despacho…)")}
              onBlur={(e) => saveNote(sel, { ubic: e.target.value })}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
            <textarea
              rows={3}
              defaultValue={getNote(sel)?.nota ?? ""}
              placeholder={t("Nota sobre el equipo")}
              onBlur={(e) => saveNote(sel, { nota: e.target.value })}
            />
            {!sel.mac && <p className="muted small">{t("Sin MAC: la nota se asocia a la IP.")}</p>}
          </div>
          {(() => {
            const hh = getHist(sel);
            if (!hh) return null;
            const f = (n: number) => new Date(n).toLocaleDateString(locale());
            const otherNames = hh.names.filter((n) => n !== sel.name);
            const otherIps = hh.ips.filter((i) => i !== sel.ip);
            return (
              <div className="d-sec">
                <h3>{t("Historial")}</h3>
                <dl>
                  <dt>{t("Visto por primera vez")}</dt>
                  <dd>{f(hh.first)}</dd>
                  <dt>{t("Visto por última vez")}</dt>
                  <dd>{f(hh.last)}</dd>
                  {otherNames.length > 0 && (<><dt>{t("Nombres anteriores")}</dt><dd>{otherNames.join(", ")}</dd></>)}
                  {otherIps.length > 0 && (<><dt>{t("IP anteriores")}</dt><dd>{otherIps.join(", ")}</dd></>)}
                </dl>
              </div>
            );
          })()}

          <div className="d-sec">
            <h3>{t("Equipo")}</h3>
            <div className="d-actions">
              <button className="btn" disabled={!info} onClick={() => info && copy(ficha(sel, info), t("Ficha"))} title={t("Copiar ficha del equipo")}>⧉</button>
              <button className="btn" disabled={ds?.loading} onClick={() => loadInfo(sel, false)} title={t("Volver a consultar")}>↻</button>
              <button className="btn" disabled={!remote.rdp} onClick={() => openRemote("rdp", sel)} title={t("Escritorio remoto (RDP)")}>RDP</button>
              <button className="btn" disabled={!remote.dameware} onClick={() => openRemote("dameware", sel)} title={remote.dameware ? "DameWare" : t("DameWare no está instalado")}>DameWare</button>
            </div>
          </div>
          {ds?.loading && <p className="muted">{t("Consultando…")}</p>}
          {ds?.error && <p className="err">{ds.error}</p>}
          {info && (
            <>
              <dl>
                {row(t("Sistema"), info.os && `${info.os}${info.arch ? ` (${info.arch})` : ""}`)}
                {row(t("Versión"), info.version && `${info.version}${info.build ? ` · build ${info.build}` : ""}`)}
                {row(t("Modelo"), [info.manufacturer, info.model].filter(Boolean).join(" "))}
                {row(t("Nº serie"), info.serial)}
                {row("CPU", info.cpu && `${info.cpu}${info.cores ? ` · ${t("{c} núcleos / {h} hilos", { c: info.cores, h: info.threads ?? "?" })}` : ""}`)}
                {row(t("Último usuario"), userOf(info))}
                {row(t("Dominio"), info.domain)}
                {row(t("Encendido"), info.uptime_s != null ? t("hace {t}", { t: fmtUptime(info.uptime_s) }) : null)}
              </dl>

              {info.ram_total
                ? meter(
                    t("Memoria RAM"),
                    Math.round(((info.ram_total - (info.ram_free ?? 0)) / info.ram_total) * 100),
                    t("{free} libres de {total}", { free: fmtBytes(info.ram_free ?? 0), total: fmtBytes(info.ram_total) })
                  )
                : null}
              {info.cpu_load != null && meter(t("Uso de CPU"), Math.round(info.cpu_load), t("Carga en este momento"))}

              <div className="d-sec">
                <h3>{t("Discos duros")}</h3>
              </div>
              {info.disks.length === 0 && <p className="muted">{t("Sin discos fijos.")}</p>}
              {info.disks.map((d) => {
                const p = d.total ? Math.round(((d.total - d.free) / d.total) * 100) : 0;
                return (
                  <div key={d.letter}>
                    {meter(`${d.letter} ${d.label}`.trim(), p, t("{free} libres de {total}", { free: fmtBytes(d.free), total: fmtBytes(d.total) }))}
                  </div>
                );
              })}
            </>
          )}

          <div className="d-sec">
            <h3>{t("Seguridad y parches")}</h3>
            {extras.has(sel.ip) && (
              <dl>
                {row("Antivirus", extras.get(sel.ip)!.av ?? t("No detectado"))}
                {row("BitLocker", bitlockerText(extras.get(sel.ip)!.bitlocker) || t("Sin datos"))}
                {row(
                  t("Último parche"),
                  extras.get(sel.ip)!.last_patch
                    ? `${extras.get(sel.ip)!.last_patch} · ${t("{n} parches instalados", { n: extras.get(sel.ip)!.patches })}`
                    : t("Sin datos")
                )}
              </dl>
            )}
            <div className="d-actions">
              <button className="btn" disabled={extrasBusy.has(sel.ip)} onClick={() => loadExtras([sel])} title={t("Consulta aparte: puede tardar hasta un par de minutos")}>
                {extrasBusy.has(sel.ip) ? t("Consultando…") : extras.has(sel.ip) ? t("Volver a consultar") : t("Consultar antivirus, BitLocker y parches")}
              </button>
            </div>
          </div>

          <div className="d-sec">
            <h3>{t("Puertos abiertos")}</h3>
            {ports.has(sel.ip) && (
              <p className="small">
                {ports.get(sel.ip)!.length
                  ? ports.get(sel.ip)!.map((n) => `${PORT_NAMES[n] ?? n} (${n})`).join(" · ")
                  : t("Ninguno de los puertos habituales responde.")}
              </p>
            )}
            <div className="d-actions">
              <button className="btn" disabled={portsBusy.has(sel.ip)} onClick={() => checkPorts([sel])}>
                {portsBusy.has(sel.ip) ? t("Comprobando…") : ports.has(sel.ip) ? t("Volver a comprobar") : t("Comprobar puertos")}
              </button>
              <button className="btn" disabled={!!ds?.loading} onClick={() => setSwHost(sel)} title={t("Lista de programas instalados (puede tardar)")}>
                {t("Software instalado")}
              </button>
            </div>
          </div>

          <details className="cred">
            <summary>{t("Usar otras credenciales")}</summary>
            <p className="muted small">{t("Por defecto se usa tu usuario de Windows (necesita ser administrador del equipo).")}</p>
            <input placeholder={t("DOMINIO\\usuario")} value={cred.user} onChange={(e) => setCred({ ...cred, user: e.target.value })} />
            <input type="password" placeholder={t("Contraseña")} value={cred.pass} onChange={(e) => setCred({ ...cred, pass: e.target.value })} />
            <button className="btn" disabled={!cred.user.trim() || ds?.loading} onClick={() => loadInfo(sel, true)}>
              {t("Consultar con estas credenciales")}
            </button>
          </details>
        </aside>
      )}
      </div>

      {menu && (
        <>
          <div
            className="backdrop"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu(null);
            }}
          />
          <ul
            className="menu"
            style={{
              left: Math.max(4, Math.min(menu.x, window.innerWidth - 210)),
              top: Math.max(4, Math.min(menu.y, window.innerHeight - 420)),
            }}
          >
            {[
              [t("Copiar IP"), menu.h.ip, "IP"],
              [t("Copiar nombre"), menu.h.name, t("Nombre")],
              [t("Copiar MAC"), menu.h.mac, "MAC"],
              [
                t("Copiar fila"),
                [menu.h.name, menu.h.ip, menu.h.mac, osOf(menu.h), ramOf(menu.h) ? fmtRam(ramOf(menu.h)) : "", diskText(infos.get(menu.h.ip)?.info)].join("\t"),
                t("Fila"),
              ],
            ].map(([label, text, what]) => (
              <li
                key={label}
                className={text ? "" : "off"}
                onClick={() => {
                  setMenu(null);
                  if (text) copy(text, what);
                }}
              >
                {label}
              </li>
            ))}
            <li
              onClick={() => {
                const h = menu.h;
                setMenu(null);
                copy(fichaText(h), t("Ficha"));
              }}
            >
              {t("Copiar ficha")}
            </li>
            <li
              onClick={() => {
                const h = menu.h;
                setMenu(null);
                toggleStar(h);
              }}
            >
              {isStar(menu.h) ? t("Quitar de importantes") : t("Marcar como importante")}
            </li>
            <li className="sep" />
            {(
              [
                ["rdp", t("Escritorio remoto (RDP)"), !!remote.rdp],
                ["dameware", "DameWare", !!remote.dameware],
                ["web", t("Abrir en el navegador"), !!remote.rdp],
                ["share", t("Abrir recurso compartido (C$)"), !!remote.rdp],
                ["ping", t("Ping continuo"), !!remote.rdp],
              ] as [RemoteKind, string, boolean][]
            ).map(([k, label, on]) => (
              <li
                key={k}
                className={on ? "" : "off"}
                title={on ? "" : k === "dameware" ? t("DameWare no está instalado (o indica su ruta en Ajustes)") : t("Solo disponible en Windows")}
                onClick={() => {
                  const h = menu.h;
                  setMenu(null);
                  if (on) openRemote(k, h);
                }}
              >
                {label}
              </li>
            ))}
            <li className="sep" />
            {(
              [
                ["reboot", t("Reiniciar equipo…")],
                ["shutdown", t("Apagar equipo…")],
                ["abort", t("Cancelar apagado/reinicio")],
              ] as [RemoteKind, string][]
            ).map(([k, label]) => (
              <li
                key={k}
                className={remote.rdp ? "" : "off"}
                onClick={() => {
                  const h = menu.h;
                  setMenu(null);
                  if (remote.rdp) openRemote(k, h);
                }}
              >
                {label}
              </li>
            ))}
            <li
              className={menu.h.mac ? "" : "off"}
              title={menu.h.mac ? "" : t("Este equipo no tiene MAC conocida")}
              onClick={() => {
                const h = menu.h;
                setMenu(null);
                if (h.mac) wake([h]);
              }}
            >
              {t("Encender (Wake-on-LAN)")}
            </li>
            <li className="sep" />
            <li
              onClick={() => {
                const h = menu.h;
                setMenu(null);
                setSelected(h.ip);
                loadInfo(h, false);
              }}
            >
              {t("Ver ficha / actualizar")}
            </li>
          </ul>
        </>
      )}

      {dialog === "report" && (
        <ReportDialog
          settings={settings}
          visible={visibleRows}
          all={allRows}
          initialCols={reportCols}
          onColsChange={setReportCols}
          onOpenSettings={() => setShowSettings(true)}
          onSaved={() => notify(t("Informe PDF guardado"))}
          onClose={() => setDialog(null)}
        />
      )}
      {!splashGone && <Splash leaving={splashLeaving} />}
      {confirmReq && <ConfirmDialog req={confirmReq} onDone={() => setConfirmReq(null)} />}
      {dialog === "welcome" && (
        <WelcomeDialog
          networks={networks}
          range={range}
          setRange={setRange}
          onScan={() => setTimeout(() => document.querySelector<HTMLButtonElement>(".btn.primary[data-scan]")?.click(), 50)}
          onClose={(never) => {
            if (never) setWelcomed(true);
            setDialog(null);
          }}
        />
      )}
      {dialog === "news" && (
        <NewsDialog hideOnStart={hideNews} onHideChange={setHideNews} onClose={() => setDialog(null)} />
      )}
      {dialog === "about" && <AboutDialog onClose={() => setDialog(null)} onManual={() => setDialog("manual")} />}
      {actMenu && (
        <>
          <div className="colmenu-bg" onClick={() => setActMenu(null)} />
          <div className="colmenu" role="menu" style={{ top: actMenu.top, left: actMenu.left, width: 300 }}>
            <b>{t("Acciones sobre los equipos marcados")}</b>
            {ACTIONS.map((a) => (
              <button
                key={a.id}
                className="btn view-apply"
                onClick={() => {
                  setActMenu(null);
                  if (a.id === "msg") setMsgAsk("");
                  else runAction(a.id);
                }}
              >
                {a.label}
              </button>
            ))}
          </div>
        </>
      )}
      {msgAsk !== null && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setMsgAsk(null)}>
          <div className="modal" role="dialog" aria-label={t("Enviar un mensaje al usuario…")} style={{ maxWidth: 440 }}>
            <div className="modal-head">
              <h2>{t("Enviar un mensaje al usuario…")}</h2>
              <button className="btn" onClick={() => setMsgAsk(null)} title={t("Cerrar")}>✕</button>
            </div>
            <div className="modal-body">
              <textarea
                rows={4}
                maxLength={200}
                autoFocus
                value={msgAsk}
                onChange={(e) => setMsgAsk(e.target.value)}
                placeholder={t("Texto del mensaje (máx. 200 caracteres)")}
                style={{ width: "100%", boxSizing: "border-box", font: "inherit" }}
              />
            </div>
            <div className="modal-foot">
              <div className="spacer" />
              <button className="btn" onClick={() => setMsgAsk(null)}>{t("Cancelar")}</button>
              <button
                className="btn primary"
                disabled={!msgAsk.trim()}
                onClick={() => {
                  const text = msgAsk.trim();
                  setMsgAsk(null);
                  runAction("msg", text);
                }}
              >
                {t("Enviar")}
              </button>
            </div>
          </div>
        </div>
      )}
      {dialog === "compare" && <CompareDialog onClose={() => setDialog(null)} notify={notify} onWake={(l) => wake(l)} />}
      {swHost && (
        <SoftwareDialog
          host={swHost}
          cred={cred.user.trim() ? cred : null}
          onClose={() => setSwHost(null)}
          notify={notify}
        />
      )}
      {dialog === "log" && <LogDialog onClose={() => setDialog(null)} notify={notify} />}
      {dialog === "manual" && <Manual onClose={() => setDialog(null)} />}
      {showSettings && (
        <SettingsDialog
          value={settings}
          onSave={(s) => {
            setSettings(s);
            notify(t("Ajustes guardados"));
          }}
          onOpenLog={() => {
            setShowSettings(false);
            setDialog("log");
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {toast && <div className="toast" role="status">{toast}</div>}

      <footer className="status">
        <span>{tn(hosts.size, "{n} equipo", "{n} equipos")}{rows.length !== hosts.size && ` (${t("{n} mostrados", { n: rows.length })})`}</span>
        {scanning && <span>{progress.done}/{progress.total} · {pct}%</span>}
        {!scanning && autoCheck && !stale && alive.length > 0 && checked < alive.length && (
          <span title={t("Consultando cada equipo: sistema operativo, RAM, discos y último usuario")}>{t("Leyendo SO, RAM, discos y usuario: {a} de {b}…", { a: checked, b: alive.length })}</span>
        )}
        {prevScan && newCount > 0 && (
          <span className="info" title={t("Respecto al escaneo del {d}", { d: new Date(prevScan.at).toLocaleString(locale()) })}>
            ★ {tn(newCount, "{n} nuevo", "{n} nuevos")}
          </span>
        )}
        {prevScan && !scanning && gone.length > 0 && (
          <span className="muted" title={`${t("No aparecen ahora:")}\n${gone.join("\n")}`}>
            {tn(gone.length, "{n} ya no aparece", "{n} ya no aparecen")}
          </span>
        )}
        {alertCount > 0 && <span className="err">⚠ {t("{n} con discos casi llenos", { n: alertCount })}</span>}
        <span className="muted push">{msg || t("Clic derecho: más acciones · ↑↓ navegar · Ctrl+F filtrar · F5 escanear · Esc cerrar")}</span>
        <button className="linkbtn" title={t("Ver el registro de errores")} onClick={() => setDialog("log")}>{t("Registro")}</button>
        <button className="linkbtn" title={t("Ver novedades")} onClick={() => setDialog("news")}>v{__APP_VERSION__}</button>
      </footer>
    </div>
  );
}
