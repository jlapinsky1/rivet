export const SITE_URL = 'https://myrivet.io';
export const DEFAULT_OG_IMAGE = '/logo.png';
export const makeCanonical = (path) => {
  if (path === '/') return `${SITE_URL}/`;
  const normalized = path.endsWith('/') ? path : `${path}/`;
  return `${SITE_URL}${normalized}`;
};
export const makeTitle = (page) => page;
