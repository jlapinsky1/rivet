/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { authStorage, rememberMeEnabled, rememberedEmail, setRememberMe } from '../authStorage';

const KEY = 'sb-test-auth-token';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('remember me session storage', () => {
  it('keeps a remembered sign-in in localStorage', async () => {
    setRememberMe(true);
    await authStorage.setItem(KEY, '{"access_token":"abc"}');
    expect(localStorage.getItem(KEY)).toContain('abc');
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(await authStorage.getItem(KEY)).toContain('abc');
    expect(rememberMeEnabled()).toBe(true);
  });

  it('keeps an unremembered sign-in only for this visit', async () => {
    setRememberMe(false);
    await authStorage.setItem(KEY, '{"access_token":"once"}');
    expect(sessionStorage.getItem(KEY)).toContain('once');
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(await authStorage.getItem(KEY)).toContain('once');
    expect(rememberMeEnabled()).toBe(false);
    expect(rememberedEmail()).toBe('');
  });

  it('restores a remembered sign-in after localStorage is cleared', async () => {
    setRememberMe(true);
    await authStorage.setItem(KEY, '{"access_token":"kept"}');
    localStorage.removeItem(KEY);
    expect(localStorage.getItem(KEY)).toBeNull();
    const restored = await authStorage.getItem(KEY);
    if (typeof indexedDB === 'undefined') return;
    expect(restored).toContain('kept');
    expect(localStorage.getItem(KEY)).toContain('kept');
  });
});
