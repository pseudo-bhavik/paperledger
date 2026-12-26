export type RouteId =
  | 'home'
  | 'converter'
  | 'banks'
  | 'rules'
  | 'guides'
  | 'privacy'
  | 'admin';

export const ROUTE_PATHS: Record<RouteId, string> = {
  home: '/',
  converter: '/converter',
  banks: '/supported-banks',
  rules: '/ledger-rules',
  guides: '/guides',
  privacy: '/privacy',
  admin: '/admin',
};

export const NAV_ITEMS: { id: RouteId; label: string }[] = [
  { id: 'converter', label: 'Converter' },
  { id: 'banks', label: 'Supported banks' },
  { id: 'rules', label: 'Ledger rules' },
  { id: 'guides', label: 'Guides' },
  { id: 'privacy', label: 'Privacy' },
];

export function pathToRoute(pathname: string): RouteId {
  const clean = pathname.replace(/\/+$/, '') || '/';
  switch (clean) {
    case '/':
      return 'home';
    case '/converter':
      return 'converter';
    case '/supported-banks':
      return 'banks';
    case '/ledger-rules':
      return 'rules';
    case '/guides':
      return 'guides';
    case '/privacy':
      return 'privacy';
    case '/admin':
      return 'admin';
    default:
      return 'home';
  }
}
