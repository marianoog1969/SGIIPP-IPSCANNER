import { useState } from "react";
import { t } from "./i18n";
import type { Network } from "./lib";

interface Props {
  networks: Network[];
  range: string;
  setRange: (r: string) => void;
  onScan: () => void;
  onClose: (neverAgain: boolean) => void;
}

/** Asistente del primer arranque: detecta la red, propone el rango y escanea. */
export default function WelcomeDialog({ networks, range, setRange, onScan, onClose }: Props) {
  const [never, setNever] = useState(true);
  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-label={t("Bienvenido")}>
        <div className="modal-head">
          <h2>👋 {t("Bienvenido a SGIIPP-IPSCANNER")}</h2>
        </div>
        <div className="modal-body">
          <div>{t("Vamos a escanear tu red en tres pasos.")}</div>
          <div>
            <b>1.</b> {networks.length ? t("Redes detectadas en este equipo:") : t("No se ha detectado ninguna red; escribe el rango a mano.")}
          </div>
          {networks.length > 0 && (
            <div className="confirm-list">
              {networks.map((n) => (
                <label key={n.name + n.ip} style={{ display: "flex", gap: 8, alignItems: "center", padding: "3px 0" }}>
                  <input type="radio" name="net" checked={range === n.cidr} onChange={() => setRange(n.cidr)} />
                  <span>
                    {n.cidr} <span className="muted">({n.ip})</span>
                  </span>
                </label>
              ))}
            </div>
          )}
          <div>
            <b>2.</b> {t("Rango a escanear:")}
          </div>
          <input value={range} onChange={(e) => setRange(e.target.value)} placeholder="192.168.1.0/24" spellCheck={false} />
          <div>
            <b>3.</b> {t("Pulsa «Escanear». Después, con doble clic en un equipo verás su ficha y podrás conectarte, apagarlo o exportar los resultados.")}
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }} className="muted">
            <input type="checkbox" checked={never} onChange={(e) => setNever(e.target.checked)} />
            {t("No volver a mostrar este asistente")}
          </label>
        </div>
        <div className="modal-foot">
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={() => onClose(never)}>
            {t("Ahora no")}
          </button>
          <button
            className="btn primary"
            disabled={!range.trim()}
            onClick={() => {
              onClose(never);
              onScan();
            }}
          >
            ▶ {t("Escanear")}
          </button>
        </div>
      </div>
    </div>
  );
}
