// サイト内の URL（astro.config の base に対応）
export const withBase = (p: string) => `${import.meta.env.BASE_URL.replace(/\/?$/, '/')}${p.replace(/^\//, '')}`;

export const topUrl = () => withBase('');
export const tripsUrl = () => withBase('trips/');
export const tripUrl = (id: string) => withBase(`trips/${encodeURIComponent(id)}/`);
export const tripGeoUrl = (id: string) => withBase(`geo/trips/${encodeURIComponent(id)}.json`);
export const travelerUrl = (id: string) => withBase(`travelers/${encodeURIComponent(id)}/`);
export const travelerGeoUrl = (id: string) => withBase(`geo/travelers/${encodeURIComponent(id)}.json`);
export const stationUrl = (id: string) => withBase(`stations/${encodeURIComponent(id)}/`);
export const allGeoUrl = () => withBase('geo/all.json');
