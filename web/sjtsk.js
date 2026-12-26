// WGS 84 -> S-JTSK (Křovák) se zápornými souřadnicemi, X na východ, Y na sever. Přesnost zhruba 1 m.
const R = Math.PI / 180;
export function toSJTSK(lat, lon, h = 250) {
  // geocentrické souřadnice na WGS 84
  let a = 6378137, e2 = 0.00669437999014, f = lat * R, l = lon * R, N = a / Math.sqrt(1 - e2 * Math.sin(f) ** 2);
  const x = (N + h) * Math.cos(f) * Math.cos(l), y = (N + h) * Math.cos(f) * Math.sin(l), z = (N * (1 - e2) + h) * Math.sin(f);
  // Helmertova transformace (obrácený směr k parametrům 570.8, 85.7, 462.8)
  const s = R / 3600, rx = 4.998 * s, ry = 1.587 * s, rz = 5.261 * s, m = 1 - 3.56e-6;
  const X = -570.8 + m * (x + rz * y - ry * z), Y = -85.7 + m * (-rz * x + y + rx * z), Z = -462.8 + m * (ry * x - rx * y + z);
  // na Besselův elipsoid
  a = 6377397.155; e2 = 0.006674372230614;
  const p = Math.hypot(X, Y); l = Math.atan2(Y, X); f = Math.atan2(Z, p * (1 - e2));
  for (let i = 0; i < 6; i++) { N = a / Math.sqrt(1 - e2 * Math.sin(f) ** 2); f = Math.atan2(Z + e2 * N * Math.sin(f), p); }
  // Křovákovo zobrazení
  const e = Math.sqrt(e2), f0 = 49.5 * R, al = Math.sqrt(1 + e2 * Math.cos(f0) ** 4 / (1 - e2)), u0 = Math.asin(Math.sin(f0) / al);
  const g = q => ((1 + e * Math.sin(q)) / (1 - e * Math.sin(q))) ** (al * e / 2);
  const k = Math.tan(u0 / 2 + Math.PI / 4) / Math.tan(f0 / 2 + Math.PI / 4) ** al * g(f0);
  const n0 = a * Math.sqrt(1 - e2) / (1 - e2 * Math.sin(f0) ** 2), s0 = 78.5 * R, n = Math.sin(s0), ro0 = .9999 * n0 / Math.tan(s0), uq = 59.7118602500 * R, l0 = 24.8333333333333 * R;
  const U = 2 * Math.atan(k * Math.tan(f / 2 + Math.PI / 4) ** al / g(f)) - Math.PI / 2, dv = al * (l0 - l);
  const S = Math.asin(Math.sin(uq) * Math.sin(U) + Math.cos(uq) * Math.cos(U) * Math.cos(dv)), D = Math.asin(Math.cos(U) * Math.sin(dv) / Math.cos(S));
  const ro = ro0 * (Math.tan(s0 / 2 + Math.PI / 4) / Math.tan(S / 2 + Math.PI / 4)) ** n, eps = n * D;
  return [-ro * Math.sin(eps), -ro * Math.cos(eps)];
}
export const inSJTSK = (x, y) => x > -910000 && x < -420000 && y > -1240000 && y < -930000;
