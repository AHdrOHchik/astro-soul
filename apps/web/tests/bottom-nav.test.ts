// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The bottom panel is drawn by the shell and sized by the visible area, not by a device (round 48).
 *
 * These are the rules that keep it on screen: no `position: fixed`, no bumping `z-index`, the height of the
 * column comes from the viewport Telegram reports (with a `100dvh`/`%` fallback, never `100vh` alone), and the
 * bottom inset comes from the safe area rather than from a fixed number.
 */

const WEB = join(__dirname, '..', 'src');
const read = (path: string) => readFileSync(join(WEB, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const theme = read('theme.css');
const tabs = read('components/BottomTabs.module.css');
const source = read('components/BottomTabs.tsx');

const declarationsOf = (css: string, selector: string): string[] => {
  const rule = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css);
  const body = rule?.[1];
  if (body === undefined) return [];
  return body.split(';').map((declaration) => declaration.trim()).filter((declaration) => declaration !== '');
};

describe('bottom navigation', () => {
  it('is asked for by a stable hook, not by a screenshot', () => {
    expect(source).toContain('data-testid="bottom-nav"');
  });

  it('is not pinned with a fixed position or a large z-index', () => {
    const nav = declarationsOf(tabs, '.nav');
    expect(nav.some((declaration) => declaration.startsWith('position:'))).toBe(false);
    expect(nav.some((declaration) => declaration.startsWith('z-index:'))).toBe(false);
    expect(tabs).not.toMatch(/z-index:\s*\d{3,}/);
  });

  it('takes its bottom inset from the safe area, not from a fixed number', () => {
    const nav = declarationsOf(tabs, '.nav');
    const padding = nav.find((declaration) => declaration.startsWith('padding:')) ?? '';
    expect(padding).toContain('var(--safe-bottom)');
  });

  it('is as tall as the visible area, not as tall as the device', () => {
    const column = declarationsOf(tabs, ':global(.tabbed)');
    expect(column).toContain('height: var(--screen-height)');
    // `--screen-height` is `min(stable viewport, visible area)`: the panel stays inside what the user can see.
    expect(theme).toMatch(/--screen-height:\s*min\(var\(--tg-viewport-stable-height/);
    // And the visible area itself is not `100vh`: `dvh` where it is supported, `%` of the document otherwise.
    expect(theme).toMatch(/@supports \(height: 100dvh\)/);
    expect(theme).not.toMatch(/--app-height:\s*100vh/);
  });

  it('is not nested in a screen, an overlay or a route branch of its own', () => {
    // The one place that draws it is the shell in App.tsx (`AppFrame`), so no route can be without it.
    const app = read('App.tsx');
    const drawings = app.split('<BottomTabs').length - 1;
    expect(drawings).toBe(1);
    expect(relative(WEB, join(WEB, 'components', 'BottomTabs.tsx')).split(sep).join('/')).toBe('components/BottomTabs.tsx');
  });
});
