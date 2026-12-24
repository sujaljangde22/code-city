/** Preferences survive a reload where storage is allowed, and are simply forgotten where it is not. */
function access(area: 'localStorage' | 'sessionStorage') {
  return {
    get(key: string): string | null {
      try {
        return window[area].getItem(`codecity.${key}`);
      } catch {
        return null;
      }
    },
    set(key: string, value: string | null): void {
      try {
        if (value === null) window[area].removeItem(`codecity.${key}`);
        else window[area].setItem(`codecity.${key}`, value);
      } catch {
        // Private browsing or a full quota: nothing to do.
      }
    },
  };
}

export const preferences = access('localStorage');
export const session = access('sessionStorage');
