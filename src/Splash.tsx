/** Pantalla de inicio dentro de la propia ventana (mismo aspecto que la estática de index.html). */
export default function Splash({ leaving }: { leaving: boolean }) {
  return (
    <div className={`splash ${leaving ? "leaving" : ""}`}>
      <img src="/logo.png" alt="" />
      <h1>SGIIPP-IPSCANNER</h1>
      <p>Servicio de Informática CIS Guillermo Miranda de Murcia</p>
      <p className="ver">Versión {__APP_VERSION__}</p>
      <div className="bar"><div /></div>
    </div>
  );
}
