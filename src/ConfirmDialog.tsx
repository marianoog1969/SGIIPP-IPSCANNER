import { useEffect } from "react";
import { t, tn } from "./i18n";

export interface ConfirmReq {
  title: string;
  message: string;
  items?: { ip: string; name?: string }[];
  note?: string;
  okLabel: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

/** Confirmación con la lista COMPLETA de equipos afectados (con desplazamiento). */
export default function ConfirmDialog({ req, onDone }: { req: ConfirmReq; onDone: () => void }) {
  const close = (ok: boolean) => {
    req.resolve(ok);
    onDone();
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && close(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
      <div className="modal" role="alertdialog" aria-label={req.title}>
        <div className="modal-head">
          <h2>⚠ {req.title}</h2>
        </div>
        <div className="modal-body">
          <div>{req.message}</div>
          {req.items && req.items.length > 0 && (
            <>
              <div className="muted">{tn(req.items.length, "{n} equipo afectado", "{n} equipos afectados")}</div>
              <ul className="confirm-list">
                {req.items.map((h) => (
                  <li key={h.ip}>
                    <b>{h.name || h.ip}</b> <span className="muted">{h.name ? h.ip : ""}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {req.note && <div className="muted">{req.note}</div>}
        </div>
        <div className="modal-foot">
          <span style={{ flex: 1 }} />
          <button className="btn" autoFocus onClick={() => close(false)}>
            {t("Cancelar")}
          </button>
          <button className={"btn " + (req.danger ? "danger-solid" : "primary")} onClick={() => close(true)}>
            {req.okLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
