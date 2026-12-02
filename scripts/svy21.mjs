// SVY21 (Singapore, EPSG:3414) northing/easting -> WGS84 lat/lng.
// Transverse Mercator inverse as published by the Singapore Land Authority.

const a = 6378137;
const f = 1 / 298.257223563;
const oLat = 1.366666; // origin latitude (deg)
const oLon = 103.833333; // origin longitude (deg)
const oN = 38744.572; // false northing
const oE = 28001.642; // false easting
const k = 1; // scale factor

const b = a * (1 - f);
const e2 = 2 * f - f * f;
const e4 = e2 * e2;
const e6 = e4 * e2;
const A0 = 1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256;
const A2 = (3 / 8) * (e2 + e4 / 4 + (15 * e6) / 128);
const A4 = (15 / 256) * (e4 + (3 * e6) / 4);
const A6 = (35 * e6) / 3072;
const rad = Math.PI / 180;

function calcM(latDeg) {
  const l = latDeg * rad;
  return a * (A0 * l - A2 * Math.sin(2 * l) + A4 * Math.sin(4 * l) - A6 * Math.sin(6 * l));
}

export function svy21ToLatLng(N, E) {
  const Nprime = N - oN;
  const Mprime = calcM(oLat) + Nprime / k;
  const n = (a - b) / (a + b);
  const n2 = n * n, n3 = n2 * n, n4 = n2 * n2;
  const G = a * (1 - n) * (1 - n2) * (1 + (9 * n2) / 4 + (225 * n4) / 64) * rad;
  const sigma = (Mprime * Math.PI) / (180 * G);

  const latP =
    sigma +
    ((3 * n) / 2 - (27 * n3) / 32) * Math.sin(2 * sigma) +
    ((21 * n2) / 16 - (55 * n4) / 32) * Math.sin(4 * sigma) +
    ((151 * n3) / 96) * Math.sin(6 * sigma) +
    ((1097 * n4) / 512) * Math.sin(8 * sigma);

  const sinLatP = Math.sin(latP);
  const sin2 = sinLatP * sinLatP;
  const rhoP = (a * (1 - e2)) / Math.pow(1 - e2 * sin2, 1.5);
  const vP = a / Math.sqrt(1 - e2 * sin2);
  const psi = vP / rhoP, psi2 = psi * psi, psi3 = psi2 * psi, psi4 = psi3 * psi;
  const t = Math.tan(latP), t2 = t * t, t4 = t2 * t2, t6 = t4 * t2;

  const Ep = E - oE;
  const x = Ep / (k * vP);
  const x2 = x * x, x3 = x2 * x, x5 = x3 * x2, x7 = x5 * x2;

  const lf = t / (k * rhoP);
  const lat =
    latP -
    lf * ((Ep * x) / 2) +
    lf * ((Ep * x3) / 24) * (-4 * psi2 + 9 * psi * (1 - t2) + 12 * t2) -
    lf * ((Ep * x5) / 720) *
      (8 * psi4 * (11 - 24 * t2) - 12 * psi3 * (21 - 71 * t2) + 15 * psi2 * (15 - 98 * t2 + 15 * t4) +
        180 * psi * (5 * t2 - 3 * t4) + 360 * t4) +
    lf * ((Ep * x7) / 40320) * (1385 - 3633 * t2 + 4095 * t4 + 1575 * t6);

  const sec = 1 / Math.cos(latP);
  const lon =
    oLon * rad +
    x * sec -
    ((x3 * sec) / 6) * (psi + 2 * t2) +
    ((x5 * sec) / 120) * (-4 * psi3 * (1 - 6 * t2) + psi2 * (9 - 68 * t2) + 72 * psi * t2 + 24 * t4) -
    ((x7 * sec) / 5040) * (61 + 662 * t2 + 1320 * t4 + 720 * t6);

  return { lat: lat / rad, lng: lon / rad };
}
