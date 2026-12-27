import { createRouter } from '@tanstack/react-router';
import './styles/global.css';
import './styles/skeletons.css';
import './styles/advanced-flow.css';
import './styles/rendering-fixes.css';
import './styles/interface-2026.css';
import { routeTree } from './routeTree';

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 30_000,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
